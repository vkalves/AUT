import type { VideoMetric } from "../../../../supabase/functions/instagram-publisher/analytics";
import type { AnalyticsReport, FollowerHistoryPoint } from "../useInstagramAnalytics";

// Contas das métricas. Regra que vale para tudo aqui: dado que a Meta não
// informou é `null`, nunca zero.

export type AccountReport = AnalyticsReport["accounts"][number];
export type Period = "all" | "7" | "30" | "90";
export type CountKey = "views" | "likes" | "comments" | "shares" | "saves" | "reach";
export type SeriesMetric = "views" | "likes" | "comments" | "shares" | "saves" | "posts";

export const DAY_MS = 86_400_000;
/** A Meta pode devolver um horário um pouco à frente do relógio do aparelho. */
const CLOCK_SKEW_MS = 300_000;

export function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function accountVideos(account: AccountReport): VideoMetric[] {
  const byId = new Map<string, VideoMetric>();
  for (const video of account.videos ?? []) {
    if (!video.id || video.account_id !== account.account_id) continue;
    if (!byId.has(video.id)) byId.set(video.id, video);
  }
  return [...byId.values()];
}

export function videosInPeriod(videos: VideoMetric[], period: Period, now: number) {
  const cutoff = period === "all" ? -Infinity : now - Number(period) * DAY_MS;
  return videos.filter((video) => {
    if (!video.timestamp) return period === "all";
    const time = Date.parse(video.timestamp);
    return Number.isFinite(time) && time >= cutoff && time <= now + CLOCK_SKEW_MS;
  });
}

/** Vídeos publicados na janela imediatamente anterior, do mesmo tamanho. */
export function videosInPreviousPeriod(videos: VideoMetric[], period: Period, now: number) {
  if (period === "all") return [];
  const span = Number(period) * DAY_MS;
  return videos.filter((video) => {
    const time = Date.parse(video.timestamp);
    return Number.isFinite(time) && time >= now - 2 * span && time < now - span;
  });
}

/**
 * A comparação só vale se o histórico carregado cobre a janela anterior de
 * todas as contas; senão o "antes" sai menor do que foi e a queda ou alta é falsa.
 */
export function canCompare(accounts: AccountReport[], period: Period, now: number) {
  if (period === "all" || !accounts.length) return false;
  const since = now - 2 * Number(period) * DAY_MS;
  return accounts.every((account) => {
    if (account.complete) return true;
    if (account.unavailable && !account.videos.length) return true;
    return account.videos.some((video) => {
      const time = Date.parse(video.timestamp);
      return Number.isFinite(time) && time < since;
    });
  });
}

export function sumOf(videos: VideoMetric[], key: CountKey): number | null {
  let total = 0;
  let measured = false;
  for (const video of videos) {
    const value = video[key];
    if (!validCount(value)) continue;
    total += value;
    measured = true;
  }
  return measured ? total : null;
}

/** Curtidas + comentários + compartilhamentos + salvamentos. Sem curtidas não há conta. */
export function interactionsOf(video: VideoMetric): number | null {
  if (!validCount(video.likes)) return null;
  return video.likes +
    (validCount(video.comments) ? video.comments : 0) +
    (validCount(video.shares) ? video.shares : 0) +
    (validCount(video.saves) ? video.saves : 0);
}

/** Interações ÷ visualizações, só com os vídeos que têm os dois números. */
export function engagementRate(videos: VideoMetric[]): number | null {
  let interactions = 0;
  let views = 0;
  for (const video of videos) {
    const value = interactionsOf(video);
    if (value === null || !validCount(video.views) || video.views === 0) continue;
    interactions += value;
    views += video.views;
  }
  return views ? interactions / views : null;
}

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export type Totals = {
  posts: number;
  measuredViews: number;
  views: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  saves: number | null;
  engagement: number | null;
  avgViews: number | null;
};

