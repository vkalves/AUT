/** A flow that repeats can favour the videos that perform. The robot and the screen share these rules. */
export type VideoGrade = "more" | "normal" | "stop";
/** What a video did so far. `score`: its views against what is usual in the accounts it went out in. */
export type VideoResult = { id: string; posts: number; views: number; score: number | null };
export type FlowResults = {
  results: VideoResult[];
  /** The turn each account is on. */
  turns: Record<string, number>;
  /** When the numbers were last read from Instagram. */
  read_at: string | null;
};
export type Verdict = {
  grade: VideoGrade;
  /** Decided by the numbers, not chosen by the person. */
  auto: boolean;
  posts: number;
  average: number | null;
  /** Times the usual video of this flow. Null while there are too few posts to judge. */
  ratio: number | null;
};
export type Favor = { verdicts: Map<string, Verdict>; turns: Record<string, number> };

/** A Reel varies a lot from post to post: fewer than this says nothing about the video. */
export const JUDGED_POSTS = 5;
const COMPARED_VIDEOS = 4;
const CHAMPION = 1.5, WEAK = 0.5;
/** An account never repeats the same video before this many posts. */
export const SHORTEST_TURN = 5;

export const isGrade = (value: unknown): value is VideoGrade => value === "more" || value === "normal" || value === "stop";

export function judgeVideos(
  mediaIds: string[],
  results: VideoResult[],
  rules: Record<string, VideoGrade> = {},
): Map<string, Verdict> {
  const known = new Map(results.map((result) => [result.id, result]));
  const judged = mediaIds.flatMap((id) => {
    const result = known.get(id);
    return result && result.posts >= JUDGED_POSTS && result.score !== null ? [{ id, score: result.score }] : [];
  }).sort((a, b) => b.score - a.score);
  const usual = judged.length ? (judged[(judged.length - 1) >> 1].score + judged[judged.length >> 1].score) / 2 : 0;
  const compared = judged.length >= COMPARED_VIDEOS && usual > 0;
  const more = new Set(compared
    ? judged.slice(0, Math.max(1, Math.floor(mediaIds.length / 4))).filter((item) => item.score >= usual * CHAMPION).map((item) => item.id) : []);
  // Whatever the numbers say, most of the flow goes on: at least half of it, and never too few to rotate.
  const spare = Math.max(0, mediaIds.length - Math.max(SHORTEST_TURN, Math.ceil(mediaIds.length / 2)));
  const stop = new Set(compared && spare
    ? judged.slice(-spare).filter((item) => item.score <= usual * WEAK).map((item) => item.id) : []);
  return new Map(mediaIds.map((id) => {
    const result = known.get(id), rule = rules[id];
    const score = judged.find((item) => item.id === id)?.score;
    return [id, {
      grade: isGrade(rule) ? rule : more.has(id) ? "more" : stop.has(id) ? "stop" : "normal",
      auto: !isGrade(rule),
      posts: result?.posts ?? 0,
      average: result?.posts ? Math.round(result.views / result.posts) : null,
      ratio: compared && score !== undefined ? score / usual : null,
    }];
  }));
}

/**
 * The videos of one turn of an account. The champions go out in every turn, the others in
 * every second one, and the weak ones stop.
 */
export function turnVideos<T extends { id: string }>(share: T[], verdicts: Map<string, Verdict>, turn: number): T[] {
  const grade = (item: T) => verdicts.get(item.id)?.grade ?? "normal";
  // Dividing the videos may leave an account with mostly weak ones: it keeps the best of them.
  const weak = share.filter((item) => grade(item) === "stop" && verdicts.get(item.id)!.auto)
    .sort((a, b) => (verdicts.get(b.id)!.ratio ?? 0) - (verdicts.get(a.id)!.ratio ?? 0));
  const going = share.filter((item) => grade(item) !== "stop").length;
  const back = new Set(weak.slice(0, Math.max(0, SHORTEST_TURN - going)));
  const kept = share.filter((item) => grade(item) !== "stop" || back.has(item));
  const others = kept.filter((item) => grade(item) !== "more");
  const resting = new Set(others.filter((_, position) => position % 2 !== turn % 2));
  if (others.length === kept.length || kept.length - resting.size < SHORTEST_TURN) return kept;
  return kept.filter((item) => !resting.has(item));
}

/** Shuffled again in each turn, but nobody moves far: the last video of a turn does not open the next one. */
export function spacedShuffle<T>(items: T[], random: () => number): T[] {
  return items.map((item, position) => ({ item, place: position + random() * items.length / 3 }))
    .sort((a, b) => a.place - b.place).map((row) => row.item);
}
