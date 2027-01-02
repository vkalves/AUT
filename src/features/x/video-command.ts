// Decode/re-encode only picture and first audio stream. Do not copy original
// container tags, track tags, chapters, thumbnails, data or subtitle streams.
//
// Videos up to 15 s keep up to 60 fps and use "superfast", which looks better at
// the same bitrate but takes about twice as long. Longer ones are limited to
// 30 fps and "ultrafast" to finish inside the time limit; CRF 18 costs them no extra time over CRF 23.
// The bitrate ceiling keeps the file inside Instagram's 25 Mbps and the upload
// limit, without needing a second encode.
const MAX_VIDEO_KBPS = 22_000;
const MIN_QUALITY_KBPS = 8_000;
const AUDIO_KBPS = 128;
const SHORT_SECONDS = 15;

/** Quality settings that fit `maxBytes`. Unknown durations keep only the ceiling. */
export function videoQuality(durationSeconds = 0, maxBytes = Infinity) {
  // 8% of slack: the ceiling is an average over the buffer, plus MP4 overhead.
  const budget =
    durationSeconds > 0 && Number.isFinite(maxBytes)
      ? Math.floor((maxBytes * 8 * 0.92) / durationSeconds / 1000) - AUDIO_KBPS
      : Infinity;
  // Too long for high quality: CRF 23 is less likely to need the compact retry.
  const speed =
    durationSeconds > 0 && durationSeconds <= SHORT_SECONDS
      ? { preset: "superfast", maxFps: 60 }
      : { preset: "ultrafast", maxFps: 30 };
  return budget < MIN_QUALITY_KBPS
    ? { ...speed, crf: 23, maxKbps: MAX_VIDEO_KBPS }
    : { ...speed, crf: 18, maxKbps: Math.min(MAX_VIDEO_KBPS, budget) };
}

export const videoCleanCommand = (
  input: string,
  output: string,
  { preset, maxFps, crf, maxKbps } = videoQuality(),
) => [
  "-i",
  input,
  "-map",
  "0:v:0",
  "-map",
  "0:a:0?",
  "-map_metadata",
  "-1",
  "-map_metadata:s",
  "-1",
  "-map_chapters",
  "-1",
  "-vf",
  `scale=if(gt(iw\\,ih)\\,min(1920\\,iw)\\,min(1080\\,iw)):if(gt(iw\\,ih)\\,min(1080\\,ih)\\,min(1920\\,ih)):flags=bicubic:force_original_aspect_ratio=decrease,pad=ceil(iw/2)*2:ceil(ih/2)*2,fps=if(lt(source_fps\\,23)\\,30\\,min(source_fps\\,${maxFps})),sidedata=delete`,
  "-fps_mode",
  "cfr",
  "-c:v",
  "libx264",
  "-preset",
  preset,
  "-crf",
  String(crf),
  "-maxrate",
  `${maxKbps}k`,
  "-bufsize",
  `${maxKbps}k`,
  "-pix_fmt",
  "yuv420p",
  "-bsf:v",
  "filter_units=remove_types=6",
  "-af",
  "asidedata=delete",
  "-c:a",
  "aac",
  "-b:a",
  "128k",
  "-ac",
  "2",
  "-ar",
  "48000",
  "-fflags",
  "+bitexact",
  "-flags:v",
  "+bitexact",
  "-flags:a",
  "+bitexact",
  "-metadata",
  "encoder=",
  "-metadata:s:v",
  "encoder=",
  "-metadata:s:a",
  "encoder=",
  "-movflags",
  "+faststart",
  "-y",
  output,
];

export type CopyCodec = "h264" | "hevc";

