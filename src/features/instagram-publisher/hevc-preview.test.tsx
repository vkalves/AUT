import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const tools = vi.hoisted(() => ({ extractPoster: vi.fn() }));
vi.mock("@/features/x/clean-video", () => tools);
const stream = vi.hoisted(() => vi.fn());
vi.mock("@/features/x/preview-stream", () => ({ streamPreview: stream }));
import { VideoPreview } from "./VideoPreview";
import { videoPoster } from "./video-poster";

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  stream.mockReset().mockReturnValue(new Promise(() => {}));
  tools.extractPoster.mockReset().mockResolvedValue("data:image/jpeg;base64,capa");
  vi.stubGlobal("caches", { open: async () => ({
    match: async (key: string) => store.has(key) ? new Response(store.get(key)) : undefined,
    put: async (key: string, value: Response) => { store.set(key, await value.text()); },
  }) });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array(4_000_000))));
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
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

function open(props = {}) {
  const view = render(<VideoPreview src="https://s3.test/c" visible label="Prévia" className="" {...props} />);
  const create = silentVideo();
  fireEvent.loadedMetadata(view.container.querySelector("video")!);
  return { ...view, restore: () => create.mockRestore() };
}

it("toca o que o navegador não reproduz ao clicar, e para ao fechar", async () => {
  const view = open();
  expect(await screen.findByRole("img", { name: "Prévia" })).toHaveAttribute("src", "data:image/jpeg;base64,capa");
  expect(stream).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reproduzir prévia" }));
  await waitFor(() => expect(stream).toHaveBeenCalledTimes(1));
  const [video, src, signal] = stream.mock.calls[0];
  expect(video).toBe(view.container.querySelector("video"));
  expect(video.autoplay).toBe(true);
  expect(src).toBe("https://s3.test/c");
  view.unmount();
  expect(signal.aborted).toBe(true);
  view.restore();
});

it("em destaque já começa a preparar, sem texto e sem tocar sozinho", async () => {
  const view = open({ eager: true });
  await waitFor(() => expect(stream).toHaveBeenCalledTimes(1));
  expect(stream.mock.calls[0][0].autoplay).toBe(false);
  expect(view.container).toHaveTextContent(/^$/);
  view.restore();
});

it("se não der para tocar, fica a capa", async () => {
  stream.mockRejectedValue(new Error("Prévia indisponível"));
  const view = open({ eager: true });
  expect(await screen.findByRole("img", { name: "Prévia" })).toBeInTheDocument();
  expect(view.container.querySelector("video")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
  view.restore();
});
