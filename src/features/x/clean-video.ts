import { FFmpeg } from "@ffmpeg/ffmpeg";
import coreURL from "@ffmpeg/core?url";
import {
  dropHevcHeaderSei,
  inspectFastRemuxMp4,
  videoCleanCommand,
  videoQuality,
  videoRemuxCommand,
} from "./video-command";
import { readBlobBytes } from "./read-blob";

// A Cloudflare limita arquivos estáticos a 25 MiB. O WASM do FFmpeg tem 32 MB,
// então é carregado do CDN com fallback e persistido no Cache API do navegador.
const FFMPEG_CORE_VERSION = "0.12.10";
const FFMPEG_CACHE_NAME = `avanca-ffmpeg-core-${FFMPEG_CORE_VERSION}`;
const wasmURLs = [
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm/ffmpeg-core.wasm`,
  `https://unpkg.com/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm/ffmpeg-core.wasm`,
];
const wasmURL = wasmURLs[0];

export type CleaningProgress = (
  stage: "loading" | "encoding" | "verifying",
  percent?: number,
) => void;

export const VIDEO_CLEAN_CONCURRENCY = 3;
const MAX_ENGINE_REUSES = 8;

const idleEngines: FFmpeg[] = [];
const engineUses = new WeakMap<FFmpeg, number>();
let activeCount = 0;
let nextRunId = 0;
const waiters: Array<(reused: FFmpeg | undefined) => void> = [];
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let cachedRuntimeUrls: Promise<{ coreURL: string; wasmURL: string }> | null = null;

function effectiveConcurrency(): number {
  if (
    typeof navigator === "undefined" ||
    (typeof import.meta !== "undefined" &&
      (import.meta as { env?: { MODE?: string } }).env?.MODE === "test")
  ) {
    return VIDEO_CLEAN_CONCURRENCY;
  }
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency;
  if ((typeof memory === "number" && memory <= 4) || (typeof cores === "number" && cores <= 4)) {
    return 2;
  }
  return VIDEO_CLEAN_CONCURRENCY;
}

