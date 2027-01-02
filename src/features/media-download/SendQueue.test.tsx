import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { writeDestination } from "./extension";
import { SendQueue } from "./SendQueue";
import { queueTiming, resetSendQueue } from "./send-queue";
import { HD_MESSAGE } from "./tiktok";

const { download, add } = vi.hoisted(() => ({ download: vi.fn(), add: vi.fn() }));
vi.mock("./client", () => ({ getTikTokVideo: download }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({ addMedia: add, loadFlowFolders: async () => ["", "Loja"] }));
vi.mock("@/features/x/clean-video", () => ({ prepareVideoEngine: async () => {} }));

const video = (n: number) => `https://www.tiktok.com/@perfil/video/71065943122924536${String(n).padStart(2, "0")}`;
const file = new File(["video"], "tiktok.mp4", { type: "video/mp4" });
const defaults = { ...queueTiming };

beforeEach(() => {
  Object.assign(queueTiming, { lookupGap: 0, retries: [0, 0], comeback: 0 });
  download.mockResolvedValue(file);
  add.mockResolvedValue({ ids: ["media"], errors: [] });
  render(<QueryClientProvider client={new QueryClient()}><SendQueue userId="owner" /></QueryClientProvider>);
});
afterEach(() => {
  cleanup();
  resetSendQueue();
  Object.assign(queueTiming, defaults);
  vi.resetAllMocks();
  localStorage.clear();
});

const box = () => screen.getByRole("textbox", { name: "Vários links" });

it("envia vários links colados de uma vez, na categoria e pasta escolhidas", async () => {
  await screen.findByRole("option", { name: "Loja" });
  expect(screen.getByRole("button", { name: "Enviar links" })).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Categoria dos envios"), { target: { value: "stories" } });
  fireEvent.change(screen.getByLabelText("Pasta dos envios"), { target: { value: "Loja" } });
  fireEvent.change(box(), { target: { value: `olha ${video(1)}\n${video(2)}\n${video(1)}\nhttps://exemplo.test/x` } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar 2 links" }));
  expect(box()).toHaveValue("");
  await screen.findByText("2 de 2 salvos");
  expect(add).toHaveBeenCalledTimes(2);
  expect(add).toHaveBeenCalledWith([file], "owner", "stories", "Loja", expect.any(Function), expect.any(Object));
  fireEvent.click(screen.getByRole("button", { name: "Limpar concluídos" }));
  expect(screen.queryByRole("list", { name: "Fila de envio" })).toBeNull();
});

it("mostra o vídeo que falhou e permite tentar de novo", async () => {
  download.mockRejectedValueOnce(new Error("Vídeo indisponível."));
  fireEvent.change(box(), { target: { value: video(1) } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar 1 link" }));
  await screen.findByText("Vídeo indisponível.");
  expect(screen.getByRole("status")).toHaveTextContent("0 de 1 salvos · 1 com erro");
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByText("1 de 1 salvos");
});

it("quando a HD não vem, a pessoa decide se quer a versão menor", async () => {
  download.mockRejectedValue(new Error(HD_MESSAGE));
  fireEvent.change(box(), { target: { value: video(1) } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar 1 link" }));
  const accept = await screen.findByRole("button", { name: "Salvar a versão menor" });
  expect(add).not.toHaveBeenCalled();
  download.mockResolvedValue(file);
  fireEvent.click(accept);
  await screen.findByText("1 de 1 salvos");
  expect(download.mock.calls.at(-1)![4]).toMatchObject({ smaller: true });
});

it("oferece tentar de novo todos os que falharam", async () => {
  download.mockRejectedValueOnce(new Error("Vídeo indisponível.")).mockRejectedValueOnce(new Error("Vídeo indisponível."));
  fireEvent.change(box(), { target: { value: `${video(1)}\n${video(2)}` } });
  fireEvent.click(screen.getByRole("button", { name: "Enviar 2 links" }));
  fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo os 2 com erro" }));
  await screen.findByText("2 de 2 salvos");
});

it("acompanha a pasta escolhida na extensão com a tela aberta", async () => {
  await screen.findByRole("option", { name: "Loja" });
  act(() => writeDestination("owner", { kind: "stories", folder: "Loja" }));
  expect(screen.getByLabelText("Pasta dos envios")).toHaveValue("Loja");
  expect(screen.getByLabelText("Categoria dos envios")).toHaveValue("stories");
});
