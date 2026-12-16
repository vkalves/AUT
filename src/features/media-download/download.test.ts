// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import site from "../../../worker.mjs";
import { getTikTokVideo, validateMP4 } from "./client";
import { MAX_VIDEO_BYTES, parseTikTokLink } from "./tiktok";

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: { access_token: "mock", user: { id: "owner" } } } }) } },
}));
const id = "7106594312292453675";
const videoUrl = "https://www.tiktok.com/@demo/video/" + id;
const mediaUrl = "https://v16-webapp.tiktokcdn.com/path.mp4?signature=xyz";
const env = { VITE_AWS_API_URL: "https://app.example.test", VITE_AWS_COGNITO_CLIENT_ID: "public-client" };
const endpoint = "https://example.test/api/download-tiktok";
const auth = () => Response.json({ account_status: "approved" });
const request = (link = videoUrl) => site.fetch(new Request(endpoint, {
  method: "POST", headers: { Authorization: "Bearer mock" }, body: link,
}), env);
const item = { id, video: { downloadAddr: mediaUrl } };
const page = (overrides = {}, statusCode = 0) => {
  const detail = { statusCode, itemInfo: { itemStruct: { ...item, ...overrides } } };
  const data = { __DEFAULT_SCOPE__: { "webapp.video-detail": detail } };
  return new Response(`<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify(data)}</script>`);
};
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

