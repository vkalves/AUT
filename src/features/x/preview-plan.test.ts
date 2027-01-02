// @vitest-environment node
import { expect, it } from "vitest";
import { previewPlan } from "./preview-plan";
import { nextPart, soundCommand, videoPartCommand } from "./preview-stream";

const u32 = (...values: number[]) => values.flatMap((value) => [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255]);
const text = (value: string) => [...new TextEncoder().encode(value)];
const box = (type: string, ...parts: number[][]): number[] => {
  const body = parts.flat();
  return [...u32(body.length + 8), ...text(type), ...body];
};
const mdhd = (scale: number) => box("mdhd", u32(0, 0, 0, scale, 0));
const hdlr = (kind: string) => box("hdlr", u32(0, 0), text(kind), u32(0, 0, 0));
/** 30 quadros por segundo, com a ordem de exibição atrasada em 4 quadros, como nos vídeos do TikTok. */
function video(frames: number, keys: number[]) {
  return box("trak",
    box("edts", box("elst", u32(0, 1, frames, 4 * 512, 65536))),
    box("mdia", mdhd(15360), hdlr("vide"), box("minf", box("stbl",
      box("stts", u32(0, 1, frames, 512)), box("ctts", u32(0, 1, frames, 4 * 512)), box("stss", u32(0, keys.length, ...keys))))));
}
function sound(entry: number[]) {
  return box("trak", box("mdia", mdhd(44100), hdlr("soun"), box("minf", box("stbl", box("stsd", u32(0, 1), entry)))));
}
const mp4a = (objectType: number, aot: number) => box("mp4a", Array(28).fill(0), box("esds", u32(0),
  [3, 0x80, 0x80, 0x80, 34, 0, 0, 0], [4, 0x80, 0x80, 0x80, 20, objectType, ...Array(12).fill(0)], [5, 0x80, 0x80, 0x80, 2, aot << 3, 0]));
const file = (...tracks: number[][]) => new Uint8Array([...box("ftyp", text("isom")), ...box("moov", box("mvhd", u32(0, 0, 0, 1000, 0)), ...tracks), ...box("mdat", u32(0))]);

it("divide o vídeo nos quadros-chave, sem trechos curtos demais", () => {
  const plan = previewPlan(file(video(600, [1, 61, 211, 421]), sound(mp4a(0x40, 5))));
  expect(plan.duration).toBeCloseTo(20);
  // O quadro-chave de 2 s fica dentro do primeiro trecho.
  expect(plan.parts.map(part => [part.start, part.length].map(value => +value.toFixed(3)))).toEqual([[0, 7], [7, 7], [14, 6]]);
  expect(plan.audio).toBe("mp4a.40.5");
});

it("reconhece o vídeo sem som e o som que precisa de conversão", () => {
  expect(previewPlan(file(video(90, [1]))).audio).toBeNull();
  expect(previewPlan(file(video(90, [1]), sound(mp4a(0x6b, 2)))).audio).toBe("convert");
  expect(previewPlan(file(video(90, [1]), sound(box("ac-3", Array(28).fill(0))))).audio).toBe("convert");
  expect(() => previewPlan(new Uint8Array(40))).toThrow("Prévia indisponível");
  expect(() => previewPlan(file(sound(mp4a(0x40, 2))))).toThrow("Prévia indisponível");
});

it("converte primeiro o ponto em que a pessoa está e não adianta demais", () => {
  const parts = Array.from({ length: 20 }, (_, i) => ({ start: i * 10, length: 10 }));
  expect(nextPart(parts, new Set(), 0)).toBe(0);
  expect(nextPart(parts, new Set([0, 1, 2, 3]), 3)).toBe(4);
  expect(nextPart(parts, new Set([0, 1, 2, 3, 4]), 3)).toBe(-1);
  expect(nextPart(parts, new Set([0, 1, 2, 3, 4]), 153)).toBe(15);
  // Chegando ao fim, volta ao que foi pulado, para o vídeo poder terminar.
  expect(nextPart(parts, new Set([0, 1, 15, 16, 17, 18, 19]), 153)).toBe(2);
});

it("copia o som AAC e só usa 30 quadros quando há folga", () => {
  expect(soundCommand("mp4a.40.29").join(" ")).toContain("-c:a copy");
  expect(soundCommand("convert").join(" ")).toContain("-c:a aac");
  const light = videoPartCommand({ start: 7, length: 5 }, false).join(" ");
  expect(light).toContain("-skip_frame noref");
  expect(light).toContain("-ss 7.000000 -t 5.000000 -i entrada.mp4");
  expect(light).toContain("fps=15");
  const smooth = videoPartCommand({ start: 7, length: 5 }, true).join(" ");
  expect(smooth).not.toContain("noref");
  expect(smooth).toContain("fps=30");
});
