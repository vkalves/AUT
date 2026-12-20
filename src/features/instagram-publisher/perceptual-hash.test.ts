import { describe, expect, it } from "vitest";
import {
  computeDHashFromPixels,
  groupByVisualSimilarity,
  hammingDistance,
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
