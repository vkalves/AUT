import { describe, expect, it } from "vitest";
import {
  canFastRemuxH264,
  dropHevcHeaderSei,
  inspectFastRemuxMp4,
  videoCleanCommand,
  videoQuality,
  videoRemuxCommand,
} from "./video-command";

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
const box = (type: string, body = new Uint8Array()) =>
  concat(u32(body.length + 8), text(type), body);

function buildMp4({
  width = 1080,
  height = 1920,
  rotated = false,
  videoType = "avc3",
  audioChannels = 2,
  audioRate = 48_000,
  withAudio = true,
} = {}) {
  const tkhdBody = new Uint8Array(84);
  const tkhdView = new DataView(tkhdBody.buffer);
  const matrix = rotated
    ? [0, 0, 0, 0, 0, 0, 0, 0, 1_073_741_824]
    : [65_536, 0, 0, 0, 65_536, 0, 0, 0, 1_073_741_824];
  matrix.forEach((value, index) =>
    tkhdView.setUint32(40 + index * 4, value),
  );

  const sps = new Uint8Array([0x67, 66, 0x00, 0x1f, 0xe9]);
  const avcC = box(
    "avcC",
    concat(new Uint8Array([1, 66, 0, 31, 0xff, 0xe1]), u16(sps.length), sps),
  );
  const visualHeader = new Uint8Array(78);
  const visualView = new DataView(visualHeader.buffer);
  visualView.setUint16(24, width);
  visualView.setUint16(26, height);
  const videoEntry =
    videoType === "avc3" || videoType === "avc1"
      ? box(videoType, concat(visualHeader, avcC))
      : box(videoType, visualHeader);
  const videoStsd = box(
    "stsd",
    concat(new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]), videoEntry),
  );
  const videoHdlr = box("hdlr", concat(new Uint8Array(8), text("vide")));
  const videoTrak = box(
    "trak",
    concat(
      box("tkhd", tkhdBody),
      box(
        "mdia",
        concat(videoHdlr, box("minf", box("stbl", videoStsd))),
      ),
    ),
  );

  const tracks = [videoTrak];
  if (withAudio) {
    const audioHeader = new Uint8Array(28);
    const audioView = new DataView(audioHeader.buffer);
    audioView.setUint16(16, audioChannels);
    audioView.setUint32(24, audioRate * 65_536);
    const audioStsd = box(
      "stsd",
      concat(
        new Uint8Array([0, 0, 0, 0, 0, 0, 0, 1]),
        box("mp4a", audioHeader),
      ),
    );
    const audioHdlr = box("hdlr", concat(new Uint8Array(8), text("soun")));
    tracks.push(
      box(
        "trak",
        concat(
          box(
            "mdia",
            concat(audioHdlr, box("minf", box("stbl", audioStsd))),
          ),
        ),
      ),
    );
  }

  return concat(
    box("ftyp", text("isom")),
    box("moov", concat(...tracks)),
    box("mdat", text("H264+AAC")),
  );
}

function buildHevc({ type = "hvc1", width = 1080, height = 1920, depth = 0, sei = true } = {}) {
  const nal = (kind: number, body: Uint8Array) =>
    concat(new Uint8Array([kind]), u16(1), u16(body.length), body);
  const header = new Uint8Array(23);
  header.set([1, 1]);
  header[16] = 0xfd; // 4:2:0
  header[17] = header[18] = 0xf8 | depth;
  header[22] = sei ? 4 : 3;
  const hvcC = box("hvcC", concat(header, nal(0xa0, text("vps")), nal(0xa1, text("sps")),
    ...(sei ? [nal(0xa7, text("vid:v24044secret"))] : []), nal(0xa2, text("pps"))));
  const visual = new Uint8Array(78);
  new DataView(visual.buffer).setUint16(24, width);
  new DataView(visual.buffer).setUint16(26, height);
  const tkhd = new Uint8Array(84);
  [65_536, 0, 0, 0, 65_536, 0, 0, 0, 1_073_741_824].forEach((value, index) =>
    new DataView(tkhd.buffer).setUint32(40 + index * 4, value));
  const stsd = box("stsd", concat(u32(0), u32(1), box(type, concat(visual, hvcC, box("pasp", concat(u32(1), u32(1)))))));
  return concat(
    box("ftyp", text("isom")),
    box("moov", concat(
      box("mvhd", concat(new Uint8Array(12), u32(1000), u32(60_000), new Uint8Array(80))),
      box("trak", concat(box("tkhd", tkhd), box("mdia", concat(
        box("hdlr", concat(new Uint8Array(8), text("vide"))),
        box("minf", box("stbl", stsd)),
      )))),
    )),
    box("mdat", text("hevc")),
  );
}

