/** Finds, among the posts of a profile, those that were sent without an answer. */
export type SentPost = { id: string; caption: string; format: string; sent_at: string; trial: boolean };
export type ProfileMedia = { id: string; caption?: string; timestamp?: string; media_product_type?: string };
export type Answer = { id: string; result: "found" | "absent" | "unclear"; media_id?: string; at?: string };

const MINUTE = 60_000;
/** Instagram may take a while to show a post after it is told to publish it. */
const BEFORE = 2 * MINUTE, AFTER = 20 * MINUTE;
const plain = (text: string | undefined) => (text ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
const time = (value: string | undefined) => Date.parse((value ?? "").replace(/([+-]\d{2})(\d{2})$/, "$1:$2"));

/**
 * `known`: posts that already have their place on the site. `confirmed`: when posts went out
 * that the site knows of, but not which ones they are. `complete`: the list reaches the first
 * post of the profile. Whatever leaves a doubt stays for the person to check.
 */
export function matchProfile(posts: SentPost[], media: ProfileMedia[], { known, confirmed, complete }: {
  known: string[]; confirmed: string[]; complete: boolean;
}): Answer[] {
  const taken = new Set(known);
  const list = media.map((item) => ({ ...item, at: time(item.timestamp) })).filter((item) => Number.isFinite(item.at));
  const oldest = Math.min(...list.map((item) => item.at));
  const near = (at: number, before: number, after: number) => list
    .filter((item) => !taken.has(item.id) && item.at >= at - before && item.at <= at + after)
    .sort((a, b) => Math.abs(a.at - at) - Math.abs(b.at - at));
  for (const at of confirmed.map(time)) {
    const own = near(at, AFTER, AFTER)[0];
    if (own) taken.add(own.id);
  }
  const candidates = (post: SentPost) => near(time(post.sent_at), BEFORE, AFTER)
    .filter((item) => !item.media_product_type || (item.media_product_type === "REELS") === (post.format === "Reel"));
  const found = new Map<string, Answer>();
  for (const post of [...posts].sort((a, b) => time(a.sent_at) - time(b.sent_at))) {
    const same = candidates(post).find((item) => plain(item.caption) === plain(post.caption));
    if (!same) continue;
    taken.add(same.id);
    found.set(post.id, { id: post.id, result: "found", media_id: same.id, at: new Date(same.at).toISOString() });
  }
  return posts.map((post) => {
    // Something else came out then, the list stops too soon, or it was a trial Reel, which the
    // profile may not show: none of these proves that it did not go out.
    const sent = time(post.sent_at);
    // An empty answer from a profile that has posts is no answer.
    const seen = Number.isFinite(sent) && (list.length ? complete || oldest < sent - BEFORE : complete && !known.length && !confirmed.length);
    return found.get(post.id) ?? { id: post.id, result: seen && !post.trial && !candidates(post).length ? "absent" : "unclear" };
  });
}
