/** O andamento da fila de envio, visto de qualquer aba da Avança: a fila trabalha numa aba só, quase sempre escondida. */
import { useEffect, useState } from "react";

export type SendProgress = { userId: string; total: number; saved: number; failed: number; /** Salvas com menos que 1080p, por não haver maior. */ smaller: number; /** Quando o primeiro ficou pronto; 0 antes disso. */ firstAt: number };

const NAME = "avanca-envio";
const open = () => (typeof BroadcastChannel === "undefined" ? undefined : new BroadcastChannel(NAME));

let current: SendProgress | undefined;
let sender: BroadcastChannel | undefined;

/** Conta às outras abas só quando um número muda. */
export function announceProgress(progress: SendProgress) {
  const same = current && (Object.keys(progress) as (keyof SendProgress)[]).every(key => current![key] === progress[key]);
  if (same || (!progress.total && !current?.total)) return;
  current = progress;
  if (!sender) {
    sender = open();
    sender?.addEventListener("message", ({ data }) => { if (data === "pedir" && current?.total) sender?.postMessage(current); });
  }
  sender?.postMessage(current);
}

/** null quando não há envio, ou quando a aba que enviava foi fechada. */
export function useSendProgress(userId?: string) {
  const [progress, setProgress] = useState<SendProgress | null>(null);
  useEffect(() => {
    const channel = open();
    if (!channel || !userId) return channel?.close();
    let heard = Date.now();
    channel.onmessage = ({ data }) => {
      if (data?.userId !== userId || typeof data.total !== "number") return;
      heard = Date.now();
      setProgress(data.total ? data : null);
    };
    const ask = () => {
      if (Date.now() - heard > 12000) setProgress(null);
      channel.postMessage("pedir");
    };
    ask();
    const timer = setInterval(ask, 5000);
    return () => { clearInterval(timer); channel.close(); };
  }, [userId]);
  return progress;
}
