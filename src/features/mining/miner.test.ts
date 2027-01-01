import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({
  loadBoard: vi.fn(), saveFound: vi.fn(async (_people: unknown[], posts: unknown[]) => posts.length), saveReading: vi.fn(async () => 0), startRun: vi.fn(async () => {}),
}));
vi.mock("./api", () => ({ ...api, boardKey: (id: string) => ["mining", id] }));
import type { MinedPost, MinedProfile } from "./analysis";
import { detectExtension, isDue, mine, minerState, minerTiming, resetMiner, stopMining } from "./miner";

const now = Date.now();
const profile = (username: string, values: Partial<MinedProfile> = {}): MinedProfile => ({
  username, name: "", avatar: "", verified: false, followers: null, hidden: false, problem: "", checkedAt: null, followersAt: null, ...values,
});
const board = (words: string[], profiles: MinedProfile[] = [], posts: Partial<MinedPost>[] = [], explore = false) => ({
  niche: { words, explore, runAt: null }, profiles, history: [], posts: posts.map(post => ({ code: "C", username: "a", kind: "reel", at: now, views: 1, partners: [], sentAt: null, foundAt: now, ...post })),
});
type Message = { type: string; what?: string; word?: string; username?: string; id?: string; similar?: boolean };
let asked: Message[] = [], answers: Record<string, unknown> = {}, version: string | undefined;
/** Faz o papel do script da extensão: nesta janela as mensagens do jsdom não trazem origem nem source. */
const say = (data: object) => window.dispatchEvent(new MessageEvent("message", { data: { source: "avanca-extensao", ...data }, origin: window.location.origin, source: window }));
beforeEach(() => {
  asked = []; answers = {}; version = "1.6.0";
  Object.assign(minerTiming, { hello: 5, tries: 2, answer: 30 });
  vi.spyOn(window, "postMessage").mockImplementation(((message: Message & { source: string }) => {
    if (message.type !== "oi") asked.push(message);
    queueMicrotask(() => {
      if (message.type === "oi" && version) say({ type: "versao", version });
      const key = message.word ?? message.username ?? message.what;
      if (message.type === "ler" && key! in answers) say({ type: "lido", id: message.id, answer: answers[key!] });
    });
  }) as typeof window.postMessage);
});
afterEach(() => { resetMiner(); vi.clearAllMocks(); vi.restoreAllMocks(); });
const run = (like?: string) => mine("u", new QueryClient(), like);
const requests = () => asked.filter(message => message.type === "ler").map(message => message.word ?? message.username ?? message.what);

it("reconhece a extensão, a versão antiga e a falta dela", async () => {
  for (const [value, state] of [["1.6.0", "ready"], ["1.10.0", "ready"], ["2.0", "ready"], ["1.5.9", "old"], [undefined, "missing"]] as const) {
    version = value;
    await detectExtension();
    expect(minerState().extension).toBe(state);
  }
});

it("procura as palavras, segue o exemplo, olha o Explorar e lê quem apareceu", async () => {
  answers = {
    praia: { posts: [{ code: "1" }, { code: "2" }], people: [{ username: "nova" }] }, exemplo: { profile: {}, posts: [], people: [{ username: "irma" }] },
    explorar: { posts: [{ code: "3" }], people: [] }, nova: { profile: { full_name: "N" }, posts: [1] }, irma: { problem: "private" },
  };
  api.loadBoard.mockResolvedValueOnce(board(["praia", "@exemplo"], [], [], true)).mockResolvedValue(board([], [profile("nova"), profile("irma", { followersAt: now }), profile("exemplo", { checkedAt: now })]));
  await run();
  expect(api.startRun).toHaveBeenCalledTimes(1);
  expect(asked).toMatchObject([
    { what: "busca", word: "praia" }, { what: "perfil", username: "exemplo", similar: true, followers: true }, { what: "explorar" },
    { what: "perfil", username: "nova", similar: false, followers: true }, { what: "perfil", username: "irma", followers: false }, { type: "ler_fim" },
  ]);
  expect(api.saveFound.mock.calls).toEqual([
    [[{ username: "nova" }], [{ code: "1" }, { code: "2" }]], [[{ username: "exemplo" }], []], [[{ username: "irma" }], []], [[], [{ code: "3" }]],
  ]);
  expect(api.saveReading).toHaveBeenCalledWith("nova", { profile: { full_name: "N" }, posts: [1], problem: undefined });
  // A lista estava vazia, então os dois primeiros já foram para a tela; o outro espera a pessoa pedir.
  expect(minerState()).toMatchObject({ running: false, done: 5, total: 5, found: 3, pending: 1, notice: "" });
});

