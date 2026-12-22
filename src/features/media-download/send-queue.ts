/**
 * Fila de envio do TikTok e do Instagram para a biblioteca do Modo Fluxo. Vive fora da página para continuar
 * a trabalhar quando a pessoa muda de tela. Todo arquivo passa por addMedia, que limpa os metadados.
 */
import type { QueryClient } from "@tanstack/react-query";
import { addMedia, loadFlowFolders } from "@/features/instagram-publisher/flows-api";
import { getTikTokVideo } from "./client";
import { readDestination, reportToExtension, type Destination } from "./extension";
import { getInstagramMedia } from "./instagram-client";
import { isInstagramLink } from "./links";
import { BUSY_MESSAGE } from "./tiktok";

export type SendItem = {
  key: string;
  link: string;
  destination: Destination;
  status: "waiting" | "working" | "done" | "error";
  detail: string;
  /** Pedidos da extensão que esperam resposta sobre este link. */
  replies: (string | undefined)[];
  /** Itens de um carrossel já salvos: numa nova tentativa não entram outra vez. */
  saved?: number[];
};

/**
 * O TikWM gratuito aceita cerca de uma consulta por segundo; recusada, a primeira repetição é rápida.
 * Ao Instagram os pedidos saem mais espaçados e uma recusa não é repetida sozinha.
 */
export const queueTiming = { lookupGap: 1200, instagramGap: 2500, retries: [1200, 3000, 6000] };
/** Vídeos em andamento ao mesmo tempo; o limpador de vídeo tem até três motores. */
const CONCURRENCY = 3;

let owner = "";
let cache: QueryClient | undefined;
let items: SendItem[] = [];
let running = 0;
let generation = 0;
let nextLookup = 0;
const listeners = new Set<() => void>();

const unfinished = (item: SendItem) => item.status === "waiting" || item.status === "working";
const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };

function publish(next: SendItem[]) {
  items = next;
  if (items.some(unfinished)) window.addEventListener("beforeunload", warnBeforeLeaving);
  else window.removeEventListener("beforeunload", warnBeforeLeaving);
  listeners.forEach(listener => listener());
}
const update = (key: string, changes: Partial<SendItem>) =>
  publish(items.map(item => item.key === key ? { ...item, ...changes } : item));

