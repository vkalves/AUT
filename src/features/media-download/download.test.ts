// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import site from "../../../worker.mjs";
import { getTikTokVideo, validateMP4 } from "./client";
import { extractMediaLinks } from "./links";
import { BUSY_MESSAGE, HD_MESSAGE, MAX_VIDEO_BYTES, parseTikTokLink } from "./tiktok";
import { providerVideo } from "./tikwm";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "mock", user: { id: "owner" } } } }) } },
}));
const id = "7106594312292453675";
const videoUrl = "https://www.tiktok.com/@demo/video/" + id;
const mediaUrl = "https://v16-webapp.tiktokcdn.com/path.mp4?signature=xyz";
const env = { VITE_AWS_API_URL: "https://app.example.test", VITE_AWS_COGNITO_CLIENT_ID: "public-client" };
const endpoint = "https://example.test/api/download-tiktok";
const auth = () => Response.json({ account_status: "approved" });
const request = (link = videoUrl, query = "") => site.fetch(new Request(endpoint + query, {
  method: "POST", headers: { Authorization: "Bearer mock" }, body: link,
}), env);
const mp4 = new Uint8Array(["ftyp","moov","mdat"].flatMap(type => [0,0,0,12,...new TextEncoder().encode(type),0,0,0,0]));
const media = () => new Response(mp4, { headers: { "content-type": "video/mp4", "content-length": String(mp4.length) } });
const fakeNetwork = (...responses: Response[]) => {
  const fn = vi.fn(async (_url: string, _init?: RequestInit) => {
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return next;
  });
  vi.stubGlobal("fetch", fn);
  return fn;
};
afterEach(() => vi.unstubAllGlobals());

