/**
 * Leitura dos perfis acompanhados pela extensão da Avança, um de cada vez, na aba do Instagram da própria
 * pessoa. Vive fora da página para continuar quando ela muda de tela. O ritmo e os limites são da extensão.
 */
import type { QueryClient } from "@tanstack/react-query";
import type { MinedProfile } from "./analysis";
import { boardKey, saveReading } from "./api";

/** Abaixo disto a extensão não sabe ler perfis. */
const NEEDED = [1, 5, 0];
export const readerTiming = { hello: 400, tries: 8, answer: 120_000, refresh: 20_000 };
/** Uma leitura vale por 6 horas; os seguidores, por quase um dia. */
const FRESH = 6 * 3600_000, FOLLOWERS_FRESH = 20 * 3600_000;

export type ReaderState = {
  extension: "checking" | "missing" | "old" | "ready";
  running: boolean; stopping: boolean; done: number; total: number; current: string;
  notice: string;
};
type Answer = { profile?: unknown; posts?: unknown[]; problem?: string; stop?: string; until?: number };

const initial: ReaderState = { extension: "checking", running: false, stopping: false, done: 0, total: 0, current: "", notice: "" };
let state = initial;
let owner = "";
let known = new Map<string, MinedProfile>();
let queue: string[] = [];
let detecting: Promise<void> | undefined;
const listeners = new Set<() => void>();
const publish = (changes: Partial<ReaderState>) => { state = { ...state, ...changes }; listeners.forEach(listener => listener()); };
export const readerState = () => state;
export function subscribeReader(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

const post = (message: object) => window.postMessage({ source: "avanca-site", ...message }, window.location.origin);
/** Espera uma mensagem do script da extensão nesta janela; undefined se ela não vier. */
function hear<T>(matches: (data: Record<string, unknown>) => boolean, ms: number): Promise<T | undefined> {
  return new Promise(resolve => {
    const end = (value?: T) => { clearTimeout(timer); window.removeEventListener("message", listen); resolve(value); };
    const listen = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== "avanca-extensao") return;
      if (matches(event.data)) end(event.data);
    };
    const timer = setTimeout(() => end(), ms);
    window.addEventListener("message", listen);
  });
}

const enough = (version: string) => {
  const parts = version.split(".").map(Number);
  const place = NEEDED.findIndex((part, index) => (parts[index] || 0) !== part);
  return place < 0 || (parts[place] || 0) > NEEDED[place];
};
export function detectExtension(): Promise<void> {
  detecting ??= (async () => {
    for (let attempt = 0; attempt < readerTiming.tries; attempt++) {
      const answer = hear<{ version: string }>(data => data.type === "versao", readerTiming.hello);
      post({ type: "oi" });
      const found = await answer;
      if (found) return publish({ extension: enough(String(found.version)) ? "ready" : "old" });
    }
    publish({ extension: "missing" });
  })().finally(() => { detecting = undefined; });
  return detecting;
}

export const isStale = (profile: MinedProfile, now = Date.now()) => !profile.hidden && (!profile.checkedAt || now - profile.checkedAt > FRESH);

const clock = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
function stopReason({ stop, until }: Answer): string {
  switch (stop) {
    case "login": return "Abra instagram.com neste navegador, entre na sua conta e clique em Atualizar.";
    case "pause": return `O Instagram pediu uma pausa. A leitura volta a funcionar ${until ? `depois das ${clock(until)}` : "em uma hora"}. Abra o Instagram e veja se ele pede alguma confirmação.`;
    case "limit": return "O limite de leituras de hoje foi atingido. Amanhã a lista volta a ser atualizada.";
    case "reload": return "A extensão foi atualizada. Recarregue esta página para continuar.";
    default: return "O Instagram não respondeu. Veja se ele abre normalmente neste navegador e tente de novo.";
  }
}

/** Lê os perfis pedidos. Uma leitura em andamento recebe os novos no fim da fila. */
export async function readProfiles(userId: string, client: QueryClient, profiles: MinedProfile[]) {
  if (state.extension !== "ready") await detectExtension();
  if (state.extension !== "ready") return;
  if (state.running && owner === userId) {
    const extra = profiles.filter(profile => profile.username !== state.current && !queue.includes(profile.username));
    extra.forEach(profile => known.set(profile.username, profile));
    queue.push(...extra.map(profile => profile.username));
    return publish({ total: state.total + extra.length });
  }
  if (state.running || !profiles.length) return;
  owner = userId;
  known = new Map(profiles.map(profile => [profile.username, profile]));
  queue = [...known.keys()];
  publish({ running: true, stopping: false, done: 0, total: queue.length, current: "", notice: "" });
  let notice = "", failures = 0, changed = 0, refreshed = Date.now();
  const refresh = () => { refreshed = Date.now(); return client.invalidateQueries({ queryKey: boardKey(userId) }); };
  try {
    while (queue.length && !state.stopping) {
      const username = queue.shift()!;
      const profile = known.get(username)!;
      publish({ current: username });
      const id = crypto.randomUUID();
      const reply = hear<{ answer: Answer }>(data => data.type === "perfil_lido" && data.id === id, readerTiming.answer);
      post({
        type: "ler_perfil", id, username, pages: profile.checkedAt ? 1 : 2,
        followers: !profile.followersAt || Date.now() - profile.followersAt > FOLLOWERS_FRESH,
      });
      const answer = (await reply)?.answer ?? { stop: "unavailable" };
      if (answer.profile || answer.problem) {
        try {
          await saveReading(username, { profile: answer.profile, posts: answer.posts, problem: answer.problem });
        } catch (error) {
          // Removido enquanto era lido: segue para o próximo.
          if (!(error instanceof Error && error.message.includes("não está mais"))) throw error;
        }
        failures = 0;
        changed = answer.problem === "changed" ? changed + 1 : 0;
        publish({ done: state.done + 1 });
      }
      if (changed >= 3) { notice = "O Instagram mudou a forma de mostrar os perfis. A extensão precisa ser atualizada."; break; }
      if (answer.stop === "unavailable" && ++failures < 3 && queue.length) continue;
      if (answer.stop) { notice = stopReason(answer); break; }
      // Os posts do primeiro perfil já aparecem; depois a tela acompanha de tempos em tempos.
      if (state.done === 1 || Date.now() - refreshed > readerTiming.refresh) void refresh();
    }
  } catch (error) {
    notice = error instanceof Error ? error.message : stopReason({});
  }
  queue = [];
  post({ type: "ler_fim" });
  publish({ running: false, stopping: false, current: "", notice });
  await refresh();
}
/** Termina o perfil que já começou e para. */
export const stopReading = () => { if (state.running) publish({ stopping: true }); };

const autoKey = (userId: string) => `avanca:minerar-auto:${userId}`;
export function readAuto(userId: string) {
  try { return localStorage.getItem(autoKey(userId)) !== "0"; } catch { return true; }
}
export function writeAuto(userId: string, on: boolean) {
  try { localStorage.setItem(autoKey(userId), on ? "1" : "0"); } catch { /* sem armazenamento */ }
}

/** Só para os testes. */
export function resetReader() { state = initial; owner = ""; queue = []; detecting = undefined; listeners.clear(); }
