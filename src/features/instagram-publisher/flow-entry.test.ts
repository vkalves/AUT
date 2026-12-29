import { describe, expect, it } from "vitest";
import { defaultStart, entryOptions, entryTimes, planEntry, type EntrySnapshot } from "../../../supabase/functions/instagram-publisher/flow-entry";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";

const user = "10000000-0000-4000-8000-000000000001";
const id = (group: number, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const now = Date.parse("2027-01-10T12:00:00Z");
const minutes = (value: number) => new Date(now + value * 60_000).toISOString();
const after = (value: number) => Math.round((value - now) / 60_000);
const cfg = (changes: Partial<FlowInput> = {}): FlowInput => ({
  id: id(3, 1), name: "Loja", accountIds: [id(2, 1)], mediaIds: [1, 2, 3, 4].map((n) => id(4, n)), gapMinutes: 60,
  random: false, distribution: "all", format: "auto", kind: "posts", caption: "", variations: [], startAt: null, coverId: null, repeat: "once", ...changes,
});
const library = [1, 2, 3, 4].map((n) => ({ id: id(4, n), url: `storage://${user}/${n}.mp4`, kind: "posts", caption: "", folder: "" }));
const snapshot = (settings: Partial<FlowInput> = {}, changes: Partial<EntrySnapshot> = {}): EntrySnapshot => ({
  state: "active", cycle: 1, revision: "r", settings: cfg(settings), next_base: minutes(30), remaining: [2, 3], movable: 2,
  accounts: [{ id: id(2, 1), username: "ana", state: "in_flow" }, { id: id(2, 2), username: "bia", state: "ready" }], history: {}, ...changes,
});
const plan = (data: EntrySnapshot, options = { media: "all", start: "skip" } as Parameters<typeof planEntry>[4]) => {
  const { jobs, ...rest } = planEntry(data, library, user, [id(2, 2)], options, now, () => 0.5);
  return { ...rest, jobs: [...(jobs ?? [])].map((job) => [Number(/(\d)\.mp4/.exec(job.media_urls[0])![1]), after(Date.parse(job.flow_base_at!))]) };
};

describe("when a new account starts", () => {
  const at = (settings: Partial<FlowInput>, next: number | null) => {
    const times = entryTimes(cfg(settings), next === null ? null : minutes(next), now);
    return [after(times.skip), after(times.next)];
  };
  it("follows the rhythm of an interval, even inside the random delay or with nothing planned", () => {
    expect(at({}, 30)).toEqual([90, 30]);
    // The planned time passed four minutes ago and the post is still going out.
    expect(at({}, -4)).toEqual([56, 56]);
    expect(at({ gapMinutes: 3 }, -10)).toEqual([2, 2]);
    expect(at({}, null)).toEqual([61, 1]);
  });
  it("uses the fixed times of the flow in its own time zone", () => {
    const slots = { schedule: "slots" as const, slots: ["09:00", "10:00", "18:00"], timeZone: "America/Sao_Paulo" };
    // 12:00 UTC is 09:00 there.
    expect(at(slots, 60)).toEqual([540, 60]);
    expect(at(slots, 0)).toEqual([60, 60]);
    expect(at(slots, null)).toEqual([540, 60]);
  });
});

describe("the two-hour rule", () => {
  const starts = (next: number | null, settings: Partial<FlowInput> = {}) => {
    const data = snapshot(settings, { next_base: next === null ? null : minutes(next) });
    // What the screen announces is what happens when nobody picks.
    const { start, times } = entryOptions(data, library, now);
    expect(plan(data, { media: "all", start: null }).jobs[0][1]).toBe(after(Date.parse(times[start])));
    return [start, after(Date.parse(times[start]))];
  };
  it("skips the next post only when it is two hours away or less", () => {
    const gapMinutes = 300;
    expect(starts(121, { gapMinutes })).toEqual(["next", 121]);
    expect(starts(120, { gapMinutes })).toEqual(["skip", 420]);
    expect(starts(5, { gapMinutes })).toEqual(["skip", 305]);
    expect(defaultStart({ next: now + 120 * 60_000 + 1, skip: 0 }, now)).toBe("next");
  });
  it("skips a post that is already going out, or when nothing is planned", () => {
    expect(starts(-4, { gapMinutes: 90 })).toEqual(["skip", 86]);
    expect(starts(null, { gapMinutes: 300 })).toEqual(["skip", 301]);
  });
  it("applies to fixed times", () => {
    const slots = { schedule: "slots" as const, slots: ["10:00", "15:00", "21:00"], timeZone: "America/Sao_Paulo" };
    expect(starts(60, slots)).toEqual(["skip", 360]);
    expect(starts(360, slots)).toEqual(["next", 360]);
  });
  it("gives way to an explicit choice", () => {
    const far = snapshot({ gapMinutes: 300 }, { next_base: minutes(200) }), near = snapshot({ gapMinutes: 300 }, { next_base: minutes(30) });
    expect(plan(far, { media: "all", start: "skip" }).jobs[0][1]).toBe(500);
    expect(plan(near, { media: "all", start: "next" }).jobs[0][1]).toBe(30);
  });
});

describe("what a new account gets", () => {
  it("plans every video or only what is left, in the order of the flow", () => {
    expect(plan(snapshot()).jobs).toEqual([[1, 90], [2, 150], [3, 210], [4, 270]]);
    expect(plan(snapshot(), { media: "remaining", start: "next" }).jobs).toEqual([[3, 30], [4, 90]]);
  });
  it("waits the interval and the rest after the last post of someone who came back", () => {
    const history = { [id(2, 2)]: { cycle: 1, total: 2, base_at: minutes(-10), done: [0, 1], blocked: [2] } };
    expect(plan(snapshot({ batchSize: 2, restMinutes: 300 }, { history })).jobs).toEqual([[4, 350]]);
    expect(plan(snapshot({}, { history: { [id(2, 2)]: { ...history[id(2, 2)], done: [0, 1, 3] } } })))
      .toMatchObject({ accepted: [], refused: [{ username: "bia", state: "no_media" }], jobs: [] });
  });
  it("ignores media deleted from the library", () => {
    const { jobs } = planEntry(snapshot(), library.slice(1), user, [id(2, 2)], { media: "all", start: "skip" }, now);
    expect([...jobs!].map((job) => job.media_urls[0])).toEqual(library.slice(1).map((item) => item.url));
    expect(entryOptions(snapshot(), library.slice(1), now).videos).toEqual({ all: 3, remaining: 2 });
  });
  it("does not add anyone to a division with nothing left, unless the flow repeats", () => {
    expect(() => plan(snapshot({ distribution: "split" }, { movable: 1 }))).toThrow("no_split_media");
    expect(plan(snapshot({ distribution: "split", repeat: "loop" }, { movable: 0 }))).toMatchObject({ accepted: [id(2, 2)], jobs: [] });
  });
});