export function totalsOf(videos: VideoMetric[]): Totals {
  const measuredViews = videos.filter((video) => validCount(video.views)).length;
  const views = sumOf(videos, "views");
  return {
    posts: videos.length,
    measuredViews,
    views,
    likes: sumOf(videos, "likes"),
    comments: sumOf(videos, "comments"),
    shares: sumOf(videos, "shares"),
    saves: sumOf(videos, "saves"),
    engagement: engagementRate(videos),
    avgViews: views === null ? null : Math.round(views / measuredViews),
  };
}

export type Change = { delta: number; ratio: number | null };

export function changeBetween(current: number | null, previous: number | null): Change | null {
  if (current === null || previous === null) return null;
  return {
    delta: current - previous,
    ratio: previous > 0 ? (current - previous) / previous : null,
  };
}

// ---------------------------------------------------------------- calendário

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string) {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions = {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
    };
    try {
      formatter = new Intl.DateTimeFormat("en-CA", { ...options, timeZone: timezone });
    } catch {
      formatter = new Intl.DateTimeFormat("en-CA", options);
    }
    formatters.set(timezone, formatter);
  }
  return formatter;
}

/** Data, hora e dia da semana (0 = segunda) no fuso escolhido. */
export function zonedParts(time: number, timezone: string) {
  const parts = formatterFor(timezone).formatToParts(time);
  const read = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  const day = `${read("year")}-${read("month")}-${read("day")}`;
  return {
    day,
    hour: Number(read("hour")) % 24,
    weekday: (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7,
  };
}

function addDays(day: string, amount: number) {
  return new Date(Date.parse(`${day}T12:00:00Z`) + amount * DAY_MS).toISOString().slice(0, 10);
}

export type Granularity = "day" | "week" | "month";

function bucketKey(day: string, granularity: Granularity) {
  if (granularity === "month") return day.slice(0, 7);
  if (granularity === "day") return day;
  const weekday = (new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(day, -weekday);
}

const shortDay = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "2-digit", timeZone: "UTC" });
const longDay = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });
const shortMonth = new Intl.DateTimeFormat("pt-BR", { month: "short", year: "2-digit", timeZone: "UTC" });

export function formatDay(day: string) {
  return shortDay.format(Date.parse(`${day}T12:00:00Z`));
}

export type Bucket = { key: string; label: string; title: string };

/**
 * Intervalos do gráfico, sem buracos. Com "todo o histórico" começa no vídeo
 * mais antigo carregado; o tamanho do intervalo cresce com o período.
 */
export function timeBuckets(videos: VideoMetric[], period: Period, now: number, timezone: string) {
  let start = now - (period === "all" ? 0 : Number(period) * DAY_MS);
  if (period === "all") {
    for (const video of videos) {
      const time = Date.parse(video.timestamp);
      if (Number.isFinite(time) && time < start) start = time;
    }
  }
  const days = Math.max(1, Math.round((now - start) / DAY_MS));
  const granularity: Granularity = days <= 31 ? "day" : days <= 120 ? "week" : "month";
  const last = zonedParts(now, timezone).day;
  const buckets: Bucket[] = [];
  let day = zonedParts(start, timezone).day;
  while (day <= last) {
    const key = bucketKey(day, granularity);
    if (buckets[buckets.length - 1]?.key !== key) {
      const date = Date.parse(`${granularity === "month" ? `${key}-15` : key}T12:00:00Z`);
      buckets.push({
        key,
        label: granularity === "month" ? shortMonth.format(date) : shortDay.format(date),
        title: granularity === "month"
          ? shortMonth.format(date)
          : granularity === "week"
          ? `Semana de ${longDay.format(date)}`
          : longDay.format(date),
      });
    }
    day = addDays(day, 1);
  }
  return { granularity, buckets };
}

/**
 * Soma o indicador por data de publicação. Intervalo sem publicação vale 0;
 * com publicação mas nenhum número informado vale `null`.
 */
