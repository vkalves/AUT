/**
 * Fila de envio do TikTok e do Instagram para a biblioteca do Modo Fluxo. Vive fora da página para continuar
 * a trabalhar quando a pessoa muda de tela. Todo arquivo passa por addMedia, que limpa os metadados.
 */
import type { QueryClient } from "@tanstack/react-query";
import { addMedia, loadFlowFolders } from "@/features/instagram-publisher/flows-api";
import { getTikTokVideo } from "./client";
import { readDestination, reportToExtension, writeDestination, type Destination } from "./extension";
import { getInstagramMedia } from "./instagram-client";
import { isInstagramLink } from "./links";
import { announceProgress } from "./send-progress";
import { wait } from "./steady-timer";
import { BUSY_MESSAGE, HD_MESSAGE, PROVIDER_MESSAGE } from "./tiktok";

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
  /** Quantas vezes já voltou ao fim da fila por uma falha passageira. */
  returns?: number;
  /** Quem voltou à fila descansa até esta hora. */
  restUntil?: number;
  /** A pessoa aceitou a versão menor depois de a HD falhar. */
  smaller?: boolean;
  /** Lado menor da imagem, como 576, quando o vídeo tem menos que 1080p. */
  pixels?: number;
  /** O envio em que entrou: o andamento conta um envio de cada vez. */
  batch: number;
};

/**
 * O TikWM gratuito aceita cerca de uma consulta por segundo; recusada, a primeira repetição é rápida.
 * Ao Instagram os pedidos saem mais espaçados e uma recusa não é repetida sozinha.
 */
export const queueTiming = { lookupGap: 1200, instagramGap: 2500, retries: [1200, 3000, 6000], comeback: 10000 };
/**
 * Mídias em andamento ao mesmo tempo. Quase todo o tempo de cada uma é espera da rede, por isso são mais que os
 * três motores de limpeza e os três uploads simultâneos, que têm os próprios limites. Com pouca memória, menos.
 */
const concurrency = () => ((navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 8) <= 4 ? 4 : 8;
/** Uma falha passageira não perde a mídia: ela volta ao fim da fila até duas vezes. */
const RETURNS = 2;
const INTERRUPTED = "A transferência foi interrompida. Verifique a conexão e tente novamente.";
const TOO_SLOW = "O download demorou demais. Tente novamente.";
const isPassing = (message: string) => [BUSY_MESSAGE, PROVIDER_MESSAGE, HD_MESSAGE, INTERRUPTED].includes(message)
  || /^(O download demorou demais|O vídeo chegou incompleto|Falha ao enviar o arquivo|O envio demorou demais|Não foi possível acessar o armazenamento|Não foi possível limpar o arquivo)/.test(message);

let owner = "";
let cache: QueryClient | undefined;
let items: SendItem[] = [];
let running = 0;
let generation = 0;
let nextLookup = 0;
let lookups = Promise.resolve();
let batch = { id: 0, firstAt: 0 };
let finishWork: (() => void) | undefined;
const listeners = new Set<() => void>();

const unfinished = (item: SendItem) => item.status === "waiting" || item.status === "working";
const warnBeforeLeaving = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };

/** O Chrome pode congelar uma aba escondida para poupar bateria, mas não enquanto ela segura uma trava. */
function stayAwake(busy: boolean) {
  if (busy === Boolean(finishWork)) return;
  if (!busy) { finishWork?.(); finishWork = undefined; return; }
  const finished = new Promise<void>(resolve => { finishWork = resolve; });
  void navigator.locks?.request("avanca-envio", { mode: "shared" }, () => finished).catch(() => {});
}

