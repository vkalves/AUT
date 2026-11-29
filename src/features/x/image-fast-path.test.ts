import { describe, expect, it } from "vitest";
import { canStripImageWithoutReencode } from "./image-fast-path";
import { stripImageMetadata } from "./strip-metadata";

const text = (value: string) => new TextEncoder().encode(value);
const concat = (...parts: Uint8Array[]) =>
  new Uint8Array(parts.flatMap((part) => [...part]));
const u16 = (value: number) =>
  new Uint8Array([(value >>> 8) & 0xff, value & 0xff]);
const u32 = (value: number) =>
  new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
const le16 = (value: number) =>
  new Uint8Array([value & 0xff, (value >>> 8) & 0xff]);
const le32 = (value: number) =>
  new Uint8Array([
    value & 0xff,
    (value >>> 8) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 24) & 0xff,
  ]);
const segment = (marker: number, body: Uint8Array) =>
  concat(new Uint8Array([255, marker]), u16(body.length + 2), body);
const utf16be = (value: string) =>
  concat(
    ...Array.from(value, (character) => {
      const code = character.charCodeAt(0);
      return new Uint8Array([code >>> 8, code & 0xff]);
    }),
  );

function exif(orientation: number, colorSpace?: number) {
  const entries = [
    concat(le16(0x0112), le16(3), le32(1), le16(orientation), le16(0)),
    ...(colorSpace === undefined
      ? []
      : [
          concat(
            le16(0xa001),
            le16(3),
            le32(1),
            le16(colorSpace),
            le16(0),
          ),
        ]),
  ];
  const tiff = concat(
    text("II"),
    le16(42),
    le32(8),
    le16(entries.length),
    ...entries,
    le32(0),
  );
  return segment(0xe1, concat(text("Exif\0\0"), tiff));
}

function iccProfile(description: string, modern = false) {
  const descriptionTag = modern
    ? concat(
        text("mluc"),
        u32(0),
        u32(1),
        u32(12),
        u16(0x656e),
        u16(0x5553),
        u32(description.length * 2),
        u32(28),
        utf16be(description),
      )
    : concat(
        text("desc"),
        u32(0),
        u32(description.length + 1),
        text(description + "\0"),
      );
  const tagDataOffset = 128 + 4 + 12;
  const total = tagDataOffset + descriptionTag.length;
  const profile = new Uint8Array(total);
  const view = new DataView(profile.buffer);
  view.setUint32(0, total);
  profile.set(text("RGB "), 16);
  profile.set(text("XYZ "), 20);
  profile.set(text("acsp"), 36);
  view.setUint32(128, 1);
  profile.set(text("desc"), 132);
  view.setUint32(136, tagDataOffset);
  view.setUint32(140, descriptionTag.length);
  profile.set(descriptionTag, tagDataOffset);
  return profile;
}

function icc(profile: Uint8Array) {
  const chunkSize = 100;
  const count = Math.ceil(profile.length / chunkSize);
  return concat(
    ...Array.from({ length: count }, (_, index) =>
      segment(
        0xe2,
        concat(
          text("ICC_PROFILE\0"),
          new Uint8Array([index + 1, count]),
          profile.subarray(index * chunkSize, (index + 1) * chunkSize),
        ),
      ),
    ),
  );
}

function sof(
  width = 120,
  height = 80,
  components = 3,
  marker = 0xc0,
  precision = 8,
) {
  return segment(
    marker,
    concat(
      new Uint8Array([precision]),
      u16(height),
      u16(width),
      new Uint8Array([components]),
      ...Array.from({ length: components }, (_, index) =>
        new Uint8Array([index + 1, 0x11, 0]),
      ),
    ),
  );
}

function sos(components = 3) {
  return segment(
    0xda,
    concat(
      new Uint8Array([components]),
      ...Array.from({ length: components }, (_, index) =>
        new Uint8Array([index + 1, 0]),
      ),
      new Uint8Array([0, 63, 0]),
    ),
  );
}

function jpeg(parts: Uint8Array[], components = 3) {
  return concat(
    new Uint8Array([255, 216]),
    ...parts,
    sos(components),
    new Uint8Array([10, 20]),
    new Uint8Array([255, 217]),
  );
}

