/**
 * Perceptual image & video-frame hashing (64-bit dHash) in pure TypeScript.
 * Detects visually identical media even after re-encoding, resizing, or metadata stripping.
 * Matches lead to permanent deletion, so anything ambiguous counts as different.
 */

const DHASH_WIDTH = 9;
const DHASH_HEIGHT = 8;
export const DEFAULT_MAX_VISUAL_DISTANCE = 6;
/** Points of a video that are compared, as fractions of its duration. */
const VIDEO_SAMPLES = [0.1, 0.3, 0.5, 0.7, 0.9];
const MIN_LUMA_RANGE = 12;
const EVENT_TIMEOUT_MS = 5000;

export type VisualFingerprint = {
  /** One dHash per sampled frame; null marks a flat frame, which identifies nothing. */
  frames: (string | null)[];
  duration?: number;
  aspect?: number;
};

const POPCOUNT_NIBBLE = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Computes a 64-bit difference hash (16 hex chars) from an RGBA pixel buffer of size 9x8
 * (or any width >= 9, height >= 8 using nearest-neighbor sampling).
 */
export function computeDHashFromPixels(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
): string {
  if (width < 2 || height < 1 || rgba.length < width * height * 4) {
    throw new Error("Invalid pixel buffer for perceptual hash.");
  }

  const luma = new Float32Array(DHASH_WIDTH * DHASH_HEIGHT);
  for (let y = 0; y < DHASH_HEIGHT; y++) {
    const srcY = Math.min(height - 1, Math.floor(((y + 0.5) * height) / DHASH_HEIGHT));
    for (let x = 0; x < DHASH_WIDTH; x++) {
      const srcX = Math.min(width - 1, Math.floor(((x + 0.5) * width) / DHASH_WIDTH));
      const idx = (srcY * width + srcX) * 4;
      const r = rgba[idx];
      const g = rgba[idx + 1];
      const b = rgba[idx + 2];
      luma[y * DHASH_WIDTH + x] = 0.299 * r + 0.587 * g + 0.114 * b;
    }
  }

  let hex = "";
  let nibble = 0;
  let bitInNibble = 0;

  for (let y = 0; y < DHASH_HEIGHT; y++) {
    const rowOffset = y * DHASH_WIDTH;
    for (let x = 0; x < DHASH_WIDTH - 1; x++) {
      const bit = luma[rowOffset + x] > luma[rowOffset + x + 1] ? 1 : 0;
      nibble = (nibble << 1) | bit;
      bitInNibble += 1;
      if (bitInNibble === 4) {
        hex += nibble.toString(16);
        nibble = 0;
        bitInNibble = 0;
      }
    }
  }
  return hex;
}

/**
 * Computes the Hamming distance (number of differing bits, 0..64) between two 16-char hex dHashes.
 */
export function hammingDistance(hashA: string, hashB: string): number {
  if (
    hashA.length !== 16 ||
    hashB.length !== 16 ||
    !/^[0-9a-f]{16}$/i.test(hashA) ||
    !/^[0-9a-f]{16}$/i.test(hashB)
  ) {
    return 64;
  }
  let distance = 0;
  for (let i = 0; i < 16; i++) {
    const xor = parseInt(hashA[i], 16) ^ parseInt(hashB[i], 16);
    distance += POPCOUNT_NIBBLE[xor];
  }
  return distance;
}

/** False for black, white or otherwise flat frames, whose hashes collide with each other. */
export function hasVisualDetail(rgba: Uint8ClampedArray): boolean {
  let min = 255;
  let max = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const luma = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
    min = Math.min(min, luma);
    max = Math.max(max, luma);
  }
  return max - min >= MIN_LUMA_RANGE;
}

export function isSameVisual(
  a: string | VisualFingerprint,
  b: string | VisualFingerprint,
  maxDistance = DEFAULT_MAX_VISUAL_DISTANCE,
): boolean {
  const x: VisualFingerprint = typeof a === "string" ? { frames: [a] } : a;
  const y: VisualFingerprint = typeof b === "string" ? { frames: [b] } : b;
  if (x.frames.length !== y.frames.length) return false;
  if (x.duration !== undefined && y.duration !== undefined &&
      Math.abs(x.duration - y.duration) > Math.max(0.5, 0.01 * Math.max(x.duration, y.duration))) return false;
  if (x.aspect && y.aspect && Math.abs(x.aspect / y.aspect - 1) > 0.03) return false;
  let compared = 0;
  for (let i = 0; i < x.frames.length; i++) {
    const left = x.frames[i];
    const right = y.frames[i];
    if (!left && !right) continue;
    if (!left || !right || hammingDistance(left, right) > maxDistance) return false;
    compared += 1;
  }
  return compared >= Math.min(3, x.frames.length);
}

