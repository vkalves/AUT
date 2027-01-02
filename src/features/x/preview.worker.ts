// Converte trechos do vídeo e entrega cada pedaço assim que fica pronto, sem esperar o trecho inteiro.
type Core = {
  FS: {
    writeFile(path: string, data: Uint8Array): void;
    makedev(major: number, minor: number): number;
    registerDevice(device: number, ops: object): void;
    mkdev(path: string, device: number): void;
    ErrnoError: new (code: number) => Error;
  };
  exec(...args: string[]): void;
  reset(): void;
  ret: number;
};
export type PreviewRequest =
  | { type: "load"; coreURL: string; wasmURL: string; bytes: Uint8Array }
  | { type: "run"; args: string[] };
export type PreviewReply = { type: "head" | "piece"; piece: Uint8Array } | { type: "done" } | { type: "error" };

const NOT_SEEKABLE = 70;
let core: Promise<Core>;
let pending = new Uint8Array(0);
/** Cabeçalho (ftyp+moov) ou fragmento (moof+mdat) ainda incompleto. */
let pieceEnd = 0;
const reply = (message: PreviewReply) => self.postMessage(message);

function receive(chunk: Uint8Array) {
  const joined = new Uint8Array(pending.length + chunk.length);
  joined.set(pending);
  joined.set(chunk, pending.length);
  pending = joined;
  while (pending.length >= pieceEnd + 8) {
    const view = new DataView(pending.buffer);
    const size = view.getUint32(pieceEnd);
    if (size < 8 || pending.length < pieceEnd + size) return;
    const type = String.fromCharCode(...pending.subarray(pieceEnd + 4, pieceEnd + 8));
    pieceEnd += size;
    if (type !== "moov" && type !== "mdat") continue;
    reply({ type: type === "moov" ? "head" : "piece", piece: pending.slice(0, pieceEnd) });
    pending = pending.slice(pieceEnd);
    pieceEnd = 0;
  }
}

async function load({ coreURL, wasmURL, bytes }: Extract<PreviewRequest, { type: "load" }>) {
  const create = (await import(/* @vite-ignore */ coreURL)).default;
  const loaded: Core = await create({ mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL }))}` });
  const { FS } = loaded;
  FS.writeFile("entrada.mp4", bytes);
  const device = FS.makedev(64, 1);
  FS.registerDevice(device, {
    open() {}, close() {},
    write(_stream: unknown, heap: Int8Array, offset: number, length: number) {
      receive(new Uint8Array(heap.buffer, heap.byteOffset + offset, length));
      return length;
    },
    llseek() { throw new FS.ErrnoError(NOT_SEEKABLE); },
  });
  FS.mkdev("/saida", device);
  return loaded;
}

self.onmessage = async ({ data }: MessageEvent<PreviewRequest>) => {
  try {
    if (data.type === "load") { await (core = load(data)); return; }
    const engine = await core;
    pending = new Uint8Array(0);
    pieceEnd = 0;
    engine.exec(...data.args);
    const code = engine.ret;
    engine.reset();
    reply({ type: code === 0 ? "done" : "error" });
  } catch {
    reply({ type: "error" });
  }
};
