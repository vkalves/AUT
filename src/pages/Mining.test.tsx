import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Board } from "@/features/mining/api";

const api = vi.hoisted(() => ({
  loadBoard: vi.fn(), loadCovers: vi.fn(async (_user: string, codes: string[]) => codes.map(code => ({ code, thumb: "", caption: `Legenda ${code} #praia` }))),
  saveNiche: vi.fn(async () => {}), hideProfile: vi.fn(async () => {}), dismissPosts: vi.fn(async () => {}), markSent: vi.fn(async () => {}),
}));
vi.mock("@/features/mining/api", () => ({ ...api, boardKey: (id: string) => ["mining", id] }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({ addMedia: vi.fn(), loadFlowFolders: async () => ["Praia"] }));
const miner = vi.hoisted(() => ({
  state: { extension: "ready", running: false, stopping: false, done: 0, total: 0, step: "", found: 0, pending: 0, notice: "", detail: "" },
  mine: vi.fn(async () => {}), showFound: vi.fn(async () => {}),
}));
vi.mock("@/features/mining/miner", async original => ({
  ...await original<object>(), minerState: () => miner.state, subscribeMiner: () => () => {}, detectExtension: async () => {}, mine: miner.mine, showFound: miner.showFound,
}));
const queue = vi.hoisted(() => ({ items: [] as { link: string; status: string; detail: string }[], listeners: new Set<() => void>(), enqueue: vi.fn() }));
vi.mock("@/features/media-download/send-queue", () => ({
  enqueue: queue.enqueue, sendQueue: () => queue.items, subscribeSendQueue: (listener: () => void) => { queue.listeners.add(listener); return () => queue.listeners.delete(listener); },
}));
import Mining from "./Mining";

const now = Date.now(), DAY = 86_400_000;
const profile = (username: string, values = {}) => ({
  username, name: "", avatar: "", verified: false, followers: 1000, hidden: false, problem: "" as const, checkedAt: now, followersAt: now, ...values,
});
const post = (code: string, values = {}) => ({
  code, username: "loja", kind: "reel" as const, at: now - 4 * DAY, views: 1000, likes: 10, comments: 1, seconds: 10, slides: null,
  musicId: "9", music: "Som", artist: "Banda", partners: ["parceira"], sentAt: null, foundAt: now - DAY, ...values,
});
const board = (): Board => ({
  niche: { words: ["modelo praia", "@exemplo"], explore: false, runAt: now - 3600_000 },
  profiles: [profile("loja"), profile("outra"), profile("recusada", { hidden: true })],
  posts: [...Array.from({ length: 6 }, (_, n) => post(`NORMAL${n}`)), post("VIRAL", { views: 8000, foundAt: now }), post("FOTO1", { username: "outra", kind: "photo", views: null }), post("JAFOI", { sentAt: now })],
  history: [],
});
function show(path = "/avanca/minerar") {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter initialEntries={[path]}><Mining /></MemoryRouter></QueryClientProvider>);
}
const cards = () => screen.findAllByRole("button", { name: /^Ver (reel|foto|carrossel) de @/ });
beforeEach(() => { api.loadBoard.mockResolvedValue(board()); miner.state = { ...miner.state, extension: "ready", running: false, notice: "", detail: "", pending: 0, found: 0, total: 0 }; queue.items = []; });
afterEach(() => { cleanup(); localStorage.clear(); vi.clearAllMocks(); });

it("começa perguntando o nicho, e salvar já minera", async () => {
  api.loadBoard.mockResolvedValue({ niche: null, profiles: [], posts: [], history: [] });
  show();
  fireEvent.change(await screen.findByLabelText("Palavras do nicho"), { target: { value: "Modelo Biquíni, #praia, https://www.instagram.com/exemplo/" } });
  expect(within(screen.getByRole("list", { name: "O que será procurado" })).getAllByRole("listitem").map(item => item.textContent)).toEqual(["modelo biquíni", "praia", "@exemplo"]);
  const save = screen.getByRole("button", { name: "Salvar e minerar" });
  expect(save).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox", { name: /pessoas adultas/ }));
  api.saveNiche.mockRejectedValueOnce(new Error("Uma dessas palavras remete a menores de idade."));
  fireEvent.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("remete a menores");
  fireEvent.change(screen.getByLabelText("Palavras do nicho"), { target: { value: "modelo biquíni, praia, @exemplo" } });
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(miner.mine).not.toHaveBeenCalled();
  fireEvent.click(save);
  await waitFor(() => expect(miner.mine).toHaveBeenCalledWith("u", expect.anything()));
  expect(api.saveNiche).toHaveBeenLastCalledWith(["modelo biquíni", "praia", "@exemplo"], false, true);
});

