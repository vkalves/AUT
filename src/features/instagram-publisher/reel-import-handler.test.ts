// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { createReelImportHandler } from "../../../supabase/functions/instagram-reel-import/handler";
import { downloadPublicReel, findPublicPostMedia, findPublicReelVideo, validateMediaUrl } from "../../../supabase/functions/instagram-reel-import/download";
import { MAX_REEL_BYTES, parseReelUrl } from "../../../supabase/functions/instagram-reel-import/url";

const reel = "https://www.instagram.com/reel/DY2PcmxiBE2/";
const request = (url = reel, token = "Bearer fixture") => new Request("https://example.test", { method: "POST", headers: { authorization: token, "Content-Type": "application/json" }, body: JSON.stringify({ url }) });
function upstream(options: { private?: boolean; url?: string; size?: number; redirect?: string; gated?: boolean } = {}) {
  return vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url === reel) return new Response('["LSD",[],{"token":"public-session"}]');
    if (url === "https://www.instagram.com/api/graphql") return Response.json({ data: { xig_polaris_media: {
      code: "DY2PcmxiBE2", if_not_gated_logged_out: options.gated ? null : { user: { is_private: options.private === true }, video_versions: [{ url: options.url ?? "https://scontent.cdninstagram.com/video.mp4" }] },
    } } });
    if (options.redirect) return new Response(null, { status: 302, headers: { location: options.redirect } });
    return new Response(new Uint8Array([0, 0, 0, 12, 102, 116, 121, 112, 1, 2, 3, 4]), { headers: { "Content-Type": "video/mp4", ...(options.size ? { "Content-Length": String(options.size) } : {}) } });
  });
}
describe("public Reel import boundary", () => {
  it("normalizes copied Reel links and rejects other sites, credentials and unsupported paths", () => {
    expect(parseReelUrl("https://www.instagram.com/creator/reel/DY2PcmxiBE2/?igsh=tracking").url).toBe(reel);
    for (const value of ["http://www.instagram.com/reel/abcdef/", "https://instagram.com.attacker.test/reel/abcdef/", "https://user:pass@instagram.com/reel/abcdef/", "https://instagram.com:444/reel/abcdef/", "https://instagram.com/creator/", "https://127.0.0.1/reel/abcdef/", null]) expect(() => parseReelUrl(value)).toThrow("invalid_reel_url");
  });
  it("authenticates before contacting Instagram and validates the link before downloading", async () => {
    const auth = vi.fn().mockResolvedValue(false), download = vi.fn();
    const handler = createReelImportHandler(auth, download);
    expect((await handler(request(reel, ""))).status).toBe(401);
    expect(auth).not.toHaveBeenCalled();
    expect((await handler(request())).status).toBe(401); expect(download).not.toHaveBeenCalled();
    auth.mockResolvedValue(true);
    expect((await handler(request("https://attacker.test/file.mp4"))).status).toBe(400); expect(download).not.toHaveBeenCalled();
  });
  it("streams a public Reel as MP4 with no cache or upstream credentials", async () => {
    const fetcher = upstream();
    const handler = createReelImportHandler(async () => true, url => downloadPublicReel(url, fetcher));
    const response = await handler(request());
    expect(response.status).toBe(200); expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(response.headers.get("cache-control")).toBe("no-store"); expect((await response.arrayBuffer()).byteLength).toBe(12);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(fetcher.mock.calls.every(([, init]) => !new Headers(init?.headers).has("authorization") && !new Headers(init?.headers).has("cookie"))).toBe(true);
  });
  it("can answer with the video address alone, so its size does not pass through Lambda", async () => {
    const fetcher = upstream();
    const handler = createReelImportHandler(async () => true, undefined, url => findPublicReelVideo(url, fetcher));
    const response = await handler(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer fixture" }, body: JSON.stringify({ url: reel, as: "link" }) }));
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({ url: "https://scontent.cdninstagram.com/video.mp4" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    const gated = createReelImportHandler(async () => true, undefined, url => findPublicReelVideo(url, upstream({ gated: true })));
    expect((await gated(new Request("https://example.test", { method: "POST", headers: { authorization: "Bearer fixture" }, body: JSON.stringify({ url: reel, as: "link" }) }))).status).toBe(502);
  });
  const post = "https://www.instagram.com/p/CmUv48DLvxd/";
  const cdn = (name: string) => `https://scontent.cdninstagram.com/${name}`;
  // As in the real answer: no dimensions, only the "stp" parameter tells crops and smaller copies apart.
  const photo = (name: string) => ({ media_type: 1, image_versions2: { candidates: [
    { url: cdn(`${name}-corte.jpg?stp=c25.0.1390.1390a_dst-jpg_e35_s1080x1080`) },
    { url: cdn(`${name}-pequena.jpg?stp=dst-jpg_e35_s640x640_sh2.08`) },
    { url: cdn(`${name}-inteira.jpg?stp=dst-jpg_e35_tt6&sig=1`) },
    { url: cdn(`${name}-media.jpg?stp=dst-jpg_e35_s1080x1080`) },
  ] } });
  const answers = (...products: unknown[]) => vi.fn<typeof fetch>(async input => String(input) === post
    ? new Response('["LSD",[],{"token":"public-session"}]')
    : new Response(products.map(product => JSON.stringify({ data: { xig_polaris_media: { code: "CmUv48DLvxd", if_not_gated_logged_out: product } } })).join("\n")));
  const found = async (...products: unknown[]) => (await findPublicPostMedia(post, answers(...products))).map(item => [item.type, item.url.pathname.slice(1)]);

  it("finds the full photo of a post, not a crop or a smaller copy", async () => {
    const fetcher = answers(photo("a"));
    expect((await findPublicPostMedia(post, fetcher)).map(item => item.url.href)).toEqual([cdn("a-inteira.jpg?stp=dst-jpg_e35_tt6&sig=1")]);
    expect(fetcher.mock.calls.every(([, init]) => !new Headers(init?.headers).has("authorization") && !new Headers(init?.headers).has("cookie"))).toBe(true);
    expect(await found({ media_type: 1, image_versions2: { candidates: [{ url: cdn("so.jpg?stp=c0.0.1a_dst-jpg_s150x150") }] } })).toEqual([["image", "so.jpg"]]);
  });
  it("lists every item of a carousel in order, waiting for the complete answer", async () => {
    const video = { media_type: 2, video_versions: [{ url: cdn("v.mp4") }], image_versions2: { candidates: [{ url: cdn("capa.jpg") }] } };
    const cover = { ...photo("capa"), media_type: 8 };
    expect(await found(cover, { media_type: 8, carousel_media: [photo("a"), video, photo("b")] }))
      .toEqual([["image", "a-inteira.jpg"], ["video", "v.mp4"], ["image", "b-inteira.jpg"]]);
    expect(await found({ media_type: 8, carousel_media: Array(30).fill(photo("c")) })).toHaveLength(20);
    expect(await found(video)).toEqual([["video", "v.mp4"]]);
  });
  it("never passes a video's cover as the video, nor takes private posts or foreign hosts", async () => {
    for (const product of [
      { media_type: 2, image_versions2: { candidates: [{ url: cdn("capa.jpg") }] } },
      { ...photo("so-capa"), media_type: 8 },
      { ...photo("a"), user: { is_private: true } },
      { ...photo("a"), can_viewer_download: false },
      { media_type: 1, image_versions2: { candidates: [{ url: "https://evil.test/a.jpg" }] } },
      null,
    ]) await expect(found(product)).rejects.toThrow("reel_unavailable");
  });
  it("answers a post with the addresses of its files, and only for a signed-in account", async () => {
    const handler = createReelImportHandler(async token => token === "fixture", undefined, undefined, url => findPublicPostMedia(url, answers(photo("a"))));
    const ask = (url: string, token = "fixture") => handler(new Request("https://example.test", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ url, as: "media" }) }));
    const response = await ask("https://instagram.com/perfil/p/CmUv48DLvxd/?igsh=1");
    expect(await response.json()).toEqual({ items: [{ type: "image", url: cdn("a-inteira.jpg?stp=dst-jpg_e35_tt6&sig=1") }] });
    expect((await ask(post, "outro")).status).toBe(401);
    expect((await ask("https://instagram.com/stories/perfil/123456/")).status).toBe(400);
  });
  it("does not download private/gated content or accept arbitrary media hosts and redirects", async () => {
    for (const options of [{ private: true }, { gated: true }, { url: "https://127.0.0.1/private" }, { url: "https://scontent.cdninstagram.com.attacker.test/file" }, { redirect: "http://169.254.169.254/latest/meta-data/" }]) {
      await expect(downloadPublicReel(reel, upstream(options))).rejects.toThrow("reel_unavailable");
    }
    expect(() => validateMediaUrl("https://secret@video.fbcdn.net/file")).toThrow();
  });
  it("rejects oversized downloads before responding with a video", async () => {
    const handler = createReelImportHandler(async () => true, url => downloadPublicReel(url, upstream({ size: MAX_REEL_BYTES + 1 })));
    const response = await handler(request()); expect(response.status).toBe(413); expect(await response.json()).toEqual({ error: "reel_too_large" });
  });
});
