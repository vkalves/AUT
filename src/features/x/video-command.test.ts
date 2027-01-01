import { describe, expect, it } from "vitest";
import {
  canFastRemuxH264,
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
    expect(videoQuality(10, limit)).toEqual({ preset: "superfast", crf: 18, maxKbps: 22_000 });
    expect(videoQuality(30, limit)).toEqual({ preset: "ultrafast", crf: 18, maxKbps: 22_000 });
    const minute = videoQuality(60, limit);
    expect(minute.crf).toBe(18);
    expect(((minute.maxKbps + 128) * 1000 * 60) / 8).toBeLessThan(limit);
    expect(videoQuality(600, limit)).toEqual({ preset: "ultrafast", crf: 23, maxKbps: 22_000 });
    expect(videoQuality()).toEqual({ preset: "ultrafast", crf: 18, maxKbps: 22_000 });
  });

  it("fast-remuxes H.264 8-bit 4:2:0 with stereo 48 kHz AAC", () => {
    const input = buildMp4();
    expect(inspectFastRemuxMp4(input)).toEqual({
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
      canRemuxVideo: false,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
  });

  it("re-encodes 5.1 or non-standard-rate audio while still copying video", () => {
    const surround = buildMp4({ audioChannels: 6 });
    expect(inspectFastRemuxMp4(surround)).toEqual({
      canRemuxVideo: true,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
    const unusualRate = buildMp4({ audioRate: 32_000 });
    expect(inspectFastRemuxMp4(unusualRate)).toEqual({
      canRemuxVideo: true,
      canCopyAudio: false,
      browserPlayable: true,
      duration: 0,
    });
  });

  it("does not use the fast path for HEVC video", () => {
    const input = buildMp4({ videoType: "hvc1" });
    expect(inspectFastRemuxMp4(input)).toEqual({
      canRemuxVideo: false,
      canCopyAudio: false,
      browserPlayable: false,
      duration: 0,
    });
  });
});