describe("TikWM", () => {
  const info = (play = "/video/media/play/" + id, key = id) =>
    Response.json({code:0,data:{id:key,play}});
  it.each(["https://tiktok.com.evil.test/@a/video/"+id, "https://www.tiktok.com:8000/@a/video/"+id,
    "https://www.tiktok.com@evil.example/@a/video/"+id, "https://www.tiktok.com/@user", "https://tiktok.com/@a/photo/"+id,
    "https://localhost/", "https://127.0.0.1", "http://www.tiktok.com/@a/video/"+id, videoUrl+" "+videoUrl])(
    "rejects %s before the first fetch", async link => {
      const net = fakeNetwork();
      expect((await request(link)).status).toBe(400);
      expect(net).not.toHaveBeenCalled();
    });
  it("prefere a versão HD em qualquer duração, salvo acima do limite de tamanho", () => {
    const link = { url: "https://www.tiktok.com/@x/video/" + id, id };
    const urls = (extra: object) => providerVideo({ code: 0, data: { id, play: "/p.mp4", hdplay: "/hd.mp4", ...extra } }, link)
      .urls.map(url => new URL(url).pathname);
    expect(urls({ duration: 300 })).toEqual(["/hd.mp4", "/p.mp4"]);
    expect(urls({ hd_size: 101 * 1024 * 1024 })).toEqual(["/p.mp4", "/hd.mp4"]);
  });

  it("sabe quando a HD é mesmo maior, quando não há maior e quando o TikWM não a trouxe", () => {
    const read = (extra: object) => {
      const { urls, version } = providerVideo({ code: 0, data: { id, play: "/p.mp4", size: 500, ...extra } }, parseTikTokLink(videoUrl));
      return [version, urls.map(url => new URL(url).pathname)];
    };
    expect(read({ hdplay: "/hd.mp4", hd_size: 900 })).toEqual(["hd", ["/hd.mp4", "/p.mp4"]]);
    // Um vídeo publicado em 1080p pode ter a HD mais leve que a comum.
    expect(read({ hdplay: "/hd.mp4", hd_size: 400 })).toEqual(["hd", ["/hd.mp4", "/p.mp4"]]);
    expect(read({ hdplay: "/hd.mp4", hd_size: 500 })[0]).toBe("only");
    expect(read({ hdplay: "/p.mp4" })[0]).toBe("only");
    expect(read({})).toEqual(["missing", ["/p.mp4"]]);
    expect(read({ hdplay: "https://fake.test/hd.mp4" })[0]).toBe("missing");
  });
  it("só usa a versão com marca d'água se não houver outra", () => {
    const paths = (data: object) => providerVideo({ code: 0, data: { id, wmplay: "/wm.mp4", ...data } }, parseTikTokLink(videoUrl)).urls.map(url => new URL(url).pathname);
    expect(paths({ play: "/p.mp4" })).toEqual(["/p.mp4"]);
    expect(paths({})).toEqual(["/wm.mp4"]);
  });

  it("requires a POST and an approved account", async () => {
    const net = fakeNetwork(Response.json({account_status:"pending"}));
    expect((await site.fetch(new Request(endpoint),env)).status).toBe(405);
    expect((await site.fetch(new Request(endpoint,{method:"POST"}),env)).status).toBe(401);
    expect((await request()).status).toBe(403);
    expect(net).toHaveBeenCalledTimes(1);
  });
  it("does not follow login redirects or forward the token beyond the access check",async()=>{
    const net = fakeNetwork(Response.redirect("https://example.test/auth"));
    expect((await request()).status).toBe(503);
    expect(net).toHaveBeenCalledTimes(1);
    expect(net.mock.calls[0][1]?.redirect).toBe("manual");
  });
  it("rejects oversized, truncated and non-video responses",async()=>{
    const headers = { "Content-Type":"video/mp4" };
    fakeNetwork(auth(),info(),new Response(mp4,{headers:{...headers,"content-length":String(MAX_VIDEO_BYTES+1)}}));
    expect((await request()).status).toBe(413);
    fakeNetwork(auth(),info(),new Response(mp4,{headers:{...headers,"content-length":"32000"}}));
    await expect((await request()).arrayBuffer()).rejects.toThrow();
    fakeNetwork(auth(),info(),new Response("login"));
    expect((await request()).status).toBe(422);
  });
  it("handles rate limits and prevents unbounded redirects",async()=>{
    fakeNetwork(auth(),new Response("",{status:429}));
    expect((await request()).status).toBe(429);
    const net = fakeNetwork(auth(),info(),...Array.from({length:6},()=>Response.redirect(mediaUrl)));
    expect((await request()).ok).toBe(false);
    expect(net).toHaveBeenCalledTimes(6);
  });
  it("rejects malformed or incomplete MP4 before either action",async()=>{
    for (const bytes of [mp4.slice(0,-1),mp4.slice(12),mp4.slice(0,24),new Uint8Array(24)]) {
      await expect(validateMP4(new Blob([bytes]))).rejects.toThrow("incompleto");
    }
  });
  it.each([videoUrl,"https://vt.tiktok.com/ZSkabcd/","https://vm.tiktok.com/a1234/","https://www.tiktok.com/t/ab123/"])(
    "consulta somente o TikWM para %s", async link => {
      const net = fakeNetwork(auth(),info(),media());
      const response = await request("Veja " + link + "?tracking=x");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp4);
      const target = new URL(net.mock.calls[1][0]);
      expect(target.origin + target.pathname).toBe("https://www.tikwm.com/api/");
      expect(target.searchParams.get("url")).toBe(parseTikTokLink(link).url);
      expect(net).toHaveBeenCalledTimes(3);
    });
  it("não consulta a página do TikTok quando o TikWM falha", async () => {
    const net = fakeNetwork(auth(),Response.json({code:-1}));
    expect(await (await request()).json()).toEqual({error:"provider_unavailable"});
    expect(net).toHaveBeenCalledTimes(2);
  });
  it("respeita o limite de consultas sem repetir a busca no servidor", async () => {
    for (const responses of [[new Response(null, {status:429})], [info(), new Response(null, {status:429})]]) {
      const net = fakeNetwork(...responses);
      await expect(getTikTokVideo(videoUrl, "owner", new AbortController().signal, vi.fn())).rejects.toThrow("limitou");
      expect(net).toHaveBeenCalledTimes(responses.length);
    }
  });
  it("busca pelo navegador sem cookies, credenciais, rastreamento ou referer",async()=>{
    const net = fakeNetwork(info(),media());
    const file = await getTikTokVideo(videoUrl+"?track=abc","owner",new AbortController().signal,vi.fn());
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(mp4);
    expect(new URL(net.mock.calls[0][0]).searchParams.get("url")).toBe(videoUrl);
    for(const [url,init] of net.mock.calls){
      expect(new URL(url).hostname).toBe("www.tikwm.com");
      expect(init).toMatchObject({credentials:"omit",referrerPolicy:"no-referrer",redirect:"error"});
      expect(new Headers(init?.headers).has("Authorization")).toBe(false);
    }
  });
  it("tenta pelo Worker se o navegador rejeitar a consulta externa",async()=>{
    const net = fakeNetwork(auth(),info(),Response.redirect(mediaUrl),media());
    vi.stubGlobal("fetch",(url:string, init:RequestInit)=>url.startsWith("/api/download-tiktok")
      ? site.fetch(new Request(new URL(url,endpoint),init),env)
      : url.startsWith("https://www.tikwm.com/api/") && init.credentials === "omit"
      ? Promise.reject(new TypeError("CORS")) : net(url,init));
    const file = await getTikTokVideo(videoUrl,"owner",new AbortController().signal,vi.fn());
    expect(file.size).toBe(mp4.length);
    expect(net.mock.calls[3][0]).toBe(mediaUrl);
    for(const [,init] of net.mock.calls.slice(1)) expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });
  it("recusa outro vídeo, endereço não confiável, redirecionamento externo ou conta bloqueada",async()=>{
    for (const row of [info("https://tikwm.com.fake.test/v"),info(mediaUrl,"7777777777777777777")]) {
      const net = fakeNetwork(auth(),row);
      expect((await request()).ok).toBe(false);
      expect(net).toHaveBeenCalledTimes(2);
    }
    const net = fakeNetwork(auth(),info(),Response.redirect("https://fake.test/"));
    expect((await request()).ok).toBe(false);
    expect(net).toHaveBeenCalledTimes(3);
    const denied = fakeNetwork(Response.json({account_status:"pending"}));
    expect((await request()).status).toBe(403);
    expect(denied).toHaveBeenCalledTimes(1);
  });
});

