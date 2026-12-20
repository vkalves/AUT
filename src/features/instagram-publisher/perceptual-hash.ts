/**
 * Perceptual image & video-frame hashing (64-bit dHash) in pure TypeScript.
 * Detects visually identical media even after re-encoding, resizing, or metadata stripping.
 */

const DHASH_WIDTH = 9;
const DHASH_HEIGHT = 8;
export const DEFAULT_MAX_VISUAL_DISTANCE = 6;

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

/**
 * Groups items whose perceptual hashes are within `maxDistance` Hamming bits
 * using disjoint-set (union-find), returning only groups with 2 or more items.
 */
export function groupByVisualSimilarity<T>(
  entries: ReadonlyArray<{ item: T; hash: string }>,
  maxDistance = DEFAULT_MAX_VISUAL_DISTANCE,
): T[][] {
  const n = entries.length;
  if (n < 2) return [];

  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    let cur = x;
    while (parent[cur] !== root) {
      const next = parent[cur];
      parent[cur] = root;
      cur = next;
    }
    return root;
  };
  const unite = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (hammingDistance(entries[i].hash, entries[j].hash) <= maxDistance) {
        unite(i, j);
      }
    }
  }

  const buckets = new Map<number, T[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = buckets.get(root) ?? [];
    list.push(entries[i].item);
    buckets.set(root, list);
  }
  return [...buckets.values()].filter((group) => group.length >= 2);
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
  return computeDHashFromPixels(pixels, DHASH_WIDTH, DHASH_HEIGHT);
}

async function hashImageBlob(blob: Blob): Promise<string | null> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        return drawToDHash(bitmap);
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
    return await new Promise<string | null>((resolve) => {
      const img = new Image();
      img.onload = () => resolve(drawToDHash(img));
      img.onerror = () => resolve(null);
      img.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function hashVideoBlob(blob: Blob): Promise<string | null> {
  if (typeof document === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    return null;
  }
  const objectUrl = URL.createObjectURL(blob);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    return await new Promise<string | null>((resolve) => {
      let settled = false;
      const done = (value: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        resolve(value);
      };
      const timeout = setTimeout(() => done(null), 5000);
      video.onerror = () => done(null);
      video.onloadeddata = () => {
        if (video.videoWidth > 0 && video.videoHeight > 0) {
          done(drawToDHash(video));
        } else {
          done(null);
        }
      };
      video.src = objectUrl;
    });
  } finally {
    video.removeAttribute("src");
    video.load?.();
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Extracts a 64-bit perceptual hash from an image or video Blob in the browser.
 * Returns null safely when the environment or codec cannot decode the media.
 */
export async function computeVisualHash(
  blob: Blob,
  urlHint = "",
): Promise<string | null> {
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