describe("HEVC para o Instagram", () => {
  it("copia HEVC 8-bit de até 1080p, sem contar como H.264", () => {
    for (const type of ["hvc1", "hev1"]) {
      const video = buildHevc({ type });
      expect(inspectFastRemuxMp4(video)).toEqual({
        codec: "hevc", canRemuxVideo: true, canCopyAudio: true, browserPlayable: false, duration: 60,
      });
      expect(canFastRemuxH264(video)).toBe(false);
    }
    expect(inspectFastRemuxMp4(buildHevc({ depth: 2 })).canRemuxVideo).toBe(false);
    expect(inspectFastRemuxMp4(buildHevc({ width: 2160, height: 3840 })).canRemuxVideo).toBe(false);
    const command = videoRemuxCommand("in.mp4", "out.mp4", true, "hevc");
    expect(command).toContain("filter_units=remove_types=39-40");
    expect(command[command.indexOf("-tag:v") + 1]).toBe("hvc1");
  });

  it("apaga do cabeçalho as notas do vídeo sem mudar o tamanho nem o resto", () => {
    const decode = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);
    const original = buildHevc();
    const clean = dropHevcHeaderSei(original.slice());
    expect(clean).toHaveLength(original.length);
    expect(decode(original)).toContain("vid:v24044secret");
    expect(decode(clean)).not.toContain("secret");
    for (const kept of ["vps", "sps", "pps", "pasp", "free", "mdat"]) expect(decode(clean)).toContain(kept);
    expect(inspectFastRemuxMp4(clean).canRemuxVideo).toBe(true);
    const without = buildHevc({ sei: false });
    expect(dropHevcHeaderSei(without.slice())).toEqual(without);
  });
});

describe("video command", () => {
  it("uses CFR 30 fps and normalizes encoded audio to stereo 48 kHz", () => {
    const command = videoCleanCommand("in.mp4", "out.mp4");
    expect(command[command.indexOf("-fps_mode") + 1]).toBe("cfr");
    expect(command).not.toContain("vfr");
    // Mantém 24 e 25 fps como estão; só limita acima de 30 e corrige abaixo de 23.
    expect(command).not.toContain("-r");
    expect(command[command.indexOf("-vf") + 1]).toContain("fps=if(lt(source_fps\\,23)\\,30\\,min(source_fps\\,30))");
    expect(command[command.indexOf("-ac") + 1]).toBe("2");
    expect(command[command.indexOf("-ar") + 1]).toBe("48000");

    const remux = videoRemuxCommand("in.mp4", "out.mp4", false);
    expect(remux[remux.indexOf("-ac") + 1]).toBe("2");
    expect(remux[remux.indexOf("-ar") + 1]).toBe("48000");
    const copyAudio = videoRemuxCommand("in.mp4", "out.mp4", true);
    expect(copyAudio).not.toContain("-ac");
    expect(copyAudio).not.toContain("-ar");
  });

  it("escolhe qualidade alta sem passar do limite de envio", () => {
    const limit = 100 * 1024 * 1024;
    expect(videoQuality(10, limit)).toEqual({ preset: "superfast", maxFps: 60, crf: 18, maxKbps: 22_000 });
    expect(videoQuality(30, limit)).toEqual({ preset: "ultrafast", maxFps: 30, crf: 18, maxKbps: 22_000 });
    const minute = videoQuality(60, limit);
    expect(minute.crf).toBe(18);
    expect(((minute.maxKbps + 128) * 1000 * 60) / 8).toBeLessThan(limit);
    expect(videoQuality(600, limit)).toEqual({ preset: "ultrafast", maxFps: 30, crf: 23, maxKbps: 22_000 });
    expect(videoQuality()).toEqual({ preset: "ultrafast", maxFps: 30, crf: 18, maxKbps: 22_000 });
  });

  it("fast-remuxes H.264 8-bit 4:2:0 with stereo 48 kHz AAC", () => {
    const input = buildMp4();
    expect(inspectFastRemuxMp4(input)).toEqual({
      codec: "h264",
      canRemuxVideo: true,
      canCopyAudio: true,
      browserPlayable: true,
      duration: 0,
    });
    expect(canFastRemuxH264(input)).toBe(true);
  });

  it("keeps browser previews for rotated H.264 but forces the transcode", () => {
    const input = buildMp4({ rotated: true });
    expect(inspectFastRemuxMp4(input)).toEqual({
      codec: "h264",
      canRemuxVideo: false,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
    expect(canFastRemuxH264(input)).toBe(false);
  });

  it("keeps browser previews for odd dimensions but forces the transcode", () => {
    const input = buildMp4({ width: 1081 });
    expect(inspectFastRemuxMp4(input)).toEqual({
      codec: "h264",
      canRemuxVideo: false,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
  });

  it("re-encodes 5.1 or non-standard-rate audio while still copying video", () => {
    const surround = buildMp4({ audioChannels: 6 });
    expect(inspectFastRemuxMp4(surround)).toEqual({
      codec: "h264",
      canRemuxVideo: true,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
    const unusualRate = buildMp4({ audioRate: 32_000 });
    expect(inspectFastRemuxMp4(unusualRate)).toEqual({
      codec: "h264",
      canRemuxVideo: true,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
  });

  it("does not use the fast path for HEVC video", () => {
    const input = buildMp4({ videoType: "hvc1" });
    expect(inspectFastRemuxMp4(input)).toEqual({
      codec: "h264",
      canRemuxVideo: false,
      canCopyAudio: false,
      browserPlayable: false,
      duration: 0,
    });
  });
});