describe("TikTok download Worker", () => {
  it.each(["https://vt.tiktok.com/ZSkabcd/", "https://vm.tiktok.com/a1234/", "https://www.tiktok.com/t/ab123/"])(
    "resolves %s and keeps credentials restricted to the access check", async short => {
      const net = fakeNetwork(auth(), Response.redirect(videoUrl+"?track=a"), page(), media());
      const response = await request("Veja no TikTok " + short);
      expect(response.status).toBe(200);
      expect(response.headers.get("x-video-id")).toBe(id);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(mp4);
      expect(net.mock.calls.map(([url]) => url)).toEqual([
        env.VITE_AWS_API_URL+"/functions/v1/app-admin", short, videoUrl, mediaUrl,
      ]);
      for (const [,init] of net.mock.calls.slice(1)) {
        const headers = new Headers(init?.headers);
        expect(headers.has("authorization") || headers.has("cookie") || headers.has("apikey")).toBe(false);
        expect(init?.redirect).toBe("manual");
      }
    });
  it.each(["https://tiktok.com.evil.test/@a/video/"+id, "https://www.tiktok.com:8000/@a/video/"+id,
    "https://www.tiktok.com@evil.example/@a/video/"+id, "https://www.tiktok.com/@user", "https://tiktok.com/@a/photo/"+id,
    "https://localhost/", "https://127.0.0.1", "http://www.tiktok.com/@a/video/"+id, videoUrl+" "+videoUrl])(
    "rejects %s before the first fetch", async link => {
      const net = fakeNetwork();
      expect((await request(link)).status).toBe(400);
      expect(net).not.toHaveBeenCalled();
    });
  it("requires a POST and an approved account", async () => {
    const net = fakeNetwork(Response.json({account_status:"pending"}));
    expect((await site.fetch(new Request(endpoint),env)).status).toBe(405);
    expect((await site.fetch(new Request(endpoint,{method:"POST"}),env)).status).toBe(401);
    expect((await request()).status).toBe(403);
    expect(net).toHaveBeenCalledTimes(1);
  });
  it("fails closed on login redirects, a private account, a disabled download or a mismatched ID", async () => {
    for (const response of [Response.redirect("https://www.tiktok.com/login"),page({},10216),
      page({author:{privateAccount:true}}),page({allowDownload:false}),page({downloadSetting:3}),
      page({authorStats:{privateAccount:true}}),page({item_control:{can_download:false}}),
      page({forFriend:true}),page({isProhibited:true}),page({isReviewing:true}),
      page({id:"9012345678901234567"}),new Response("<html>login required</html>")]) {
      const net = fakeNetwork(auth(),response);
      expect((await request()).ok).toBe(false);
      expect(net).toHaveBeenCalledTimes(2);
    }
  });
  it.each([3, "3", "unknown"])("uses a video's dedicated download URL despite profile setting %s", async setting => {
    const url = "https://v16-webapp-prime.tiktok.com/video/download";
    const net = fakeNetwork(auth(), page({
      author: { privateAccount: false, downloadSetting: setting },
      item_control: { can_repost: true },
      video: { downloadAddr: url, playAddr: mediaUrl },
    }), media());
    const result = await request();
    expect(result.status).toBe(200);
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(mp4);
    expect(net.mock.calls.slice(2).map(([target]) => target)).toEqual([url]);
  });
  it("uses explicit video permission and parses serialized flags", async () => {
    fakeNetwork(auth(), page({
      author: {downloadSetting:3}, allowDownload:true,
      video:{download:{forbidden:"false"},playAddr:mediaUrl},
    }), media());
    expect((await request()).status).toBe(200);
  });
  it("preserves explicit denials even when the response has a media URL", async () => {
    for (const flags of [
      {allowDownload:false}, {allowDownload:"false"}, {item_control:{can_download:0}},
      {downloadSetting:"3"}, {video:{download:{forbidden:true,url:mediaUrl}}},
    ]) {
      const net = fakeNetwork(auth(), page({author:{downloadSetting:0}, video:{playAddr:mediaUrl}, ...flags}));
      const result = await request();
      expect(result.status).toBe(403);
      expect(await result.json()).toEqual({error:"disabled"});
      expect(net).toHaveBeenCalledTimes(2);
    }
  });
  it.each([[mediaUrl], [[{src:mediaUrl}]], [[mediaUrl]]])("downloads a public player-only MP4 (%j)", async playback => {
    const net = fakeNetwork(auth(), page({author:{downloadSetting:3}, video:{playAddr:playback}}), media());
    const result = await request();
    expect(result.status).toBe(200);
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(mp4);
    expect(net.mock.calls[2][0]).toBe(mediaUrl);
  });
  it("tries public playback after the dedicated URL expires", async () => {
    const backup = "https://v16.tiktokcdn.com/preview";
    const net = fakeNetwork(auth(), page({video:{downloadAddr:mediaUrl, playAddr:backup}}),
      new Response(null,{status:403}),media());
    expect((await request()).status).toBe(200);
    expect(net.mock.calls.slice(2).map(([url]) => url)).toEqual([mediaUrl,backup]);
  });
  it("prefers AVC, filters unsafe URLs and retries another CDN on network failure", async () => {
    const backup = "https://v19-webapp-prime.tiktok.com/media";
    const net = vi.fn().mockResolvedValueOnce(auth()).mockResolvedValueOnce(page({video:{bitrateInfo:[
      {CodecType:"h265",PlayAddr:{UrlList:["https://v16.tiktokcdn.com/hevc"]}},
      {CodecType:"h264",PlayAddr:{UrlList:["https://evil.example/",mediaUrl,mediaUrl,backup]}},
    ]}})).mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce(media());
    vi.stubGlobal("fetch",net);
    expect((await request()).status).toBe(200);
    expect(net.mock.calls.slice(2).map(([url]) => url)).toEqual([mediaUrl,backup]);
  });
  it("limits retries and stops immediately on a rate limit", async () => {
    const sources = Array.from({length:10},(_,i)=>mediaUrl+i);
    const net = fakeNetwork(auth(), page({video:{playAddr:sources}}),
      ...sources.map(()=>new Response(null,{status:404})));
    expect(await (await request()).json()).toEqual({error:"media_unavailable"});
    expect(net).toHaveBeenCalledTimes(8);
    const limited = fakeNetwork(auth(),page({video:{playAddr:sources}}),new Response(null,{status:429}));
    expect((await request()).status).toBe(429);
    expect(limited).toHaveBeenCalledTimes(3);
  });
  it("does not follow login redirects or forward the token beyond the access check",async()=>{
    const net = fakeNetwork(Response.redirect("https://example.test/auth"));
    expect((await request()).status).toBe(503);
    expect(net).toHaveBeenCalledTimes(1);
    expect(net.mock.calls[0][1]?.redirect).toBe("manual");
  });
  it("reports TikTok timeout and rejects an oversized page before attempting media",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce(auth()).mockRejectedValueOnce(new DOMException("timeout","TimeoutError")));
    expect((await request()).status).toBe(504);
    const net=fakeNetwork(auth(), new Response("html",{headers:{"content-length":"5000000"}}));
    expect((await request()).status).toBe(422);
    expect(net).toHaveBeenCalledTimes(2);
  });
  it("supports TikTok web CDN and checks the account before fetching",async()=>{
    const net=fakeNetwork(auth(), page({author:{downloadSetting:0}, video:{downloadAddr:"https://v16-webapp-prime.us.tiktok.com/video"}}), media());
    await expect(getTikTokVideo(videoUrl,"different-owner",new AbortController().signal,vi.fn())).rejects.toThrow("Entre novamente");
    expect(net).not.toHaveBeenCalled();
    expect((await request()).status).toBe(200);
  });
  it("checks page redirects, media URLs and CDN redirects independently",async () => {
    const unsafe = "https://tiktokcdn.com.evil.example/video";
    for (const responses of [[Response.redirect(unsafe)],[page({video:{downloadAddr:unsafe}})],[page(),Response.redirect(unsafe)]]) {
      const net = fakeNetwork(auth(),...responses);
      expect((await request()).ok).toBe(false);
      expect(net.mock.calls.some(([target])=>target===unsafe)).toBe(false);
    }
  });
  it("handles SIGI data and a secondary download location",async()=>{
    const row = { ...item,video:{ downloadAddr:mediaUrl,download:{url:"https://v16.tiktokcdn-us.com/video"} } };
    fakeNetwork(auth(), new Response(`<script id="SIGI_STATE">${JSON.stringify({ItemModule:{[id]:row}})}</script>`),
      new Response("",{status:404}),media());
    expect((await request()).ok).toBe(true);
  });
  it("rejects oversized, truncated and non-video responses",async()=>{
    const headers = { "Content-Type":"video/mp4" };
    fakeNetwork(auth(),page(),new Response(mp4,{headers:{...headers,"content-length":String(MAX_VIDEO_BYTES+1)}}));
    expect((await request()).status).toBe(413);
    fakeNetwork(auth(),page(),new Response(mp4,{headers:{...headers,"content-length":"32000"}}));
    await expect((await request()).arrayBuffer()).rejects.toThrow();
    fakeNetwork(auth(),page(),new Response("login"));
    expect((await request()).status).toBe(422);
  });
  it("handles rate limits and prevents unbounded redirects",async()=>{
    fakeNetwork(auth(),new Response("",{status:429}));
    expect((await request()).status).toBe(429);
    const net = fakeNetwork(auth(),...Array.from({length:6},()=>Response.redirect(videoUrl)));
    expect((await request()).ok).toBe(false);
    expect(net).toHaveBeenCalledTimes(6);
  });
  it("delivers the same bytes from the site endpoint to the browser file",async()=>{
    const remote = fakeNetwork(auth(),page(),media());
    vi.stubGlobal("fetch", (url:string, init:RequestInit) => url === "/api/download-tiktok"
      ? site.fetch(new Request(endpoint,init),env) : remote(url,init));
    const file = await getTikTokVideo(videoUrl+"?tracking=value","owner",new AbortController().signal,vi.fn());
    expect(file.name).toBe(`tiktok-${id}.mp4`);
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(mp4);
    expect(parseTikTokLink(videoUrl+"?tracking=removed").url).toBe(videoUrl);
  });
  it("rejects malformed or incomplete MP4 before either action",async()=>{
    for (const bytes of [mp4.slice(0,-1),mp4.slice(12),mp4.slice(0,24),new Uint8Array(24)]) {
      await expect(validateMP4(new Blob([bytes]))).rejects.toThrow("incompleto");
    }
  });
});

