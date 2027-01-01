import { describe, expect, it } from "vitest";
import {
  DAY, findStrategy, growthOf, parseNiche, periodRange, pickCreators, pickPartners, profileStats, rankSongs, scorePosts, selectPosts, topHashtags,
  type Filters, type FollowerDay, type MinedPost, type MinedProfile,
} from "./analysis";
import { age, timesText } from "./format";

const now = new Date(2027, 0, 20, 15).getTime();
let serial = 0;
const post = (values: Partial<MinedPost> = {}): MinedPost => ({
  code: `C${serial++}`, username: "loja", kind: "reel", at: now - 5 * DAY, views: 1000, likes: 100, comments: 10, seconds: 12, slides: null,
  musicId: "", music: "", artist: "", partners: [], sentAt: null, foundAt: now, ...values,
});
const profile = (username: string, values: Partial<MinedProfile> = {}): MinedProfile => ({
  username, name: "", avatar: "", verified: false, followers: 1000, hidden: false, problem: "", checkedAt: now, followersAt: now, ...values,
});
const many = (amount: number, values: (n: number) => Partial<MinedPost>) => Array.from({ length: amount }, (_, n) => post(values(n)));
const filters: Filters = { period: 30, sort: "times", kind: "all", length: "", minViews: 0, viral: false, hideSent: false, fresh: false };

describe("comparação com o normal do perfil", () => {
  it("compara Reels por views e fotos por curtidas, cada perfil com ele mesmo", () => {
    const scored = scorePosts([
      ...many(6, () => ({})), post({ code: "ALTO", views: 8000 }),
      ...many(6, () => ({ kind: "photo", views: null })), post({ code: "FOTO", kind: "photo", views: null, likes: 540, comments: 10 }),
      ...many(6, () => ({ username: "grande", views: 90000 })), post({ code: "GRANDE", username: "grande", views: 90000 }),
    ], now);
    const times = (code: string) => scored.find(item => item.code === code)!.times;
    expect(times("ALTO")).toBe(8);
    expect(times("FOTO")).toBe(5);
    expect(times("GRANDE")).toBe(1);
  });

  it("posts de hoje não puxam o normal para baixo", () => {
    const scored = scorePosts([...many(5, () => ({})), ...many(9, () => ({ at: now - 3600_000, views: 10 })), post({ code: "NOVO", at: now - 7200_000, views: 2000 })], now);
    expect(scored.find(item => item.code === "NOVO")).toMatchObject({ usual: 1000, times: 2 });
  });

  it("não inventa um número com poucos posts, curtidas ocultas ou sem visualizações", () => {
    expect(scorePosts(many(4, () => ({})), now).every(item => item.times === null)).toBe(true);
    const hidden = scorePosts([...many(6, () => ({ kind: "carousel", views: null })), post({ code: "OCULTO", kind: "carousel", views: null, likes: null })], now);
    expect(hidden.find(item => item.code === "OCULTO")!.times).toBeNull();
    // Sem views na leitura, os Reels são comparados por curtidas e comentários.
    expect(scorePosts([...many(6, () => ({ views: null })), post({ code: "X", views: null, likes: 210 })], now).find(item => item.code === "X")!.times).toBe(2);
  });

  it("num perfil que cresceu, os posts antigos não distorcem os novos", () => {
    const scored = scorePosts([
      ...many(40, n => ({ at: now - (50 + n) * DAY, views: 100 })), ...many(40, n => ({ at: now - (3 + n) * DAY, views: 10000 })),
    ], now);
    expect(scored.filter(item => item.times! >= 3)).toHaveLength(0);
  });
});

