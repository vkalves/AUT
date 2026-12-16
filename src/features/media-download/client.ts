import { supabase } from "@/integrations/supabase/client";
import { MAX_VIDEO_BYTES, parseTikTokLink, VIDEO_ID } from "./tiktok";

const errors: Record<string, string> = {
  invalid_link: "Cole um link de vídeo do TikTok, incluindo https://.",
  unauthorized: "Entre novamente com uma conta aprovada na Avança.",
  auth_unavailable: "Não foi possível verificar seu acesso. Tente novamente.",
  disabled: "O TikTok informa que o download deste vídeo está desativado.",
  no_download: "O TikTok liberou apenas a reprodução deste vídeo. Se você tiver o MP4 original, envie-o pela biblioteca do Modo Fluxo.",
  media_unavailable: "O TikTok forneceu o link, mas não entregou o arquivo. Busque o vídeo novamente em alguns minutos.",
  busy: "O TikTok limitou as consultas. Aguarde alguns minutos e tente novamente.",
  too_large: "O vídeo ultrapassa o limite de 100 MB.",
  timeout: "O download demorou demais. Confira a conexão e tente novamente.",
  unavailable: "O TikTok não liberou um vídeo público para download. Confira o link e a permissão do criador.",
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
) {
  let link;
  try { link = parseTikTokLink(input); } catch { throw new Error(errors.invalid_link); }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token || session.user.id !== userId) throw new Error(errors.unauthorized);
  const response = await fetch("/api/download-tiktok", {
    method: "POST", body: link.url, signal, redirect: "error", credentials: "omit",
    headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "text/plain" },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(errors[result?.error] ?? errors.unavailable);
  }
  const id = response.headers.get("x-video-id") ?? "";
  const total = Number(response.headers.get("x-video-bytes"));
  if (!response.body || !VIDEO_ID.test(id) || (link.id && id !== link.id) ||
      response.headers.get("content-type")?.split(";")[0] !== "video/mp4") {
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
