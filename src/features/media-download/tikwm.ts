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
 * O que é o primeiro endereço: "hd", a versão HD, maior que a comum; "only", a maior que dá para usar;
 * "missing", a comum, porque o TikWM não trouxe a HD nesta consulta.
 */
export type Version = "hd" | "only" | "missing";

function address(raw: unknown) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try { return providerMediaURL(raw); } catch { return undefined; } // Skip other hosts.
}

export function providerVideo(payload: unknown, link: Link) {
  const response = payload as {code?:number; msg?:unknown; data?:{
    id?:string; play?:string; hdplay?:string; wmplay?:string; images?:unknown[]; size?:number; hd_size?:number;
  }};
  // Acima do limite gratuito, o TikWM responde 200 com um aviso em vez do vídeo.
  if (response?.code !== 0 && /limit/i.test(String(response?.msg ?? ""))) throw new Error("busy");
  const data = response?.data;
  if (response?.code !== 0 || !data || typeof data.id !== "string" ||
      !VIDEO_ID.test(data.id) || (link.id && data.id !== link.id) || data.images?.length) {
    throw new Error("provider_unavailable");
  }
  const hd = address(data.hdplay), common = address(data.play);
  const size = Number(data.hd_size);
  // Quando o vídeo só existe na versão comum, o TikWM repete a mesma nos dois campos.
  const same = !!hd && !!common && (hd === common || (size > 0 && size === Number(data.size)));
  const version: Version = !hd ? "missing" : common && (same || size > MAX_VIDEO_BYTES) ? "only" : "hd";
  // A HD (1080p) vem primeiro; a limpeza copia a imagem sem recomprimir.
  const urls = new Set((version === "hd" ? [hd, common] : [common, hd]).filter((url): url is string => !!url));
  // A versão com a marca d'água do TikTok só serve se não houver outra.
  const marked = address(data.wmplay);
  if (!urls.size && marked) urls.add(marked);
  if (!urls.size) throw new Error("provider_unavailable");
  return {id:data.id, urls:[...urls], version, referer:"https://www.tikwm.com/"};
}