it("mostra primeiro o que sobe mais rápido, só Reels ainda não enviados", async () => {
  show();
  const found = await cards();
  expect(found).toHaveLength(7);
  expect(found[0]).toHaveTextContent("8x");
  expect(found[0]).toHaveTextContent("Novo");
  // A última busca foi há uma hora: nada roda sozinho.
  expect(miner.mine).not.toHaveBeenCalled();
  fireEvent.click(screen.getByLabelText("Só novos"));
  expect(await cards()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Minerar agora" }));
  expect(miner.mine).toHaveBeenCalledWith("u", expect.anything());
});

it("procura sozinho ao abrir quando a última busca é antiga, a não ser que a pessoa desligue", async () => {
  const old = board();
  old.niche!.runAt = now - 9 * 3600_000;
  api.loadBoard.mockResolvedValue(old);
  show();
  await waitFor(() => expect(miner.mine).toHaveBeenCalledTimes(1));
  fireEvent.click(screen.getByLabelText("Minerar ao abrir"));
  cleanup();
  miner.mine.mockClear();
  show();
  await cards();
  expect(miner.mine).not.toHaveBeenCalled();
});

it("mostra o andamento e só troca a lista quando a pessoa pede", async () => {
  miner.state = { ...miner.state, running: true, step: "Procurando “praia”", found: 12, pending: 12, done: 1, total: 20 };
  show();
  expect(await screen.findByRole("status")).toHaveTextContent("Procurando “praia” · 12 vídeos e posts novos");
  expect((await screen.findAllByRole("button", { name: "Mais como este" }))[0]).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Mostrar 12 novos" }));
  expect(miner.showFound).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Só novos")).toBeChecked();
  cleanup();
  miner.state = { ...miner.state, running: false, found: 0, pending: 0 };
  show();
  expect(await screen.findByText(/sem nada novo/)).toBeInTheDocument();
});

it("mais como este, descartar e recusar o criador", async () => {
  show();
  fireEvent.click((await screen.findAllByRole("button", { name: "Mais como este" }))[0]);
  expect(miner.mine).toHaveBeenCalledWith("u", expect.anything(), "loja");
  fireEvent.click(screen.getAllByRole("button", { name: "Descartar post de @loja" })[0]);
  await waitFor(() => expect(screen.getAllByText("Mais como este")).toHaveLength(6), { timeout: 4000 });
  expect(api.dismissPosts).toHaveBeenCalledWith("u", ["VIRAL"]);
  fireEvent.click((await cards())[0]);
  fireEvent.click(await screen.findByRole("button", { name: "Não é do meu nicho" }));
  await waitFor(() => expect(api.hideProfile).toHaveBeenCalledWith("loja"));
  expect(await screen.findByText("Nenhum post com esses filtros.")).toBeInTheDocument();
});

it("envia os marcados ao Fluxo e mostra como enviados quando terminam", async () => {
  show();
  fireEvent.click(await screen.findByLabelText("Ocultar enviados"));
  fireEvent.click(screen.getAllByLabelText("Marcar post de @loja")[0]);
  fireEvent.click(within(screen.getByRole("region", { name: "Posts marcados" })).getByRole("button", { name: "Enviar ao Fluxo" }));
  expect(await screen.findByLabelText("Pasta dos envios")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Enviar" }));
  const link = "https://www.instagram.com/reel/VIRAL/";
  expect(queue.enqueue).toHaveBeenCalledWith("u", expect.anything(), [{ link }]);
  expect(screen.getAllByRole("button", { name: "Enviado" })).toHaveLength(1);
  queue.items = [{ link, status: "done", detail: "" }];
  queue.listeners.forEach(listener => listener());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Enviado" })).toHaveLength(2));
  expect(api.markSent).toHaveBeenCalledWith("u", "VIRAL");
});

it("o perfil vindo da extensão entra como exemplo no nicho", async () => {
  show("/avanca/minerar?perfil=nova");
  expect(await screen.findByLabelText("Palavras do nicho")).toHaveValue("@nova, modelo praia, @exemplo");
  fireEvent.click(screen.getByRole("button", { name: "Salvar e minerar" }));
  await waitFor(() => expect(miner.mine).toHaveBeenCalledTimes(1));
  expect(screen.queryByLabelText("Palavras do nicho")).not.toBeInTheDocument();
});

it("percorre músicas e estratégias e abre o criador", async () => {
  show();
  fireEvent.click((await screen.findAllByRole("button", { name: "@loja" }))[0]);
  expect(await screen.findByRole("heading", { name: "@loja" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Minerar parecidos" }));
  expect(miner.mine).toHaveBeenCalledWith("u", expect.anything(), "loja");
  fireEvent.click(screen.getByRole("tab", { name: "Músicas" }));
  expect(await screen.findByRole("link", { name: "Abrir Som no Instagram" })).toHaveAttribute("href", "https://www.instagram.com/reels/audio/9/");
  fireEvent.click(screen.getByRole("tab", { name: "Estratégias" }));
  expect(screen.getByText(/Ainda há poucos posts/)).toBeInTheDocument();
});

it("explica o que fazer sem a extensão, quando a busca não traz nada e quando o servidor falha", async () => {
  miner.state = { ...miner.state, extension: "missing" };
  show();
  expect(await screen.findByRole("link", { name: "Baixar extensão" })).toHaveAttribute("href", "/extensions/tiktok-para-fluxo.zip?v=1.6.0");
  expect(screen.queryByRole("button", { name: "Minerar agora" })).not.toBeInTheDocument();
  cleanup();
  miner.state = { ...miner.state, extension: "ready", notice: "O Instagram não mostrou nada para “praia”.", detail: "busca 404 0" };
  show();
  expect(await screen.findByRole("alert")).toHaveTextContent("Resposta do Instagram: busca 404 0");
  cleanup();
  api.loadBoard.mockRejectedValue(new Error("Não foi possível falar com a Avança."));
  show();
  expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent("Não foi possível falar com a Avança.");
});