describe("vários de uma vez", () => {
  it("junta os links de vídeo do TikTok de um texto colado, sem repetir", () => {
    const text = `veja ${videoUrl}?is_copy=1, ${videoUrl} e https://vm.tiktok.com/a1234/ https://www.tiktok.com/@user https://example.test`;
    expect(extractMediaLinks(text)).toEqual([videoUrl, "https://vm.tiktok.com/a1234/"]);
  });
  it("reconhece o aviso de limite do TikWM, que vem numa resposta 200", () => {
    expect(() => providerVideo({ code: -1, msg: "Free Api Limit: 1 request/second." }, parseTikTokLink(videoUrl))).toThrow("busy");
    expect(() => providerVideo({ code: -1, msg: "Url parsing is failed!" }, parseTikTokLink(videoUrl))).toThrow("provider_unavailable");
  });
});

describe("limite avisado dentro da resposta", () => {
  it("não gasta uma segunda consulta pelo Worker", async () => {
    const net = fakeNetwork(Response.json({ code: -1, msg: "Free Api Limit: 1 request/second." }));
    await expect(getTikTokVideo(videoUrl, "owner", new AbortController().signal, () => {})).rejects.toThrow(BUSY_MESSAGE);
    expect(net).toHaveBeenCalledTimes(1);
  });
});

