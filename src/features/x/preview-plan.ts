import { readMp4Children, type Mp4Box } from "./video-command";

/** Trecho do vídeo, em segundos, que começa num quadro-chave: dá para converter sem ler o que vem antes. */
export type PreviewPart = { start: number; length: number };
export type PreviewPlan = {
  duration: number;
  parts: PreviewPart[];
  /** Codec do som para copiar sem converter; "convert" quando não é AAC; null sem som. */
  audio: string | null;
};
const MIN_PART_SECONDS = 5;

/** Lê, do índice do MP4, onde o vídeo pode ser dividido e qual é o som. */
export function previewPlan(bytes: Uint8Array): PreviewPlan {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const children = (box?: Mp4Box, skip = 0) => (box && readMp4Children(bytes, view, box.body + skip, box.end)) || [];
  const find = (boxes: Mp4Box[], type: string) => boxes.find((box) => box.type === type);
  const moov = find(readMp4Children(bytes, view, 0, bytes.byteLength) ?? [], "moov");
  const tracks = children(moov).filter((box) => box.type === "trak").map((trak) => {
    const media = children(find(children(trak), "mdia"));
    const handler = find(media, "hdlr");
    return {
      trak, media,
      kind: handler ? String.fromCharCode(...bytes.subarray(handler.body + 8, handler.body + 12)) : "",
      table: children(find(children(find(media, "minf")), "stbl")),
    };
  });
  const video = tracks.find((track) => track.kind === "vide");
  const mvhd = find(children(moov), "mvhd");
  const mdhd = video && find(video.media, "mdhd");
  const stts = video && find(video.table, "stts");
  if (!video || !mvhd || !mdhd || !stts) throw new Error("Prévia indisponível");

  const scaleOf = (box: Mp4Box) => view.getUint32(box.body + (bytes[box.body] === 1 ? 20 : 12));
  const scale = scaleOf(mdhd);
  // O que a lista de edição corta do começo ou atrasa.
  let shift = 0;
  const elst = find(children(find(children(video.trak), "edts")), "elst");
  if (elst) {
    const wide = bytes[elst.body] === 1;
    const count = view.getUint32(elst.body + 4);
    for (let i = 0, at = elst.body + 8; i < count; i++, at += wide ? 20 : 12) {
      const time = wide ? Number(view.getBigInt64(at + 8)) : view.getInt32(at + 4);
      if (time >= 0) { shift -= time / scale; break; }
      shift += (wide ? Number(view.getBigUint64(at)) : view.getUint32(at)) / scaleOf(mvhd);
    }
  }

  const stss = find(video.table, "stss");
  const keys = stss && Array.from({ length: view.getUint32(stss.body + 4) }, (_, i) => view.getUint32(stss.body + 8 + i * 4));
  const ctts = find(video.table, "ctts");
  let offsetRun = 0, offsetLeft = 0, offset = 0;
  const nextOffset = () => {
    if (!ctts) return 0;
    while (!offsetLeft && offsetRun < view.getUint32(ctts.body + 4)) {
      offsetLeft = view.getUint32(ctts.body + 8 + offsetRun * 8);
      offset = view.getInt32(ctts.body + 12 + offsetRun * 8);
      offsetRun++;
    }
    if (offsetLeft) offsetLeft--;
    return offset;
  };
  const starts = [0];
  let sample = 0, ticks = 0, key = 0, duration = 0;
  for (let run = 0; run < view.getUint32(stts.body + 4); run++) {
    const count = view.getUint32(stts.body + 8 + run * 8), delta = view.getUint32(stts.body + 12 + run * 8);
    for (let i = 0; i < count; i++, ticks += delta) {
      const shown = (ticks + nextOffset()) / scale + shift;
      sample++;
      duration = Math.max(duration, shown + delta / scale);
      // Sem a tabela de quadros-chave, todos são.
      if (keys && keys[key] !== sample) continue;
      key++;
      if (shown - starts[starts.length - 1] >= MIN_PART_SECONDS) starts.push(shown);
    }
  }
  if (!(duration > 0)) throw new Error("Prévia indisponível");
  const parts = starts.filter((start) => start < duration)
    .map((start, i, all) => ({ start, length: (all[i + 1] ?? duration) - start }));

  const sound = tracks.find((track) => track.kind === "soun");
  return { duration, parts, audio: sound ? audioCodec(bytes, children(find(sound.table, "stsd"), 8)[0]) : null };
}

/** "mp4a.40.N" do AAC, lido do cabeçalho; "convert" para qualquer outro som. */
function audioCodec(bytes: Uint8Array, entry?: Mp4Box) {
  if (entry?.type !== "mp4a") return "convert";
  for (let at = entry.body; at + 8 < entry.end; at++) {
    if (bytes[at] !== 0x65 || bytes[at + 1] !== 0x73 || bytes[at + 2] !== 0x64 || bytes[at + 3] !== 0x73) continue;
    let aac = false;
    for (let i = at + 8; i < entry.end;) {
      const tag = bytes[i++];
      while (i < entry.end && bytes[i] & 0x80) i++;
      i++;
      if (tag === 3) i += 3;
      else if (tag === 4) { aac = bytes[i] === 0x40; i += 13; }
      else if (tag === 5) return aac && bytes[i] >> 3 && bytes[i] >> 3 !== 31 ? `mp4a.40.${bytes[i] >> 3}` : "convert";
      else break;
    }
  }
  return "convert";
}
