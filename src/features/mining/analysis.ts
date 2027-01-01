/** Contas da tela Minerar. Sem rede e sem tela, para poder ser testado sozinho. */

export type Kind = "reel" | "carousel" | "photo";
export type MinedProfile = {
  username: string; name: string; avatar: string; verified: boolean; followers: number | null;
  hidden: boolean; problem: "" | "private" | "missing" | "changed"; checkedAt: number | null; followersAt: number | null;
};
export type MinedPost = {
  code: string; username: string; kind: Kind; at: number;
  views: number | null; likes: number | null; comments: number | null; seconds: number | null; slides: number | null;
  musicId: string; music: string; artist: string; partners: string[]; sentAt: number | null;
  /** Quando a mineração trouxe este post pela primeira vez. */
  foundAt: number;
};
export type Niche = { words: string[]; explore: boolean; runAt: number | null };
/** times: quantas vezes o normal do próprio perfil. null quando ainda não dá para saber. */
export type ScoredPost = MinedPost & { times: number | null; usual: number | null };
export type FollowerDay = { username: string; day: string; followers: number };

export const DAY = 86_400_000;
/** A partir daqui um post conta como viral. */
export const VIRAL = 3;
/** Com menos posts que isto não dá para saber o normal de um perfil. */
const ENOUGH = 5;

