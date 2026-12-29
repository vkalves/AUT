import { buildFlowJobs, type FlowInput, type LibraryMedia } from "./flow.ts";
import { parseSlots, slotInstants } from "./schedule.ts";

/** Which videos a new account gets: every one of the flow, or only those still to go out. */
export type EntryMedia = "all" | "remaining";
/** When it starts: after the next post of the flow or with it. */
export type EntryStart = "skip" | "next";
export type EntryAccountState =
  | "ready" | "in_flow" | "disconnected" | "paused" | "permissions"
  | "reconnect" | "unavailable" | "followers" | "no_media";
export type EntrySnapshot = {
  state: string;
  cycle: number;
  revision: string;
  settings: FlowInput;
  next_base: string | null;
  /** Positions in settings.mediaIds, here and in the history. */
  remaining: number[];
  movable: number;
  accounts: { id: string; username: string; state: EntryAccountState }[];
  history: Record<string, {
    cycle: number | null;
    total: number;
    base_at: string | null;
    done: number[];
    blocked: number[];
  }>;
};

const MINUTE = 60_000;
/** The rule of the site: a post this close is skipped. ig_sync_flow_accounts repeats it for split flows. */
const SKIP_WITHIN = 120 * MINUTE;
export const defaultStart = (times: Record<EntryStart, number>, now: number): EntryStart =>
  times.next - now > SKIP_WITHIN ? "next" : "skip";

/** The planned time of the first post in each way of starting. */
export function entryTimes(cfg: FlowInput, nextBase: string | null, now: number): Record<EntryStart, number> {
  const planned = nextBase ? Date.parse(nextBase) : NaN;
  if (cfg.schedule === "slots") {
    const slot = (from: number) => slotInstants(1, from, parseSlots(cfg.slots ?? []), cfg.timeZone!)[0];
    // A time that already came is still "the next post" while its delay is running.
    const first = Number.isFinite(planned) ? planned : slot(now + 1);
    const after = slot(Math.max(first + 3 * MINUTE, now + 1));
    return { skip: after, next: first > now ? first : after };
  }
  const gap = cfg.gapMinutes * MINUTE;
  const earliest = now + MINUTE;
  const first = Number.isFinite(planned) ? planned : earliest;
  const from = (at: number) => at + Math.max(0, Math.ceil((earliest - at) / gap)) * gap;
  return { skip: from(first + gap), next: from(first) };
}

/** The videos one account would get, in the order of the flow. */
function accountMedia(snapshot: EntrySnapshot, id: string, media: EntryMedia, exists: (position: number) => boolean) {
  const history = snapshot.history[id];
  const blocked = new Set(history?.blocked);
  const remaining = media === "remaining" ? new Set(snapshot.remaining) : null;
  const open = snapshot.settings.mediaIds.map((_, position) => position)
    .filter((position) => exists(position) && !blocked.has(position) && (!remaining || remaining.has(position)));
  const done = new Set(history?.done);
  const fresh = open.filter((position) => !done.has(position));
  const cycle = Math.max(1, history?.cycle ?? snapshot.cycle);
  // Someone who came back to a loop after posting everything starts another turn.
  if (!fresh.length && open.length && media === "all" && snapshot.settings.repeat === "loop")
    return { positions: open, cycle: cycle + 1 };
  return { positions: fresh, cycle };
}

/** What the screen shows before anything changes. */
export function entryOptions(snapshot: EntrySnapshot, library: { id: string }[], now = Date.now()) {
  const cfg = snapshot.settings;
  const known = new Set(library.map((item) => item.id));
  const exists = (position: number) => known.has(cfg.mediaIds[position]);
  const split = cfg.distribution === "split";
  const times = entryTimes(cfg, snapshot.next_base, now);
  return {
    split,
    loop: cfg.repeat === "loop",
    time_zone: cfg.schedule === "slots" ? cfg.timeZone ?? null : null,
    times: { skip: new Date(times.skip).toISOString(), next: new Date(times.next).toISOString() },
    start: defaultStart(times, now),
    videos: {
      all: cfg.mediaIds.filter((_, position) => exists(position)).length,
      remaining: snapshot.remaining.filter(exists).length,
    },
    /** Split flows: videos that can still change hands. */
    movable: snapshot.movable,
    accounts: snapshot.accounts.map((account) => {
      if (account.state !== "ready" || split) return { ...account, all: 0, remaining: 0 };
      const all = accountMedia(snapshot, account.id, "all", exists).positions.length;
      return {
        ...account,
        state: all ? account.state : "no_media" as const,
        all,
        remaining: accountMedia(snapshot, account.id, "remaining", exists).positions.length,
      };
    }),
  };
}

export type RefusedAccount = { id: string; username: string | null; state: EntryAccountState };

/** Separates who can join now from who cannot, so one account never holds back the others. */
export function planEntry(
  snapshot: EntrySnapshot,
  library: LibraryMedia[],
  userId: string,
  requested: string[],
  options: { media: EntryMedia; start: EntryStart | null },
  now = Date.now(),
  random = Math.random,
) {
  const cfg = snapshot.settings;
  const split = cfg.distribution === "split";
  const byId = new Map(library.map((item) => [item.id, item]));
  const known = new Map(snapshot.accounts.map((account) => [account.id, account]));
  const refused: RefusedAccount[] = [];
  const plans = new Map<string, ReturnType<typeof accountMedia>>();
  const accepted: string[] = [];
  for (const id of new Set(requested)) {
    const account = known.get(id);
    let state: EntryAccountState = account?.state ?? "disconnected";
    if (state === "in_flow") continue;
    if (state === "ready" && !split) {
      const plan = accountMedia(snapshot, id, options.media, (position) => byId.has(cfg.mediaIds[position]));
      if (plan.positions.length) plans.set(id, plan);
      else state = "no_media";
    }
    if (state === "ready") accepted.push(id);
    else refused.push({ id, username: account?.username ?? null, state });
  }
  // Without repetition, joining a division that has nothing left to divide does nothing.
  if (split && cfg.repeat !== "loop" && accepted.length &&
    snapshot.movable < cfg.accountIds.length + accepted.length) throw new Error("no_split_media");
  if (split || !accepted.length) return { accepted, refused, cycles: {}, jobs: null };

  const times = entryTimes(cfg, snapshot.next_base, now);
  const start = times[options.start ?? defaultStart(times, now)];
  const spacing = (cfg.schedule === "slots" ? 3 : cfg.gapMinutes) * MINUTE;
  const starts: Record<string, number> = {}, offsets: Record<string, number> = {}, cycles: Record<string, number> = {};
  const excluded: { account_id: string; url: string }[] = [];
  const mediaIds = cfg.mediaIds.filter((id) => byId.has(id));
  for (const id of accepted) {
    const { positions, cycle } = plans.get(id)!;
    const history = snapshot.history[id];
    const total = history?.total ?? 0;
    const rest = total && total % (cfg.batchSize || 500) === 0 ? (cfg.restMinutes || 0) * MINUTE : 0;
    cycles[id] = cycle;
    offsets[id] = total;
    starts[id] = history?.base_at ? Math.max(start, Date.parse(history.base_at) + spacing + rest) : start;
    const own = new Set(positions.map((position) => cfg.mediaIds[position]));
    for (const media of mediaIds) if (!own.has(media)) excluded.push({ account_id: id, url: byId.get(media)!.url });
  }
  const jobs = buildFlowJobs(
    { ...cfg, accountIds: accepted, mediaIds, avoidReuse: false, gapPostDelay: true, startAt: null },
    library, userId, now, random, { starts, offsets, excluded },
  );
  return { accepted, refused, cycles, jobs };
}
