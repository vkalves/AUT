// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseInstagramLink } from "./instagram";
import { getInstagramVideo, ONLY_VIDEOS } from "./instagram-client";
import { extractMediaLinks } from "./links";

const { importReel } = vi.hoisted(() => ({ importReel: vi.fn() }));
vi.mock("@/features/instagram-publisher/reel-import", () => ({ importReelFile: importReel }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const reel = "https://www.instagram.com/reel/DY2PcmxiBE2/";
const mp4 = new Uint8Array(["ftyp", "moov", "mdat"].flatMap(type => [0, 0, 0, 12, ...new TextEncoder().encode(type), 0, 0, 0, 0]));
const video = () => new File([mp4], "reel-DY2PcmxiBE2.mp4", { type: "video/mp4" });
const signal = () => new AbortController().signal;
beforeEach(() => { importReel.mockReset(); importReel.mockImplementation(async () => video()); });

describe("links do Instagram", () => {
  it.each([
    [`${reel}?igsh=abc&utm_source=ig_web_copy_link`, reel],
    ["https://instagram.com/perfil.nome/reel/DY2PcmxiBE2", reel],
    ["olha isso https://m.instagram.com/reels/DY2PcmxiBE2/.", reel],
    ["https://www.instagram.com/p/DY2PcmxiBE2/", "https://www.instagram.com/p/DY2PcmxiBE2/"],
    ["https://www.instagram.com/tv/DY2PcmxiBE2/", "https://www.instagram.com/tv/DY2PcmxiBE2/"],
  ])("aceita %s", (input, url) => expect(parseInstagramLink(input)).toEqual({ url, code: "DY2PcmxiBE2" }));

  it.each(["https://instagram.com.evil.test/reel/DY2PcmxiBE2/", "http://www.instagram.com/reel/DY2PcmxiBE2/",
    "https://www.instagram.com/perfil/", "https://www.instagram.com/reel/", "https://user@www.instagram.com/reel/DY2PcmxiBE2/",
    "https://www.instagram.com:8000/reel/DY2PcmxiBE2/", "https://www.instagram.com/reels/audio/123456789/", `${reel} ${reel}`])(
    "recusa %s", input => expect(() => parseInstagramLink(input)).toThrow("invalid_link"));

  it("junta os links dos dois sites de um texto colado, sem repetir", () => {
    const tiktok = "https://www.tiktok.com/@demo/video/7106594312292453675";
    expect(extractMediaLinks(`${reel}?x=1 ${tiktok}, ${reel} https://www.instagram.com/perfil/`)).toEqual([reel, tiktok]);
  });
});

describe("vídeo do Instagram", () => {
  it("usa a importação do Modo Fluxo, com o endereço de Reel", async () => {
    const file = await getInstagramVideo("https://www.instagram.com/p/DY2PcmxiBE2/?img_index=1", signal());
    expect(importReel).toHaveBeenCalledWith(reel);
    expect(file).toMatchObject({ name: "reel-DY2PcmxiBE2.mp4", type: "video/mp4" });
  });

  it("não chama o servidor para um link que não serve, e diz porquê", async () => {
    await expect(getInstagramVideo("https://www.instagram.com/stories/perfil/123/", signal())).rejects.toThrow("Stories só aparecem com login");
    await expect(getInstagramVideo("https://www.instagram.com/share/reel/BAbcde123", signal())).rejects.toThrow("link de compartilhamento");
    await expect(getInstagramVideo("https://www.instagram.com/perfil/", signal())).rejects.toThrow("Cole o link de um Reel");
    expect(importReel).not.toHaveBeenCalled();
  });

  it("lembra que foto não dá quando um link /p/ falha, e só nesse caso", async () => {
    importReel.mockRejectedValue(new Error("Indisponível."));
    await expect(getInstagramVideo("https://www.instagram.com/p/DY2PcmxiBE2/", signal())).rejects.toThrow(`Indisponível. ${ONLY_VIDEOS}`);
    await expect(getInstagramVideo(reel, signal())).rejects.toThrow(/^Indisponível\.$/);
  });

  it("para de esperar quando a pessoa cancela", async () => {
    importReel.mockImplementation(() => new Promise(() => {}));
    const job = new AbortController();
    const waiting = getInstagramVideo(reel, job.signal);
    job.abort();
    await expect(waiting).rejects.toThrow("cancelado");
  });

  it("recusa um arquivo incompleto", async () => {
    importReel.mockResolvedValue(new File(["<html>"], "reel.mp4", { type: "video/mp4" }));
    await expect(getInstagramVideo(reel, signal())).rejects.toThrow("incompleto");
  });
});
