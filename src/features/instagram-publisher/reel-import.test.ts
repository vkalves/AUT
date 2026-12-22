// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
import { importPostFiles, importReelFile } from "./reel-import";
describe("Reel import client", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("downloads a large Reel straight from Instagram's file server", async () => {
    invoke.mockResolvedValue({ data: { url: "https://scontent.cdninstagram.com/video.mp4?sig=1" }, error: null });
    const net = vi.fn().mockImplementation(async () => new Response(new Uint8Array(8_000_000), { headers: { "content-type": "video/mp4" } }));
    vi.stubGlobal("fetch", net);
    const file = await importReelFile("https://instagram.com/reel/DY2PcmxiBE2/");
    expect(file.size).toBe(8_000_000); expect(file.name).toBe("reel-DY2PcmxiBE2.mp4");
    expect(net).toHaveBeenCalledWith("https://scontent.cdninstagram.com/video.mp4?sig=1", { credentials: "omit", referrerPolicy: "no-referrer" });
  });
  it("never fetches a video address outside Instagram, nor keeps a refused one", async () => {
    const net = vi.fn().mockResolvedValue(new Response("no", { status: 403 }));
    vi.stubGlobal("fetch", net);
    invoke.mockResolvedValue({ data: { url: "https://evil.test/video.mp4" }, error: null });
    await expect(importReelFile("https://instagram.com/reel/DY2PcmxiBE2/")).rejects.toThrow("não disponibilizou");
    expect(net).not.toHaveBeenCalled();
    invoke.mockResolvedValue({ data: { url: "https://video.fbcdn.net/video.mp4" }, error: null });
    await expect(importReelFile("https://instagram.com/reel/DY2PcmxiBE2/")).rejects.toThrow("não disponibilizou");
  });
  it("downloads every photo and video of a post, in order, naming each by its real type", async () => {
    invoke.mockResolvedValue({ data: { items: [
      { type: "image", url: "https://scontent.cdninstagram.com/1.jpg" },
      { type: "video", url: "https://scontent.cdninstagram.com/2.mp4" },
      { type: "image", url: "https://video.fbcdn.net/3" },
    ] }, error: null });
    const bytes: Record<string, number[]> = { "1.jpg": [0xff, 0xd8, 1], "2.mp4": [0, 0, 0, 12], "3": [0x89, 0x50, 0x4e, 0x47] };
    vi.stubGlobal("fetch", vi.fn(async (url: string) => new Response(new Uint8Array(bytes[url.split("/").pop()!]))));
    const files = await importPostFiles("https://www.instagram.com/perfil/p/CmUv48DLvxd/?img_index=2");
    expect(invoke).toHaveBeenCalledWith("instagram-reel-import", { body: { url: "https://www.instagram.com/p/CmUv48DLvxd/", as: "media" } });
    expect(files.map(file => [file.name, file.type])).toEqual([
      ["instagram-CmUv48DLvxd-1.jpg", "image/jpeg"], ["instagram-CmUv48DLvxd-2.mp4", "video/mp4"], ["instagram-CmUv48DLvxd-3.png", "image/png"],
    ]);
  });
  it("keeps nothing of a post when a file is not what it should be", async () => {
    const post = "https://www.instagram.com/p/BsOGulcndj-/";
    const net = vi.fn(async () => new Response("RIFF....WEBP"));
    vi.stubGlobal("fetch", net);
    invoke.mockResolvedValue({ data: { items: [{ type: "image", url: "https://scontent.cdninstagram.com/foto.webp" }] }, error: null });
    await expect(importPostFiles(post)).rejects.toThrow("formato que a biblioteca não aceita");
    invoke.mockResolvedValue({ data: { items: [{ type: "image", url: "https://evil.test/foto.jpg" }] }, error: null });
    await expect(importPostFiles(post)).rejects.toThrow("não disponibilizou esta publicação");
    invoke.mockResolvedValue({ data: { items: [] }, error: null });
    await expect(importPostFiles(post)).rejects.toThrow("não disponibilizou esta publicação");
    invoke.mockResolvedValue({ data: null, error: { context: { json: async () => ({ error: "reel_unavailable" }) } } });
    await expect(importPostFiles(post)).rejects.toThrow("não disponibilizou esta publicação");
    expect(net).toHaveBeenCalledTimes(1);
  });
  it("returns a video File for the normal cleaning/upload pipeline", async () => {
    invoke.mockResolvedValue({ data: new Blob(["mp4"], { type: "video/mp4" }), error: null });
    const file = await importReelFile("https://instagram.com/reel/DY2PcmxiBE2/?igsh=tracking");
    expect(invoke).toHaveBeenCalledWith("instagram-reel-import", { body: { url: "https://www.instagram.com/reel/DY2PcmxiBE2/", as: "link" } });
    expect(file.type).toBe("video/mp4"); expect(file.size).toBe(3); expect(file.lastModified).toBe(0);
  });
  it("shows provider and size errors without pretending the import succeeded", async () => {
    invoke.mockResolvedValue({ data: null, error: { context: { json: async () => ({ error: "reel_too_large" }) } } });
    await expect(importReelFile("https://instagram.com/reel/DY2PcmxiBE2/")).rejects.toThrow("100 MB");
    invoke.mockResolvedValue({ data: { error: "bad response" }, error: null });
    await expect(importReelFile("https://instagram.com/reel/DY2PcmxiBE2/")).rejects.toThrow("não disponibilizou");
  });
});
