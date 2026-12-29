import { mediaURL, VIDEO_ID } from "@/features/media-download/tiktok";

/**
 * Pesquisa pública de um nicho no TikTok pelo TikWM, direto do navegador e sem conta nem cookies.
 * O nicho vira hashtags e cada hashtag traz vídeos com os números públicos deles.
 */
export type Hashtag = { id: string; name: string; views: number };
export type NicheAuthor = { handle: string; name: string; avatar: string };
export type NicheVideo = {
  id: string; caption: string; covers: string[]; country: string; postedAt: number; seconds: number;
  views: number; likes: number; comments: number; shares: number; author: NicheAuthor;
};
export type NicheProfile = NicheAuthor & { videos: NicheVideo[]; views: number };
export type Period = 7 | 30 | 90 | 365 | 0;
export type SortBy = "views" | "rising" | "engagement" | "recent";

const API = "https://www.tikwm.com/api/";
const HANDLE = /^[\w.-]{1,64}$/;
const DAY = 86400000;

/** O plano gratuito aceita cerca de uma consulta por segundo. */
export const nicheTiming = { gap: 1150, retries: [1500, 3500] };
export const NICHE_ERRORS = {
  busy: "O TikTok está recebendo muitas consultas agora. Aguarde um minuto e tente de novo.",
  failed: "Não foi possível pesquisar agora. Verifique a conexão e tente de novo.",
};

const text = (value: unknown) => typeof value === "string" ? value : "";
const count = (value: unknown) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.floor(number) : 0;
};
const image = (value: unknown) => {
  try { return text(value) ? mediaURL(text(value)).href : ""; } catch { return ""; }
};

const wait = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  const stop = () => { clearTimeout(timer); reject(signal.reason); };
  const timer = setTimeout(() => { signal.removeEventListener("abort", stop); resolve(); }, ms);
  signal.addEventListener("abort", stop, { once: true });
});

async function request(url: string, signal: AbortSignal) {
  const job = new AbortController();
  const stop = () => job.abort();
  const timer = setTimeout(stop, 20000);
  if (signal.aborted) stop();
  signal.addEventListener("abort", stop, { once: true });
  try {
    const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer", signal: job.signal });
    const payload = response.ok ? await response.json() as { code?: number; msg?: unknown; data?: unknown } : null;
    return { status: response.status, payload };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

let nextRequest = 0;
async function ask(path: string, values: Record<string, string>, signal: AbortSignal): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const at = Math.max(now, nextRequest);
    nextRequest = at + nicheTiming.gap;
    if (at > now) await wait(at - now, signal);
    const { status, payload } = await request(API + path + "?" + new URLSearchParams(values), signal);
    if (payload?.code === 0) return (payload.data ?? {}) as Record<string, unknown>;
    // Acima do limite gratuito, o TikWM responde 200 com um aviso em vez dos dados.
    const busy = status === 429 || /limit/i.test(text(payload?.msg));
    if (!busy) throw new Error("failed");
    if (attempt >= nicheTiming.retries.length) throw new Error("busy");
    await wait(nicheTiming.retries[attempt], signal);
  }
}

/** Sem acento, espaço, emoji nem maiúscula: "Receitas fáceis" e "receitasfáceis" ficam iguais. */
const plain = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const SMALL_WORDS = new Set(["para", "com", "sem", "por", "que", "dos", "das", "uma"]);