/**
 * Groups items that all match each other, returning only groups with 2 or more.
 * Requiring every pair to match keeps a chain of small differences from joining
 * two different files.
 */
export function groupByVisualSimilarity<T>(
  entries: ReadonlyArray<{ item: T; hash: string | VisualFingerprint }>,
  maxDistance = DEFAULT_MAX_VISUAL_DISTANCE,
): T[][] {
  const groups: (typeof entries[number])[][] = [];
  for (const entry of entries) {
    const group = groups.find((members) =>
      members.every((member) => isSameVisual(member.hash, entry.hash, maxDistance)));
    if (group) group.push(entry);
    else groups.push([entry]);
  }
  return groups.filter((group) => group.length >= 2).map((group) => group.map(({ item }) => item));
}

function drawToDHash(source: CanvasImageSource): string | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = DHASH_WIDTH;
  canvas.height = DHASH_HEIGHT;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, DHASH_WIDTH, DHASH_HEIGHT);
  const pixels = ctx.getImageData(0, 0, DHASH_WIDTH, DHASH_HEIGHT).data;
  if (!hasVisualDetail(pixels)) return null;
  return computeDHashFromPixels(pixels, DHASH_WIDTH, DHASH_HEIGHT);
}

function fingerprint(source: CanvasImageSource, width: number, height: number): VisualFingerprint | null {
  const hash = drawToDHash(source);
  return hash ? { frames: [hash], aspect: width && height ? width / height : undefined } : null;
}

async function hashImageBlob(blob: Blob): Promise<VisualFingerprint | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        return fingerprint(bitmap, bitmap.width, bitmap.height);
      } finally {
        bitmap.close?.();
      }
    } catch {
      /* fall through to HTMLImageElement */
    }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<VisualFingerprint | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(fingerprint(img, img.naturalWidth, img.naturalHeight));
      img.onerror = () => resolve(null);
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Runs `start` and resolves when the video reports `event`; rejects on error or silence. */
function videoEvent(video: HTMLVideoElement, event: "loadeddata" | "seeked", start: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const finish = (ok: boolean) => {
      clearTimeout(timer);
      video.removeEventListener(event, succeed);
      video.removeEventListener("error", fail);
      if (ok) resolve();
      else reject(new Error("video_unreadable"));
    };
    const succeed = () => finish(true);
    const fail = () => finish(false);
    const timer = setTimeout(fail, EVENT_TIMEOUT_MS);
    video.addEventListener(event, succeed);
    video.addEventListener("error", fail);
    start();
  });
}

async function hashVideoBlob(blob: Blob): Promise<VisualFingerprint | null> {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    await videoEvent(video, "loadeddata", () => { video.src = objectUrl; });
    // Recorded files may only reveal their duration after a seek past the end.
    if (!Number.isFinite(video.duration)) await videoEvent(video, "seeked", () => { video.currentTime = 1e9; });
    const { duration, videoWidth, videoHeight } = video;
    if (!videoWidth || !videoHeight || !Number.isFinite(duration) || duration <= 0) return null;
    const frames: (string | null)[] = [];
    for (const position of VIDEO_SAMPLES) {
      await videoEvent(video, "seeked", () => { video.currentTime = duration * position; });
      frames.push(drawToDHash(video));
    }
    if (frames.filter(Boolean).length < 3) return null;
    return { frames, duration, aspect: videoWidth / videoHeight };
  } finally {
    video.removeAttribute("src");
    video.load?.();
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Fingerprints an image or video Blob in the browser. Returns null when the media
 * cannot be decoded or has too little detail to be compared safely.
 */
export async function computeVisualHash(
  blob: Blob,
  urlHint = "",
): Promise<VisualFingerprint | null> {
  const type = (blob.type || "").toLowerCase();
  const hint = urlHint.toLowerCase();
  const isVideo =
    type.startsWith("video/") || /\.(mp4|mov|webm|m4v)(\?|$)/.test(hint);
  const isImage =
    type.startsWith("image/") || /\.(jpe?g|png|webp|avif)(\?|$)/.test(hint);

  try {
    if (isVideo) return await hashVideoBlob(blob);
    if (isImage) return await hashImageBlob(blob);
    return (await hashImageBlob(blob)) ?? (await hashVideoBlob(blob));
  } catch {
    return null;
  }
}
