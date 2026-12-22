import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import MediaDownloads from "./MediaDownloads";

const { download, save, revoke } = vi.hoisted(() => ({
  download: vi.fn(), save: vi.fn(), revoke: vi.fn(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/features/media-download/client", () => ({ getTikTokVideo: download }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({
  loadFlowFolders: async () => ["Loja"], addMedia: save,
}));

const file = new File(["video"], "tiktok-7106594312292453675.mp4", { type: "video/mp4" });
function stubURL() {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:local";
    static revokeObjectURL = revoke;
  });
}
function start() {
  stubURL();
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(cache, "invalidateQueries");
  download.mockResolvedValue(file);
  render(<QueryClientProvider client={cache}><MemoryRouter><MediaDownloads /></MemoryRouter></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Link do TikTok"), {target:{value:"https://vt.tiktok.com/abcd/"}});
  fireEvent.click(screen.getByText("Buscar pelo TikWM"));
  return invalidate;
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
});

it("prepara o arquivo sem gravar no Fluxo e libera a prévia ao trocar o link", async () => {
  start();
  const link = await screen.findByRole("link", { name: "Baixar no computador" });
  expect(link).toHaveAttribute("download",file.name);
  expect(link).toHaveAttribute("href","blob:local");
  fireEvent.submit(screen.getByLabelText("Link do TikTok").closest("form")!);
  expect(download).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Novo vídeo"));
  expect(revoke).toHaveBeenCalledWith("blob:local");
  expect(screen.queryByText("Enviar ao Fluxo")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("salva uma vez na pasta e categoria selecionadas e atualiza o cache", async () => {
  const invalidate = start();
  save.mockResolvedValue({errors:[],ids:["media"]});
  await screen.findAllByText("Loja");
  fireEvent.change(screen.getByLabelText("Pasta"),{target:{value:"Loja"}});
  fireEvent.change(screen.getByLabelText("Categoria"),{target:{value:"stories"}});
  const send = screen.getByText("Enviar ao Fluxo");
  fireEvent.click(send);
  fireEvent.click(send);
  await screen.findByText("Vídeo salvo na biblioteca.");
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith([file],"owner","stories","Loja",expect.any(Function));
  expect(invalidate).toHaveBeenCalledWith({queryKey:["ig-flows","owner"]});
  expect(screen.queryByText("Enviar ao Fluxo")).toBeNull();
});

it("preserva o arquivo após uma falha no envio e permite tentar de novo", async () => {
  start();
  save.mockResolvedValueOnce({errors:[{message:"Limite de armazenamento"}],ids:[]})
      .mockResolvedValueOnce({errors:[],ids:["media"]});
  await screen.findAllByText("Loja");
  fireEvent.click(screen.getByText("Enviar ao Fluxo"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Limite de armazenamento");
  fireEvent.click(screen.getByText("Enviar ao Fluxo"));
  await screen.findByText("Vídeo salvo na biblioteca.");
  expect(download).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenLastCalledWith([file],"owner","posts","",expect.any(Function));
});

it("cancela a busca sem criar arquivo ou enviar mídia", async () => {
  download.mockImplementationOnce((_url, _id, signal: AbortSignal) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(new Error("cancelado")))));
  start();
  fireEvent.click(screen.getByText("Cancelar"));
  await waitFor(() => expect(screen.getByText("Buscar pelo TikWM")).toBeEnabled());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("Baixar no computador")).toBeNull();
  expect(save).not.toHaveBeenCalled();
});

it("mantém uma única busca pelo TikWM mesmo após falha", async () => {
  download.mockRejectedValueOnce(new Error("Sem dados"));
  start();
  await screen.findByRole("alert");
  expect(screen.queryByText("Tentar pelo TikWM")).toBeNull();
  expect(screen.queryByLabelText("Abrir MP4")).toBeNull();
  fireEvent.click(screen.getByText("Buscar pelo TikWM"));
  await screen.findByText("Baixar no computador");
  expect(download).toHaveBeenCalledTimes(2);
  expect(save).not.toHaveBeenCalled();
});

const link = "https://www.tiktok.com/@perfil/video/7106594312292453675";

// A extensão fala com a página por postMessage, na própria janela e origem.
function fromExtension(origin = window.location.origin) {
  stubURL();
  if (!download.getMockImplementation()) download.mockResolvedValue(file);
  save.mockResolvedValue({ errors: [], ids: ["media"] });
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={cache}><MemoryRouter><MediaDownloads /></MemoryRouter></QueryClientProvider>);
  const event = new MessageEvent("message", { origin, data: { source: "avanca-extensao", type: "tiktok", link } });
  Object.defineProperty(event, "source", { value: window });
  act(() => { window.dispatchEvent(event); });
  return posted;
}
const result = (ok: boolean, message: string) =>
  [{ source: "avanca-site", type: "resultado", ok, message }, window.location.origin] as const;

it("baixa e salva no destino escolhido o link enviado pela extensão", async () => {
  localStorage.setItem("avanca:extensao-destino:owner", JSON.stringify({ kind: "stories", folder: "Loja" }));
  const posted = fromExtension();
  await waitFor(() => expect(posted).toHaveBeenCalledWith(...result(true, "Salvo no Modo Fluxo: Stories · Loja.")));
  expect(posted).toHaveBeenCalledWith({ source: "avanca-site", type: "pronto" }, window.location.origin);
  expect(download).toHaveBeenCalledWith(link, "owner", expect.any(AbortSignal), expect.any(Function));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith([file], "owner", "stories", "Loja", expect.any(Function));
});

it("salva sem pasta quando a pasta escolhida já não existe", async () => {
  localStorage.setItem("avanca:extensao-destino:owner", JSON.stringify({ kind: "posts", folder: "Apagada" }));
  const posted = fromExtension();
  await waitFor(() => expect(posted).toHaveBeenCalledWith(...result(true, "Salvo no Modo Fluxo: Posts e Reels · Sem pasta.")));
  expect(save).toHaveBeenCalledWith([file], "owner", "posts", "", expect.any(Function));
});

it("ignora um pedido vindo de outro site", async () => {
  fromExtension("https://exemplo.test");
  await screen.findAllByRole("option", { name: "Loja" });
  expect(download).not.toHaveBeenCalled();
  expect(save).not.toHaveBeenCalled();
});

it("avisa a extensão quando o download falha, sem gravar nada", async () => {
  download.mockImplementation(async () => { throw new Error("Vídeo indisponível."); });
  const posted = fromExtension();
  await waitFor(() => expect(posted).toHaveBeenCalledWith(...result(false, "Vídeo indisponível.")));
  expect(save).not.toHaveBeenCalled();
});

it("oferece o download da extensão e guarda a pasta escolhida", async () => {
  start();
  expect(screen.getByRole("link", { name: "Baixar extensão" })).toHaveAttribute("href", "/extensions/tiktok-para-fluxo.zip?v=1.0.0");
  await screen.findAllByRole("option", { name: "Loja" });
  fireEvent.change(screen.getByLabelText("Pasta dos envios"), { target: { value: "Loja" } });
  expect(JSON.parse(localStorage.getItem("avanca:extensao-destino:owner")!)).toEqual({ kind: "posts", folder: "Loja" });
});
