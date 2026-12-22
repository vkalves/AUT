/** Links do Instagram. Do Instagram só se baixam vídeos (Reels), pela importação que o Modo Fluxo já tinha. */
export const INSTAGRAM_LINK = /https:\/\/(?:www\.|m\.)?instagram\.com\//i;

export const instagramLinkErrors: Record<string, string> = {
  invalid_link: "Cole o link de um Reel do Instagram.",
  share_link: "Este é um link de compartilhamento. Abra-o no navegador e copie o endereço que aparecer.",
  stories: "Stories só aparecem com login e não são baixados.",
};

/** Aceita /reel/, /reels/, /p/ e /tv/: um vídeo pode vir em qualquer um deles. */
export function parseInstagramLink(input: string): { url: string; code: string } {
  const links = input.match(/https:\/\/[^\s<>"']+/gi);
  if (links?.length !== 1 || input.length > 4096) throw new Error("invalid_link");
  const url = new URL(links[0].replace(/[.,!;)\]]+$/, ""));
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !["instagram.com", "www.instagram.com", "m.instagram.com"].includes(url.hostname)) {
    throw new Error("invalid_link");
  }
  if (url.pathname.startsWith("/share/")) throw new Error("share_link");
  if (url.pathname.startsWith("/stories/")) throw new Error("stories");
  const match = url.pathname.match(/^\/(?:[\w.]{1,30}\/)?(p|reel|reels|tv)\/([\w-]{5,30})\/?$/);
  if (!match) throw new Error("invalid_link");
  const kind = match[1] === "reels" ? "reel" : match[1];
  return { url: `https://www.instagram.com/${kind}/${match[2]}/`, code: match[2] };
}
