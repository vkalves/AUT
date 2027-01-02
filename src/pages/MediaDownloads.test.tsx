import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import MediaDownloads from "./MediaDownloads";
import { HD_MESSAGE } from "@/features/media-download/tiktok";
import { queueTiming, resetSendQueue } from "@/features/media-download/send-queue";

const { download, save, revoke, warm, instagram } = vi.hoisted(() => ({
  download: vi.fn(), save: vi.fn(), revoke: vi.fn(), warm: vi.fn(), instagram: vi.fn(),
}));
vi.mock("@/features/media-download/instagram-client", () => ({ getInstagramMedia: instagram }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/features/media-download/client", () => ({ getTikTokVideo: download }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({
  loadFlowFolders: async () => ["Loja"], addMedia: save,
}));
vi.mock("@/features/x/clean-video", () => ({ prepareVideoEngine: warm }));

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
  fireEvent.change(screen.getByLabelText("Link do TikTok ou do Instagram"), {target:{value:"https://vt.tiktok.com/abcd/"}});
  fireEvent.click(screen.getByText("Buscar pelo TikWM"));
  return invalidate;
}
const gap = queueTiming.lookupGap;
beforeEach(() => { queueTiming.lookupGap = 0; warm.mockResolvedValue(undefined); });
afterEach(() => {
  cleanup();
  resetSendQueue();
  queueTiming.lookupGap = gap;
  window.history.replaceState(null, "", "/");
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
  fireEvent.submit(screen.getByLabelText("Link do TikTok ou do Instagram").closest("form")!);
  expect(download).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Novo link"));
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
  expect(save).toHaveBeenCalledWith([file],"owner","stories","Loja",expect.any(Function),expect.any(Object));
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
  expect(save).toHaveBeenLastCalledWith([file],"owner","posts","",expect.any(Function),expect.any(Object));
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

it("quando a HD não vem, oferece a versão menor e mostra a qualidade dela", async () => {
  download.mockRejectedValueOnce(new Error(HD_MESSAGE));
  start();
  const smaller = await screen.findByRole("button", { name: "Buscar a versão menor" });
  expect(download.mock.calls[0][4]).toMatchObject({ smaller: false });
  download.mockImplementationOnce(async (...args) => { args[4].onSmaller(576); return file; });
  fireEvent.click(smaller);
  await screen.findByText("Qualidade 576p, menor que 1080p.");
  expect(download.mock.calls[1][4]).toMatchObject({ smaller: true });
});

const link = "https://www.tiktok.com/@perfil/video/7106594312292453675";

// A extensão fala com a página por postMessage, na própria janela e origem.
function fromExtension({ origin = window.location.origin, id = "pedido-1" as string | null } = {}) {
  stubURL();
  if (!download.getMockImplementation()) download.mockResolvedValue(file);
  save.mockResolvedValue({ errors: [], ids: ["media"] });
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={cache}><MemoryRouter><MediaDownloads /></MemoryRouter></QueryClientProvider>);
  const event = new MessageEvent("message", { origin, data: { source: "avanca-extensao", type: "tiktok", link, ...(id ? { id } : {}) } });
  Object.defineProperty(event, "source", { value: window });
  act(() => { window.dispatchEvent(event); });
  return posted;
}
const result = (ok: boolean, message: string, id: string | null = "pedido-1") =>
  [{ source: "avanca-site", type: "resultado", ok, message, ...(id ? { id } : {}) }, window.location.origin] as const;

it("limpa e salva no destino escolhido o link enviado pela extensão", async () => {
  localStorage.setItem("avanca:extensao-destino:owner", JSON.stringify({ kind: "stories", folder: "Loja" }));
  const posted = fromExtension();
  await waitFor(() => expect(posted).toHaveBeenCalledWith(...result(true, "Salvo no Modo Fluxo: Stories · Loja.")));
  expect(posted).toHaveBeenCalledWith({ source: "avanca-site", type: "pronto" }, window.location.origin);
  expect(download).toHaveBeenCalledWith(link, "owner", expect.any(AbortSignal), expect.any(Function), expect.any(Object));
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith([file], "owner", "stories", "Loja", expect.any(Function), expect.any(Object));
});

it("continua a responder à extensão 1.0, que não mandava identificador", async () => {
  const posted = fromExtension({ id: null });
  await waitFor(() => expect(posted).toHaveBeenCalledWith(...result(true, "Salvo no Modo Fluxo: Posts e Reels · Sem pasta.", null)));
});

it("ignora um pedido vindo de outro site", async () => {
  fromExtension({ origin: "https://exemplo.test" });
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

it("prepara o limpador de vídeo assim que a aba de envio abre", async () => {
  window.history.replaceState(null, "", "/avanca/baixar-midias#extensao");
  start();
  await waitFor(() => expect(warm).toHaveBeenCalled());
  const queue = screen.getByRole("region", { name: "Vários de uma vez" });
  const form = screen.getByLabelText("Link do TikTok ou do Instagram").closest("form")!;
  expect(queue.compareDocumentPosition(form) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it("oferece o download da extensão e guarda a pasta escolhida", async () => {
  start();
  expect(screen.getByRole("link", { name: "Baixar extensão" })).toHaveAttribute("href", "/extensions/tiktok-para-fluxo.zip?v=1.7.0");
  await screen.findAllByRole("option", { name: "Loja" });
  fireEvent.change(screen.getByLabelText("Pasta dos envios"), { target: { value: "Loja" } });
  expect(JSON.parse(localStorage.getItem("avanca:extensao-destino:owner")!)).toEqual({ kind: "posts", folder: "Loja" });
});

it("busca um Reel do Instagram pela importação do Modo Fluxo", async () => {
  stubURL();
  const reel = new File(["video"], "reel-DY2PcmxiBE2.mp4", { type: "video/mp4" });
  instagram.mockResolvedValue([reel]);
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MediaDownloads /></MemoryRouter></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Link do TikTok ou do Instagram"), { target: { value: "https://www.instagram.com/reel/DY2PcmxiBE2/" } });
  fireEvent.click(screen.getByRole("button", { name: "Buscar no Instagram" }));
  expect(await screen.findByRole("link", { name: "Baixar no computador" })).toHaveAttribute("download", reel.name);
  expect(instagram).toHaveBeenCalledWith("https://www.instagram.com/reel/DY2PcmxiBE2/", expect.any(AbortSignal));
  expect(download).not.toHaveBeenCalled();
});

const carousel = () => [1, 2, 3].map(n => new File([`foto ${n}`], `instagram-CmUv48DLvxd-${n}.jpg`, { type: "image/jpeg" }));
async function searchPost(files: File[]) {
  stubURL();
  instagram.mockResolvedValue(files);
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><MediaDownloads /></MemoryRouter></QueryClientProvider>);
  fireEvent.change(screen.getByLabelText("Link do TikTok ou do Instagram"), { target: { value: "https://www.instagram.com/p/CmUv48DLvxd/" } });
  fireEvent.click(screen.getByRole("button", { name: "Buscar no Instagram" }));
  await screen.findByRole("button", { name: "Enviar ao Fluxo" });
  await waitFor(() => expect(screen.getByRole("button", { name: "Enviar ao Fluxo" })).toBeEnabled());
}

it("mostra uma foto e salva-a", async () => {
  const [photo] = carousel();
  save.mockResolvedValue({ ids: ["1"], errors: [] });
  await searchPost([photo]);
  expect(screen.getByAltText("Prévia da foto")).toHaveAttribute("src", "blob:local");
  fireEvent.click(screen.getByRole("button", { name: "Enviar ao Fluxo" }));
  await screen.findByText("Foto salva na biblioteca.");
});

it("mostra os itens de um carrossel e, depois de uma falha, só envia o que faltou", async () => {
  const files = carousel();
  save.mockImplementationOnce(async (_files, _user, _kind, _folder, _progress, callbacks) => {
    callbacks.onItem({ index: 0, status: "done" });
    return { ids: ["1"], errors: [{ name: files[1].name, message: "Falha no upload." }] };
  });
  await searchPost(files);
  expect(screen.getByText("3 arquivos")).toBeInTheDocument();
  expect(screen.getAllByRole("img", { name: /Prévia do arquivo/ })).toHaveLength(3);
  expect(screen.getByRole("link", { name: "Baixar arquivo 2" })).toHaveAttribute("download", files[1].name);
  expect(screen.getByRole("button", { name: "Baixar tudo no computador" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Enviar ao Fluxo" }));
  await screen.findByText("1 de 3 salvos. Falha no upload.");
  save.mockImplementation(async (sending: File[]) => ({ ids: sending.map(file => file.name), errors: [] }));
  fireEvent.click(screen.getByRole("button", { name: "Enviar ao Fluxo" }));
  await screen.findByText("3 arquivos salvos na biblioteca.");
  expect(save.mock.calls.at(-1)![0]).toEqual(files.slice(1));
});
