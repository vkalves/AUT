import { previewPlan, type PreviewPart } from "./preview-plan";
import type { PreviewReply, PreviewRequest } from "./preview.worker";

/** Quanto converter além do ponto em que a pessoa está, para não gastar o computador à toa. */
const AHEAD_SECONDS = 45;
/** Quantas vezes mais rápido que o vídeo a conversão leve precisa ser para sobrar folga para a fluida. */
const SMOOTH_SPEED = 2.5;
const fragments = ["-f", "mp4", "-flush_packets", "1", "-y", "/saida"];

/** Cópia leve em H.264. Cada segundo começa num quadro-chave, então os pedaços tocam em qualquer ordem. */
export const videoPartCommand = ({ start, length }: PreviewPart, smooth: boolean) => [
  "-loglevel", "error", ...(smooth ? [] : ["-skip_frame", "noref"]), "-skip_loop_filter", "all",
  "-ss", start.toFixed(6), "-t", length.toFixed(6), "-i", "entrada.mp4", "-map", "0:v:0", "-an",
  "-vf", `fps=${smooth ? 30 : 15},scale=if(gt(iw\\,ih)\\,-2\\,360):if(gt(iw\\,ih)\\,360\\,-2):flags=fast_bilinear`,
  "-c:v", "libx264", "-preset", "ultrafast", "-tune", "zerolatency", "-profile:v", "baseline", "-crf", "26",
  "-pix_fmt", "yuv420p", "-g", smooth ? "30" : "15", "-sc_threshold", "0",
  "-movflags", "frag_keyframe+empty_moov+default_base_moof", ...fragments,
];
export const soundCommand = (codec: string) => [
  "-loglevel", "error", "-i", "entrada.mp4", "-map", "0:a:0", "-vn",
  ...(codec === "convert" ? ["-c:a", "aac", "-ac", "2", "-b:a", "96k"] : ["-c:a", "copy"]),
  "-movflags", "empty_moov+default_base_moof", "-frag_duration", "2000000", ...fragments,
];

/** O próximo trecho a converter: o do ponto atual, depois os seguintes, até o limite, e por fim o que foi pulado. */
export function nextPart(parts: PreviewPart[], taken: ReadonlySet<number>, time: number) {
  const ahead = parts.findIndex((part, i) => !taken.has(i) && part.start + part.length > time);
  if (ahead < 0) return parts.findIndex((_, i) => !taken.has(i));
  return parts[ahead].start < time + AHEAD_SECONDS ? ahead : -1;
}

function appender(buffer: SourceBuffer) {
  let queue = Promise.resolve();
  let current: Uint8Array | undefined;
  const append = (piece: Uint8Array) => new Promise<void>((resolve, reject) => {
    buffer.addEventListener("updateend", () => resolve(), { once: true });
    buffer.addEventListener("error", () => reject(new Error("Prévia indisponível")), { once: true });
    buffer.appendBuffer(piece as BufferSource);
  });
  return (head: Uint8Array, piece: Uint8Array, offset: number) => queue = queue.then(async () => {
    // Os trechos chegam misturados: cada pedaço é lido com o cabeçalho do próprio trecho.
    if (current !== head) await append(current = head);
    if (buffer.timestampOffset !== offset) buffer.timestampOffset = offset;
    await append(piece);
  });
}

/**
 * Toca, em `video`, um arquivo que o navegador não decodifica (HEVC), convertendo aos poucos enquanto
 * ele já toca. Nada é salvo nem enviado. Rejeita se não for possível; termina com o `signal`.
 */
export async function streamPreview(video: HTMLVideoElement, src: string, signal: AbortSignal): Promise<void> {
  const source = new MediaSource();
  const address = URL.createObjectURL(source);
  const workers: Worker[] = [];
  let waiting: (() => void)[] = [];
  const moved = () => { const ready = waiting; waiting = []; ready.forEach((go) => go()); };
  const stop = () => {
    workers.forEach((worker) => worker.terminate());
    video.removeEventListener("timeupdate", moved);
    video.removeEventListener("seeking", moved);
    URL.revokeObjectURL(address);
    moved();
  };
  signal.addEventListener("abort", stop, { once: true });
  video.addEventListener("timeupdate", moved);
  video.addEventListener("seeking", moved);

  try {
    const opened = new Promise<void>((resolve) => source.addEventListener("sourceopen", () => resolve(), { once: true }));
    video.src = address;
    const engine = import("./clean-video").then(({ getRuntimeUrls }) => getRuntimeUrls());
    const response = await fetch(src, { credentials: "omit", signal });
    if (!response.ok) throw new Error("Prévia indisponível");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const { duration, parts, audio } = previewPlan(bytes);
    const urls = await engine;
    await opened;
    if (signal.aborted) return;
    source.duration = duration;
    const addVideo = appender(source.addSourceBuffer('video/mp4; codecs="avc1.42E01F"'));
    const addSound = audio && appender(source.addSourceBuffer(`audio/mp4; codecs="${audio === "convert" ? "mp4a.40.2" : audio}"`));

    // Um segundo motor adianta o trecho seguinte, para computadores mais lentos não pararem no meio.
    const engines = parts.length > 1 && navigator.hardwareConcurrency > 2 ? 2 : 1;
    const taken = new Set<number>();
    let smooth = false;
    const run = (worker: Worker, args: string[], add: ReturnType<typeof appender>, offset: number) =>
      new Promise<void>((resolve, reject) => {
        let added: Promise<void> = Promise.resolve();
        let head: Uint8Array;
        worker.onmessage = ({ data }: MessageEvent<PreviewReply>) => {
          if (data.type === "head") head = data.piece;
          else if (data.type === "piece") (added = add(head, data.piece, offset)).catch(reject);
          else if (data.type === "done") added.then(resolve, reject);
          else reject(new Error("Prévia indisponível"));
        };
        worker.onerror = () => reject(new Error("Prévia indisponível"));
        worker.postMessage({ type: "run", args } satisfies PreviewRequest);
      });
    const work = async (first: boolean) => {
      const worker = new Worker(new URL("./preview.worker.ts", import.meta.url), { type: "module" });
      workers.push(worker);
      worker.postMessage({ type: "load", ...urls, bytes } satisfies PreviewRequest);
      if (first && addSound) await run(worker, soundCommand(audio), addSound, 0);
      while (!signal.aborted && taken.size < parts.length) {
        const index = nextPart(parts, taken, video.currentTime);
        if (index < 0) {
          // Já há bastante pronto: espera a pessoa avançar.
          await new Promise<void>((resolve) => { waiting.push(resolve); });
          continue;
        }
        taken.add(index);
        const began = performance.now(), light = !smooth;
        await run(worker, videoPartCommand(parts[index], smooth), addVideo, parts[index].start);
        if (light) smooth = engines * parts[index].length * 1000 / (performance.now() - began) >= SMOOTH_SPEED;
      }
      worker.terminate();
    };
    await Promise.race([
      Promise.all(Array.from({ length: engines }, (_, i) => work(i === 0))),
      new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true })),
    ]);
    if (!signal.aborted && source.readyState === "open") source.endOfStream();
  } catch (error) {
    if (signal.aborted) return;
    stop();
    throw error;
  }
}
