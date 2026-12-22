import { supabase } from "@/integrations/supabase/client";
import { readBlobBytes } from "@/features/x/read-blob";
import { validateMediaUrl } from "../../../supabase/functions/instagram-reel-import/download";
import { MAX_POST_ITEMS, MAX_REEL_BYTES, parsePostUrl, parseReelUrl } from "../../../supabase/functions/instagram-reel-import/url";

const messages: Record<string, string> = {
  unauthorized: "Entre novamente com uma conta aprovada para importar.",
  invalid_reel_url: "Cole um link de Reel no formato https://www.instagram.com/reel/…",
  reel_too_large: "Este Reel ultrapassa o limite de 100 MB.",
  reel_unavailable: "O Instagram não disponibilizou este Reel. Ele pode estar privado, bloqueado ou temporariamente indisponível. Tente mais tarde ou envie o arquivo.",
};
// As mesmas falhas, ditas sobre uma publicação qualquer.
const postMessages: Record<string, string> = {
  ...messages,
  invalid_reel_url: "Cole o link de uma publicação ou de um Reel do Instagram.",
  reel_too_large: "Um arquivo desta publicação ultrapassa o limite de 100 MB.",
  reel_unavailable: "O Instagram não disponibilizou esta publicação. Ela pode estar privada, bloqueada ou temporariamente indisponível. Tente mais tarde ou envie o arquivo.",
};
export { parseReelUrl };

async function ask(body: { url: string; as: "link" | "media" }, texts: Record<string, string>) {
  const { data, error } = await supabase.functions.invoke("instagram-reel-import", { body });
  if (error) {
    let code = "reel_unavailable";
    try { code = (await error.context?.json())?.error || code; } catch { /* network failure */ }
    throw new Error(texts[code] || texts.reel_unavailable);
  }
  return data;
}

/** Direto do servidor de arquivos do Instagram: pela resposta do nosso servidor só passam uns 4 MB. */
async function fetchFile(link: unknown, texts: Record<string, string>, signal?: AbortSignal): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(validateMediaUrl(link).href, { credentials: "omit", referrerPolicy: "no-referrer", signal });
  } catch { throw new Error(texts.reel_unavailable); }
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_REEL_BYTES) {
    await response.body?.cancel();
    throw new Error(response.ok ? texts.reel_too_large : texts.reel_unavailable);
  }
  return response.blob().catch(() => { throw new Error(texts.reel_unavailable); });
}

function checked(file: Blob, texts: Record<string, string>) {
  if (!file.size) throw new Error(texts.reel_unavailable);
  if (file.size > MAX_REEL_BYTES) throw new Error(texts.reel_too_large);
  return file;
}

export async function importReelFile(url: string): Promise<File> {
  const reel = parseReelUrl(url);
  const data = await ask({ url: reel.url, as: "link" }, messages);
  // Um servidor ainda não atualizado devolve o próprio vídeo.
  const video = checked(data instanceof Blob ? data : await fetchFile(data?.url, messages), messages);
  return new File([video], `reel-${reel.shortcode}.mp4`, { type: "video/mp4", lastModified: 0 });
}

/** JPEG e PNG são os formatos que a biblioteca aceita; o endereço não garante qual deles veio. */
async function imageType(file: Blob) {
  const [first, second] = await readBlobBytes(file.slice(0, 2));
  return first === 0xff && second === 0xd8 ? "image/jpeg" : first === 0x89 && second === 0x50 ? "image/png" : null;
}

/** Todas as fotos e vídeos de uma publicação pública, na ordem do carrossel. */
export async function importPostFiles(url: string, signal?: AbortSignal): Promise<File[]> {
  const post = parsePostUrl(url);
  const data = await ask({ url: post.url, as: "media" }, postMessages);
  const items: { type?: unknown; url?: unknown }[] = Array.isArray(data?.items) ? data.items : [];
  if (!items.length || items.length > MAX_POST_ITEMS) throw new Error(postMessages.reel_unavailable);
  return Promise.all(items.map(async (item, index) => {
    const content = checked(await fetchFile(item.url, postMessages, signal), postMessages);
    const type = item.type === "video" ? "video/mp4" : await imageType(content);
    if (!type) throw new Error("Esta foto veio num formato que a biblioteca não aceita.");
    const number = items.length > 1 ? `-${index + 1}` : "";
    const extension = type === "video/mp4" ? "mp4" : type === "image/png" ? "png" : "jpg";
    return new File([content], `instagram-${post.shortcode}${number}.${extension}`, { type, lastModified: 0 });
  }));
}
