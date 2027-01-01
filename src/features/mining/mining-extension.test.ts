import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const source = (name: string) => readFileSync(`extensions/tiktok-para-fluxo/${name}`, "utf8");
type Reader = { avancaPost: (media: unknown) => Record<string, unknown> | null; avancaLerPerfil: (name: string, options: object) => Promise<Record<string, unknown>> };
const { avancaPost, avancaLerPerfil } = new Function(`${source("minerar.js")}\nreturn { avancaPost, avancaLerPerfil };`)() as Reader;

const user = { pk: "77", username: "loja", full_name: "Loja", is_private: false, profile_pic_url: "https://cdn.test/a.jpg" };
const reel = (code: string, values = {}) => ({ code, media_type: 2, taken_at: 1_800_000_000, user, play_count: 500, like_count: 10, comment_count: 2, video_duration: 12.4, ...values });

describe("leitor de perfis da extensão", () => {
  const asked: string[] = [];
  let answers: Record<string, () => Response>;
  const json = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
  const read = (options = {}) => avancaLerPerfil("loja", { pages: 1, followers: false, wait: 0, ...options });
  beforeEach(() => {
    asked.length = 0;
    // O Chrome tem; o jsdom não.
    AbortSignal.timeout ??= () => new AbortController().signal;
    document.cookie = "ds_user_id=9";
    document.cookie = "csrftoken=abc";
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      const path = url.replace("https://www.instagram.com/api/v1/", "");
      asked.push(`${init.method} ${path}`);
      return answers[Object.keys(answers).find(key => path.startsWith(key))!]();
    }));
  });
  afterEach(() => { vi.unstubAllGlobals(); document.cookie = "ds_user_id=; max-age=0"; });

  it("resume a publicação sem levar o que não é preciso", () => {
    expect(avancaPost(reel("AAAAA", {
      like_and_view_counts_disabled: true, caption: { text: "Com @Amiga. e fale em contato@site.com #praia" },
      image_versions2: { candidates: [{ url: "g", width: 1080 }, { url: "m", width: 360 }, { url: "p", width: 150 }] },
      coauthor_producers: [{ username: "Dupla" }, { username: "fechada", is_private: true }],
      clips_metadata: { music_info: { music_asset_info: { audio_cluster_id: 5, title: "Som", display_artist: "Banda" } } },
    }))).toEqual({
      code: "AAAAA", kind: "reel", taken_at: 1_800_000_000, views: 500, likes: null, comments: 2, seconds: 12, slides: null,
      caption: "Com @Amiga. e fale em contato@site.com #praia", thumb: "m", music_id: "5", music: "Som", artist: "Banda", partners: ["loja", "dupla", "amiga"],
    });
    expect(avancaPost({ code: "BBBBB", media_type: 8, taken_at: 1, carousel_media: [{ image_versions2: { candidates: [{ url: "c", width: 400 }] } }, {}] }))
      .toMatchObject({ kind: "carousel", slides: 2, thumb: "c", views: null, likes: null });
    expect(avancaPost({ code: "X", media_type: 99, taken_at: 1 })).toBeNull();
  });

  it("lê as páginas pedidas, os seguidores e completa as visualizações que faltam", async () => {
    answers = {
      "feed/user/loja/username/?count=33&max_id=N": json({ items: [reel("CCCCC", { play_count: 0 }), reel("DDDDD", { user: { username: "outra" } })], more_available: true, next_max_id: "M" }),
      "feed/user/loja": json({ items: [reel("AAAAA")], user, more_available: true, next_max_id: "N" }),
      "users/77/info": json({ user: { follower_count: 1234, is_verified: true } }),
      "clips/user": json({ items: [{ media: { code: "CCCCC", play_count: 900 } }] }),
    };
    const found = await read({ pages: 2, followers: true });
    expect(found.profile).toEqual({ full_name: "Loja", avatar: "https://cdn.test/a.jpg", verified: true, followers: 1234 });
    expect((found.posts as { code: string; views: number }[]).map(post => [post.code, post.views])).toEqual([["AAAAA", 500], ["CCCCC", 900]]);
    expect(asked.map(path => path.split("?")[0])).toEqual(["GET feed/user/loja/username/", "GET feed/user/loja/username/", "GET users/77/info/", "POST clips/user/"]);
  });

  it("nunca devolve nada de um perfil privado, mesmo que o login siga a pessoa", async () => {
    answers = { "feed/user": json({ items: [reel("AAAAA")], user: { ...user, is_private: true } }) };
    expect(await read()).toEqual({ problem: "private" });
    answers = { "feed/user": json({ items: [reel("AAAAA", { user: { pk: "77", username: "loja" } })] }), "users/77": json({ user: { is_private: true } }) };
    expect(await read({ followers: true })).toEqual({ problem: "private" });
  });

  it("para quando o Instagram pede, e não confunde falta de login com perfil inexistente", async () => {
    answers = { "feed/user": json({}, 429) };
    expect(await read()).toEqual({ stop: "pause" });
    expect(asked).toHaveLength(1);
    answers = { "feed/user": json({ message: "checkpoint_required" }, 400) };
    expect(await read()).toEqual({ stop: "pause" });
    answers = { "feed/user": json({}, 404) };
    expect(await read()).toEqual({ problem: "missing" });
    document.cookie = "ds_user_id=; max-age=0";
    expect(await read()).toEqual({ stop: "login" });
    answers = { "feed/user": () => new Response("<html>", { status: 200 }) };
    expect(await read()).toEqual({ stop: "unavailable" });
    answers = { "feed/user": json({ items: "outro formato" }) };
    expect(await read()).toEqual({ problem: "changed" });
  });

  it("guarda o que já leu se o pedido de pausa vier no meio", async () => {
    answers = { "feed/user": json({ items: [reel("AAAAA")], user }), "users/77": json({}, 429) };
    expect(await read({ followers: true })).toMatchObject({ stop: "pause", posts: [{ code: "AAAAA" }], profile: { full_name: "Loja" } });
  });
});