describe("a HD nunca é trocada por uma versão menor sem avisar", () => {
  const box = (type: string, ...parts: Uint8Array[]) => {
    const size = 8 + parts.reduce((total, part) => total + part.length, 0);
    const bytes = new Uint8Array(size);
    new DataView(bytes.buffer).setUint32(0, size);
    bytes.set(new TextEncoder().encode(type), 4);
    parts.reduce((at, part) => { bytes.set(part, at); return at + part.length; }, 8);
    return bytes;
  };
  const sized = (width: number, height: number) => {
    const tkhd = new Uint8Array(84);
    new DataView(tkhd.buffer).setUint32(76, width << 16);
    new DataView(tkhd.buffer).setUint32(80, height << 16);
    return new Uint8Array([...box("ftyp", new Uint8Array(4)), ...box("moov", box("trak", box("tkhd", tkhd))), ...box("mdat", new Uint8Array(4))]);
  };
  const files: Record<string, Uint8Array> = { "/hd.mp4": sized(1080, 1920), "/p.mp4": sized(576, 1024) };
  let broken: string[], asked: string[], data: object;
  const get = (options = {}) => getTikTokVideo(videoUrl, "owner", new AbortController().signal, () => {}, options);
  const shortOf = async (file: File) => new DataView(await file.slice(-20, -12).arrayBuffer()).getUint16(0);
  beforeEach(() => {
    broken = []; asked = [];
    data = { id, play: "/p.mp4", size: 500, hdplay: "/hd.mp4", hd_size: 900 };
    vi.stubGlobal("fetch", async (input: string, init: RequestInit) => {
      if (input.startsWith("/api/")) return site.fetch(new Request(new URL(input, endpoint), init), env);
      const { hostname, pathname } = new URL(input);
      if (hostname === "app.example.test") return auth();
      if (pathname === "/api/") return Response.json({ code: 0, data });
      // O navegador pede sem credenciais; o servidor, com o endereço de origem.
      asked.push((init.credentials === "omit" ? "navegador " : "servidor ") + pathname);
      return broken.includes(pathname) ? new Response("", { status: 403 })
        : new Response(files[pathname], { headers: { "content-type": "video/mp4", "content-length": String(files[pathname].length) } });
    });
  });

  it("baixa a HD e não tem nada a avisar", async () => {
    const onSmaller = vi.fn();
    expect(await shortOf(await get({ onSmaller }))).toBe(1080);
    expect(onSmaller).not.toHaveBeenCalled();
    expect(asked).toEqual(["navegador /hd.mp4"]);
  });

  it("se a HD falhar no navegador e no servidor, falha, e só baixa a menor quando a pessoa aceita", async () => {
    broken = ["/hd.mp4"];
    await expect(get()).rejects.toThrow(HD_MESSAGE);
    expect(asked).toEqual(["navegador /hd.mp4", "servidor /hd.mp4"]);
    const onSmaller = vi.fn();
    expect(await shortOf(await get({ smaller: true, onSmaller }))).toBe(576);
    expect(onSmaller).toHaveBeenCalledWith(576);
  });

  it("aceita a comum, avisando, quando o TikTok não tem maior", async () => {
    data = { id, play: "/p.mp4", size: 500, hdplay: "/p.mp4", hd_size: 500 };
    const onSmaller = vi.fn();
    await get({ insist: true, onSmaller });
    expect(onSmaller).toHaveBeenCalledWith(576);
  });

  it("quando o TikWM não traz a HD, insiste primeiro e depois aceita a comum, avisando", async () => {
    data = { id, play: "/p.mp4", size: 500 };
    await expect(get({ insist: true })).rejects.toThrow(HD_MESSAGE);
    expect(asked).toEqual([]);
    const onSmaller = vi.fn();
    await get({ onSmaller });
    expect(onSmaller).toHaveBeenCalledWith(576);
  });

  it("o servidor diz que versão entregou, e mantém o comportamento antigo para uma página antiga", async () => {
    broken = ["/hd.mp4"];
    const strict = await request(videoUrl, "?hd=1");
    expect(strict.status).toBe(422);
    expect(await strict.json()).toEqual({ error: "hd_unavailable" });
    expect((await request()).headers.get("x-video-version")).toBe("smaller");
    broken = [];
    expect((await request(videoUrl, "?hd=1")).headers.get("x-video-version")).toBe("hd");
  });
});
