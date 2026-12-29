import {
  type Format,
  type TrialGraduation,
  validate,
  validateMedia,
} from "./model.ts";
import { type Favor, isGrade, spacedShuffle, turnVideos, type VideoGrade } from "./flow-favor.ts";
import {
  createSlotPlanner,
  flowStartInstant,
  isValidTimeZone,
  parseSlots,
} from "./schedule.ts";
export type LibraryMedia = {
  id: string;
  url: string;
  kind: string;
  caption: string;
  folder?: string;
};
export type FlowInput = {
  id: string;
  name: string;
  accountIds: string[];
  mediaIds: string[];
  gapMinutes: number;
  gapPostDelay?: boolean;
  random: boolean;
  distribution: "all" | "split";
  format: "auto" | "Reel" | "Feed";
  kind: "posts" | "stories";
  caption: string;
  variations: string[];
  startAt: string | null;
  coverId: string | null;
  trialReels?: boolean;
  trialGraduation?: TrialGraduation;
  repeat?: "once" | "loop";
  batchSize?: number;
  restMinutes?: number;
  avoidReuse?: boolean;
  folderCaptions?: Record<string, string[]>;
  schedule?: "gap" | "slots";
  slots?: string[];
  timeZone?: string;
  /** A flow that repeats: the videos that perform go out more often and the weak ones stop. */
  favor?: boolean;
  /** What the person decided for a video, whatever its numbers say. */
  favorRules?: Record<string, VideoGrade>;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isVideo = (url: string) => /\.mp4$/i.test(url.split(/[?#]/, 1)[0]);
const isPhoto = (url: string) => /\.jpe?g$/i.test(url.split(/[?#]/, 1)[0]);
// Preserve the original partition when more files join a shuffled loop.
export function loopSplitOrder(flowId: string, ids: string[]) {
  const rank = (id: string) => [...(flowId + id)].reduce(
    (hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0,
    2166136261,
  );
  return ids.map(id => ({ id, rank: rank(id) })).sort((a,b) => a.rank - b.rank).map(row => row.id);
}

export function* buildFlowJobs(
  input: FlowInput,
  library: LibraryMedia[],
  userId: string,
  now = Date.now(),
  random = Math.random,
  context: {
    splitOffset?: number;
    splitOrder?: string[];
    previousTargets?: Record<string, number>;
    used?: { account_id: string; url: string }[];
    offsets?: Record<string, number>;
    starts?: Record<string, number>;
    disabledAccounts?: string[];
    excluded?: { account_id: string; url: string }[];
    favor?: Favor;
  } = {},
) {
  if (
    !input ||
    typeof input.id !== "string" || !uuid.test(input.id) ||
    typeof input.name !== "string" ||
    input.name.length > 120
  ) {
    throw new Error("invalid_flow");
  }
  if (
    !Array.isArray(input.accountIds) ||
    !input.accountIds.length ||
    input.accountIds.some(id => typeof id !== "string" || !uuid.test(id)) ||
    new Set(input.accountIds).size !== input.accountIds.length
  ) {
    throw new Error("invalid_accounts");
  }
  if (
    !Array.isArray(input.mediaIds) ||
    !input.mediaIds.length ||
    new Set(input.mediaIds).size !== input.mediaIds.length
  ) {
    throw new Error("invalid_media");
  }
  if (
    !Number.isFinite(input.gapMinutes) ||
    input.gapMinutes < 3 ||
    input.gapMinutes > 525600
  ) {
    throw new Error("invalid_gap");
  }
  if (
    !["all", "split"].includes(input.distribution) ||
    !["auto", "Reel", "Feed"].includes(input.format) ||
    !["posts", "stories"].includes(input.kind) ||
    typeof input.random !== "boolean" ||
    (input.trialReels !== undefined && typeof input.trialReels !== "boolean") ||
    (input.trialGraduation !== undefined &&
      !["MANUAL", "SS_PERFORMANCE"].includes(input.trialGraduation)) ||
    (input.trialReels && input.kind !== "posts")
  ) {
    throw new Error("invalid_flow");
  }
  if (
    typeof input.caption !== "string" ||
    input.caption.length > 2200 ||
    !Array.isArray(input.variations) ||
    input.variations.length > 100 ||
    input.variations.some((v) => typeof v !== "string" || v.length > 2200)
  ) {
    throw new Error("invalid_caption");
  }
  if (
    (input.repeat !== undefined && !["once", "loop"].includes(input.repeat)) ||
    (input.avoidReuse !== undefined && typeof input.avoidReuse !== "boolean") ||
    (input.batchSize !== undefined &&
      (!Number.isInteger(input.batchSize) ||
        input.batchSize < 1 ||
        input.batchSize > 500)) ||
    (input.restMinutes !== undefined &&
      (!Number.isFinite(input.restMinutes) ||
        input.restMinutes < 0 ||
        input.restMinutes > 10080))
  ) {
    throw new Error("invalid_campaign");
  }
  if (
    (input.favor !== undefined && typeof input.favor !== "boolean") ||
    (input.favorRules !== undefined &&
      (typeof input.favorRules !== "object" || input.favorRules === null ||
        Array.isArray(input.favorRules) || !Object.values(input.favorRules).every(isGrade)))
  ) {
    throw new Error("invalid_campaign");
  }
  if (
    input.folderCaptions !== undefined &&
    (typeof input.folderCaptions !== "object" ||
      input.folderCaptions === null ||
      Array.isArray(input.folderCaptions) ||
      Object.entries(input.folderCaptions).length > 100 ||
      Object.values(input.folderCaptions).some(
        (values) =>
          !Array.isArray(values) ||
          values.length > 100 ||
          values.some(
            (value) =>
              typeof value !== "string" || !value.trim() || value.length > 2200,
          ),
      ))
  ) {
    throw new Error("invalid_caption");
  }
  const start = input.startAt == null
    ? now + (input.schedule === "slots" ? 1 : 60000)
    : flowStartInstant(input.startAt);
  if (
    input.gapPostDelay !== undefined && typeof input.gapPostDelay !== "boolean"
  ) {
    throw new Error("invalid_schedule");
  }
  if (!Number.isFinite(start) || start <= now) {
    throw new Error("invalid_schedule");
  }
  if (
    input.schedule !== undefined &&
    input.schedule !== "gap" &&
    input.schedule !== "slots"
  ) {
    throw new Error("invalid_schedule");
  }
  const slotMinutes = input.schedule === "slots"
    ? parseSlots(input.slots ?? [])
    : null;
  if (
    slotMinutes &&
    (!input.timeZone || !isValidTimeZone(input.timeZone))
  ) {
    throw new Error("invalid_timezone");
  }

  const planSlots = slotMinutes ? createSlotPlanner(slotMinutes, input.timeZone!) : null;
  const disabled = new Set(context.disabledAccounts);
  const byId = new Map(library.map((item) => [item.id, item]));
  const used = new Set(
    context.used?.map((item) => `${item.account_id}\0${item.url}`),
  );
  const excluded = new Set(
    context.excluded?.map((item) => `${item.account_id}\0${item.url}`),
  );
  const media = input.mediaIds.map((id) => {
    const item = byId.get(id);
    if (!item || item.kind !== input.kind) {
      throw new Error("invalid_media_owner");
    }
    const format: Format = input.kind === "stories"
      ? "Story"
      : input.trialReels
      ? "Reel"
      : input.format === "auto"
      ? typeof item.url === "string" && isVideo(item.url) ? "Reel" : "Feed"
      : input.format;
    validateMedia(item.url, format, userId);
    return { ...item, format };
  });
  if (new Set(media.map(item => item.url)).size !== media.length) {
    throw new Error("invalid_media");
  }
  const cover = input.coverId
    ? library.find(
      (m) =>
        m.id === input.coverId && m.kind === "cover" && isPhoto(m.url),
    )
    : null;
  if (input.coverId && !cover) throw new Error("invalid_media_owner");
  const shuffle = <T>(values: T[]) => {
    const result = [...values];
    if (input.random) {
      for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1));
        [result[i], result[j]] = [result[j], result[i]];
      }
    }
    return result;
  };
  let split = media;
  if (input.distribution === "split" && input.random) {
    if (input.repeat === "loop") {
      const byMediaId = new Map(media.map(item => [item.id, item]));
      const order = context.splitOrder ?? loopSplitOrder(input.id, input.mediaIds);
      if (order.length !== media.length || new Set(order).size !== media.length)
        throw new Error("invalid_media");
      split = order.map(id => {
        const item = byMediaId.get(id);
        if (!item) throw new Error("invalid_media");
        return item;
      });
    } else split = shuffle(media);
  }
  function accountShare(accountIndex: number) {
    if (input.distribution === "all") return media;
    // Walk only this destination's share, keeping unavailable accounts in
    // the stride so their assignments never move to a different account.
    const items: typeof media = [];
    const count = input.accountIds.length;
    const first = (accountIndex + count - (context.splitOffset ?? 0) % count) % count;
    for (let i = first; i < split.length; i += count)
      items.push(split[i]);
    return items;
  }
  /** The videos of an account in the order they go out. */
  function accountMedia(accountIndex: number, accountId: string, open: (item: typeof media[number]) => boolean) {
    const share = accountShare(accountIndex);
    if (!context.favor) return shuffle(share).filter(open);
    const { verdicts, turns } = context.favor;
    const items = turnVideos(share.filter(open), verdicts, turns[accountId] ?? 0);
    if (!input.random) return items;
    // Each account has its own order, which stays much the same from one turn to the next.
    const place = new Map(loopSplitOrder(accountId, items.map((item) => item.id)).map((id, position) => [id, position]));
    return spacedShuffle(items.sort((a, b) => place.get(a.id)! - place.get(b.id)!), random);
  }
  const variations = input.variations.filter((caption) => caption.trim());
  let count = 0;
  for (const [accountIndex, accountId] of input.accountIds.entries()) {
    if (disabled.has(accountId)) continue;
    const fresh = accountMedia(accountIndex, accountId, (item) =>
        !excluded.has(`${accountId}\0${item.url}`) &&
        (!input.avoidReuse || !used.has(`${accountId}\0${item.url}`)));
    const offset = context.offsets?.[accountId] ?? 0;
    const batch = input.batchSize || 500;
    const rest = (input.restMinutes || 0) * 60000;
    const ownStart = context.starts?.[accountId] ?? start;
    const times = planSlots?.(fresh.length, ownStart, { offset, batch, restMs: rest });
    let previousTarget = context.previousTargets?.[accountId] ?? -Infinity;
    for (const [index, item] of fresh.entries()) {
      const pool = input.folderCaptions?.[item.folder || ""] || [];
      const folderCaption = pool.length
        ? pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]
        : "";
      const { format } = item;
      const baseAt = times
        ? times[index]
        : ownStart + index * input.gapMinutes * 60000 +
          (Math.floor((offset + index) / batch) - Math.floor(offset / batch)) *
            rest;
      const delayed = input.gapPostDelay !== false;
      const delayMs = delayed
        ? 60_000 + Math.min(840_000, Math.floor(random() * 840_001))
        : accountIndex * 5000;
      // Independent draws can invert adjacent slots. Keep nominal anchors
      // for future cycles and leave actual confirmation spacing to Postgres.
      const batchRest = offset + index > 0 && (offset + index) % batch === 0 ? rest : 0;
      // Variations continue where this account stopped, also in the next loop cycle.
      const variationIndex = offset + index;
      const target = Math.max(baseAt + delayMs, previousTarget + 180_000 + batchRest);
      previousTarget = target;
      const job = {
        id: crypto.randomUUID(),
        account_id: accountId,
        format,
        caption: format === "Story" ? "" : [
          item.caption, folderCaption,
          variations[variationIndex % (variations.length || 1)], input.caption,
        ].find((caption) => caption?.trim()) ?? "",
        media_urls: [item.url],
        scheduled_at: new Date(target).toISOString(),
        ...(delayed ? { flow_base_at: new Date(baseAt).toISOString() } : {}),
        cover_url: format === "Reel" ? (cover?.url ?? null) : null,
      };
      validate(job, userId, now);
      count++;
      yield job;
    }
  }
  if (!count) throw new Error("no_unused_media");
}

// Array convenience for previews/tests; production streams bounded batches.
export function buildFlow(...args: Parameters<typeof buildFlowJobs>) {
  return [...buildFlowJobs(...args)];
}
