import { useSyncExternalStore } from "react";
import { findHashtags, hashtagVideos, NICHE_ERRORS, type Hashtag, type NicheVideo } from "./tiktok-niche";

/** O resultado vive fora da página: ao trocar de tela e voltar, a pesquisa continua lá. */
export type NicheSearch = {
  niche: string; loading: boolean; hashtags: Hashtag[]; videos: NicheVideo[]; more: boolean; error: string;
};
/** Páginas lidas em cada rodada, somando todas as hashtags. Cada uma traz até 20 vídeos. */
const PAGES = 9;
const FRESH = 30 * 60000;

const empty: NicheSearch = { niche: "", loading: false, hashtags: [], videos: [], more: false, error: "" };
let current = empty;
let finishedAt = 0;
let job: AbortController | undefined;
let queue: { tag: Hashtag; cursor: number }[] = [];
const listeners = new Set<() => void>();

function publish(changes: Partial<NicheSearch>) {
  current = { ...current, ...changes };
  listeners.forEach(listener => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useNicheSearch = () => useSyncExternalStore(subscribe, () => current);

function addVideos(found: NicheVideo[]) {
  const known = new Set(current.videos.map(video => video.id));
  const added = found.filter(video => !known.has(video.id) && known.add(video.id));
  if (added.length) publish({ videos: [...current.videos, ...added] });
}

async function run(mine: AbortController, start: () => Promise<void>) {
  publish({ loading: true, error: "" });
  let failure: unknown;
  try {
    await start();
    let pages = PAGES;
    const read = async () => {
      while (pages > 0 && queue.length) {
        const next = queue.shift()!;
        pages--;
        try {
          const result = await hashtagVideos(next.tag, next.cursor, mine.signal);
          if (mine.signal.aborted) return;
          if (result.next !== null) queue.push({ tag: next.tag, cursor: result.next });
          addVideos(result.videos);
        } catch (error) {
          // Uma página que falha não derruba as outras; ela volta para a fila de "Buscar mais".
          failure ??= error;
          if (!mine.signal.aborted) queue.push(next);
          return;
        }
      }
    };
    // Uma leitura por hashtag ao mesmo tempo; o intervalo entre consultas fica em tiktok-niche.
    await Promise.all(Array.from({ length: queue.length }, read));
  } catch (error) { failure = error; }
  if (mine.signal.aborted) return;
  finishedAt = Date.now();
  const busy = failure instanceof Error && failure.message === "busy";
  publish({
    loading: false, more: queue.length > 0,
    error: failure && !current.videos.length ? (busy ? NICHE_ERRORS.busy : NICHE_ERRORS.failed) : "",
  });
}

export function searchNiche(niche: string, force = false) {
  const same = niche.toLowerCase() === current.niche.toLowerCase();
  if (!force && same && (current.loading || (!current.error && Date.now() - finishedAt < FRESH))) return;
  job?.abort();
  const mine = job = new AbortController();
  queue = [];
  current = { ...empty, niche };
  void run(mine, async () => {
    const hashtags = await findHashtags(niche, mine.signal);
    if (mine.signal.aborted) return;
    queue = hashtags.map(tag => ({ tag, cursor: 0 }));
    publish({ hashtags });
  });
}

export function searchMore() {
  if (current.loading || !queue.length || !job) return;
  void run(job, async () => {});
}

export function resetNicheSearch() {
  job?.abort();
  job = undefined;
  queue = [];
  finishedAt = 0;
  publish(empty);
}