it("chega a novos criadores pelos citados quando a busca traz poucos", async () => {
  answers = { praia: { posts: [], people: [], tried: ["busca 404 0", "aba 0"] }, citada: { profile: {}, posts: [] } };
  const known = profile("a", { checkedAt: now });
  api.loadBoard.mockResolvedValueOnce(board(["praia"])).mockResolvedValueOnce(board([], [known], [{ partners: ["citada"] }])).mockResolvedValue(board([], [known, profile("citada")]));
  await run();
  expect(api.saveFound).toHaveBeenCalledWith([{ username: "citada" }], []);
  expect(requests()).toEqual(["praia", "citada"]);
  expect(minerState().notice).toContain("não mostrou nada para “praia”");
  expect(minerState().detail).toBe("busca 404 0 · aba 0");
});

it("mais como este: lê só os parecidos, ou os citados quando não há indicação", async () => {
  api.loadBoard.mockResolvedValue(board(["praia"], [profile("irma"), profile("prima"), profile("outra"), profile("loja", { checkedAt: now })]));
  answers = { loja: { profile: {}, posts: [], people: [{ username: "irma" }] }, irma: { profile: {}, posts: [] }, prima: { profile: {}, posts: [] } };
  await run("loja");
  expect(requests()).toEqual(["loja", "irma"]);
  answers.loja = { profile: {}, posts: [{ partners: ["loja", "prima"] }] };
  asked = [];
  await run("loja");
  expect(requests()).toEqual(["loja", "prima"]);
  answers.loja = { profile: {}, posts: [] };
  await run("loja");
  expect(minerState()).toMatchObject({ running: false, notice: "O Instagram não indicou ninguém parecido com @loja." });
});

it("para tudo quando o Instagram pede, salvando o que já veio", async () => {
  answers = { a: { posts: [{ code: "1" }], people: [], stop: "pause", until: now }, b: { posts: [], people: [] } };
  api.loadBoard.mockResolvedValue(board(["a", "b"]));
  await run();
  expect(requests()).toEqual(["a"]);
  expect(api.saveFound).toHaveBeenCalledTimes(1);
  expect(minerState()).toMatchObject({ running: false, found: 1 });
  expect(minerState().notice).toContain("pediu uma pausa");
});

it("pula uma falha isolada e desiste na terceira seguida", async () => {
  answers = { b: { posts: [{ code: "1" }], people: [] } };
  api.loadBoard.mockResolvedValue(board(["a", "b", "c", "d", "e", "f"]));
  await run();
  expect(requests()).toEqual(["a", "b", "c", "d", "e"]);
  expect(minerState().notice).toContain("não respondeu");
});

it("continua se o criador foi recusado no meio, mostra outra falha e para quando pedido", async () => {
  answers = { a: { profile: {} }, b: { profile: {} }, c: { profile: {} } };
  api.loadBoard.mockResolvedValue(board([], [profile("a"), profile("b"), profile("c")]));
  api.saveReading.mockRejectedValueOnce(new Error("Este criador não está mais na sua lista.")).mockRejectedValueOnce(new Error("Sem conexão."));
  await run();
  expect(requests()).toEqual(["a", "b"]);
  expect(minerState()).toMatchObject({ running: false, notice: "Sem conexão." });
  asked = [];
  api.saveReading.mockImplementationOnce(async () => { stopMining(); return 1; });
  await run();
  expect(requests()).toEqual(["a"]);
  expect(minerState()).toMatchObject({ running: false, stopping: false, notice: "" });
});

it("procura de novo ao abrir depois de seis horas", () => {
  expect([null, now, now - 7 * 3600_000].map(runAt => isDue(runAt))).toEqual([true, false, true]);
});
