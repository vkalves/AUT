// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
import { importReelFile } from "./reel-import";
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
