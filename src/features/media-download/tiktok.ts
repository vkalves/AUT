export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;
export const VIDEO_ID = /^\d{15,22}$/;
export const BUSY_MESSAGE = "O TikWM limitou as consultas. Aguarde alguns minutos e tente novamente.";

/** Todos os links de vídeo do TikTok num texto colado, sem repetições. */
export function extractTikTokLinks(input: string) {
  const links = new Set<string>();
  for (const found of input.match(/https:\/\/[^\s<>"',]+/gi) ?? []) {
    try { links.add(parseTikTokLink(found).url); } catch { /* não é um vídeo do TikTok */ }
  }
  return [...links];
}

export function parseTikTokLink(input: string) {
  // Mobile share sheets can put the URL inside a longer message.
  const links = input.match(/https:\/\/[^\s<>"']+/gi);
  if (links?.length !== 1 || input.length > 4096) throw new Error("invalid_link");
  const raw = links[0].replace(/[.,!;)\]]+$/, "");
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.username || url.password || url.port || raw.includes("\\")) {
    throw new Error("invalid_link");
  }
  const short = ["vm.tiktok.com", "vt.tiktok.com"].includes(url.hostname);
  const regular = ["www.tiktok.com", "m.tiktok.com", "tiktok.com"].includes(url.hostname);
  if (short && /^\/[a-zA-Z0-9_-]{4,64}\/?$/.test(url.pathname)
    || regular && /^\/t\/[a-zA-Z0-9_-]{4,64}\/?$/.test(url.pathname)) {
    return { url: url.origin + url.pathname, id: null };
  }
  const video = url.pathname.match(/^\/(?:@[\w.-]{1,64}|share)\/video\/(\d{15,22})\/?$/);
  if (!regular || !video) throw new Error("invalid_link");
  return { url: "https://www.tiktok.com" + url.pathname, id: video[1] };
}

const cdns = ["tiktokcdn.com", "tiktokcdn-us.com", "tiktokcdn-eu.com", "tiktokv.com", "tiktok.com", "muscdn.com"];
export function mediaURL(raw: string): URL {
  const url = new URL(raw.startsWith("//") ? "https:" + raw : raw);
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !cdns.some(host => url.hostname === host || url.hostname.endsWith("." + host))) {
    throw new Error("unavailable");
  }
  return url;
}