export function seriesByBucket(
  videos: VideoMetric[],
  metric: SeriesMetric,
  buckets: Bucket[],
  granularity: Granularity,
  timezone: string,
  shiftMs = 0,
): (number | null)[] {
  const grouped = new Map<string, VideoMetric[]>();
  for (const video of videos) {
    const time = Date.parse(video.timestamp);
    if (!Number.isFinite(time)) continue;
    const key = bucketKey(zonedParts(time + shiftMs, timezone).day, granularity);
    const list = grouped.get(key);
    if (list) list.push(video);
    else grouped.set(key, [video]);
  }
  return buckets.map(({ key }) => {
    const list = grouped.get(key);
    if (!list) return 0;
    return metric === "posts" ? list.length : sumOf(list, metric);
  });
}

// ---------------------------------------------------------------- horários

export const WEEKDAYS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"] as const;
export const WEEKDAY_NAMES = ["Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado", "Domingo"] as const;
export const HOUR_BLOCK = 2;

export type Slot = { weekday: number; block: number; posts: number; typical: number | null };

/** Mediana de visualizações por dia da semana e faixa de 2 h; a mediana não deixa um viral mandar. */
export function postingHeatmap(videos: VideoMetric[], timezone: string) {
  const blocks = 24 / HOUR_BLOCK;
  const cells = Array.from({ length: 7 }, () => Array.from({ length: blocks }, () => [] as number[]));
  const days = Array.from({ length: 7 }, () => [] as number[]);
  for (const video of videos) {
    const time = Date.parse(video.timestamp);
    if (!Number.isFinite(time) || !validCount(video.views)) continue;
    const { weekday, hour } = zonedParts(time, timezone);
    cells[weekday][Math.floor(hour / HOUR_BLOCK)].push(video.views);
    days[weekday].push(video.views);
  }
  const slot = (weekday: number, block: number, values: number[]): Slot => ({
    weekday,
    block,
    posts: values.length,
    typical: median(values),
  });
  return {
    grid: cells.map((row, weekday) => row.map((values, block) => slot(weekday, block, values))),
    weekdays: days.map((values, weekday) => slot(weekday, 0, values)),
    sample: days.reduce((total, values) => total + values.length, 0),
  };
}

export function bestSlots(grid: Slot[][], minPosts = 2, limit = 3) {
  return grid
    .flat()
    .filter((slot) => slot.typical !== null && slot.posts >= minPosts)
    .sort((a, b) => b.typical! - a.typical! || b.posts - a.posts)
    .slice(0, limit);
}

export function hourRange(block: number) {
  const pad = (hour: number) => `${String(hour % 24).padStart(2, "0")}h`;
  return `${pad(block * HOUR_BLOCK)}–${pad((block + 1) * HOUR_BLOCK)}`;
}

// ---------------------------------------------------------------- seguidores

export type FollowerChange = { delta: number; since: string; fullWindow: boolean };

/**
 * Variação líquida em `days`, a partir das fotos diárias. Com histórico mais
 * curto que a janela, usa a foto mais antiga e avisa em `fullWindow`.
 */
export function followerChange(
  current: number | null,
  history: FollowerHistoryPoint[] | undefined,
  days: number,
  now: number,
): FollowerChange | null {
  if (current === null || !history?.length) return null;
  const target = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  const sorted = [...history].sort((a, b) => a.day.localeCompare(b.day));
  const full = [...sorted].reverse().find((point) => point.day <= target);
  const baseline = full ?? (sorted.length > 1 ? sorted[0] : null);
  if (!baseline || baseline.day === today) return null;
  return {
    delta: current - baseline.followers_count,
    since: baseline.day,
    fullWindow: !!full,
  };
}

/**
 * Soma diária de seguidores de várias contas. Somar contas que começaram a ser
 * medidas em dias diferentes criaria saltos falsos, então só entram as que já
 * tinham foto no início do gráfico; dias sem foto repetem a anterior. O início
 * escolhido é o que aproveita mais contas × dias.
 */
