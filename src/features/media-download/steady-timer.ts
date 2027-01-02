/**
 * Espera que não atrasa com a aba escondida. O Chrome arredonda os relógios dessas abas para 1 segundo e, depois de
 * cinco minutos, chega a acordá-los só uma vez por minuto; dentro de um worker eles seguem certos.
 */
const SOURCE = "onmessage = ({ data }) => setTimeout(() => postMessage(data.id), data.ms);";

let worker: Worker | null | undefined;
let last = 0;
const waiting = new Map<number, () => void>();

function clock() {
  if (worker !== undefined) return worker;
  try {
    const url = URL.createObjectURL(new Blob([SOURCE], { type: "text/javascript" }));
    worker = new Worker(url);
    worker.onmessage = ({ data }: MessageEvent<number>) => {
      waiting.get(data)?.();
      waiting.delete(data);
    };
    // Sem o worker, quem já esperava não pode ficar preso.
    worker.onerror = () => {
      worker = null;
      waiting.forEach(done => done());
      waiting.clear();
    };
  } catch { worker = null; }
  return worker;
}

export const wait = (ms: number) => new Promise<void>(resolve => {
  const timer = clock();
  if (!timer) { setTimeout(resolve, ms); return; }
  waiting.set(++last, resolve);
  timer.postMessage({ id: last, ms });
});
