/** The hours of the day in which the posts of some accounts did best. */
export type HourResult = {
  hour: number;
  posts: number;
  /** The usual post at this hour against the usual post of the same account: 1 is the same. */
  score: number;
};
export type BestHours = { slots: string[]; posts: number; hours: number };

const FEWEST_POSTS = 30;
const POSTS_PER_HOUR = 5;
/** A handful of posts proves little: until there are more, an hour stays close to the usual. */
const DOUBT = 10;

const apart = (a: number, b: number) => Math.min(Math.abs(a - b), 24 - Math.abs(a - b));

/** Picks the best hours, spread through the day whenever there is a choice. */
export function pickHours(results: HourResult[], wanted: number): BestHours {
  const posts = results.reduce((sum, row) => sum + row.posts, 0);
  const known = results.filter((row) => row.posts >= POSTS_PER_HOUR)
    .map((row) => ({ hour: row.hour, score: (row.posts * row.score + DOUBT) / (row.posts + DOUBT) }))
    .sort((a, b) => b.score - a.score || a.hour - b.hour);
  if (posts < FEWEST_POSTS || known.length < 2) return { slots: [], posts, hours: known.length };
  const chosen: number[] = [];
  for (const distance of [2, 1]) {
    for (const { hour } of known) {
      if (chosen.length < wanted && chosen.every((other) => apart(hour, other) >= distance)) chosen.push(hour);
    }
  }
  return {
    slots: chosen.sort((a, b) => a - b).map((hour) => `${String(hour).padStart(2, "0")}:00`),
    posts,
    hours: known.length,
  };
}