export function subscribeSendQueue(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const sendQueue = () => items;

/** Carrega o motor de limpeza enquanto o primeiro vídeo ainda está sendo baixado. */
export function warmUpCleaner() {
  void import("@/features/x/clean-video").then(module => module.prepareVideoEngine()).catch(() => {});
}

export function enqueue(userId: string, client: QueryClient, links: { link: string; reply?: { id?: string } }[]) {
  if (!links.length) return;
  if (owner !== userId) { owner = userId; items = []; }
  cache = client;
  const destination = readDestination(userId);
  let next = items;
  for (const { link, reply } of links) {
    const same = next.find(item => item.link === link && unfinished(item));
    if (same) {
      if (reply) next = next.map(item => item === same ? { ...item, replies: [...item.replies, reply.id] } : item);
      continue;
    }
    next = [...next, {
      key: crypto.randomUUID(), link, destination, status: "waiting", detail: "Na fila",
      replies: reply ? [reply.id] : [],
    }];
  }
  publish(next);
  warmUpCleaner();
  pump();
}

export function retrySend(key: string) {
  update(key, { status: "waiting", detail: "Na fila", replies: [] });
  pump();
}

export const clearFinished = () => publish(items.filter(unfinished));

function pump() {
  while (running < CONCURRENCY) {
    const item = items.find(entry => entry.status === "waiting");
    if (!item) return;
    running++;
    const mine = generation;
    update(item.key, { status: "working", detail: "Buscando…" });
    void send(item.key).finally(() => {
      if (mine !== generation) return;
      running--;
      pump();
    });
  }
}

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function lookupTurn(gap: number) {
  const now = Date.now();
  const at = Math.max(now, nextLookup);
  nextLookup = at + gap;
  if (at > now) await wait(at - now);
}

async function download(item: SendItem, userId: string): Promise<File[]> {
  const instagram = isInstagramLink(item.link);
  for (let attempt = 0; ; attempt++) {
    await lookupTurn(instagram ? queueTiming.instagramGap : queueTiming.lookupGap);
    const job = new AbortController();
    const timer = window.setTimeout(() => job.abort(), 130000);
    try {
      if (instagram) {
        update(item.key, { detail: "Baixando do Instagram…" });
        return await getInstagramMedia(item.link, job.signal);
      }
      return [await getTikTokVideo(item.link, userId, job.signal, (bytes, total) =>
        update(item.key, { detail: total ? `Baixando ${Math.round(bytes / total * 100)}%` : "Baixando…" }))];
    } catch (error) {
      if (job.signal.aborted) throw new Error("O download demorou demais. Tente novamente.");
      const text = error instanceof Error && !(error instanceof TypeError)
        ? error.message : "A transferência foi interrompida. Verifique a conexão e tente novamente.";
      if (text !== BUSY_MESSAGE || attempt >= queueTiming.retries.length) throw new Error(text);
      update(item.key, { detail: "Aguardando o TikWM…" });
      await wait(queueTiming.retries[attempt]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A pasta escolhida pode ter sido apagada desde que foi guardada. */
async function existing(userId: string, destination: Destination): Promise<Destination> {
  if (!destination.folder || !cache) return destination;
  const names = await cache.fetchQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId), staleTime: 30000,
  }).catch(() => null);
  return names && !names.includes(destination.folder) ? { ...destination, folder: "" } : destination;
}

async function send(key: string) {
  const userId = owner;
  const item = items.find(entry => entry.key === key);
  if (!item) return;
  const started = Date.now();
  let ok = false, message = "";
  try {
    const files = await download(item, userId);
    const destination = await existing(userId, item.destination);
    update(key, { detail: "Limpando metadados…" });
    const saved = new Set(item.saved);
    const pending = files.flatMap((file, part) => saved.has(part) ? [] : [{ file, part }]);
    const result = await addMedia(pending.map(entry => entry.file), userId, destination.kind, destination.folder,
      // Num carrossel o "3/10" fica à vista.
      text => update(key, { detail: files.length > 1 ? text : text.replace(/^\d+\/\d+ · /, "") }),
      { onItem: state => { if (state.status === "done") saved.add(pending[state.index].part); } });
    update(key, { saved: [...saved] });
    void cache?.invalidateQueries({ queryKey: ["ig-flows", userId] });
    void cache?.invalidateQueries({ queryKey: ["avanca-access", userId] });
    if (result.errors.length || result.ids.length !== pending.length) {
      const reason = result.errors[0]?.message || "Confira a biblioteca antes de tentar novamente.";
      throw new Error(files.length > 1 ? `${saved.size} de ${files.length} salvos. ${reason}` : reason);
    }
    ok = true;
    const place = `${destination.kind === "stories" ? "Stories" : "Posts e Reels"} · ${destination.folder || "Sem pasta"}.`;
    message = files.length > 1 ? `Salvos ${files.length} arquivos no Modo Fluxo: ${place}` : `Salvo no Modo Fluxo: ${place}`;
    const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
    update(key, { status: "done", detail: `${message} (${seconds} s)` });
  } catch (error) {
    message = error instanceof Error ? error.message : "Não foi possível salvar. Confira a biblioteca.";
    update(key, { status: "error", detail: message });
  }
  // Lido de novo: um pedido repetido pode ter chegado enquanto o vídeo era processado.
  items.find(entry => entry.key === key)?.replies.forEach(id => reportToExtension(ok, message, id));
}

let session: { userId: string; client: QueryClient } | undefined;

/**
 * Só aceita mensagens desta janela e desta origem, que são as do script da extensão:
 * um endereço montado por terceiros não consegue mandar salvar nada.
 */
function receive(event: MessageEvent) {
  if (!session || event.source !== window || event.origin !== window.location.origin) return;
  const data = event.data;
  // "tiktok" é o nome que a extensão 1.1 usava para qualquer link.
  if (data?.source !== "avanca-extensao" || !["link", "tiktok"].includes(data.type) || typeof data.link !== "string") return;
  enqueue(session.userId, session.client, [{ link: data.link, reply: { id: typeof data.id === "string" ? data.id : undefined } }]);
}

/** Passa a aceitar envios da extensão e avisa que a página está pronta. */
export function connectExtension(userId: string, client: QueryClient) {
  session = { userId, client };
  window.addEventListener("message", receive);
  window.postMessage({ source: "avanca-site", type: "pronto" }, window.location.origin);
}

/** Só para os testes: esquece a fila e deixa de ouvir a extensão. */
export function resetSendQueue() {
  generation++;
  session = undefined;
  cache = undefined;
  owner = "";
  running = 0;
  nextLookup = 0;
  window.removeEventListener("message", receive);
  publish([]);
}
