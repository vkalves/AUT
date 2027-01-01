/** Above this size a rebuilt photo drops to the lighter setting. X accepts 5 MB, Instagram 8 MB. */
const MAX_REBUILT_BYTES = 5 * 1024 * 1024;

/** Encodes at high quality, because Instagram and X compress the photo again. */
export async function encodePhoto(encode: (quality: number) => Promise<Blob>) {
  const best = await encode(0.95);
  // PNG ignores the quality setting, so a second try would change nothing.
  return best.size > MAX_REBUILT_BYTES && best.type === "image/jpeg"
    ? encode(0.9)
    : best;
}