describe("filtros", () => {
  const posts = scorePosts([
    ...many(6, () => ({})), post({ code: "VIRAL", views: 9000, seconds: 20, foundAt: now - DAY }), post({ code: "ENVIADO", views: 5000, sentAt: now }),
    post({ code: "HOJE", at: now - 3600_000, views: 500 }), post({ code: "ONTEM", at: now - DAY, views: 700 }),
    post({ code: "OUTRA", username: "outra", kind: "carousel", views: null }),
  ], now);
  const codes = (changes: Partial<Filters>) => selectPosts(posts, { ...filters, ...changes }, now - 1000, now).map(item => item.code);

  it("separa por período no dia de quem vê", () => {
    expect(codes({ period: "today" })).toEqual(["HOJE"]);
    expect(codes({ period: "yesterday" })).toEqual(["ONTEM"]);
    expect(periodRange("yesterday", now)[1] - periodRange("yesterday", now)[0]).toBe(DAY);
  });
  it("ordena e combina os filtros", () => {
    expect(codes({}).slice(0, 2)).toEqual(["VIRAL", "ENVIADO"]);
    expect(codes({ viral: true, hideSent: true })).toEqual(["VIRAL"]);
    expect(codes({ length: "30" })).toEqual(["VIRAL"]);
    expect(codes({ minViews: 5000 })).toEqual(["VIRAL", "ENVIADO"]);
    expect(codes({ fresh: true, minViews: 5000 })).toEqual(["ENVIADO"]);
    expect(codes({ kind: "carousel" })).toEqual(["OUTRA"]);
    expect(codes({ sort: "recent" })[0]).toBe("HOJE");
    // 9 mil em cinco dias perdem para 2 mil em duas horas.
    const quick = scorePosts([post({ code: "LENTO", views: 9000 }), post({ code: "RAPIDO", at: now - 7200_000, views: 2000 })], now);
    expect(selectPosts(quick, { ...filters, sort: "rising" }, null, now).map(item => item.code)).toEqual(["RAPIDO", "LENTO"]);
  });
});

describe("criadores", () => {
  const day = (username: string, daysAgo: number, followers: number): FollowerDay => ({ username, day: new Date(now - daysAgo * DAY).toISOString().slice(0, 10), followers });

  it("soma só os 30 dias e mede o crescimento entre a primeira e a última leitura", () => {
    const posts = scorePosts([...many(6, n => ({ at: now - (4 + n) * DAY })), post({ at: now - DAY, views: 4000 }), post({ at: now - 60 * DAY, views: 99999 })], now);
    const [stats] = profileStats([profile("loja")], posts, [day("loja", 10, 1000), day("loja", 0, 1200), day("loja", 80, 5)], now);
    expect(stats).toMatchObject({ views: 10000, recentViews: 4000, virals: 1, usual: 1000, engagement: 11 });
    expect(stats.growth).toMatchObject({ gained: 200, days: 10 });
    expect(stats.growth!.percent).toBeCloseTo(20);
    expect(growthOf([day("loja", 0, 1200)], 30, now)).toBeNull();
  });

  it("lê primeiro quem a busca trouxe e reserva lugar para quem já rendeu", () => {
    const old = now - 2 * DAY;
    const posts = scorePosts([
      post({ username: "novo1", views: 10 }), post({ username: "novo2", views: 9000 }), post({ username: "rendeu", sentAt: now }), post({ username: "comum" }),
    ], now);
    const profiles = [
      profile("novo1", { checkedAt: null }), profile("novo2", { checkedAt: null }), profile("novo3", { checkedAt: null }), profile("comum", { checkedAt: old }),
      profile("rendeu", { checkedAt: old }), profile("hoje"), profile("fechado", { checkedAt: old, problem: "private" }), profile("recusado", { checkedAt: null, hidden: true }),
    ];
    const pick = (limit: number) => pickCreators(profiles, posts, limit, now).map(item => item.username);
    expect(pick(3)).toEqual(["novo2", "novo1", "rendeu"]);
    expect(pick(20)).toEqual(["novo2", "novo1", "novo3", "rendeu", "comum"]);
  });

  it("chega a novos criadores por quem é citado, menos os já conhecidos ou recusados", () => {
    const posts = [post({ partners: ["nova", "recusada", "uma"] }), post({ username: "outra", partners: ["nova", "loja"] }), post({ partners: ["uma"] })];
    const profiles = [profile("loja"), profile("outra"), profile("recusada", { hidden: true })];
    expect(pickPartners(profiles, posts, 5)).toEqual(["nova", "uma"]);
    expect(pickPartners(profiles, posts, 1)).toEqual(["nova"]);
    expect(pickPartners(profiles, posts, 0)).toEqual([]);
  });

  it("entende palavras, hashtags, @perfis e links", () => {
    expect(parseNiche("Modelo  Biquíni, #praia; @Loja.Um\nhttps://www.instagram.com/tres/?hl=pt, praia, x, https://site.com/a, @não vale"))
      .toEqual(["modelo biquíni", "praia", "@loja.um", "@tres"]);
    expect(parseNiche(Array.from({ length: 20 }, (_, n) => `palavra${n}`).join())).toHaveLength(12);
  });
});

