import { INSTAGRAM_LINK, parseInstagramLink } from "./instagram";
import { parseTikTokLink } from "./tiktok";

export const isInstagramLink = (link: string) => INSTAGRAM_LINK.test(link);

/** Todos os links de vídeo do TikTok e do Instagram num texto colado, sem repetições. */
export function extractMediaLinks(input: string) {
  const links = new Set<string>();
  for (const found of input.match(/https:\/\/[^\s<>"',]+/gi) ?? []) {
    try { links.add(isInstagramLink(found) ? parseInstagramLink(found).url : parseTikTokLink(found).url); }
    catch { /* não é uma publicação que dê para baixar */ }
  }
  return [...links];
}
