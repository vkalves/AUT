/**
 * Decides whether an image can be cleaned by deleting metadata segments
 * directly, without decoding and re-encoding every pixel.
 *
 * Direct stripping is only safe when the visible result cannot change:
 * - the output format is the same as the input;
 * - EXIF orientation is absent or already 1 (otherwise the tag would be lost);
 * - there is no wide-gamut ICC profile (the canvas path converts to sRGB);
 * - the JPEG is an 8-bit Huffman file with 1 or 3 YCbCr components;
 * - the PNG has no color profile, EXIF orientation, significant-bit or
 *   animation chunks that the second-pass stripper would discard.
 *
 * Anything unusual returns false and follows the proven decode/re-encode path.
 */

const readU16BE = (bytes: Uint8Array, offset: number) =>
  (bytes[offset] << 8) | bytes[offset + 1];

const readU32BE = (bytes: Uint8Array, offset: number) =>
  ((bytes[offset] << 24) |
    (bytes[offset + 1] << 16) |
    (bytes[offset + 2] << 8) |
    bytes[offset + 3]) >>>
  0;

const startsWith = (bytes: Uint8Array, start: number, text: string) => {
  if (start + text.length > bytes.length) return false;
  for (let i = 0; i < text.length; i++) {
    if (bytes[start + i] !== text.charCodeAt(i)) return false;
  }
  return true;
};

const fourCC = (bytes: Uint8Array, offset: number) =>
  String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );

export function canStripImageWithoutReencode(
  bytes: Uint8Array,
  inputType: string,
  outputType: string,
): boolean {
  if (inputType !== outputType) return false;
  if (inputType === "image/jpeg") return canStripJpeg(bytes);
  if (inputType === "image/png") return canStripPng(bytes);
  return false;
}

function canStripJpeg(bytes: Uint8Array): boolean {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return false;
  let p = 2;
  let sawSof = false;
  const iccChunks: Array<{ sequence: number; count: number; data: Uint8Array }> =
    [];
  while (p < bytes.length) {
    if (bytes[p] !== 0xff) return false;
    while (p < bytes.length && bytes[p] === 0xff) p++;
    if (p >= bytes.length) return false;
    const marker = bytes[p++];
    if (marker === 0xd9) return false; // EOI before any scan.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (p + 2 > bytes.length) return false;
    const length = readU16BE(bytes, p);
    if (length < 2 || p + length > bytes.length) return false;
    const start = p + 2;
    const end = p + length;

    if (marker === 0xda) {
      // APP/COM segments after the first scan are metadata, but they cannot
      // carry orientation or the color profile used to render the pixels.
      return sawSof && iccIsSrgbOrAbsent(iccChunks);
    }
    if (marker === 0xe1 && startsWith(bytes, start, "Exif\0\0")) {
      if (!exifIsSafe(bytes, start + 6, end)) return false;
    } else if (marker === 0xe2 && startsWith(bytes, start, "ICC_PROFILE\0")) {
      if (end - start < 14) return false;
      iccChunks.push({
        sequence: bytes[start + 12],
        count: bytes[start + 13],
        data: bytes.subarray(start + 14, end),
      });
    } else if (marker === 0xee) {
      // Adobe APP14 changes the component transform (RGB/YCbCr/CMYK/YCCK).
      return false;
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (sawSof) return false;
      sawSof = true;
      if (end - start < 6) return false;
      const precision = bytes[start];
      const height = readU16BE(bytes, start + 1);
      const width = readU16BE(bytes, start + 3);
      const components = bytes[start + 5];
      if (precision !== 8 || !width || !height) return false;
      // Only baseline, extended sequential and progressive Huffman JPEGs.
      if (marker !== 0xc0 && marker !== 0xc1 && marker !== 0xc2) return false;
      if (components !== 1 && components !== 3) return false;
      if (end - start < 6 + components * 3) return false;
      if (components === 3) {
        // Standard YCbCr component identifiers. RGB-coded JPEGs are rare and
        // are safer to rebuild through the canvas path.
        if (
          bytes[start + 6] !== 1 ||
          bytes[start + 9] !== 2 ||
          bytes[start + 12] !== 3
        )
          return false;
      }
    }
    p = end;
  }
  return false;
}

function exifIsSafe(
  bytes: Uint8Array,
  start: number,
  end: number,
): boolean {
  if (end - start < 8) return false;
  const little = bytes[start] === 0x49 && bytes[start + 1] === 0x49;
  const big = bytes[start] === 0x4d && bytes[start + 1] === 0x4d;
  if (!little && !big) return false;
  const u16 = (offset: number) =>
    little
      ? bytes[offset] | (bytes[offset + 1] << 8)
      : (bytes[offset] << 8) | bytes[offset + 1];
  const u32 = (offset: number) =>
    little
      ? (bytes[offset] |
          (bytes[offset + 1] << 8) |
          (bytes[offset + 2] << 16) |
          (bytes[offset + 3] << 24)) >>>
        0
      : readU32BE(bytes, offset);
  if (u16(start + 2) !== 42) return false;
  const ifd = start + u32(start + 4);
  if (ifd + 2 > end) return false;
  const count = u16(ifd);
  if (ifd + 2 + count * 12 > end) return false;
  let orientation = 1;
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    const tag = u16(entry);
    if (tag === 0x0112) {
      if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return false;
      orientation = u16(entry + 8);
      if (orientation < 1 || orientation > 8) return false;
    } else if (tag === 0xa001) {
      // 1 = sRGB, 0xffff = uncalibrated (browsers assume sRGB). Adobe RGB
      // without an ICC profile is safer to rebuild through the canvas.
      if (u16(entry + 2) !== 3 || u32(entry + 4) !== 1) return false;
      const colorSpace = u16(entry + 8);
      if (colorSpace !== 1 && colorSpace !== 0xffff) return false;
    }
  }
  return orientation === 1;
}