export function median(values: number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function groupBy<T, K>(items: T[], key: (item: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const name = key(item), group = groups.get(name);
    if (group) group.push(item); else groups.set(name, [item]);
  }
  return groups;
}
const sum = (values: (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0);
export const interactions = (post: MinedPost) => post.likes === null ? null : post.likes + (post.comments ?? 0);

/**
 * Compara cada post com os do mesmo perfil e tipo: Reels por visualizações, fotos e carrosséis por
 * curtidas e comentários (o Instagram não informa as visualizações deles). O normal é a mediana dos 31
 * mais próximos na data, para um perfil que cresceu não ser medido pelos posts antigos. Posts com
 * menos de dois dias ainda estão subindo e só entram no normal quando não há outros.
 */
export function scorePosts(posts: MinedPost[], now = Date.now()): ScoredPost[] {
  const scored: ScoredPost[] = [];
  for (const group of groupBy(posts, post => `${post.username} ${post.kind === "reel"}`).values()) {
    const byViews = group[0].kind === "reel" && group.filter(post => post.views).length >= group.length / 2;
    const value = (post: MinedPost) => byViews ? post.views : interactions(post);
    const known = group.filter(post => value(post) !== null).sort((a, b) => b.at - a.at);
    const settled = known.filter(post => now - post.at >= 2 * DAY);
    const base = settled.length >= ENOUGH ? settled : known;
    const size = Math.min(31, base.length);
    for (const post of group) {
      const own = value(post);
      if (own === null || base.length < ENOUGH) { scored.push({ ...post, times: null, usual: null }); continue; }
      const place = base.findIndex(other => other.at <= post.at);
      const start = Math.min(Math.max(0, (place < 0 ? base.length : place) - 15), base.length - size);
      const usual = Math.max(1, median(base.slice(start, start + size).map(other => value(other)!))!);
      scored.push({ ...post, usual, times: own / usual });
    }
  }
  return scored;
}

export type Period = "today" | "yesterday" | 7 | 15 | 30 | 90;
export type Sort = "rising" | "times" | "views" | "likes" | "comments" | "recent";
export type Length = "" | "15" | "30" | "60" | "more";
export type Filters = {
  period: Period; sort: Sort; kind: Kind | "all"; length: Length; minViews: number; viral: boolean; hideSent: boolean;
  /** Só o que chegou na última mineração. */
  fresh: boolean;
};

export const DEFAULT_FILTERS: Filters = { period: 30, sort: "rising", kind: "reel", length: "", minViews: 0, viral: false, hideSent: true, fresh: false };

/** Início e fim do período, no fuso de quem está vendo. */
export function periodRange(period: Period, now = Date.now()): [number, number] {
  const midnight = new Date(now).setHours(0, 0, 0, 0);
  if (period === "today") return [midnight, Infinity];
  if (period === "yesterday") return [new Date(midnight - DAY / 2).setHours(0, 0, 0, 0), midnight];
  return [now - period * DAY, Infinity];
}

const LENGTHS: Record<Exclude<Length, "">, [number, number]> = { 15: [0, 15], 30: [16, 30], 60: [31, 60], more: [61, Infinity] };

/** Visualizações por dia no ar: mostra o que está subindo agora, e não o que juntou números por meses. */
export const perDay = (post: MinedPost, now = Date.now()) => post.views === null ? null : post.views / Math.max(0.5, (now - post.at) / DAY);

export function selectPosts(posts: ScoredPost[], filters: Filters, runAt: number | null, now = Date.now()): ScoredPost[] {
  const [from, to] = periodRange(filters.period, now);
  const order: Record<Sort, (post: ScoredPost) => number | null> = {
    rising: post => perDay(post, now), times: post => post.times, views: post => post.views, likes: post => post.likes,
    comments: post => post.comments, recent: post => post.at,
  };
  const value = order[filters.sort];
  return posts.filter(post => {
    if (post.at < from || post.at >= to) return false;
    if (filters.kind !== "all" && post.kind !== filters.kind) return false;
    if (filters.length) {
      const [least, most] = LENGTHS[filters.length];
      if (post.seconds === null || post.seconds < least || post.seconds > most) return false;
    }
    if (filters.minViews && (post.views ?? 0) < filters.minViews) return false;
    if (filters.viral && (post.times ?? 0) < VIRAL) return false;
    if (filters.fresh && !isNew(post, runAt)) return false;
    return !(filters.hideSent && post.sentAt);
  }).sort((a, b) => (value(b) ?? -1) - (value(a) ?? -1) || b.at - a.at);
}
export const isNew = (post: MinedPost, runAt: number | null) => runAt !== null && post.foundAt >= runAt;

/** Uma leitura de criador vale por meio dia. */
const FRESH = DAY / 2;
/**
 * Quem ler nesta mineração. A maior parte vai para quem ainda não foi lido, começando pelos mais vistos na busca;
 * o resto, para quem já rendeu: vídeos enviados ao Fluxo e virais.
 */
export function pickCreators(profiles: MinedProfile[], posts: ScoredPost[], limit: number, now = Date.now()): MinedProfile[] {
  const own = groupBy(posts, post => post.username);
  const due = profiles.filter(profile => !profile.hidden && profile.problem !== "private" && profile.problem !== "missing"
    && (!profile.checkedAt || now - profile.checkedAt > FRESH));
  const worth = (profile: MinedProfile) => {
    const mine = own.get(profile.username) ?? [];
    return profile.checkedAt ? mine.filter(post => post.sentAt).length * 5 + mine.filter(post => (post.times ?? 0) >= VIRAL).length
      : Math.max(0, ...mine.map(post => post.views ?? 0));
  };
  const ranked = (list: MinedProfile[]) => list.map(profile => ({ profile, worth: worth(profile) })).sort((a, b) => b.worth - a.worth).map(item => item.profile);
  const unread = ranked(due.filter(profile => !profile.checkedAt)), known = ranked(due.filter(profile => profile.checkedAt));
  const forNew = Math.max(Math.ceil(limit * .6), limit - known.length);
  const first = unread.slice(0, forNew);
  return [...first, ...known.slice(0, limit - first.length)];
}

/** Quem aparece marcado ou citado pelos criadores já lidos, a começar por quem aparece em mais deles. */
export function pickPartners(profiles: MinedProfile[], posts: MinedPost[], limit: number): string[] {
  const known = new Set(profiles.map(profile => profile.username)), from = new Map<string, Set<string>>();
  for (const post of posts) for (const partner of post.partners) {
    if (!known.has(partner)) from.set(partner, (from.get(partner) ?? new Set()).add(post.username));
  }
  return [...from].sort((a, b) => b[1].size - a[1].size).slice(0, limit).map(([username]) => username);
}

/** Quanto os seguidores mudaram entre a primeira e a última leitura do período. */
export function growthOf(days: FollowerDay[], period: number, now = Date.now()): { percent: number; gained: number; days: number } | null {
  const inside = days.filter(day => now - Date.parse(day.day + "T12:00:00Z") <= (period + 1) * DAY).sort((a, b) => a.day.localeCompare(b.day));
  const first = inside[0], last = inside[inside.length - 1];
  const span = first ? Math.round((Date.parse(last.day) - Date.parse(first.day)) / DAY) : 0;
  if (span < 1 || !first.followers) return null;
  return { percent: (last.followers / first.followers - 1) * 100, gained: last.followers - first.followers, days: span };
}

export type ProfileStats = {
  profile: MinedProfile; posts: ScoredPost[]; views: number; recentViews: number; virals: number; usual: number | null;
  perWeek: number; engagement: number | null; growth: ReturnType<typeof growthOf>;
};
/** Números de cada perfil nos últimos 30 dias, só com os posts que já foram lidos. */
export function profileStats(profiles: MinedProfile[], posts: ScoredPost[], history: FollowerDay[], now = Date.now()): ProfileStats[] {
  const byProfile = groupBy(posts.filter(post => now - post.at <= 30 * DAY), post => post.username);
  const days = groupBy(history, day => day.username);
  return profiles.map(profile => {
    const own = [...byProfile.get(profile.username) ?? []].sort((a, b) => b.at - a.at);
    const engaged = own.map(interactions).filter((value): value is number => value !== null);
    // Uma leitura traz os posts mais recentes: em quem posta muito, eles não cobrem os 30 dias.
    const span = own.length ? Math.max(7, Math.min(30, Math.ceil((now - own[own.length - 1].at) / DAY))) : 30;
    return {
      profile, posts: own,
      views: sum(own.map(post => post.views)),
      recentViews: sum(own.filter(post => now - post.at <= 3 * DAY).map(post => post.views)),
      virals: own.filter(post => (post.times ?? 0) >= VIRAL).length,
      usual: median(own.filter(post => post.kind === "reel" && post.views).map(post => post.views!)),
      perWeek: own.length / span * 7,
      engagement: profile.followers && engaged.length ? median(engaged)! / profile.followers * 100 : null,
      growth: growthOf(days.get(profile.username) ?? [], 30, now),
    };
  });
}

export type Song = { id: string; title: string; artist: string; posts: number; profiles: number; views: number; times: number | null; best: ScoredPost };
export function rankSongs(posts: ScoredPost[]): Song[] {
  return [...groupBy(posts.filter(post => post.musicId && post.music), post => post.musicId)].map(([id, used]) => {
    const times = used.map(post => post.times).filter((value): value is number => value !== null);
    const best = [...used].sort((a, b) => (b.times ?? 0) - (a.times ?? 0) || (b.views ?? 0) - (a.views ?? 0))[0];
    return {
      id, title: best.music, artist: best.artist, posts: used.length, profiles: new Set(used.map(post => post.username)).size,
      views: sum(used.map(post => post.views)), times: times.length ? sum(times) / times.length : null, best,
    };
  });
}

export type Rate = { key: string; label: string; posts: number; rate: number };
const rateOf = (posts: ScoredPost[]) => posts.filter(post => post.times! >= VIRAL).length / posts.length * 100;
function rates(posts: ScoredPost[], groups: [key: string, label: string, inside: (post: ScoredPost) => boolean][]): Rate[] {
  return groups.flatMap(([key, label, inside]) => {
    const own = posts.filter(inside);
    return own.length ? [{ key, label, posts: own.length, rate: rateOf(own) }] : [];
  });
}
const hour = (post: ScoredPost) => new Date(post.at).getHours();
const between = (least: number, most: number) => (post: ScoredPost) => post.seconds !== null && post.seconds >= least && post.seconds <= most;
const WEEKDAYS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const PACES: [string, number, number][] = [
  ["Menos de 1 post por dia", 0, 1], ["1 a 2 posts por dia", 1, 2], ["2 a 4 posts por dia", 2, 4], ["4 posts por dia ou mais", 4, Infinity],
];
/** Um grupo com menos posts que isto não vira conclusão. */
export const SAMPLE = 15;

export type Strategy = ReturnType<typeof findStrategy>;
/** O que os posts que passaram do normal têm em comum no período. */
export function findStrategy(profiles: MinedProfile[], all: ScoredPost[], history: FollowerDay[], period: number, now = Date.now()) {
  const posts = all.filter(post => post.times !== null && now - post.at <= period * DAY);
  const overall = posts.length ? rateOf(posts) : 0;
  const times = rates(posts, [
    ["dawn", "Madrugada · 0h às 5h", post => hour(post) < 6], ["morning", "Manhã · 6h às 11h", post => hour(post) >= 6 && hour(post) < 12],
    ["afternoon", "Tarde · 12h às 17h", post => hour(post) >= 12 && hour(post) < 18], ["night", "Noite · 18h às 23h", post => hour(post) >= 18],
  ]);
  const lengths = rates(posts.filter(post => post.kind === "reel"), [
    ["7", "Até 7 s", between(0, 7)], ["15", "8 a 15 s", between(8, 15)], ["30", "16 a 30 s", between(16, 30)],
    ["60", "31 a 60 s", between(31, 60)], ["more", "Mais de 1 min", between(61, Infinity)],
  ]);
  const formats = rates(posts, [
    ["reel", "Reels", post => post.kind === "reel"], ["carousel", "Carrosséis", post => post.kind === "carousel"], ["photo", "Fotos", post => post.kind === "photo"],
  ]);
  const weekdays = rates(posts, [1, 2, 3, 4, 5, 6, 0].map(day => [String(day), WEEKDAYS[day], post => new Date(post.at).getDay() === day]));
  const hours = rates(posts, Array.from({ length: 24 }, (_, at) => [String(at), `${at}h`, post => hour(post) === at]));
  /** Só é "melhor" o que tem amostra e passa da média geral por mais do que o acaso costuma explicar. */
  const chance = (posts: number) => 1.28 * Math.sqrt(overall * (100 - overall) / posts);
  const best = (list: Rate[]) => list.filter(item => item.posts >= SAMPLE && item.rate - overall > chance(item.posts)).sort((a, b) => b.rate - a.rate)[0] ?? null;

  const days = groupBy(history, day => day.username), own = groupBy(all.filter(post => now - post.at <= period * DAY), post => post.username);
  const growing = profiles.flatMap(profile => {
    const growth = growthOf(days.get(profile.username) ?? [], period, now);
    const mine = own.get(profile.username) ?? [];
    if (!growth) return [];
    const oldest = Math.min(now, ...mine.map(post => post.at));
    const span = Math.max(1, Math.min(period, (now - oldest) / DAY));
    const seconds = mine.map(post => post.seconds).filter((value): value is number => value !== null);
    return [{ profile, growth, perDay: mine.length / span, seconds: median(seconds) }];
  }).sort((a, b) => b.growth.percent - a.growth.percent);
  const describe = (group: typeof growing) => ({
    size: group.length, growth: median(group.map(item => item.growth.percent)), perDay: median(group.map(item => item.perDay)),
    seconds: median(group.map(item => item.seconds).filter((value): value is number => value !== null)),
  });
  const top = Math.ceil(growing.length / 4);
  const paces = PACES.flatMap(([label, least, most]) => {
    const group = growing.filter(item => item.perDay >= least && item.perDay < most);
    return group.length >= 3 ? [{ label, profiles: group.length, growth: median(group.map(item => item.growth.percent))! }] : [];
  }).sort((a, b) => b.growth - a.growth);
  return {
    posts: posts.length, overall, times, lengths, formats, weekdays, hours,
    bestTime: best(times), bestLength: best(lengths), bestFormat: best(formats), bestDay: best(weekdays), bestPace: paces.length > 1 ? paces[0] : null,
    growing,
    // Com poucos perfis, "os que mais cresceram" e "os outros" não querem dizer nada.
    compare: growing.length >= 8 ? { top: describe(growing.slice(0, top)), rest: describe(growing.slice(top)) } : null,
  };
}

export function topHashtags(captions: string[], limit = 8): [string, number][] {
  const counts = new Map<string, number>();
  for (const caption of captions) for (const tag of new Set(caption.toLowerCase().match(/#[\p{L}\p{N}_]+/gu) ?? [])) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit);
}

export const MAX_WORDS = 12;
/** Palavras, hashtags, "@perfil" e links de perfil, separados por vírgula ou linha. */
export function parseNiche(text: string): string[] {
  const words = new Set<string>();
  for (const piece of text.split(/[,;\n]+/)) {
    const clean = piece.trim().replace(/\s+/g, " ").toLowerCase();
    const link = clean.match(/^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([a-z0-9._]{1,30})\/?(?:[?#].*)?$/);
    const word = link ? `@${link[1]}` : clean.replace(/^#/, "");
    if (/^@[a-z0-9._]{1,30}$/.test(word) || (word.length >= 2 && word.length <= 40 && !/[@/<>"\\]/.test(word))) words.add(word);
  }
  return [...words].slice(0, MAX_WORDS);
}
