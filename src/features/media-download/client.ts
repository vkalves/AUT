import { supabase } from "@/integrations/supabase/client";
import { BUSY_MESSAGE, HD_MESSAGE, MAX_VIDEO_BYTES, parseTikTokLink, PROVIDER_MESSAGE, VIDEO_ID } from "./tiktok";
import { readBlobBytes } from "@/features/x/read-blob";
import { providerURL, providerVideo } from "./tikwm";

const errors: Record<string, string> = {
  invalid_link: "Cole um link de vídeo do TikTok, incluindo https://.",
  unauthorized: "Entre novamente com uma conta aprovada na Avança.",
  auth_unavailable: "Não foi possível verificar seu acesso. Tente novamente.",
  busy: BUSY_MESSAGE,
  too_large: "O vídeo ultrapassa o limite de 100 MB.",
  timeout: "O download demorou demais. Confira a conexão e tente novamente.",
  provider_unavailable: PROVIDER_MESSAGE,
  hd_unavailable: HD_MESSAGE,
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

type Options = {
  /** Sem a HD nesta consulta, falha para quem chamou tentar de novo, em vez de aceitar a versão comum. */
  insist?: boolean;
  /** A pessoa aceitou a versão menor. */
  smaller?: boolean;
  /** O arquivo não é a HD e tem menos que 1080p: recebe o lado menor da imagem, como 576. */
  onSmaller?: (pixels: number) => void;
};
const HD_PIXELS = 1080;

/** Nunca troca a HD por uma versão menor sem avisar: se ela existe e não chega, a busca falha com HD_MESSAGE. */
export async function getTikTokVideo(
  input: string, userId: string, signal: AbortSignal, progress: (bytes: number, total: number) => void,
  { insist, smaller, onSmaller }: Options = {},
) {
  const checked = async (file: File, version: string | null) => {
    const pixels = version === "hd" ? 0 : await shortSide(file);
    if (pixels && pixels < HD_PIXELS) onSmaller?.(pixels);
    return file;
  };
  let link;
  try { link = parseTikTokLink(input); } catch { throw new Error(errors.invalid_link); }
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token || session.user.id !== userId) throw new Error(errors.unauthorized);
  // A public lookup from the browser keeps the media request on the same
  // network as the lookup. If CORS prevents it, the Worker can try instead.
  const options: RequestInit = { credentials:"omit", referrerPolicy:"no-referrer", redirect:"error", signal };
  try {
    const result = await fetch(providerURL(link), options);
    if (result.status === 429) throw new Error(errors.busy);
    if (!result.ok) throw new Error("provider_unavailable");
    const source = providerVideo(await result.json(), link);
    if (insist && source.version === "missing") throw new Error(errors.hd_unavailable);
    const useSmaller = smaller && source.version === "hd" && source.urls.length > 1;
    const media = await fetch(source.urls[useSmaller ? 1 : 0], options);
    if (media.status === 200) {
      const file = await receive(media, source.id, Number(media.headers.get("content-length")), progress);
      const common = !useSmaller && await needsSlowConversion(file) ? await commonVersion(source, options, progress) : null;
      return await checked(common ?? file, common || useSmaller ? "smaller" : source.version);
    }
    await media.body?.cancel();
    if (media.status === 429) throw new Error(errors.busy);
  } catch (error) {
    // Limite do TikWM: repetir a consulta agora, pelo Worker, só o pioraria.
    if (error instanceof Error && error.message === "busy") throw new Error(errors.busy);
    if (signal.aborted || (error instanceof Error && [errors.too_large, errors.busy, errors.hd_unavailable].includes(error.message))) throw error;
  }
  const response = await fetch("/api/download-tiktok" + (smaller ? "" : "?hd=1"), {
    method: "POST", body: link.url, signal, redirect: "error", credentials: "omit",
    headers: { Authorization: "Bearer " + session.access_token, "Content-Type": "text/plain" },
  });
  if (!response.ok) {
    const result = await response.json().catch(() => null);
    throw new Error(errors[result?.error] ?? errors.provider_unavailable);
  }
  const id = response.headers.get("x-video-id") ?? "";
  const total = Number(response.headers.get("x-video-bytes"));
  if (!VIDEO_ID.test(id) || (link.id && id !== link.id)) {
    await response.body?.cancel();
    throw new Error(errors.provider_unavailable);
  }
  const version = response.headers.get("x-video-version");
  if (insist && version === "missing") {
    await response.body?.cancel();
    throw new Error(errors.hd_unavailable);
  }
  return checked(await receive(response,id,total,progress), version);
}

async function shortSide(file: File) {
  const { readVideoSize } = await import("@/features/x/video-command");
  const { width, height } = readVideoSize(await readBlobBytes(file));
  return Math.min(width, height);
}

/** Um vídeo longo que a limpeza não consegue copiar pode passar do tempo limite na conversão. */
const MAX_CONVERTED_SECONDS = 45;
async function needsSlowConversion(file: File) {
  const { inspectFastRemuxMp4 } = await import("@/features/x/video-command");
  const { canRemuxVideo, duration } = inspectFastRemuxMp4(await readBlobBytes(file));
  return !canRemuxVideo && duration > MAX_CONVERTED_SECONDS;
}

/** A versão comum, em H.264, é copiada sem conversão. Se ela falhar, fica a HD já baixada. */
async function commonVersion(source: { id: string; urls: string[] }, options: RequestInit, progress: (bytes: number, total: number) => void) {
  if (!source.urls[1]) return null;
  try {
    const media = await fetch(source.urls[1], options);
    if (media.status === 200) return await receive(media, source.id, Number(media.headers.get("content-length")), progress);
    await media.body?.cancel();
  } catch (error) {
    if (options.signal?.aborted) throw error;
  }
  return null;
}

async function receive(response: Response, id: string, total: number, progress: (bytes: number, total: number) => void) {
  if (!response.body || !["video/mp4","application/octet-stream"].includes(response.headers.get("content-type")?.split(";")[0] ?? "")) {
    await response.body?.cancel();
    throw new Error(errors.provider_unavailable);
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