describe("busca alternativa por escolha do usuário", () => {
  const alternate = () => site.fetch(new Request(endpoint, {
    method:"POST", headers:{Authorization:"Bearer mock","X-Video-Source":"tikwm"}, body:videoUrl,
  }),env);
  const info = (play = "/video/media/play/" + id, key = id) =>
    Response.json({code:0,data:{id:key,play}});
  it("distingue página recusada e dados ausentes sem consultar terceiros", async () => {
    for (const [status, error] of [[403,"page_denied"],[200,"page_format"]] as const) {
      const net = fakeNetwork(auth(), new Response("<html></html>",{status}));
      expect(await (await request()).json()).toEqual({error});
      expect(net).toHaveBeenCalledTimes(2);
    }
  });
  it("busca pelo navegador sem cookies, credenciais, rastreamento ou referer",async()=>{
    const net = fakeNetwork(info(),media());
    const file = await getTikTokVideo(videoUrl+"?track=abc","owner",new AbortController().signal,vi.fn(),true);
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
    vi.stubGlobal("fetch",(url:string, init:RequestInit)=>url === "/api/download-tiktok"
      ? site.fetch(new Request(endpoint,init),env)
      : url.startsWith("https://www.tikwm.com/api/") && init.credentials === "omit"
      ? Promise.reject(new TypeError("CORS")) : net(url,init));
    const file = await getTikTokVideo(videoUrl,"owner",new AbortController().signal,vi.fn(),true);
    expect(file.size).toBe(mp4.length);
    expect(net.mock.calls[3][0]).toBe(mediaUrl);
    for(const [,init] of net.mock.calls.slice(1)) expect(new Headers(init?.headers).has("Authorization")).toBe(false);
  });
  it("recusa outro vídeo, endereço não confiável, redirecionamento externo ou conta bloqueada",async()=>{
    for (const row of [info("https://tikwm.com.fake.test/v"),info(mediaUrl,"7777777777777777777")]) {
      const net = fakeNetwork(auth(),row);
      expect((await alternate()).ok).toBe(false);
      expect(net).toHaveBeenCalledTimes(2);
    }
    const net = fakeNetwork(auth(),info(),Response.redirect("https://fake.test/"));
    expect((await alternate()).ok).toBe(false);
    expect(net).toHaveBeenCalledTimes(3);
    const denied = fakeNetwork(Response.json({account_status:"pending"}));
    expect((await alternate()).status).toBe(403);
    expect(denied).toHaveBeenCalledTimes(1);
  });
});
