import { MAX_VIDEO_BYTES, mediaURL, parseTikTokLink, VIDEO_ID } from "./tiktok";

type Link = ReturnType<typeof parseTikTokLink>;
export const providerURL = (link: Link) =>
  "https://www.tikwm.com/api/?url=" + encodeURIComponent(link.url) + "&hd=1";

export function providerMediaURL(raw: string) {
  const url = new URL(raw, "https://www.tikwm.com/");
  if (url.protocol !== "https:" || url.port || url.username || url.password ||
      !(url.hostname === "tikwm.com" || url.hostname.endsWith(".tikwm.com"))) {
    return mediaURL(url.href).href;
  }
  return url.href;
}

/**
 * A HD (1080p) costuma vir em HEVC, que a limpeza precisa recodificar: cerca de 3 s por segundo de vídeo.
 * Acima disto ela arriscaria passar do tempo limite, e a versão comum é copiada sem recodificar.
 */
const MAX_HD_SECONDS = 45;

export function providerVideo(payload: unknown, link: Link) {
  const response = payload as {code?:number; msg?:unknown; data?:{
    id?:string; play?:string; hdplay?:string; wmplay?:string; images?:unknown[]; duration?:number; hd_size?:number;
  }};
  // Acima do limite gratuito, o TikWM responde 200 com um aviso em vez do vídeo.
  if (response?.code !== 0 && /limit/i.test(String(response?.msg ?? ""))) throw new Error("busy");
  const data = response?.data;
  if (response?.code !== 0 || !data || typeof data.id !== "string" ||
      !VIDEO_ID.test(data.id) || (link.id && data.id !== link.id) || data.images?.length) {
    throw new Error("provider_unavailable");
  }
  const urls = new Set<string>();
  const hdFirst = Number(data.duration) > 0 && Number(data.duration) <= MAX_HD_SECONDS &&
    !(Number(data.hd_size) > MAX_VIDEO_BYTES);
  for (const raw of hdFirst ? [data.hdplay, data.play, data.wmplay] : [data.play, data.hdplay, data.wmplay]) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    try { urls.add(providerMediaURL(raw)); } catch { /* Skip other hosts. */ }
  }
  if (!urls.size) throw new Error("provider_unavailable");
  return {id:data.id, urls:[...urls], referer:"https://www.tikwm.com/"};
}