export function followerTimeline(accounts: AccountReport[], days: number, now: number) {
  const windowStart = new Date(now - days * DAY_MS).toISOString().slice(0, 10);
  const histories = accounts
    .map((account) => [...(account.followers_history ?? [])].sort((a, b) => a.day.localeCompare(b.day)))
    .filter((history) => history.length > 0);
  if (!histories.length) return { points: [], included: 0 };
  const last = histories.reduce((max, history) => {
    const day = history[history.length - 1].day;
    return day > max ? day : max;
  }, "");
  const starts = [...new Set(histories.map((history) => history[0].day > windowStart ? history[0].day : windowStart))];
  let best = { start: "", score: -1 };
  for (const start of starts) {
    if (start > last) continue;
    const cohort = histories.filter((history) => history[0].day <= start).length;
    const span = Math.round((Date.parse(last) - Date.parse(start)) / DAY_MS);
    const score = cohort * span;
    if (score > best.score) best = { start, score };
  }
  const cohort = histories.filter((history) => history[0].day <= best.start);
  const cursors = cohort.map(() => 0);
  const points: { day: string; followers: number }[] = [];
  for (let day = best.start; best.start && day <= last; day = addDays(day, 1)) {
    let total = 0;
    cohort.forEach((history, index) => {
      while (cursors[index] + 1 < history.length && history[cursors[index] + 1].day <= day) cursors[index] += 1;
      total += history[cursors[index]].followers_count;
    });
    points.push({ day, followers: total });
  }
  return { points, included: cohort.length };
}

// ---------------------------------------------------------------- contas

export function summarizeAccount(account: AccountReport, period: Period, now: number, folder: string) {
  const videos = videosInPeriod(accountVideos(account), period, now);
  const reels = videos.filter(isReel);
  const viewRows = videos.filter((video) => validCount(video.views)).length;
  const viewsTotal = sumOf(videos, "views");
  const likesTotal = sumOf(videos, "likes");
  const followers = validCount(account.profile?.followers_count) ? account.profile!.followers_count! : null;
  const emptyProfile = !account.unavailable && account.complete && videos.length === 0 && period === "all";
  const fromMeta = (value: number | null | undefined) =>
    validCount(value) && period === "all" ? value : null;
  const cardViews = viewsTotal ?? fromMeta(account.overview?.views) ?? (emptyProfile ? 0 : null);
  const cardLikes = likesTotal ?? fromMeta(account.overview?.likes) ?? (emptyProfile ? 0 : null);
  return {
    ...account,
    folder,
    periodVideos: videos,
    videoCount: videos.length,
    reelsCount: (account.unavailable || account.loading) && reels.length === 0 ? null : reels.length,
    measuredViews: viewRows,
    cardViews,
    cardLikes,
    /** Os números acima vieram do resumo de 28 dias da conta, não dos vídeos. */
    viewsFromOverview: viewsTotal === null && fromMeta(account.overview?.views) !== null,
    comments: sumOf(videos, "comments"),
    shares: sumOf(videos, "shares"),
    saves: sumOf(videos, "saves"),
    engagement: engagementRate(videos),
    followers,
    change7d: followerChange(followers, account.followers_history, 7, now),
    change30d: followerChange(followers, account.followers_history, 30, now),
    newFollowers28d: validCount(account.overview?.new_followers) ? account.overview!.new_followers! : null,
  };
}

export type AccountSummary = ReturnType<typeof summarizeAccount>;

export function isReel(video: VideoMetric) {
  return video.media_product_type === "REELS" || video.media_product_type == null;
}

/** Soma ignorando quem não informou; `null` quando ninguém informou. */
export function sumKnown<T>(items: T[], read: (item: T) => number | null | undefined): number | null {
  let total = 0;
  let known = false;
  for (const item of items) {
    const value = read(item);
    if (value === null || value === undefined || !Number.isFinite(value)) continue;
    total += value;
    known = true;
  }
  return known ? total : null;
}

/** Ordena números com os ausentes sempre no fim, em qualquer direção. */
export function compareKnown(a: number | string | null, b: number | string | null, ascending: boolean) {
  if (a === null || b === null) return a === b ? 0 : a === null ? 1 : -1;
  const result = typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "pt-BR");
  return ascending ? result : -result;
}