// Stream-copy common MP4 H.264 or HEVC inputs (and AAC audio when already mp4a)
// while stripping all container/track metadata and the codec's SEI NAL units.
export const videoRemuxCommand = (
  input: string,
  output: string,
  copyAudio = false,
  codec: CopyCodec = "h264",
) => [
  "-i",
  input,
  "-map",
  "0:v:0",
  "-map",
  "0:a:0?",
  "-map_metadata",
  "-1",
  "-map_metadata:s",
  "-1",
  "-map_chapters",
  "-1",
  "-c:v",
  "copy",
  ...(codec === "hevc" ? ["-tag:v", "hvc1"] : []),
  "-bsf:v",
  codec === "hevc" ? "filter_units=remove_types=39-40" : "filter_units=remove_types=6",
  ...(copyAudio
    ? ["-c:a", "copy"]
    : ["-af", "asidedata=delete", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-ar", "48000", "-flags:a", "+bitexact"]),
  "-fflags",
  "+bitexact",
  "-metadata",
  "encoder=",
  "-metadata:s:v",
  "encoder=",
  "-metadata:s:a",
  "encoder=",
  "-movflags",
  "+faststart",
  "-y",
  output,
];

export type Mp4Box = { type: string; body: number; end: number };

function readMp4Box(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  parentEnd: number,
): Mp4Box | null {
  if (start < 0 || start + 8 > parentEnd) return null;
  let size = view.getUint32(start);
  let header = 8;
  if (size === 1) {
    if (start + 16 > parentEnd) return null;
    const largeSize = view.getBigUint64(start + 8);
    if (largeSize > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(largeSize);
    header = 16;
  } else if (size === 0) {
    size = parentEnd - start;
  }
  if (size < header || size > parentEnd - start) return null;
  return {
    type: String.fromCharCode(...bytes.subarray(start + 4, start + 8)),
    body: start + header,
    end: start + size,
  };
}

function isTrailingZeroPadding(bytes: Uint8Array, start: number, end: number) {
  if (end - start > 64) return false;
  for (let i = start; i < end; i++) {
    if (bytes[i] !== 0) return false;
  }
  return true;
}

export function readMp4Children(
  bytes: Uint8Array,
  view: DataView,
  start: number,
  end: number,
  allowTrailingZeroes = true,
): Mp4Box[] | null {
  const boxes: Mp4Box[] = [];
  for (let position = start; position < end; ) {
    if (allowTrailingZeroes && isTrailingZeroPadding(bytes, position, end)) {
      break;
    }
    const box = readMp4Box(bytes, view, position, end);
    if (!box) return null;
    boxes.push(box);
    if (boxes.length > 10000) return null;
    position = box.end;
  }
  return boxes;
}

function hasIdentityTrackMatrix(bytes: Uint8Array, view: DataView, tkhd: Mp4Box) {
  const version = bytes[tkhd.body];
  if (version !== 0 && version !== 1) return false;
  const matrix = tkhd.body + (version === 0 ? 40 : 52);
  if (matrix + 36 > tkhd.end) return false;
  const expected = [65536, 0, 0, 0, 65536, 0, 0, 0, 1073741824];
  return expected.every((value, index) => view.getUint32(matrix + index * 4) === value);
}

function isEightBit420Sps(nal: Uint8Array) {
  if (nal.length < 4 || (nal[0] & 31) !== 7) return false;
  const rbsp: number[] = [];
  let zeroRun = 0;
  for (const value of nal.subarray(1)) {
    if (zeroRun >= 2 && value === 3) {
      zeroRun = 0;
      continue;
    }
    rbsp.push(value);
    zeroRun = value === 0 ? zeroRun + 1 : 0;
  }
  let bit = 0;
  const readBits = (count: number): number | null => {
    if (count < 0 || count > 32 || bit + count > rbsp.length * 8) return null;
    let value = 0;
    for (let i = 0; i < count; i++, bit++)
      value = value * 2 + ((rbsp[bit >> 3] >> (7 - (bit & 7))) & 1);
    return value;
  };
  const readUnsignedExpGolomb = () => {
    let leadingZeros = 0;
    let value: number | null;
    while ((value = readBits(1)) === 0) {
      if (++leadingZeros > 31) return null;
    }
    if (value === null) return null;
    if (!leadingZeros) return 0;
    const suffix = readBits(leadingZeros);
    return suffix === null ? null : 2 ** leadingZeros - 1 + suffix;
  };

  const profile = readBits(8);
  if (profile === null || readBits(8) === null || readBits(8) === null)
    return false;
  if (readUnsignedExpGolomb() === null) return false; // seq_parameter_set_id
  if ([66, 77, 88].includes(profile)) return true;
  if (![100, 110, 122, 244, 44].includes(profile)) return false;
  const chromaFormat = readUnsignedExpGolomb();
  if (chromaFormat !== 1) return false;
  const lumaDepth = readUnsignedExpGolomb();
  const chromaDepth = readUnsignedExpGolomb();
  return lumaDepth === 0 && chromaDepth === 0;
}

function hasEightBit420AvcC(
  bytes: Uint8Array,
  view: DataView,
  avcC: Mp4Box,
) {
  if (avcC.body + 6 > avcC.end || bytes[avcC.body] !== 1) return false;
  const sequenceCount = bytes[avcC.body + 5] & 31;
  if (!sequenceCount) return false;
  let position = avcC.body + 6;
  for (let i = 0; i < sequenceCount; i++) {
    if (position + 2 > avcC.end) return false;
    const length = view.getUint16(position);
    position += 2;
    if (!length || position + length > avcC.end) return false;
    if (!isEightBit420Sps(bytes.subarray(position, position + length)))
      return false;
    position += length;
  }
  return true;
}

const MAX_COPY_SIDE = 1920;
const MAX_COPY_BITS_PER_SECOND = 25_000_000;

/** Instagram takes HEVC as it is when it is 8-bit 4:2:0, up to 1920 px and 25 Mbps. */
function isCopyableHevc(
  bytes: Uint8Array,
  hvcC: Mp4Box | undefined,
  width: number,
  height: number,
  duration: number,
) {
  if (!hvcC || hvcC.body + 23 > hvcC.end || bytes[hvcC.body] !== 1) return false;
  // VPS, SPS and PPS must be in the header, as the hvc1 tag of the copy promises.
  if (bytes[hvcC.body + 22] < 3) return false;
  const chroma = bytes[hvcC.body + 16] & 3;
  const lumaDepth = bytes[hvcC.body + 17] & 7;
  const chromaDepth = bytes[hvcC.body + 18] & 7;
  return (
    chroma === 1 &&
    !lumaDepth &&
    !chromaDepth &&
    Math.max(width, height) <= MAX_COPY_SIDE &&
    duration > 0 &&
    (bytes.byteLength * 8) / duration <= MAX_COPY_BITS_PER_SECOND
  );
}

export type FastRemuxInspection = {
  /** HEVC can only be copied for Instagram; other destinations need H.264. */
  codec: CopyCodec;
  canRemuxVideo: boolean;
  canCopyAudio: boolean;
  /** First video track is H.264 8-bit 4:2:0, which browsers can preview. */
  browserPlayable: boolean;
  /** Movie duration in seconds; 0 when the header does not say. */
  duration: number;
};

const noFastRemux = (browserPlayable = false, duration = 0): FastRemuxInspection => ({
  codec: "h264",
  canRemuxVideo: false,
  canCopyAudio: false,
  browserPlayable,
  duration,
});

function readDuration(bytes: Uint8Array, view: DataView, mvhd?: Mp4Box) {
  if (!mvhd) return 0;
  const long = bytes[mvhd.body] === 1;
  if (mvhd.body + (long ? 32 : 20) > mvhd.end) return 0;
  const scale = view.getUint32(mvhd.body + (long ? 20 : 12));
  const units = long
    ? Number(view.getBigUint64(mvhd.body + 24))
    : view.getUint32(mvhd.body + 16);
  const unknown = long ? units >= 2 ** 63 : units === 0xffffffff;
  return scale && !unknown ? units / scale : 0;
}

function isCopyableAacAudio(view: DataView, entry: Mp4Box) {
  if (entry.type !== "mp4a" || entry.body + 28 > entry.end) return false;
  const channels = view.getUint16(entry.body + 16);
  const sampleRate = view.getUint32(entry.body + 24) >>> 16;
  // Instagram accepts AAC stereo at 44.1 or 48 kHz. Anything else is safer to
  // re-encode than to stream-copy.
  return (
    channels >= 1 &&
    channels <= 2 &&
    (sampleRate === 44100 || sampleRate === 48000)
  );
}

/** Inspects whether an MP4 can fast-remux H.264 or HEVC video (0:v:0) and stream-copy AAC audio (0:a:0?). */
export function inspectFastRemuxMp4(input: Uint8Array): FastRemuxInspection {
  try {
    const view = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const top = readMp4Children(input, view, 0, input.byteLength, true);
    if (
      !top ||
      !top.some((box) => box.type === "ftyp") ||
      !top.some((box) => box.type === "mdat")
    ) {
      return noFastRemux();
    }
    const moovs = top.filter((box) => box.type === "moov");
    if (moovs.length !== 1) return noFastRemux();
    const moovChildren = readMp4Children(
      input,
      view,
      moovs[0].body,
      moovs[0].end,
    );
    if (!moovChildren) return noFastRemux();
    const duration = readDuration(
      input,
      view,
      moovChildren.find((box) => box.type === "mvhd"),
    );
    let checkedFirstVideo = false;
    let firstVideoValid = false;
    let checkedFirstAudio = false;
    let firstAudioMp4a = true;
    let browserPlayable = false;
    let codec: CopyCodec = "h264";

    for (const track of moovChildren.filter((box) => box.type === "trak")) {
      const trackChildren = readMp4Children(input, view, track.body, track.end);
      const mdia = trackChildren?.find((box) => box.type === "mdia");
      const mdiaChildren = mdia
        ? readMp4Children(input, view, mdia.body, mdia.end)
        : null;
      const handler = mdiaChildren?.find((box) => box.type === "hdlr");
      if (!handler || handler.body + 12 > handler.end) return noFastRemux(false, duration);
      const handlerType = String.fromCharCode(
        ...input.subarray(handler.body + 8, handler.body + 12),
      );
      const minf = mdiaChildren?.find((box) => box.type === "minf");
      const minfChildren = minf
        ? readMp4Children(input, view, minf.body, minf.end)
        : null;
      const stbl = minfChildren?.find((box) => box.type === "stbl");
      const stblChildren = stbl
        ? readMp4Children(input, view, stbl.body, stbl.end)
        : null;
      const stsd = stblChildren?.find((box) => box.type === "stsd");

      if (handlerType === "soun") {
        if (!checkedFirstAudio) {
          checkedFirstAudio = true;
          if (
            !stsd ||
            stsd.body + 8 > stsd.end ||
            view.getUint32(stsd.body + 4) !== 1
          ) {
            firstAudioMp4a = false;
          } else {
            const audioEntry = readMp4Box(
              input,
              view,
              stsd.body + 8,
              stsd.end,
            );
            if (!audioEntry || !isCopyableAacAudio(view, audioEntry)) {
              firstAudioMp4a = false;
            }
          }
        }
        continue;
      }

      if (handlerType !== "vide" || checkedFirstVideo) continue;
      checkedFirstVideo = true;
      if (!stsd || stsd.body + 8 > stsd.end) return noFastRemux(false, duration);
      if (view.getUint32(stsd.body + 4) !== 1) return noFastRemux(false, duration);
      const entry = readMp4Box(input, view, stsd.body + 8, stsd.end);
      if (
        !entry ||
        (entry.end !== stsd.end &&
          !isTrailingZeroPadding(input, entry.end, stsd.end)) ||
        !["avc1", "avc3", "hvc1", "hev1"].includes(entry.type) ||
        entry.body + 78 > entry.end
      ) {
        return noFastRemux(false, duration);
      }
      const entryChildren = readMp4Children(
        input,
        view,
        entry.body + 78,
        entry.end,
      );
      const width = view.getUint16(entry.body + 24);
      const height = view.getUint16(entry.body + 26);
      if (entry.type === "hvc1" || entry.type === "hev1") {
        codec = "hevc";
        const hvcC = entryChildren?.find((box) => box.type === "hvcC");
        if (!isCopyableHevc(input, hvcC, width, height, duration)) {
          return noFastRemux(false, duration);
        }
      } else {
        const avcC = entryChildren?.find((box) => box.type === "avcC");
        if (!avcC || !hasEightBit420AvcC(input, view, avcC)) {
          return noFastRemux(false, duration);
        }
      }
      const tkhd = trackChildren?.find((box) => box.type === "tkhd");
      if (!tkhd) return noFastRemux(false, duration);
      // The codec itself is decodable by browsers even when rotation or odd
      // dimensions force the FFmpeg compatibility transcode. HEVC depends on the
      // device, so it always gets an FFmpeg poster.
      browserPlayable = codec === "h264";
      if (!hasIdentityTrackMatrix(input, view, tkhd)) {
        return noFastRemux(browserPlayable, duration);
      }
      if (!width || !height || width % 2 || height % 2) {
        return noFastRemux(browserPlayable, duration);
      }
      firstVideoValid = true;
    }

    return {
      codec,
      canRemuxVideo: firstVideoValid,
      canCopyAudio: firstVideoValid && firstAudioMp4a,
      browserPlayable,
      duration,
    };
  } catch {
    return noFastRemux();
  }
}

/** Display size of the first video track, from its header; zeros when the file does not say. */
export function readVideoSize(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const inside = (box?: Mp4Box) => (box && readMp4Children(bytes, view, box.body, box.end)) || [];
  const moov = readMp4Children(bytes, view, 0, bytes.byteLength)?.find((box) => box.type === "moov");
  for (const track of inside(moov).filter((box) => box.type === "trak")) {
    // Sound tracks have a size of zero.
    const tkhd = inside(track).find((box) => box.type === "tkhd");
    if (!tkhd || tkhd.end - tkhd.body < 84) continue;
    const width = view.getUint32(tkhd.end - 8) >>> 16;
    const height = view.getUint32(tkhd.end - 4) >>> 16;
    if (width && height) return { width, height };
  }
  return { width: 0, height: 0 };
}

/** The fast path preserves common AVC video while deleting SEI and MP4 metadata. */
export function canFastRemuxH264(input: Uint8Array) {
  const { codec, canRemuxVideo } = inspectFastRemuxMp4(input);
  return codec === "h264" && canRemuxVideo;
}

const HEVC_SEI = [39, 40];

/**
 * FFmpeg's SEI filter does not reach the notes stored in the HEVC header. They
 * are dropped here, in place: a `free` box takes their room, so offsets hold.
 * Throws when they cannot be removed, and the caller re-encodes instead.
 */
export function dropHevcHeaderSei(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const invalid = () => new Error("invalid_hevc_header");
  const inside = (start: number, end: number) => {
    const boxes = readMp4Children(bytes, view, start, end);
    if (!boxes) throw invalid();
    return boxes;
  };
  const descend = (parents: Mp4Box[], type: string) =>
    parents.flatMap((box) => inside(box.body, box.end).filter((child) => child.type === type));
  let boxes = inside(0, bytes.byteLength).filter((box) => box.type === "moov");
  for (const type of ["trak", "mdia", "minf", "stbl", "stsd"]) boxes = descend(boxes, type);
  for (const stsd of boxes) {
    for (const entry of inside(stsd.body + 8, stsd.end)) {
      if (entry.type !== "hvc1" && entry.type !== "hev1") continue;
      for (const hvcC of inside(entry.body + 78, entry.end)) {
        if (hvcC.type !== "hvcC") continue;
        let position = hvcC.body + 23;
        if (position > hvcC.end) throw invalid();
        const kept = [bytes.slice(hvcC.body, position)];
        for (let left = bytes[hvcC.body + 22]; left > 0; left--) {
          const start = position;
          if (start + 3 > hvcC.end) throw invalid();
          position += 3;
          for (let units = view.getUint16(start + 1); units > 0; units--) {
            if (position + 2 > hvcC.end) throw invalid();
            position += 2 + view.getUint16(position);
            if (position > hvcC.end) throw invalid();
          }
          if (HEVC_SEI.includes(bytes[start] & 63)) kept[0][22]--;
          else kept.push(bytes.slice(start, position));
        }
        const start = hvcC.body - 8;
        const size = 8 + kept.reduce((total, part) => total + part.length, 0);
        const room = hvcC.end - start - size;
        if (!room) continue;
        if (room < 8) throw invalid();
        bytes.fill(0, hvcC.body, hvcC.end);
        view.setUint32(start, size);
        let at = hvcC.body;
        for (const part of kept) {
          bytes.set(part, at);
          at += part.length;
        }
        view.setUint32(at, room);
        bytes.set([102, 114, 101, 101], at + 4); // free
      }
    }
  }
  return bytes;
}
