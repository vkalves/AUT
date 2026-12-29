// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pickHours } from "../../../supabase/functions/instagram-publisher/best-hours";
import { buildFlow, type FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
import { judgeVideos, spacedShuffle, turnVideos } from "../../../supabase/functions/instagram-publisher/flow-favor";

const user = "10000000-0000-4000-8000-000000000001";
const video = (n: number) => `40000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const ids = (count: number) => Array.from({ length: count }, (_, i) => video(i + 1));
const result = (n: number, score: number | null, posts = 20) => ({ id: video(n), posts, views: posts * 100, score });
/** 12 videos: 1 and 2 are champions, 11 and 12 are weak. */
const results = [result(1, 4), result(2, 2), ...[3, 4, 5, 6, 7, 8, 9, 10].map((n) => result(n, 1)), result(11, 0.4), result(12, 0.1)];
const verdicts = judgeVideos(ids(12), results);
const grades = (map = verdicts) => [...map.values()].map((verdict) => verdict.grade);
const numbers = (items: { id: string }[]) => items.map((item) => Number(item.id.slice(-2)));
const share = ids(12).map((id) => ({ id }));

describe("which videos perform", () => {
  it("finds the champions and the weak ones against the usual of the flow", () => {
    expect(grades()).toEqual(["more", "more", ...Array(8).fill("normal"), "stop", "stop"]);
    expect(verdicts.get(video(1))).toEqual({ grade: "more", auto: true, posts: 20, average: 100, ratio: 4 });
  });

  it("does not judge a video with few posts, nor a flow with nothing to compare", () => {
    const early = judgeVideos(ids(12), results.map((row) => row.id === video(12) ? { ...row, posts: 4 } : row));
    expect(early.get(video(12))).toMatchObject({ grade: "normal", ratio: null, posts: 4 });
    expect(grades(judgeVideos(ids(12), results.slice(0, 3)))).toEqual(Array(12).fill("normal"));
    expect(grades(judgeVideos(ids(12), []))).toEqual(Array(12).fill("normal"));
  });

  it("never stops most of a flow: half goes on, and never fewer than five", () => {
    const poor = [1, 2, 3, 4, 5, 6, 7].map((n) => result(n, 1)).concat([8, 9, 10, 11, 12].map((n) => result(n, 0.1)));
    expect(grades(judgeVideos(ids(12), poor)).filter((grade) => grade === "stop")).toHaveLength(5);
    const small = [result(1, 9), result(2, 9), result(3, 9), result(4, 9), result(5, 0.1), result(6, 0.1)];
    expect(grades(judgeVideos(ids(6), small))).toEqual(["normal", "normal", "normal", "normal", "normal", "stop"]);
    expect(grades(judgeVideos(ids(5), small.slice(1)))).not.toContain("stop");
  });

  it("lets the person decide, whatever the numbers say", () => {
    const chosen = judgeVideos(ids(12), results, { [video(1)]: "stop", [video(12)]: "normal", [video(5)]: "more" });
    expect(chosen.get(video(1))).toMatchObject({ grade: "stop", auto: false, ratio: 4 });
    expect(chosen.get(video(12))?.grade).toBe("normal");
    expect(chosen.get(video(5))?.grade).toBe("more");
  });
});

describe("the videos of a turn", () => {
  it("brings the champions in every turn and the others in every second one", () => {
    const [first, second, third] = [2, 3, 4].map((turn) => numbers(turnVideos(share, verdicts, turn)));
    expect(first).toEqual([1, 2, 3, 5, 7, 9]);
    expect(second).toEqual([1, 2, 4, 6, 8, 10]);
    expect(third).toEqual(first);
  });

  it("keeps everyone when a shorter turn would repeat a video too soon", () => {
    const small = judgeVideos(ids(7), results.slice(0, 7));
    expect(small.get(video(1))?.grade).toBe("more");
    expect(numbers(turnVideos(share.slice(0, 7), small, 2))).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it("does not leave an account without videos when its share is all weak", () => {
    expect(numbers(turnVideos([{ id: video(11) }, { id: video(12) }], verdicts, 2))).toEqual([11, 12]);
    const chosen = judgeVideos(ids(12), results, { [video(11)]: "stop", [video(12)]: "stop" });
    expect(turnVideos([{ id: video(11) }, { id: video(12) }], chosen, 2)).toEqual([]);
  });

  it("never opens a turn with the video that closed the last one", () => {
    let seed = 7;
    const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const items = Array.from({ length: 12 }, (_, i) => i);
    let shuffled = false;
    for (let round = 0; round < 300; round++) {
      const before = spacedShuffle(items, random), after = spacedShuffle(items, random);
      shuffled ||= before.join() !== after.join();
      for (const item of items) expect(before.length - before.indexOf(item) + after.indexOf(item)).toBeGreaterThanOrEqual(5);
    }
    expect(shuffled).toBe(true);
  });
});

describe("a planned turn", () => {
  const account = "20000000-0000-4000-8000-000000000001", other = "20000000-0000-4000-8000-000000000002";
  const library = ids(12).map((id, i) => ({ id, url: `storage://${user}/${i + 1}.mp4`, kind: "posts", caption: "" }));
  const input: FlowInput = {
    id: "30000000-0000-4000-8000-000000000001", name: "", accountIds: [account, other], mediaIds: ids(12), gapMinutes: 60,
    distribution: "all", random: false, format: "auto", kind: "posts", caption: "", variations: [], startAt: null, coverId: null,
    repeat: "loop", favor: true,
  };
  const plan = (extra: Partial<FlowInput> = {}, context = {}) => buildFlow({ ...input, ...extra }, library, user, Date.now(), Math.random, context);
  const videosOf = (jobs: ReturnType<typeof plan>, id: string) => jobs.filter((job) => job.account_id === id)
    .map((job) => Number(job.media_urls[0].match(/(\d+)\.mp4/)![1]));

  it("follows the turn of each account and keeps the interval", () => {
    const jobs = plan({}, { favor: { verdicts, turns: { [account]: 2, [other]: 3 } } });
    expect(videosOf(jobs, account)).toEqual([1, 2, 3, 5, 7, 9]);
    expect(videosOf(jobs, other)).toEqual([1, 2, 4, 6, 8, 10]);
    const bases = jobs.filter((job) => job.account_id === account).map((job) => Date.parse(job.flow_base_at!));
    expect(bases.slice(1).every((at, i) => at - bases[i] === 3_600_000)).toBe(true);
  });

  it("posts everything while there are no results to follow", () => {
    expect(videosOf(plan(), account)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("keeps each video with its account in a divided flow", () => {
    const divided = { distribution: "split" as const, random: true };
    const own = new Set(videosOf(plan(divided), account));
    const jobs = plan(divided, { favor: { verdicts, turns: { [account]: 2, [other]: 2 } } });
    expect(videosOf(jobs, account).every((n) => own.has(n))).toBe(true);
    expect(videosOf(jobs, other).some((n) => own.has(n))).toBe(false);
  });

  it("refuses choices it does not know", () => {
    expect(() => plan({ favorRules: { [video(1)]: "never" as never } })).toThrow("invalid_campaign");
    expect(() => plan({ favor: "yes" as never })).toThrow("invalid_campaign");
  });
});

describe("the best hours", () => {
  const hour = (at: number, score: number, posts = 40) => ({ hour: at, posts, score });
  it("picks the best ones, apart from each other", () => {
    const hours = [hour(9, 0.8), hour(12, 1.4), hour(18, 1.9), hour(19, 1.8), hour(21, 1.5), hour(3, 0.4)];
    expect(pickHours(hours, 3)).toEqual({ slots: ["12:00", "18:00", "21:00"], posts: 240, hours: 6 });
    expect(pickHours(hours, 6).slots).toEqual(["03:00", "09:00", "12:00", "18:00", "19:00", "21:00"]);
    expect(pickHours(hours, 12).slots).toHaveLength(6);
  });
  it("does not trust a handful of posts", () => {
    expect(pickHours([hour(2, 9, 4), hour(3, 1.6, 5), hour(12, 1.4), hour(18, 1.3)], 2).slots).toEqual(["12:00", "18:00"]);
    expect(pickHours([hour(12, 1.4, 12), hour(18, 1.3, 12)], 2).slots).toEqual([]);
    expect(pickHours([hour(12, 1, 400)], 2).slots).toEqual([]);
  });
  it("sees midnight as close to 23h", () => {
    expect(pickHours([hour(23, 2), hour(0, 1.9), hour(12, 1)], 2).slots).toEqual(["12:00", "23:00"]);
  });
});
