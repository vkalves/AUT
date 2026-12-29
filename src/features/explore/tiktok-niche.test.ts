import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanNiche, findHashtags, hashtagVideos, nicheTiming, pickHashtags, rankProfiles, selectVideos, type NicheVideo } from "./tiktok-niche";
import { loadNiches, saveNiches } from "./saved-niches";

const now = Date.UTC(2026, 11, 29);
const DAY = 86400000;
const make = (id: string, changes: Partial<NicheVideo> = {}): NicheVideo => ({
  id, caption: "", covers: [], country: "BR", postedAt: now - 10 * DAY, seconds: 10, views: 1000, likes: 10, comments: 0, shares: 0,
  author: { handle: "loja", name: "Loja", avatar: "" }, ...changes,
});
const tag = (name: string, views: number) => ({ id: "1", name, views });
const names = (niche: string, ...found: [string, number][]) => pickHashtags(niche, found.map(([name, views]) => tag(name, views))).map(item => item.name);
const signal = () => new AbortController().signal;
const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const timing = { ...nicheTiming };

beforeEach(() => { Object.assign(nicheTiming, { gap: 0, retries: [0, 0] }); });
afterEach(() => { Object.assign(nicheTiming, timing); vi.unstubAllGlobals(); localStorage.clear(); });

it("escolhe as maiores hashtags do nicho e deixa de fora as de outro assunto ou idioma", () => {
  expect(names("Receitas fáceis", ["receitafaceis", 54], ["receitasfaceis", 13966], ["receitasfáceis", 1426], ["comida", 99999]))
    .toEqual(["receitasfaceis", "receitasfáceis", "receitafaceis"]);
  expect(names("maquiagem para pele madura", ["maquillajeparapielesmaduras", 900], ["maquiagemparapelemadura", 3], ["maquiagempelemadura", 95]))
    .toEqual(["maquiagemparapelemadura", "maquiagempelemadura"]);
  expect(names("barbearia", ["barberia", 48595], ["barbearia", 13699], ["barbearia💈", 36], ["barbearias", 440]))
    .toEqual(["barbearia", "barbearias", "barbearia💈"]);
  // Sem nenhuma parecida, usa o que o TikTok sugeriu.
  expect(names("zzz", ["outra", 5])).toEqual(["outra"]);
  expect(cleanNiche("  #renda   #extra ")).toBe("renda extra");
});

it("filtra por data e país e ordena por cada critério", () => {
  const list = [
    make("a", { views: 5000, postedAt: now - 100 * DAY, likes: 50 }),
    make("b", { views: 4000, postedAt: now - 2 * DAY, likes: 40 }),
    make("c", { views: 2000, postedAt: now - 1 * DAY, likes: 900 }),
    make("d", { views: 9000, postedAt: now - 3 * DAY, country: "US" }),
    make("e", { views: 10, postedAt: now, likes: 10 }),
  ];
  const ids = (period: 7 | 0, brazil: boolean, sort: "views" | "rising" | "engagement" | "recent") =>
    selectVideos(list, { period, brazil, sort }, now).map(video => video.id).join("");
  expect(ids(0, false, "views")).toBe("dabce");
  expect(ids(7, true, "views")).toBe("bce");
  expect(ids(0, true, "rising")).toBe("bcae");
  expect(ids(0, true, "engagement")).toBe("cab");
  expect(ids(7, true, "recent")).toBe("ecb");
});

it("junta os vídeos do mesmo perfil e ordena por visualizações", () => {
  const other = { handle: "outra", name: "Outra", avatar: "" };
  const ranked = rankProfiles([make("a", { views: 10 }), make("b", { views: 15, author: other }), make("c", { views: 20 })]);
  expect(ranked.map(profile => [profile.handle, profile.views, profile.videos.map(video => video.id).join("")]))
    .toEqual([["loja", 30, "ca"], ["outra", 15, "b"]]);
});

it("lê os vídeos e descarta itens e imagens que não são do TikTok", async () => {
  const good = {
    video_id: "7687993713334701333", region: "BR", title: " Bolo ", create_time: 1790000529, duration: 29, play_count: 36507,
    digg_count: 1299, comment_count: 11, share_count: 595, origin_cover: "https://evil.test/a.jpg", cover: "https://p16-common-sign.tiktokcdn-us.com/a.webp",
    author: { unique_id: "receitas.br", nickname: "", avatar: "javascript:alert(1)" },
  };
  const request = vi.fn(async () => answer({ code: 0, data: { videos: [good, { ...good, video_id: "x" }, { ...good, author: { unique_id: "a/../b" } }, null], cursor: 20, hasMore: true } }));
  vi.stubGlobal("fetch", request);
  const page = await hashtagVideos(tag("bolo", 1), 0, signal());
  expect(page.next).toBe(20);
  expect(page.videos).toEqual([{
    id: good.video_id, caption: "Bolo", covers: ["https://p16-common-sign.tiktokcdn-us.com/a.webp"], country: "BR", postedAt: 1790000529000, seconds: 29,
    views: 36507, likes: 1299, comments: 11, shares: 595, author: { handle: "receitas.br", name: "receitas.br", avatar: "" },
  }]);
  expect((request.mock.calls as unknown as [string, RequestInit][])[0][1]).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
});

it("espera quando o limite gratuito é atingido e desiste depois das tentativas", async () => {
  const limited = () => answer({ code: -1, msg: "Free Api Limit: 1 request/second." });
  const request = vi.fn().mockImplementationOnce(async () => limited())
    .mockImplementation(async () => answer({ code: 0, data: { challenge_list: [{ id: "9", cha_name: "bolo", view_count: 7 }] } }));
  vi.stubGlobal("fetch", request);
  expect(await findHashtags("bolo", signal())).toEqual([{ id: "9", name: "bolo", views: 7 }]);
  expect(request).toHaveBeenCalledTimes(2);
  vi.stubGlobal("fetch", vi.fn(async () => limited()));
  await expect(findHashtags("bolo", signal())).rejects.toThrow("busy");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>", { status: 403 })));
  await expect(findHashtags("bolo", signal())).rejects.toThrow("failed");
});

it("guarda os nichos por conta e ignora dados estragados", () => {
  saveNiches("a", ["receitas"]);
  expect(loadNiches("a")).toEqual(["receitas"]);
  expect(loadNiches("b")).toEqual([]);
  localStorage.setItem("avanca.nichos.a", "{");
  expect(loadNiches("a")).toEqual([]);
});
