import { supabase } from "@/integrations/supabase/client";
import { validateMediaUrl } from "../../../supabase/functions/instagram-reel-import/download";
import { MAX_REEL_BYTES, parseReelUrl } from "../../../supabase/functions/instagram-reel-import/url";

const messages: Record<string, string> = {
  unauthorized: "Entre novamente com uma conta aprovada para importar.",
  invalid_reel_url: "Cole um link de Reel no formato https://www.instagram.com/reel/…",
  reel_too_large: "Este Reel ultrapassa o limite de 100 MB.",
  reel_unavailable: "O Instagram não disponibilizou este Reel. Ele pode estar privado, bloqueado ou temporariamente indisponível. Tente mais tarde ou envie o arquivo.",
};
export { parseReelUrl };

/** Direto do servidor de arquivos do Instagram: pela resposta do nosso servidor só passam uns 4 MB. */
async function fetchVideo(link: unknown): Promise<Blob> {
  let response: Response;
  try {
    response = await fetch(validateMediaUrl(link).href, { credentials: "omit", referrerPolicy: "no-referrer" });
  } catch { throw new Error(messages.reel_unavailable); }
  if (!response.ok || Number(response.headers.get("content-length")) > MAX_REEL_BYTES) {
    await response.body?.cancel();
    throw new Error(response.ok ? messages.reel_too_large : messages.reel_unavailable);
  }
  return response.blob().catch(() => { throw new Error(messages.reel_unavailable); });
}

export async function importReelFile(url: string): Promise<File> {
  const reel = parseReelUrl(url);
  const { data, error } = await supabase.functions.invoke("instagram-reel-import", { body: { url: reel.url, as: "link" } });
  if (error) {
    let code = "reel_unavailable";
    try { code = (await error.context?.json())?.error || code; } catch { /* network failure */ }
    throw new Error(messages[code] || messages.reel_unavailable);
  }
  // Um servidor ainda não atualizado devolve o próprio vídeo.
  const video = data instanceof Blob ? data : await fetchVideo(data?.url);
  if (!video.size) throw new Error(messages.reel_unavailable);
  if (video.size > MAX_REEL_BYTES) throw new Error(messages.reel_too_large);
  return new File([video], `reel-${reel.shortcode}.mp4`, { type: "video/mp4", lastModified: 0 });
}
