import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
function start() {
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = () => "blob:local";
    static revokeObjectURL = revoke;
  });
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
  vi.resetAllMocks();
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
  await screen.findByText("Loja");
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
  await screen.findByText("Loja");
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
