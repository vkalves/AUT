import { supabase } from "@/integrations/supabase/client";
import { MAX_VIDEO_BYTES, parseTikTokLink, VIDEO_ID } from "./tiktok";

import { providerURL, providerVideo } from "./tikwm";

const errors: Record<string, string> = {
  invalid_link: "Cole um link de vídeo do TikTok, incluindo https://.",
  unauthorized: "Entre novamente com uma conta aprovada na Avança.",
  auth_unavailable: "Não foi possível verificar seu acesso. Tente novamente.",
  disabled: "O TikTok informa que o download deste vídeo está desativado.",
  media_unavailable: "O TikTok forneceu o link, mas não entregou o arquivo. Busque o vídeo novamente em alguns minutos.",
  busy: "O TikTok limitou as consultas. Aguarde alguns minutos e tente novamente.",
  too_large: "O vídeo ultrapassa o limite de 100 MB.",
  timeout: "O download demorou demais. Confira a conexão e tente novamente.",
  unavailable: "A Avança não conseguiu localizar o vídeo pelo link informado.",
  page_format: "A página recebida do TikTok veio sem os dados do vídeo.",
  page_denied: "O TikTok recusou a consulta do servidor da Avança.",
  provider_unavailable: "O TikWM também não conseguiu entregar este vídeo. Você pode abrir um MP4 do seu dispositivo.",
  incomplete: "O vídeo chegou incompleto ou em formato incompatível. Tente baixar novamente.",
};

// Check complete top-level MP4 boxes before offering either destination.
// Read only box headers, even when the file is close to the 100 MB limit.
export async function validateMP4(file: Blob) {
  let offset = 0, moov = false, mdat = false;
  for (let count = 0; offset < file.size && count < 2048; count++) {
    const header = new DataView(await file.slice(offset, offset + 16).arrayBuffer());
    if (header.byteLength < 8) break;
    const type = header.getUint32(4);
    if (!offset && type !== 0x66747970) break; // ftyp
    let size = header.getUint32(0);
    const extended = size === 1;
    if (extended) {
      if (header.byteLength < 16) break;
      size = Number(header.getBigUint64(8));
    } else if (size === 0) size = file.size - offset;
    const minimum = extended ? 16 : 8;
    if (size < minimum || size > file.size - offset) break;
    if (type === 0x6d6f6f76 && size > minimum) moov = true;
    if (type === 0x6d646174 && size > minimum) mdat = true;
    offset += size;
  }
  if (!moov || !mdat || offset !== file.size) throw new Error(errors.incomplete);
}

export async function getTikTokVideo(
  input: string, userId: string, signal: AbortSignal, progress: (bytes: number, total: number) => void,
  provider = false,
) {
  let link;
  try { link = parseTikTokLink(input); } catch { throw new Error(errors.invalid_link); }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token || session.user.id !== userId) throw new Error(errors.unauthorized);
  if (provider) {
    // A public lookup from the browser keeps the media request on the same
    // network as the lookup. If CORS prevents it, the Worker can try instead.
    const options: RequestInit = { credentials:"omit", referrerPolicy:"no-referrer", redirect:"error", signal };
    try {
      const result = await fetch(providerURL(link), options);
      if (!result.ok) throw new Error("provider_unavailable");
      const source = providerVideo(await result.json(), link);
      const media = await fetch(source.urls[0], options);
      if (media.status === 200) return await receive(media, source.id, Number(media.headers.get("content-length")), progress);
      await media.body?.cancel();
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.message === errors.too_large)) throw error;
    }
  }
  const response = await fetch("/api/download-tiktok", {
    method: "POST", body: link.url, signal, redirect: "error", credentials: "omit",
    headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "text/plain", ...(provider ? {"X-Video-Source":"tikwm"} : {}) },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    const code = result?.error;
    throw Object.assign(new Error(errors[code] ?? errors.unavailable), {
      retryProvider: !provider && ["page_format","page_denied","unavailable","media_unavailable","timeout"].includes(code),
    });
  }
  const id = response.headers.get("x-video-id") ?? "";
  const total = Number(response.headers.get("x-video-bytes"));
  if (!VIDEO_ID.test(id) || (link.id && id !== link.id)) {
    await response.body?.cancel();
    throw new Error(errors.unavailable);
  }
  return receive(response,id,total,progress);
}

async function receive(response: Response, id: string, total: number, progress: (bytes: number, total: number) => void) {
  if (!response.body || !["video/mp4","application/octet-stream"].includes(response.headers.get("content-type")?.split(";")[0] ?? "")) {
    await response.body?.cancel();
    throw new Error(errors.unavailable);
  }
  const chunks: BlobPart[] = [];
  let size = 0, reported = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_VIDEO_BYTES) throw new Error(errors.too_large);
      chunks.push(value as BlobPart);
      if (!reported || size - reported > 256 * 1024) {
        progress(size, total);
        reported = size;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  if (total && total !== size) throw new Error(errors.incomplete);
  const file = new File(chunks, `tiktok-${id}.mp4`, { type: "video/mp4" });
  await validateMP4(file);
  return file;
}
