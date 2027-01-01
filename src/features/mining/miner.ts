/**
 * A mineração: procura as palavras do nicho no Instagram da própria pessoa, descobre quem posta sobre o assunto e
 * traz os vídeos recentes deles. Vive fora da página para continuar quando ela muda de tela. Quem fala com o
 * Instagram é a extensão, um pedido de cada vez; o ritmo e os limites são dela.
 */
import type { QueryClient } from "@tanstack/react-query";
import { DAY, pickCreators, pickPartners, scorePosts, type MinedProfile } from "./analysis";
import { boardKey, loadBoard, saveFound, saveReading, startRun } from "./api";

/** Abaixo disto a extensão não sabe procurar por palavra. */
const NEEDED = [1, 6, 0];
export const minerTiming = { hello: 400, tries: 8, answer: 150_000 };
/** Quantos criadores ler em cada mineração, e de quantos buscar parecidos. */
export const CREATORS = 25;
const SIMILAR = 3;
/** Quantos criadores ler em "Mais como este". */
const LIKE = 12;

export type MinerState = {
  extension: "checking" | "missing" | "old" | "ready";
  running: boolean; stopping: boolean; done: number; total: number;
  step: string;
  /** Posts novos desde o começo, e os que ainda não estão na tela. */
  found: number; pending: number;
  notice: string;
  /** O que cada caminho de busca respondeu; ajuda a descobrir o que mudou no Instagram. */
  detail: string;
};
type Answer = { profile?: unknown; posts?: { partners?: string[] }[]; people?: { username: string }[]; problem?: string; stop?: string; until?: number; tried?: string[] };

const initial: MinerState = { extension: "checking", running: false, stopping: false, done: 0, total: 0, step: "", found: 0, pending: 0, notice: "", detail: "" };
let state = initial;
let detecting: Promise<void> | undefined;
const listeners = new Set<() => void>();
const publish = (changes: Partial<MinerState>) => { state = { ...state, ...changes }; listeners.forEach(listener => listener()); };
export const minerState = () => state;
export function subscribeMiner(listener: () => void) {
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
    for (let attempt = 0; attempt < minerTiming.tries; attempt++) {
      const answer = hear<{ version: string }>(data => data.type === "versao", minerTiming.hello);
      post({ type: "oi" });
      const found = await answer;
      if (found) return publish({ extension: enough(String(found.version)) ? "ready" : "old" });
    }
    publish({ extension: "missing" });
  })().finally(() => { detecting = undefined; });
  return detecting;
}

const clock = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
function stopReason({ stop, until }: Answer): string {
  switch (stop) {
    case "login": return "Abra instagram.com neste navegador, entre na sua conta e clique em Minerar agora.";
    case "pause": return `O Instagram pediu uma pausa. Dá para minerar de novo ${until ? `depois das ${clock(until)}` : "em uma hora"}. Abra o Instagram e veja se ele pede alguma confirmação.`;
    case "limit": return "O limite de buscas de hoje foi atingido. Amanhã dá para minerar de novo.";
    case "reload": return "A extensão foi atualizada. Recarregue esta página para continuar.";
    default: return "O Instagram não respondeu. Veja se ele abre normalmente neste navegador e tente de novo.";
  }
}

/** Sinal para parar tudo, com o que dizer à pessoa. */
class Halt extends Error {}

async function ask(what: "busca" | "perfil" | "explorar", values: object = {}): Promise<Answer> {
  const id = crypto.randomUUID();
  const reply = hear<{ answer: Answer }>(data => data.type === "lido" && data.id === id, minerTiming.answer);
  post({ type: "ler", what, id, ...values });
  return (await reply)?.answer ?? { stop: "unavailable" };
}

/** Coloca na tela o que já foi encontrado. Não acontece sozinho, para a lista não se mexer enquanto a pessoa escolhe. */
export async function showFound(userId: string, client: QueryClient) {
  publish({ pending: 0 });
  await client.invalidateQueries({ queryKey: boardKey(userId) });
}