const pngChunk = (type: string, body = new Uint8Array()) =>
  concat(u32(body.length), text(type), body, u32(0));
const png = (...chunks: Uint8Array[]) =>
  concat(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks);
const ihdr = (colorType = 6, bitDepth = 8) =>
  pngChunk(
    "IHDR",
    concat(
      u32(120),
      u32(80),
      new Uint8Array([bitDepth, colorType, 0, 0, 0]),
    ),
  );
const idat = pngChunk("IDAT", new Uint8Array([1, 2, 3]));
const iend = pngChunk("IEND");

describe("direct image stripping", () => {
  it("accepts a safe JPEG, removes its comments and stays idempotent", () => {
    const input = jpeg([segment(0xfe, text("PRIVATE GPS")), sof()]);
    expect(
      canStripImageWithoutReencode(input, "image/jpeg", "image/jpeg"),
    ).toBe(true);
    const output = stripImageMetadata(input, "image/jpeg");
    expect(new TextDecoder().decode(output)).not.toContain("PRIVATE");
    expect(stripImageMetadata(output, "image/jpeg")).toEqual(output);
  });

  it("accepts orientation 1 but rebuilds rotated photos", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([exif(1), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        jpeg([exif(6), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
  });

  it("accepts sRGB or uncalibrated EXIF and rebuilds Adobe RGB", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([exif(1, 1), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        jpeg([exif(1, 0xffff), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        jpeg([exif(1, 2), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
  });

  it("accepts sRGB ICC profiles and rebuilds wide-gamut profiles", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([icc(iccProfile("sRGB IEC61966-2.1")), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        jpeg([icc(iccProfile("sRGB", true)), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        jpeg([icc(iccProfile("Display P3")), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
  });

  it("rebuilds Adobe, CMYK, arithmetic and non-8-bit JPEGs", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([segment(0xee, text("Adobe")), sof()]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        jpeg([sof(120, 80, 4)], 4),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        jpeg([sof(120, 80, 3, 0xc9)]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        jpeg([sof(120, 80, 3, 0xc0, 12)]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(false);
  });

  it("accepts progressive JPEGs", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([sof(120, 80, 3, 0xc2)]),
        "image/jpeg",
        "image/jpeg",
      ),
    ).toBe(true);
  });

  it("only strips PNG when no color, EXIF or animation data would be lost", () => {
    const safe = png(ihdr(), pngChunk("tEXt", text("PRIVATE")), idat, iend);
    expect(canStripImageWithoutReencode(safe, "image/png", "image/png")).toBe(
      true,
    );
    expect(
      new TextDecoder().decode(stripImageMetadata(safe, "image/png")),
    ).not.toContain("PRIVATE");
    expect(
      canStripImageWithoutReencode(
        png(ihdr(), pngChunk("eXIf", new Uint8Array([1])), idat, iend),
        "image/png",
        "image/png",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        png(ihdr(), pngChunk("iCCP", text("profile\0")), idat, iend),
        "image/png",
        "image/png",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        png(ihdr(), pngChunk("acTL"), idat, iend),
        "image/png",
        "image/png",
      ),
    ).toBe(false);
  });

  it("requires a palette and valid bit depth for indexed PNGs", () => {
    expect(
      canStripImageWithoutReencode(
        png(ihdr(3), idat, iend),
        "image/png",
        "image/png",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        png(
          ihdr(3),
          pngChunk("PLTE", new Uint8Array([1, 2, 3])),
          idat,
          iend,
        ),
        "image/png",
        "image/png",
      ),
    ).toBe(true);
    expect(
      canStripImageWithoutReencode(
        png(ihdr(2, 4), idat, iend),
        "image/png",
        "image/png",
      ),
    ).toBe(false);
  });

  it("never strips when the output format changes", () => {
    expect(
      canStripImageWithoutReencode(
        jpeg([sof()]),
        "image/jpeg",
        "image/png",
      ),
    ).toBe(false);
    expect(
      canStripImageWithoutReencode(
        png(ihdr(), idat, iend),
        "image/png",
        "image/jpeg",
      ),
    ).toBe(false);
  });
});
