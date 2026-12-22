export const MAX_REEL_BYTES = 100 * 1024 * 1024;
/** An Instagram carousel holds at most 20 photos and videos. */
export const MAX_POST_ITEMS = 20;

function instagramPath(value: unknown, path: RegExp): RegExpMatchArray {
  if (typeof value !== "string" || value.length > 2048) throw new Error("invalid_reel_url");
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new Error("invalid_reel_url"); }
  const match = url.pathname.match(path);
  if (url.protocol !== "https:" || !["instagram.com", "www.instagram.com", "m.instagram.com"].includes(url.hostname) || url.username || url.password || url.port || !match) throw new Error("invalid_reel_url");
  return match;
}

export function parseReelUrl(value: unknown): { url: string; shortcode: string } {
  const match = instagramPath(value, /^\/(?:[a-zA-Z0-9._]+\/)?reels?\/([a-zA-Z0-9_-]{5,30})\/?$/);
  return { url: `https://www.instagram.com/reel/${match[1]}/`, shortcode: match[1] };
}

/** Any public post: /p/ (photo, carousel or video), /reel/ or /tv/. */
export function parsePostUrl(value: unknown): { url: string; shortcode: string } {
  const match = instagramPath(value, /^\/(?:[a-zA-Z0-9._]+\/)?(p|reel|reels|tv)\/([a-zA-Z0-9_-]{5,30})\/?$/);
  return { url: `https://www.instagram.com/${match[1] === "reels" ? "reel" : match[1]}/${match[2]}/`, shortcode: match[2] };
}