function iccIsSrgbOrAbsent(
  chunks: Array<{ sequence: number; count: number; data: Uint8Array }>,
): boolean {
  if (!chunks.length) return true;
  const count = chunks[0].count;
  if (!count || chunks.length !== count) return false;
  const sorted = [...chunks].sort((a, b) => a.sequence - b.sequence);
  let total = 0;
  for (let i = 0; i < sorted.length; i++) {
    if (sorted[i].sequence !== i + 1 || sorted[i].count !== count) return false;
    total += sorted[i].data.length;
    if (total > 4 * 1024 * 1024) return false;
  }
  const profile = new Uint8Array(total);
  let offset = 0;
  for (const chunk of sorted) {
    profile.set(chunk.data, offset);
    offset += chunk.data.length;
  }
  return isSrgbIccProfile(profile);
}

function isSrgbIccProfile(profile: Uint8Array): boolean {
  if (profile.length < 132) return false;
  const size = readU32BE(profile, 0);
  if (size < 132 || size > profile.length) return false;
  if (fourCC(profile, 16) !== "RGB " || fourCC(profile, 20) !== "XYZ ") {
    return false;
  }
  if (fourCC(profile, 36) !== "acsp") return false;
  const tagCount = readU32BE(profile, 128);
  if (tagCount < 1 || tagCount > 1000 || 132 + tagCount * 12 > size) {
    return false;
  }
  for (let i = 0; i < tagCount; i++) {
    const entry = 132 + i * 12;
    if (fourCC(profile, entry) !== "desc") continue;
    const offset = readU32BE(profile, entry + 4);
    const length = readU32BE(profile, entry + 8);
    if (offset < 132 || length < 12 || offset + length > size) return false;
    const type = fourCC(profile, offset);
    if (type === "desc") {
      const textLength = readU32BE(profile, offset + 8);
      if (textLength < 1 || offset + 12 + textLength > size) return false;
      return /srgb/i.test(
        new TextDecoder().decode(
          profile.subarray(offset + 12, offset + 12 + textLength),
        ),
      );
    }
    if (type === "mluc") {
      const records = readU32BE(profile, offset + 8);
      const recordSize = readU32BE(profile, offset + 12);
      if (!records || recordSize < 12 || offset + 16 + recordSize > size) {
        return false;
      }
      const textLength = readU32BE(profile, offset + 20);
      const textOffset = readU32BE(profile, offset + 24);
      if (
        textLength < 2 ||
        textLength % 2 ||
        offset + textOffset + textLength > size
      ) {
        return false;
      }
      let text = "";
      for (let j = 0; j < textLength; j += 2) {
        text += String.fromCharCode(
          (profile[offset + textOffset + j] << 8) |
            profile[offset + textOffset + j + 1],
        );
      }
      return /srgb/i.test(text);
    }
    if (type === "text") {
      const textLength = readU32BE(profile, offset + 8);
      if (textLength < 1 || offset + 12 + textLength > size) return false;
      return /srgb/i.test(
        new TextDecoder().decode(
          profile.subarray(offset + 12, offset + 12 + textLength),
        ),
      );
    }
    return false;
  }
  return false;
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
const PNG_ALLOWED_CRITICAL = ["IHDR", "PLTE", "IDAT", "IEND"];

function canStripPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || !PNG_SIGNATURE.every((value, i) => bytes[i] === value)) {
    return false;
  }
  let p = 8;
  let sawHeader = false;
  let sawPalette = false;
  let sawPixels = false;
  let colorType = -1;
  let paletteEntries = 0;
  while (p + 12 <= bytes.length) {
    const length = readU32BE(bytes, p);
    const end = p + 12 + length;
    if (end > bytes.length) return false;
    const type = fourCC(bytes, p + 4);
    if (!sawHeader && type !== "IHDR") return false;

    if (type === "IHDR") {
      if (sawHeader || length !== 13) return false;
      sawHeader = true;
      const width = readU32BE(bytes, p + 8);
      const height = readU32BE(bytes, p + 12);
      const bitDepth = bytes[p + 16];
      colorType = bytes[p + 17];
      const compression = bytes[p + 18];
      const filter = bytes[p + 19];
      const interlace = bytes[p + 20];
      if (!width || !height) return false;
      if (compression !== 0 || filter !== 0 || interlace > 1) return false;
      const depths: Record<number, number[]> = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16],
      };
      if (!depths[colorType]?.includes(bitDepth)) return false;
    } else if (type === "PLTE") {
      if (sawPalette || length < 3 || length > 768 || length % 3) return false;
      sawPalette = true;
      paletteEntries = length / 3;
    } else if (type === "IDAT") {
      if (colorType === 3 && !sawPalette) return false;
      sawPixels = true;
    } else if (type === "IEND") {
      return sawHeader && sawPixels && length === 0;
    } else if (
      type === "eXIf" ||
      type === "iCCP" ||
      type === "cICP" ||
      type === "sBIT" ||
      type === "acTL" ||
      type === "fcTL" ||
      type === "fdAT"
    ) {
      return false;
    } else if (type === "tRNS") {
      if (colorType === 4 || colorType === 6) return false;
      if (colorType === 0 && length !== 2) return false;
      if (colorType === 2 && length !== 6) return false;
      if (colorType === 3 && (length < 1 || length > paletteEntries)) {
        return false;
      }
    } else if (type.charCodeAt(0) >= 65 && type.charCodeAt(0) <= 90) {
      if (!PNG_ALLOWED_CRITICAL.includes(type)) return false;
    }
    p = end;
  }
  return false;
}