function publish(next: SendItem[]) {
  items = next;
  const busy = items.some(unfinished);
  if (busy) window.addEventListener("beforeunload", warnBeforeLeaving);
  else window.removeEventListener("beforeunload", warnBeforeLeaving);
  stayAwake(busy);
  const current = items.filter(item => item.batch === batch.id);
  const count = (status: SendItem["status"]) => current.filter(item => item.status === status).length;
  const saved = count("done"), failed = count("error");
  if (!batch.firstAt && saved + failed) batch.firstAt = Date.now();
  const smaller = current.filter(item => item.status === "done" && item.pixels && !item.smaller).length;
  announceProgress({ userId: owner, total: current.length, saved, failed, smaller, firstAt: batch.firstAt });
  listeners.forEach(listener => listener());
}
/** Com a fila parada, o que entra agora é um envio novo. */
function currentBatch() {
  if (!items.some(unfinished)) batch = { id: batch.id + 1, firstAt: 0 };
  return batch.id;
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

export function enqueue(userId: string, client: QueryClient, links: { link: string; folder?: string; reply?: { id?: string } }[]) {
  if (!links.length) return;
  if (owner !== userId) { owner = userId; items = []; }
  cache = client;
  const now = currentBatch();
  let next = items;
  for (const { link, folder, reply } of links) {
    const saved = readDestination(userId);
    // A pasta escolhida na extensão passa a ser a dos próximos envios, como quando é escolhida aqui.
    const destination = folder === undefined || folder === saved.folder ? saved : { ...saved, folder };
    if (destination !== saved) writeDestination(userId, destination);
    const same = next.find(item => item.link === link && unfinished(item));
    if (same) {
      if (reply) next = next.map(item => item === same ? { ...item, replies: [...item.replies, reply.id] } : item);
      continue;
    }
    next = [...next, {
      key: crypto.randomUUID(), link, destination, status: "waiting", detail: "Na fila", batch: now,
      replies: reply ? [reply.id] : [],
    }];
  }
  publish(next);
  warmUpCleaner();
  pump();
}

/** Tenta de novo a mídia indicada ou, sem indicação, todas as que falharam. "smaller" aceita a versão menor que a HD. */
export function retrySend(key?: string, smaller = false) {
  const now = currentBatch();
  publish(items.map(item => item.status === "error" && (key === undefined || item.key === key)
    ? { ...item, status: "waiting", detail: "Na fila", replies: [], returns: 0, restUntil: 0, pixels: undefined, smaller, batch: now } : item));
  pump();
}

export const clearFinished = () => publish(items.filter(unfinished));

function pump() {
  while (running < concurrency()) {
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

/** Uma consulta de cada vez, e o intervalo conta a partir da hora em que a anterior saiu mesmo. */
function lookupTurn(gap: number) {
  lookups = lookups.then(async () => {
    while (nextLookup > Date.now()) await wait(nextLookup - Date.now());
    nextLookup = Date.now() + gap;
  });
  return lookups;
}

async function download(item: SendItem, userId: string): Promise<File[]> {
  const instagram = isInstagramLink(item.link);
  const rest = (item.restUntil ?? 0) - Date.now();
  if (rest > 0) await wait(rest);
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
        update(item.key, { detail: total ? `Baixando ${Math.round(bytes / total * 100)}%` : "Baixando…" }), {
        // Enquanto ainda pode voltar à fila, espera pela HD; na última passagem aceita que ela não exista.
        insist: !item.smaller && (item.returns ?? 0) < RETURNS, smaller: item.smaller,
        onSmaller: pixels => update(item.key, { pixels }),
      })];
    } catch (error) {
      if (job.signal.aborted) throw new Error(TOO_SLOW);
      const text = error instanceof Error && !(error instanceof TypeError) ? error.message : INTERRUPTED;
      if (text !== BUSY_MESSAGE || attempt >= queueTiming.retries.length) throw new Error(text);
      update(item.key, { detail: "Aguardando o TikWM…" });
      // A recusa vale para todos: ninguém consulta enquanto este espera.
      nextLookup = Math.max(nextLookup, Date.now() + queueTiming.retries[attempt]);
      await wait(queueTiming.retries[attempt]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A pasta escolhida pode ter sido apagada desde que foi guardada. */
async function existing(userId: string, destination: Destination): Promise<Destination> {
  if (!destination.folder || !cache) return destination;
  const client = cache;
  const read = (staleTime: number) => client.fetchQuery({
    queryKey: ["download-folders", userId], queryFn: () => loadFlowFolders(userId), staleTime,
  }).catch(() => null);
  let names = await read(30000);
  // Pode ter sido criada agora, em outra aba: confirma com uma lista nova antes de salvar sem pasta.
  if (names && !names.includes(destination.folder)) names = await read(2000);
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
    const pixels = items.find(entry => entry.key === key)?.pixels;
    if (pixels) message += item.smaller ? ` Qualidade ${pixels}p.` : ` Qualidade ${pixels}p, a maior disponível.`;
    const seconds = Math.max(1, Math.round((Date.now() - started) / 1000));
    update(key, { status: "done", detail: `${message} (${seconds} s)` });
  } catch (error) {
    message = error instanceof Error ? error.message : "Não foi possível salvar. Confira a biblioteca.";
    const now = items.find(entry => entry.key === key);
    const returns = (now?.returns ?? 0) + 1;
    if (now && returns <= RETURNS && !isInstagramLink(now.link) && isPassing(message)) {
      publish([...items.filter(entry => entry !== now), { ...now, status: "waiting", detail: "Falhou agora. Vai tentar de novo no fim da fila", returns, restUntil: Date.now() + queueTiming.comeback }]);
      return;
    }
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
  const folder = typeof data.folder === "string" ? data.folder : undefined;
  enqueue(session.userId, session.client, [{ link: data.link, folder, reply: { id: typeof data.id === "string" ? data.id : undefined } }]);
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
  lookups = Promise.resolve();
  batch = { id: 0, firstAt: 0 };
  window.removeEventListener("message", receive);
  publish([]);
}