async function fetchCachedBytes(urls: string[]): Promise<ArrayBuffer> {
  const cacheKey = urls[0];
  let cache: Cache | null = null;
  if (typeof caches !== "undefined") {
    try {
      cache = await caches.open(FFMPEG_CACHE_NAME);
      const hit = await cache.match(cacheKey);
      if (hit && hit.ok) {
        return await hit.arrayBuffer();
      }
    } catch {
      cache = null;
    }
  }
  let lastError: unknown;
  for (const url of urls) {
    try {
      const response = await fetch(url, { cache: "force-cache" });
      if (!response.ok) throw new Error(`wasm_fetch_failed_${response.status}`);
      if (cache) {
        void cache.put(cacheKey, response.clone()).catch(() => {});
      }
      return await response.arrayBuffer();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError ?? new Error("wasm_fetch_failed");
}

async function fetchBlobUrl(urls: string[], mime: string): Promise<string> {
  const buffer = await fetchCachedBytes(urls);
  return URL.createObjectURL(new Blob([buffer], { type: mime }));
}

// Fetch the 32 MB FFmpeg WASM core once into persistent Cache API + RAM blob: URLs
// so all concurrent workers instantiate from memory and reloads stay instant.
function getRuntimeUrls(): Promise<{ coreURL: string; wasmURL: string }> {
  if (
    typeof window === "undefined" ||
    typeof URL.createObjectURL !== "function" ||
    !/^https?:|^\//i.test(wasmURL) ||
    (typeof import.meta !== "undefined" && (import.meta as { env?: { MODE?: string } }).env?.MODE === "test")
  ) {
    return Promise.resolve({ coreURL, wasmURL });
  }
  if (!cachedRuntimeUrls) {
    cachedRuntimeUrls = Promise.all([
      fetchBlobUrl([coreURL], "text/javascript"),
      fetchBlobUrl(wasmURLs, "application/wasm"),
    ])
      .then(([core, wasm]) => ({ coreURL: core, wasmURL: wasm }))
      .catch(() => {
        cachedRuntimeUrls = null;
        return { coreURL, wasmURL };
      });
  }
  return cachedRuntimeUrls;
}

const loading = new WeakMap<FFmpeg, Promise<unknown>>();

/** Um só carregamento por motor, mesmo que o vídeo chegue enquanto ele ainda carrega. */
function loadEngine(ffmpeg: FFmpeg) {
  let load = loading.get(ffmpeg);
  if (!load) {
    load = getRuntimeUrls().then((urls) => ffmpeg.load(urls));
    loading.set(ffmpeg, load);
  }
  return load;
}

/** Começa a carregar um motor antes de o primeiro vídeo chegar, para a limpeza começar na hora. */
export async function prepareVideoEngine(): Promise<void> {
  if (idleEngines.length || activeCount) return;
  const ffmpeg = new FFmpeg();
  idleEngines.push(ffmpeg);
  try {
    await loadEngine(ffmpeg);
  } catch {
    const index = idleEngines.indexOf(ffmpeg);
    if (index < 0) return; // já está com um vídeo, que trata o erro
    idleEngines.splice(index, 1);
    ffmpeg.terminate();
  }
}

/** Pre-fetches the FFmpeg WASM binary in the background before the user drops files. */
export function warmVideoCleaner(): void {
  void getRuntimeUrls();
}

function acquireEngine(): Promise<FFmpeg> {
  clearTimeout(idleTimer);
  if (activeCount < effectiveConcurrency()) {
    activeCount += 1;
    return Promise.resolve(idleEngines.pop() ?? new FFmpeg());
  }
  return new Promise<FFmpeg>((resolve) => {
    waiters.push((reused) => {
      resolve(reused ?? new FFmpeg());
    });
  });
}

function releaseEngine(healthy?: FFmpeg) {
  const next = waiters.shift();
  if (next) {
    next(healthy);
    return;
  }
  if (healthy) {
    idleEngines.push(healthy);
  }
  activeCount = Math.max(0, activeCount - 1);
  if (activeCount === 0 && idleEngines.length > 0) {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if (activeCount === 0) {
        while (idleEngines.length > 0) {
          idleEngines.pop()?.terminate();
        }
      }
    }, 30_000);
  }
}

function bytesToDataUrl(bytes: Uint8Array, mime: string): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Runs one command on a borrowed engine. Takes ownership of `input`. */
async function runOnce(
  input: Uint8Array,
  args: (input: string, output: string) => string[],
  extension: string,
  timeout: number,
  onProgress?: (percent: number) => void,
): Promise<Uint8Array> {
  const ffmpeg = await acquireEngine();
  const runId = ++nextRunId;
  const inputPath = `in-${runId}.mp4`;
  const outputPath = `out-${runId}.${extension}`;
  const notify = ({ progress }: { progress: number }) =>
    onProgress?.(Math.max(0, Math.min(99, Math.floor(progress * 100))));
  let healthy = false;
  ffmpeg.on("progress", notify);
  try {
    if (!ffmpeg.loaded) await loadEngine(ffmpeg);
    await ffmpeg.writeFile(inputPath, input);
    const exit = await ffmpeg.exec(args(inputPath, outputPath), timeout);
    const bytes = exit === 0 ? await ffmpeg.readFile(outputPath) : "";
    if (typeof bytes === "string" || !bytes.byteLength) throw new Error("Prévia indisponível");
    healthy = true;
    return bytes;
  } finally {
    ffmpeg.off("progress", notify);
    if (healthy) await Promise.allSettled([ffmpeg.deleteFile(inputPath), ffmpeg.deleteFile(outputPath)]);
    else ffmpeg.terminate();
    releaseEngine(healthy ? ffmpeg : undefined);
  }
}

