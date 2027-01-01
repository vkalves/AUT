import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Board } from "@/features/mining/api";

const api = vi.hoisted(() => ({
  loadBoard: vi.fn(), loadCovers: vi.fn(async (_user: string, codes: string[]) => codes.map(code => ({ code, thumb: "", caption: `Legenda ${code} #praia` }))),
  addProfiles: vi.fn(async () => 1), hideProfile: vi.fn(async () => {}), saveTags: vi.fn(async () => {}), markSent: vi.fn(async () => {}), saveReading: vi.fn(async () => {}),
}));
vi.mock("@/features/mining/api", () => ({ ...api, boardKey: (id: string) => ["mining", id], MAX_PROFILES: 100 }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({ addMedia: vi.fn(), loadFlowFolders: async () => ["Praia"] }));
const reader = vi.hoisted(() => ({
  state: { extension: "ready", running: false, stopping: false, done: 0, total: 0, current: "", notice: "" }, readProfiles: vi.fn(async () => {}),
}));
vi.mock("@/features/mining/reader", async original => ({
  ...await original<object>(), readerState: () => reader.state, subscribeReader: () => () => {}, detectExtension: async () => {}, readProfiles: reader.readProfiles,
}));
const queue = vi.hoisted(() => ({ items: [] as { link: string; status: string; detail: string }[], listeners: new Set<() => void>(), enqueue: vi.fn() }));
vi.mock("@/features/media-download/send-queue", () => ({
  enqueue: queue.enqueue, sendQueue: () => queue.items, subscribeSendQueue: (listener: () => void) => { queue.listeners.add(listener); return () => queue.listeners.delete(listener); },
}));
import Mining from "./Mining";

const now = Date.now(), DAY = 86_400_000;
const profile = (username: string, values = {}) => ({
  username, name: "", avatar: "", verified: false, followers: 1000, tags: [], hidden: false, problem: "" as const, checkedAt: now, followersAt: now, ...values,
});
const post = (code: string, values = {}) => ({
  code, username: "loja", kind: "reel" as const, at: now - 4 * DAY, views: 1000, likes: 10, comments: 1, seconds: 10, slides: null,
  musicId: "9", music: "Som", artist: "Banda", partners: ["parceira"], sentAt: null, ...values,
});
const board = (): Board => ({
  profiles: [profile("loja", { tags: ["praia"], checkedAt: now - 9 * 3600_000 }), profile("outra"), profile("removida", { hidden: true, checkedAt: null })],
  posts: [...Array.from({ length: 6 }, (_, n) => post(`NORMAL${n}`)), post("VIRAL", { views: 8000 }), post("FOTO1", { username: "outra", kind: "photo", views: null })],
  history: [],
});
function show(path = "/avanca/minerar") {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Mining /></MemoryRouter></QueryClientProvider>);
}
beforeEach(() => { api.loadBoard.mockResolvedValue(board()); reader.state = { ...reader.state, extension: "ready", notice: "" }; queue.items = []; });
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

it("mostra primeiro o que mais passou do normal e lê só os perfis vencidos", async () => {
  show();
  const cards = await screen.findAllByRole("button", { name: /^Ver (reel|foto|carrossel) de @/ });
  expect(cards).toHaveLength(8);
  expect(cards[0]).toHaveTextContent("8x");
  await waitFor(() => expect(reader.readProfiles).toHaveBeenCalledTimes(1));
  expect((reader.readProfiles.mock.calls[0] as unknown[])[2]).toMatchObject([{ username: "loja" }]);
  fireEvent.click(screen.getByLabelText("Só virais (3x+)"));
  expect(screen.getAllByRole("button", { name: /^Ver (reel|foto) de @/ })).toHaveLength(1);
});

it("envia os marcados ao Fluxo e mostra como enviados quando terminam", async () => {
  show();
  fireEvent.click((await screen.findAllByLabelText("Marcar post de @loja"))[0]);
  fireEvent.click(within(screen.getByRole("region", { name: "Posts marcados" })).getByRole("button", { name: "Enviar ao Fluxo" }));
  expect(await screen.findByLabelText("Pasta dos envios")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  const link = "https://www.instagram.com/reel/VIRAL/";
  expect(queue.enqueue).toHaveBeenCalledWith("u", expect.anything(), [{ link }]);
  queue.items = [{ link, status: "done", detail: "" }];
  queue.listeners.forEach(listener => listener());
  expect(await screen.findByRole("button", { name: "Enviado" })).toBeInTheDocument();
  expect(api.markSent).toHaveBeenCalledWith("u", "VIRAL");
});

it("só adiciona depois da confirmação de perfis públicos e adultos", async () => {
  show("/avanca/minerar?perfil=nova");
  expect(await screen.findByLabelText("Perfis")).toHaveValue("nova");
  const save = screen.getByRole("button", { name: "Acompanhar" });
  expect(save).toBeDisabled();
  fireEvent.change(screen.getByLabelText("Perfis"), { target: { value: "@nova\nhttps://www.instagram.com/mais.uma/\nloja" } });
  fireEvent.change(screen.getByLabelText("Tags (opcional)"), { target: { value: "praia, praia ,sol" } });
  fireEvent.click(screen.getByRole("checkbox", { name: /pessoas adultas/ }));
  fireEvent.click(screen.getByRole("button", { name: "Acompanhar 2 perfis" }));
  await waitFor(() => expect(api.addProfiles).toHaveBeenCalledWith(["nova", "mais.uma"], ["praia", "sol"]));
  await waitFor(() => expect(screen.queryByLabelText("Perfis")).not.toBeInTheDocument());
});

it("abre o perfil que já é acompanhado, e remover pede confirmação", async () => {
  show("/avanca/minerar?perfil=loja");
  expect(await screen.findByRole("heading", { name: "@loja" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Parar de acompanhar" }));
  expect(api.hideProfile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Remover" }));
  await waitFor(() => expect(api.hideProfile).toHaveBeenCalledWith("loja"));
});

it("percorre perfis, músicas e estratégias", async () => {
  show();
  fireEvent.click(await screen.findByRole("tab", { name: "Perfis" }));
  expect(screen.getAllByRole("row")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Não sugerir @parceira" }));
  await waitFor(() => expect(api.hideProfile).toHaveBeenCalledWith("parceira"));
  fireEvent.click(screen.getByRole("tab", { name: "Músicas" }));
  expect(await screen.findByRole("link", { name: "Abrir Som no Instagram" })).toHaveAttribute("href", "https://www.instagram.com/reels/audio/9/");
  fireEvent.click(screen.getByRole("tab", { name: "Estratégias" }));
  expect(screen.getByText(/Ainda há poucos posts/)).toBeInTheDocument();
});

it("explica o que fazer sem perfis, sem extensão e quando o servidor falha", async () => {
  api.loadBoard.mockResolvedValue({ profiles: [], posts: [], history: [] });
  reader.state = { ...reader.state, extension: "missing" };
  show();
  expect(await screen.findByRole("heading", { name: "Comece pelos perfis do seu nicho" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "Baixar extensão" })).toHaveAttribute("href", "/extensions/tiktok-para-fluxo.zip?v=1.5.0");
  cleanup();
  api.loadBoard.mockRejectedValue(new Error("Não foi possível falar com a Avança."));
  show();
  expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent("Não foi possível falar com a Avança.");
});