/** Com "like", procura só criadores parecidos com esse. */
export async function mine(userId: string, client: QueryClient, like?: string) {
  if (state.extension !== "ready") await detectExtension();
  if (state.extension !== "ready" || state.running) return;
  publish({ running: true, stopping: false, done: 0, total: 0, step: "Preparando…", found: 0, pending: 0, notice: "", detail: "" });
  const empty: string[] = [], tried: string[] = [];
  let failures = 0, changed = 0, blank = true, notice = "";

  const arrived = async (fresh: number) => {
    if (!fresh) return;
    publish({ found: state.found + fresh, pending: state.pending + fresh });
    if (blank) { blank = false; await showFound(userId, client); }
  };
  /** Guarda o que veio e só depois decide se é hora de parar. */
  const settle = async (answer: Answer, save: () => Promise<number>) => {
    const useful = answer.profile || answer.problem || answer.posts?.length || answer.people?.length;
    if (useful) await arrived(await save());
    publish({ done: state.done + 1 });
    if (answer.stop && (answer.stop !== "unavailable" || ++failures >= 3)) throw new Halt(stopReason(answer));
    if (!answer.stop) failures = 0;
    if (state.stopping) throw new Halt("");
  };
  const creator = async ({ username, followersAt }: Pick<MinedProfile, "username" | "followersAt">, similar: boolean) => {
    publish({ step: `Trazendo os vídeos de @${username}` });
    const answer = await ask("perfil", {
      username, pages: 1, similar, followers: !followersAt || Date.now() - followersAt > 7 * DAY,
    });
    await settle(answer, async () => {
      if (answer.people?.length) await saveFound(answer.people, []);
      if (!answer.profile && !answer.problem) return 0;
      changed = answer.problem === "changed" ? changed + 1 : 0;
      try {
        return await saveReading(username, { profile: answer.profile, posts: answer.posts, problem: answer.problem });
      } catch (error) {
        // Recusado pela pessoa enquanto era lido: segue para o próximo.
        if (error instanceof Error && error.message.includes("não está mais")) return 0;
        throw error;
      }
    });
    if (changed >= 3) throw new Halt("O Instagram mudou a forma de mostrar os perfis. A extensão precisa ser atualizada.");
    return answer;
  };

  try {
    await startRun();
    const before = await loadBoard(userId);
    const niche = before.niche!;
    blank = !before.posts.length;
    if (like) {
      publish({ total: LIKE + 1 });
      await saveFound([{ username: like }], []);
      const answer = await creator({ username: like, followersAt: null }, true);
      // Sem indicações do Instagram, valem os marcados e citados por esse criador.
      const names = [...new Set(answer.people?.map(person => person.username) ?? answer.posts?.flatMap(item => item.partners ?? []) ?? [])].filter(name => name !== like);
      if (!answer.people && names.length) await saveFound(names.slice(0, 30).map(username => ({ username })), []);
      const now = await loadBoard(userId);
      const near = pickCreators(now.profiles.filter(profile => names.includes(profile.username)), scorePosts(now.posts), LIKE);
      if (!near.length) throw new Halt(names.length ? `Os criadores parecidos com @${like} já foram lidos hoje.` : `O Instagram não indicou ninguém parecido com @${like}.`);
      publish({ total: state.done + near.length });
      for (const profile of near) await creator(profile, false);
      return;
    }
    const words = niche.words.filter(word => !word.startsWith("@")), examples = niche.words.filter(word => word.startsWith("@")).map(word => word.slice(1));
    publish({ total: words.length + examples.length + Number(niche.explore) + CREATORS });

    for (const word of words) {
      publish({ step: `Procurando “${word}”` });
      const answer = await ask("busca", { word });
      if (!answer.posts?.length) { empty.push(word); tried.push(...answer.tried ?? []); }
      await settle(answer, () => saveFound(answer.people ?? [], answer.posts ?? []));
    }
    if (examples.length) await saveFound(examples.map(username => ({ username })), []);
    for (const username of examples) await creator({ username, followersAt: null }, true);
    if (niche.explore) {
      publish({ step: "Olhando o Explorar" });
      const answer = await ask("explorar");
      await settle(answer, () => saveFound(answer.people ?? [], answer.posts ?? []));
    }

    let now = await loadBoard(userId);
    const partners = pickPartners(now.profiles, now.posts, CREATORS - pickCreators(now.profiles, scorePosts(now.posts), CREATORS).length);
    if (partners.length) {
      await saveFound(partners.map(username => ({ username })), []);
      now = await loadBoard(userId);
    }
    const creators = pickCreators(now.profiles, scorePosts(now.posts), CREATORS);
    publish({ total: state.done + creators.length });
    const liked = new Set(now.posts.filter(item => item.sentAt).map(item => item.username));
    let similar = 0;
    for (const profile of creators) await creator(profile, liked.has(profile.username) && similar++ < SIMILAR);
  } catch (error) {
    notice = error instanceof Error ? error.message : stopReason({});
  } finally {
    if (!notice && !state.stopping && empty.length) {
      notice = `O Instagram não mostrou nada para ${empty.map(word => `“${word}”`).join(", ")}. Troque por outra palavra ou use um @perfil de exemplo.`;
    }
    post({ type: "ler_fim" });
    publish({ running: false, stopping: false, step: "", notice, detail: tried.join(" · ") });
    // Sem nada novo para mostrar, só atualiza os números em silêncio.
    if (!state.pending) await client.invalidateQueries({ queryKey: boardKey(userId) });
  }
}

/** Termina o pedido que já começou e para. */
export const stopMining = () => { if (state.running) publish({ stopping: true }); };
/** Depois deste tempo, abrir a tela procura de novo. */
export const isDue = (runAt: number | null, now = Date.now()) => runAt === null || now - runAt > DAY / 4;

const autoKey = (userId: string) => `avanca:minerar-auto:${userId}`;
export function readAuto(userId: string) {
  try { return localStorage.getItem(autoKey(userId)) !== "0"; } catch { return true; }
}
export function writeAuto(userId: string, on: boolean) {
  try { localStorage.setItem(autoKey(userId), on ? "1" : "0"); } catch { /* sem armazenamento */ }
}

/** Só para os testes. */
export function resetMiner() { state = initial; detecting = undefined; listeners.clear(); }