describe("músicas e estratégias", () => {
  it("junta os posts da mesma música", () => {
    const posts = scorePosts([...many(6, () => ({})), post({ musicId: "1", music: "Som", artist: "Banda", views: 3000, code: "A" }), post({ musicId: "1", music: "Som", views: 1000 })], now);
    expect(rankSongs(posts)).toMatchObject([{ id: "1", title: "Som", posts: 2, profiles: 1, views: 4000, times: 2, best: { code: "A" } }]);
  });

  it("só chama de melhor o que tem amostra e passa da média", () => {
    const at = (daysAgo: number, hours: number) => { const date = new Date(now - daysAgo * DAY); date.setHours(hours, 0, 0, 0); return date.getTime(); };
    const posts = scorePosts([
      ...many(20, n => ({ at: at(3 + n, 2), views: n < 8 ? 9000 : 1000 })), ...many(30, n => ({ at: at(3 + n % 25, 14) })),
      ...many(3, n => ({ at: at(3 + n, 9), views: 9000 })),
    ], now);
    const found = findStrategy([profile("loja")], posts, [], 30, now);
    expect(found.bestTime).toMatchObject({ key: "dawn", posts: 20, rate: 40 });
    expect(found.times.find(item => item.key === "morning")).toMatchObject({ posts: 3, rate: 100 });
    // Os de 9h são 100% virais, mas são só 3; os da tarde não passam da média.
    expect(found.bestPace).toBeNull();
    expect(found.bestFormat).toBeNull();
    expect(found.compare).toBeNull();
  });

  it("compara quem mais cresceu com os outros", () => {
    const names = Array.from({ length: 8 }, (_, n) => `p${n}`);
    const history = names.flatMap((username, n) => [{ username, day: "2027-01-05", followers: 1000 }, { username, day: "2027-01-20", followers: 1000 + n * 100 }]);
    const posts = scorePosts(names.flatMap((username, n) => many(n >= 6 ? 20 : 6, k => ({ username, at: now - (k % 10 + 1) * DAY }))), now);
    const found = findStrategy(names.map(name => profile(name)), posts, history, 30, now);
    expect(found.growing[0].profile.username).toBe("p7");
    expect(found.compare).toMatchObject({ top: { size: 2, perDay: 2 }, rest: { size: 6 } });
    expect(found.compare!.top.growth).toBeCloseTo(65);
  });

  it("conta cada hashtag uma vez por post e formata os números", () => {
    expect(topHashtags(["#Praia #praia #verão", "sol #praia"])).toEqual([["#praia", 2], ["#verão", 1]]);
    expect([timesText(2.96), timesText(40.7)]).toEqual(["2,9x", "40x"]);
    expect([age(now - 30_000, now), age(now - 3600_000, now), age(now - 3 * DAY, now)]).toEqual(["agora", "há 1 hora", "há 3 dias"]);
  });
});
