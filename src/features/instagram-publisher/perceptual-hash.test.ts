import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeDHashFromPixels,
  computeVisualHash,
  groupByVisualSimilarity,
  hammingDistance,
  hasVisualDetail,
  isSameVisual,
} from "./perceptual-hash";

function makeGradientImage(width: number, height: number, offset = 0, reverse = false): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      const base = reverse ? 255 - Math.floor((x / width) * 240) : Math.floor((x / width) * 240);
      const val = Math.max(0, Math.min(255, base + offset));
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  return data;
}

describe("perceptual-hash (64-bit dHash)", () => {
  it("produces identical hashes for resized or brightness-shifted versions of the same visual", () => {
    const small = computeDHashFromPixels(makeGradientImage(18, 16, 0), 18, 16);
    const large = computeDHashFromPixels(makeGradientImage(90, 80, 12), 90, 80);
    const inverted = computeDHashFromPixels(makeGradientImage(18, 16, 0, true), 18, 16);

    expect(small).toHaveLength(16);
    expect(hammingDistance(small, large)).toBeLessThanOrEqual(2);
    expect(hammingDistance(small, inverted)).toBeGreaterThan(32);
  });

  it("groups visually similar items using Hamming distance threshold", () => {
    const groups = groupByVisualSimilarity(
      [
        { item: "a", hash: "0000000000000000" },
        { item: "b", hash: "0000000000000003" }, // 2 bits apart -> same group
        { item: "c", hash: "ffffffffffffffff" }, // 64 bits apart -> unique
      ],
      6,
    );
    expect(groups).toEqual([["a", "b"]]);
  });
});

const video = (frames: (string | null)[], duration = 10, aspect = 9 / 16) => ({ frames, duration, aspect });
const A = "0f0f0f0f0f0f0f0f", B = "f0f0f0f0f0f0f0f0";

describe("safe visual matching", () => {
  it("treats flat frames as carrying no information", () => {
    const flat = new Uint8ClampedArray(9 * 8 * 4).fill(3);
    expect(hasVisualDetail(flat)).toBe(false);
    expect(hasVisualDetail(makeGradientImage(9, 8))).toBe(true);
  });

  it("needs the whole video to agree, not just its opening", () => {
    const original = video([null, A, A, A, A]);
    expect(isSameVisual(original, video([null, A, A, A, A], 10.2))).toBe(true);
    expect(isSameVisual(original, video([null, A, A, B, A]))).toBe(false);
    // Detail on one side and a flat frame on the other is a different video.
    expect(isSameVisual(original, video([A, A, A, A, A]))).toBe(false);
    expect(isSameVisual(original, video([null, A, A, A, A], 14))).toBe(false);
    expect(isSameVisual(original, video([null, A, A, A, A], 10, 1))).toBe(false);
    expect(isSameVisual(video([null, null, null, A, A]), video([null, null, null, A, A]))).toBe(false);
    expect(isSameVisual(original, { frames: [A] })).toBe(false);
  });

  it("does not chain small differences into one group", () => {
    const groups = groupByVisualSimilarity([
      { item: "a", hash: "0000000000000000" },
      { item: "b", hash: "000000000000001f" }, // 5 bits from a
      { item: "c", hash: "00000000000003ff" }, // 5 bits from b, 10 from a
    ], 6);
    expect(groups).toEqual([["a", "b"]]);
  });
});

describe("video fingerprint", () => {
  afterEach(() => vi.restoreAllMocks());

  /** A fake decoder: `frame(seconds)` says whether that moment is flat or detailed. */
  function fakeDecoder(frame: (seconds: number) => "flat" | "detail") {
    const seeks: number[] = [];
    const element = document.createElement.bind(document);
    const player = element("video");
    let current = 0;
    Object.defineProperties(player, {
      duration: { get: () => 20 }, videoWidth: { get: () => 360 }, videoHeight: { get: () => 640 },
      currentTime: { get: () => current, set: (value: number) => { current = value; seeks.push(value); queueMicrotask(() => player.dispatchEvent(new Event("seeked"))); } },
      src: { set: () => queueMicrotask(() => player.dispatchEvent(new Event("loadeddata"))) },
    });
    player.load = () => {};
    const context = { drawImage: () => {}, getImageData: () => ({ data: frame(current) === "flat" ? new Uint8ClampedArray(9 * 8 * 4) : makeGradientImage(9, 8, 0, true) }) };
    vi.spyOn(document, "createElement").mockImplementation((tag: string) =>
      tag === "video" ? player : tag === "canvas" ? { getContext: () => context } as never : element(tag));
    URL.createObjectURL = vi.fn(() => "blob:test");
    URL.revokeObjectURL = vi.fn();
    return seeks;
  }

  it("samples the whole duration and leaves flat frames out", async () => {
    const seeks = fakeDecoder((seconds) => seconds < 4 ? "flat" : "detail");
    const print = await computeVisualHash(new Blob(["x"], { type: "video/mp4" }));
    expect(seeks).toEqual([2, 6, 10, 14, 18]);
    expect(print).toMatchObject({ duration: 20, aspect: 0.5625 });
    expect(print?.frames.map(Boolean)).toEqual([false, true, true, true, true]);
  });

  it("refuses to compare a video that is almost entirely flat", async () => {
    fakeDecoder((seconds) => seconds > 17 ? "detail" : "flat");
    expect(await computeVisualHash(new Blob(["x"], { type: "video/mp4" }))).toBeNull();
  });
});