export const cleanNiche = (value: string) => value.replace(/[#\s]+/g, " ").trim().slice(0, 60);

/** As maiores hashtags que falam mesmo do nicho. A igual ao que a pessoa digitou vem sempre primeiro. */
export function pickHashtags(niche: string, found: Hashtag[], limit = 4): Hashtag[] {
  const whole = plain(niche);
  const words = niche.split(/\s+/).map(plain).filter(word => word.length > 2 && !SMALL_WORDS.has(word))
    .map(word => word.length > 4 ? word.replace(/s$/, "") : word);
  const related = found.filter(tag => {
    const name = plain(tag.name);
    return name === whole || (words.length > 0 && words.every(word => name.includes(word)));
  });
  const sorted = [...(related.length ? related : found)].sort((a, b) => b.views - a.views);
  const exact = sorted.find(tag => plain(tag.name) === whole);
  return (exact ? [exact, ...sorted.filter(tag => tag !== exact)] : sorted).slice(0, limit);
}

export async function findHashtags(niche: string, signal: AbortSignal): Promise<Hashtag[]> {
  const data = await ask("challenge/search", { keywords: niche, count: "20", cursor: "0" }, signal);
  const list = Array.isArray(data.challenge_list) ? data.challenge_list as Record<string, unknown>[] : [];
  return pickHashtags(niche, list.flatMap(item => {
    const id = text(item?.id), name = text(item?.cha_name);
    return /^\d{1,25}$/.test(id) && name ? [{ id, name, views: count(item.view_count) }] : [];
  }));
}

function readVideo(item: Record<string, unknown> | null): NicheVideo[] {
  const author = (item?.author ?? {}) as Record<string, unknown>;
  const id = text(item?.video_id), handle = text(author.unique_id);
  if (!item || !VIDEO_ID.test(id) || !HANDLE.test(handle)) return [];
  return [{
    id, caption: text(item.title).trim(), covers: [image(item.origin_cover), image(item.cover)].filter(Boolean),
    country: text(item.region), postedAt: count(item.create_time) * 1000, seconds: count(item.duration),
    views: count(item.play_count), likes: count(item.digg_count), comments: count(item.comment_count), shares: count(item.share_count),
    author: { handle, name: text(author.nickname).trim() || handle, avatar: image(author.avatar) },
  }];
}

export async function hashtagVideos(tag: Hashtag, cursor: number, signal: AbortSignal) {
  const data = await ask("challenge/posts",
    { challenge_id: tag.id, count: "35", cursor: String(cursor), region: "BR" }, signal);
  const next = count(data.cursor);
  return {
    videos: (Array.isArray(data.videos) ? data.videos : []).flatMap(readVideo),
    next: data.hasMore && next > cursor ? next : null,
  };
}

export const engagement = (video: NicheVideo) =>
  video.views ? (video.likes + video.comments + video.shares) / video.views : 0;
/** Visualizações por dia no ar. O primeiro dia conta inteiro, para um vídeo de minutos não disparar. */
export const perDay = (video: NicheVideo, now = Date.now()) => video.views / Math.max(1, (now - video.postedAt) / DAY);

export function selectVideos(videos: NicheVideo[], filters: { period: Period; brazil: boolean; sort: SortBy }, now = Date.now()) {
  const value: Record<SortBy, (video: NicheVideo) => number> = {
    views: video => video.views, rising: video => perDay(video, now), engagement, recent: video => video.postedAt,
  };
  // Com poucas visualizações, qualquer curtida vira um engajamento enorme.
  const enough = (video: NicheVideo) => filters.sort !== "engagement" || video.views >= 1000;
  return videos
    .filter(video => (!filters.brazil || video.country === "BR")
      && (!filters.period || now - video.postedAt <= filters.period * DAY) && enough(video))
    .sort((a, b) => value[filters.sort](b) - value[filters.sort](a));
}

/** Quem mais somou visualizações nos vídeos encontrados. */
export function rankProfiles(videos: NicheVideo[]): NicheProfile[] {
  const profiles = new Map<string, NicheProfile>();
  for (const video of videos) {
    const key = video.author.handle.toLowerCase();
    const profile = profiles.get(key) ?? { ...video.author, videos: [], views: 0 };
    profile.videos.push(video);
    profile.views += video.views;
    profiles.set(key, profile);
  }
  for (const profile of profiles.values()) profile.videos.sort((a, b) => b.views - a.views);
  return [...profiles.values()].sort((a, b) => b.views - a.views);
}

export const videoLink = (video: NicheVideo) => `https://www.tiktok.com/@${video.author.handle}/video/${video.id}`;
export const profileLink = (handle: string) => `https://www.tiktok.com/@${handle}`;
/** Player oficial do TikTok para outros sites. */
export const playerLink = (id: string) => `https://www.tiktok.com/player/v1/${id}?autoplay=1&rel=0&description=0&music_info=0`;