/** First frame as a small JPEG. The start of the file is enough when its index comes first. */
export async function extractPoster(head: Uint8Array): Promise<string> {
  const jpeg = await runOnce(head, (input, output) => [
    "-i", input, "-frames:v", "1", "-vf", "scale=320:-2:flags=fast_bilinear", "-q:v", "5", "-y", output,
  ], "jpg", 15_000);
  return bytesToDataUrl(jpeg, "image/jpeg");
}

/** Small H.264 copy, only to watch where the browser cannot decode the original. */
export function previewCopy(bytes: Uint8Array, onProgress?: (percent: number) => void) {
  return runOnce(bytes, (input, output) => [
    "-skip_frame", "noref", "-skip_loop_filter", "all", "-i", input, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", "fps=15,scale=360:-2:flags=fast_bilinear", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-movflags", "+faststart", "-y", output,
  ], "mp4", 360_000, onProgress);
}

export async function cleanVideoBytes(
  file: File,
  progress?: CleaningProgress,
  maxOutputBytes = Infinity,
  onPoster?: (dataUrl: string) => void,
  /** Instagram accepts HEVC, so it is copied without losing quality. */
  copyHevc = false,
): Promise<Uint8Array> {
  const ffmpeg = await acquireEngine();
  const runId = ++nextRunId;
  const inputPath = `in-${runId}.mp4`;
  const outputPath = `out-${runId}.mp4`;
  const thumbPath = `thumb-${runId}.jpg`;
  let healthy = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastProgress = 0;
  const notify = ({ progress: value }: { progress: number }) => {
    if (Date.now() - lastProgress < 250) return;
    lastProgress = Date.now();
    progress?.("encoding", Math.max(0, Math.min(99, Math.floor(value * 100))));
  };
  ffmpeg.on("progress", notify);
  try {
    const work = async (): Promise<Uint8Array> => {
      if (!ffmpeg.loaded) {
        progress?.("loading");
        await loadEngine(ffmpeg);
      }
      progress?.("encoding", 0);
      const input = await readBlobBytes(file);
      // IMPORTANT: Inspect MP4 headers BEFORE writeFile(), because @ffmpeg/ffmpeg
      // transfers and detaches input.buffer when posting it to the Web Worker.
      const remuxInfo = inspectFastRemuxMp4(input);
      await ffmpeg.writeFile(inputPath, input);

      // Extract a lightweight 1-frame JPEG thumbnail (~9 KB in ~150ms) so even
      // iPhone HEVC/H.265 videos on Windows Chrome display an instant preview!
      // H.264 8-bit 4:2:0 is decoded by the browser preview, so asking FFmpeg
      // for a redundant poster would only delay the upload.
      if (onPoster && !remuxInfo.browserPlayable) {
        try {
          let thumbExit = await ffmpeg.exec(
            [
              "-ss",
              "0.1",
              "-i",
              inputPath,
              "-frames:v",
              "1",
              "-vf",
              "scale=320:-2:flags=fast_bilinear",
              "-q:v",
              "5",
              "-y",
              thumbPath,
            ],
            15_000,
          );
          let thumbBytes =
            thumbExit === 0 ? await ffmpeg.readFile(thumbPath).catch(() => null) : null;
          if (!thumbBytes || typeof thumbBytes === "string" || thumbBytes.byteLength < 64) {
            thumbExit = await ffmpeg.exec(
              [
                "-i",
                inputPath,
                "-frames:v",
                "1",
                "-vf",
                "scale=320:-2:flags=fast_bilinear",
                "-q:v",
                "5",
                "-y",
                thumbPath,
              ],
              15_000,
            );
            thumbBytes =
              thumbExit === 0 ? await ffmpeg.readFile(thumbPath).catch(() => null) : null;
          }
          if (thumbBytes && typeof thumbBytes !== "string" && thumbBytes.byteLength >= 64) {
            onPoster(bytesToDataUrl(thumbBytes, "image/jpeg"));
          }
        } catch {
          // Thumbnail extraction is best-effort and never blocks cleaning.
        } finally {
          await Promise.allSettled([ffmpeg.deleteFile(thumbPath)]);
        }
      }

      // Fast path: stream-copy the video (+ AAC audio when already mp4a) while
      // removing SEI NAL units and all MP4 container/track metadata.
      if (remuxInfo.canRemuxVideo && (remuxInfo.codec === "h264" || copyHevc)) {
        const modes = remuxInfo.canCopyAudio ? [true, false] : [false];
        for (const copyAudio of modes) {
          let remuxed: Uint8Array | undefined;
          try {
            const exit = await ffmpeg.exec(
              videoRemuxCommand(inputPath, outputPath, copyAudio, remuxInfo.codec),
              180_000,
            );
            if (exit === 0) {
              const bytes = await ffmpeg.readFile(outputPath);
              if (typeof bytes !== "string")
                remuxed = remuxInfo.codec === "hevc" ? dropHevcHeaderSei(bytes) : bytes;
            }
          } catch {
            // Fall through to next remux mode or compatibility transcode.
          }
          if (remuxed?.byteLength && remuxed.byteLength <= maxOutputBytes) {
            return remuxed;
          }
          await Promise.allSettled([ffmpeg.deleteFile(outputPath)]);
          if (remuxed?.byteLength && remuxed.byteLength > maxOutputBytes) {
            break;
          }
        }
        progress?.("encoding", 0);
      }

      // Compatibility transcode when stream-copy is unsafe (e.g. HEVC, rotation, odd size).
      const quality = videoQuality(remuxInfo.duration, maxOutputBytes);
      const compact = { ...quality, preset: "veryfast", crf: 23 };
      for (const attempt of [quality, compact]) {
        const command = videoCleanCommand(inputPath, outputPath, attempt);
        const exit = await ffmpeg.exec(command, 360_000);
        if (exit !== 0)
          throw new Error(
            "O vídeo não pôde ser decodificado ou excedeu o tempo de processamento. Confira se o MP4 está íntegro e tente um arquivo menor.",
          );
        const bytes = await ffmpeg.readFile(outputPath);
        if (typeof bytes === "string")
          throw new Error("Formato de vídeo inválido.");
        if (attempt === quality && bytes.byteLength > maxOutputBytes) {
          await ffmpeg.deleteFile(outputPath);
          progress?.("encoding", 0);
          continue;
        }
        return bytes;
      }
      throw new Error("Não foi possível preparar o vídeo.");
    };
    const result = await Promise.race([
      work(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                "A limpeza demorou demais. Tente um vídeo menor ou confira sua conexão.",
              ),
            ),
          420_000,
        );
      }),
    ]);
    const uses = (engineUses.get(ffmpeg) ?? 0) + 1;
    engineUses.set(ffmpeg, uses);
    if (uses >= MAX_ENGINE_REUSES) {
      // Recycle worker periodically on large queues so monotonic WASM linear memory is freed.
      await Promise.allSettled([
        ffmpeg.deleteFile(inputPath),
        ffmpeg.deleteFile(outputPath),
      ]);
      healthy = false;
      ffmpeg.terminate();
    }
    return result;
  } catch (error) {
    healthy = false;
    ffmpeg.terminate();
    throw error;
  } finally {
    clearTimeout(timer);
    ffmpeg.off("progress", notify);
    if (healthy) {
      await Promise.allSettled([
        ffmpeg.deleteFile(inputPath),
        ffmpeg.deleteFile(outputPath),
      ]);
    }
    releaseEngine(healthy ? ffmpeg : undefined);
  }
}

export async function cleanVideo(
  file: File,
  progress?: CleaningProgress,
  maxOutputBytes = Infinity,
): Promise<Blob> {
  const bytes = await cleanVideoBytes(file, progress, maxOutputBytes);
  return new Blob([bytes], { type: "video/mp4" });
}
