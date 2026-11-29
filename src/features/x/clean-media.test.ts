import { Blob as NodeBlob } from "node:buffer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanMedia } from "./clean-media";
import { readBlobBytes } from "./read-blob";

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
const segment = (marker: number, body: Uint8Array) =>
  concat(new Uint8Array([255, marker]), u16(body.length + 2), body);

function safeJpeg() {
  const sof = segment(
    0xc0,
    concat(
      new Uint8Array([8]),
      u16(80),
      u16(120),
      new Uint8Array([3]),
      ...Array.from({ length: 3 }, (_, index) =>
        new Uint8Array([index + 1, 0x11, 0]),
      ),
    ),
  );
  const sos = segment(
    0xda,
    concat(
      new Uint8Array([3]),
      ...Array.from({ length: 3 }, (_, index) =>
        new Uint8Array([index + 1, 0]),
      ),
      new Uint8Array([0, 63, 0]),
    ),
  );
  return concat(
    new Uint8Array([255, 216]),
    segment(0xfe, text("PRIVATE GPS")),
    sof,
    sos,
    new Uint8Array([10, 20]),
    new Uint8Array([255, 217]),
  );
}

function rotatedJpeg() {
  const tiff = concat(
    text("II"),
    new Uint8Array([42, 0]),
    new Uint8Array([8, 0, 0, 0]),
    new Uint8Array([1, 0]),
    new Uint8Array([0x12, 0x01]),
    new Uint8Array([3, 0]),
    new Uint8Array([1, 0, 0, 0]),
    new Uint8Array([6, 0, 0, 0]),
    new Uint8Array([0, 0, 0, 0]),
  );
  const base = safeJpeg();
  return concat(
    base.subarray(0, 2),
    segment(0xe1, concat(text("Exif\0\0"), tiff)),
    base.subarray(2),
  );
}

const pngChunk = (type: string, body = new Uint8Array()) =>
  concat(u32(body.length), text(type), body, u32(0));
const png = (...chunks: Uint8Array[]) =>
  concat(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), ...chunks);
const safePng = () =>
  png(
    pngChunk(
      "IHDR",
      concat(
        u32(120),
        u32(80),
        new Uint8Array([8, 6, 0, 0, 0]),
      ),
    ),
    pngChunk("tEXt", text("PRIVATE")),
    pngChunk("IDAT", new Uint8Array([1, 2, 3])),
    pngChunk("IEND"),
  );

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe("photo cleaning", () => {
  it("uploads reconstructed pixels under a neutral name and date", async () => {
    const close = vi.fn();
    const draw = vi.fn();
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockResolvedValue({ width: 120, height: 80, close }),
    );
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: draw,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) =>
        callback(new NodeBlob([new Uint8Array([255,216,255,218,0,2,10,255,217])], { type: "image/jpeg" }) as unknown as Blob),
    );
    const result = await cleanMedia(
      new File(["EXIF GPS PRIVATE"], "alice-paris.jpg", {
        type: "image/jpeg",
        lastModified: 123456789,
      }),
    );
    expect(result.name).toMatch(/^midia-.*\.jpg$/);
    expect(result.lastModified).toBe(0);
    expect(result.size).toBe(9);
    expect(draw).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
  });
  it("blocks malformed encoder output instead of returning an unchecked file", async () => {
    vi.stubGlobal("createImageBitmap", vi.fn().mockResolvedValue({width: 1, height: 1, close: vi.fn()}));
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({drawImage: vi.fn()} as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(callback => callback(new NodeBlob(["PRIVATE invalid output"]) as unknown as Blob));
    await expect(cleanMedia(new File(["original"], "photo.jpg", {type: "image/jpeg"}))).rejects.toThrow("Nada foi enviado");
  });
  it("fails closed if decoding fails, without returning the original", async () => {
    vi.stubGlobal(
      "createImageBitmap",
      vi.fn().mockRejectedValue(new Error("Invalid image")),
    );
    await expect(
      cleanMedia(new File(["bad"], "a.jpg", { type: "image/jpeg" })),
    ).rejects.toThrow("Limpeza não concluída");
  });
  it("strips safe JPEGs without decoding or re-encoding", async () => {
    const bitmap = vi.fn(() => {
      throw new Error("must not decode");
    });
    vi.stubGlobal("createImageBitmap", bitmap);
    const input = safeJpeg();
    const result = await cleanMedia(
      new File([input], "alice.jpg", { type: "image/jpeg" }),
      { maxBytes: 100 * 1024 * 1024, jpeg: true },
    );
    expect(bitmap).not.toHaveBeenCalled();
    expect(result.type).toBe("image/jpeg");
    const output = await readBlobBytes(result);
    expect(new TextDecoder().decode(output)).not.toContain("PRIVATE");
    expect(output.length).toBeLessThan(input.length);
  });
  it("re-encodes rotated JPEGs so orientation is applied before EXIF is removed", async () => {
    const close = vi.fn();
    const draw = vi.fn();
    const createImageBitmap = vi
      .fn()
      .mockResolvedValue({ width: 120, height: 80, close });
    vi.stubGlobal("createImageBitmap", createImageBitmap);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: draw,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) =>
        callback(
          new NodeBlob([safeJpeg()], { type: "image/jpeg" }) as unknown as Blob,
        ),
    );
    const result = await cleanMedia(
      new File([rotatedJpeg()], "rotated.jpg", { type: "image/jpeg" }),
      { maxBytes: 100 * 1024 * 1024, jpeg: true },
    );
    expect(createImageBitmap).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalled();
    expect(close).toHaveBeenCalled();
    expect(result.type).toBe("image/jpeg");
  });
  it("strips PNGs directly when the output stays PNG", async () => {
    const bitmap = vi.fn();
    vi.stubGlobal("createImageBitmap", bitmap);
    const result = await cleanMedia(
      new File([safePng()], "graphic.png", { type: "image/png" }),
    );
    expect(bitmap).not.toHaveBeenCalled();
    expect(result.type).toBe("image/png");
    const output = await readBlobBytes(result);
    expect(new TextDecoder().decode(output)).not.toContain("PRIVATE");
  });
  it("re-encodes PNG to JPEG in Instagram flow mode", async () => {
    const bitmap = vi
      .fn()
      .mockResolvedValue({ width: 120, height: 80, close: vi.fn() });
    vi.stubGlobal("createImageBitmap", bitmap);
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
      (callback) =>
        callback(
          new NodeBlob([safeJpeg()], { type: "image/jpeg" }) as unknown as Blob,
        ),
    );
    const result = await cleanMedia(
      new File([safePng()], "graphic.png", { type: "image/png" }),
      { maxBytes: 100 * 1024 * 1024, jpeg: true },
    );
    expect(bitmap).toHaveBeenCalledOnce();
    expect(result.type).toBe("image/jpeg");
  });
});