/** Chrome de mentira, só com o que o background usa. */
function start(result: unknown, tabs = [{ id: 7, url: "https://www.instagram.com/", status: "complete", active: false }]) {
  const store: Record<string, Record<string, unknown>> = { local: {}, session: {} };
  const area = (name: string) => ({
    get: async (keys: string | string[]) => Object.fromEntries([keys].flat().filter(key => key in store[name]).map(key => [key, store[name][key]])),
    set: async (values: object) => { Object.assign(store[name], values); },
    remove: async (keys: string | string[]) => { [keys].flat().forEach(key => delete store[name][key]); },
  });
  let listen: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void = () => {};
  const event = { addListener: () => {} };
  const executeScript = vi.fn(async (options: { files?: string[]; args?: unknown[] }) => options.files ? [] : [{ result }]);
  const chrome = {
    runtime: { onMessage: { addListener: (listener: typeof listen) => { listen = listener; } }, onInstalled: event, onStartup: event, getPlatformInfo: () => {}, sendMessage: async () => ({}) },
    storage: { local: area("local"), session: area("session") },
    tabs: {
      query: vi.fn(async () => tabs.filter(tab => tab.url.startsWith("https://www.instagram.com"))), get: async (id: number) => tabs.find(tab => tab.id === id),
      create: vi.fn(async ({ url }: { url: string }) => { const tab = { id: 50 + tabs.length, url, status: "complete", active: false }; tabs.push(tab); return tab; }),
      remove: vi.fn(async (id: number) => { tabs.splice(tabs.findIndex(tab => tab.id === id), 1); }), onRemoved: event, onUpdated: event, sendMessage: async () => {},
    },
    scripting: { executeScript }, action: { onClicked: event, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
    contextMenus: { removeAll: () => {}, create: () => {}, onClicked: event }, windows: { update: async () => {} }, alarms: { create: () => {}, onAlarm: event },
  };
  // Sem espera entre perfis, para o teste ser rápido.
  new Function("chrome", source("background.js").replace(/gap: \d+/, "gap: 0"))(chrome);
  const ask = (message: object, url = "https://xn--avana-1ra.online/avanca/minerar") =>
    new Promise<Record<string, unknown>>(resolve => listen(message, { url, tab: { id: 1, url } }, value => resolve(value as Record<string, unknown>)));
  return { ask, store, chrome, executeScript, tabs };
}

describe("ritmo e limites da leitura", () => {
  const read = { type: "ler_perfil", username: "Loja", pages: 9, followers: true };

  it("lê na aba aberta do Instagram e devolve o resultado", async () => {
    const { ask, executeScript, chrome } = start({ profile: {}, posts: [] });
    expect(await ask(read)).toEqual({ profile: {}, posts: [] });
    expect(executeScript.mock.calls.map(([options]) => options)).toMatchObject([
      { target: { tabId: 7 }, files: ["minerar.js"] }, { target: { tabId: 7 }, args: ["loja", { pages: 1, followers: true }] },
    ]);
    expect(chrome.tabs.create).not.toHaveBeenCalled();
  });

  it("só atende a página da Avança e nomes válidos", async () => {
    const { ask, executeScript } = start({ posts: [] });
    expect(await ask(read, "https://site.test/")).toEqual({});
    expect(await ask({ ...read, username: "loja/../x" })).toEqual({ problem: "missing" });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("depois de um pedido de pausa não consulta mais o Instagram por uma hora", async () => {
    const { ask, executeScript } = start({ stop: "pause" });
    const first = await ask(read);
    expect(first.stop).toBe("pause");
    expect(first.until as number).toBeGreaterThan(Date.now() + 3_500_000);
    executeScript.mockClear();
    expect(await ask(read)).toEqual({ stop: "pause", until: first.until });
    expect(executeScript).not.toHaveBeenCalled();
  });

  it("respeita o limite do dia e recomeça no dia seguinte", async () => {
    const { ask, store } = start({ posts: [] });
    store.local.reading = { day: new Date().toDateString(), count: 250, last: 0, until: 0 };
    expect(await ask(read)).toEqual({ stop: "limit" });
    store.local.reading = { day: "ontem", count: 250, last: 0, until: 0 };
    expect(await ask(read)).toEqual({ posts: [] });
    expect(store.local.reading).toMatchObject({ count: 1 });
  });

  it("abre uma aba só para a leitura e fecha no fim, sem tocar nas da pessoa", async () => {
    const { ask, chrome, tabs } = start({ posts: [] }, []);
    await ask(read);
    expect(chrome.tabs.create).toHaveBeenCalledWith({ url: "https://www.instagram.com/", active: false, pinned: true });
    await ask({ type: "ler_fim" });
    expect(tabs).toHaveLength(0);
    const other = start({ posts: [] });
    await other.ask(read);
    await other.ask({ type: "ler_fim" });
    expect(other.tabs).toHaveLength(1);
  });
});
