import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tools = vi.hoisted(() => ({ extractPoster: vi.fn(), previewCopy: vi.fn() }));
vi.mock("@/features/x/clean-video", () => tools);
import { VideoPreview } from "./VideoPreview";
import { videoPoster } from "./video-poster";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  tools.extractPoster.mockReset().mockResolvedValue("data:image/jpeg;base64,capa");
  tools.previewCopy.mockReset().mockResolvedValue(new Uint8Array([1]));
  vi.stubGlobal("caches", { open: async () => ({
    match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
    put: async (key: string, value: Response) => { store.set(key, await value.text()); },
  }) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(4_000_000))));
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  URL.createObjectURL = vi.fn(() => "blob:copia");
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Como o Chrome sem HEVC: carrega sem erro e com largura zero. */
function silentVideo() {
  const create = document.createElement.bind(document);
  return vi.spyOn(document, "createElement").mockImplementation(((tag: string) => {
    const element = create(tag);
    if (tag === "video") setTimeout(() => element.dispatchEvent(new Event("loadeddata")));
    return element;
  }) as typeof document.createElement);
}

it("gera a capa por FFmpeg quando o navegador não decodifica e a guarda para a próxima visita", async () => {
  silentVideo();
  const key = "u:storage://u/hevc.mp4";
  await expect(videoPoster("https://s3.test/a", undefined, key)).resolves.toContain("capa");
  // Só o começo do arquivo.
  expect(tools.extractPoster.mock.calls[0][0].length).toBeLessThanOrEqual(4_000_000);
  await waitFor(() => expect([...store.values()]).toEqual(["data:image/jpeg;base64,capa"]));
});

it("usa a capa guardada sem baixar o vídeo", async () => {
  store.set(`/__capas/${encodeURIComponent("u:storage://u/salvo.mp4")}`, "data:salva");
  await expect(videoPoster("https://s3.test/b", undefined, "u:storage://u/salvo.mp4")).resolves.toBe("data:salva");
  expect(fetch).not.toHaveBeenCalled();
  expect(tools.extractPoster).not.toHaveBeenCalled();
});

it("oferece uma cópia leve para assistir o que o navegador não reproduz", async () => {
  const view = render(<VideoPreview src="https://s3.test/c" visible label="Prévia" className="" />);
  const create = silentVideo();
  fireEvent.loadedMetadata(view.container.querySelector("video")!);
  fireEvent.click(await screen.findByRole("button", { name: "Assistir prévia" }));
  await waitFor(() => expect(view.container.querySelector("video")).toHaveAttribute("src", "blob:copia"));
  create.mockRestore();
});
