import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const saveReading = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("./api", () => ({ saveReading, boardKey: (id: string) => ["mining", id] }));
import type { MinedProfile } from "./analysis";
import { detectExtension, isStale, readerState, readerTiming, readProfiles, resetReader, stopReading } from "./reader";

const now = Date.now();
const profile = (username: string, values: Partial<MinedProfile> = {}): MinedProfile => ({
  username, name: "", avatar: "", verified: false, followers: null, tags: [], hidden: false, problem: "", checkedAt: null, followersAt: null, ...values,
});
type Message = { type: string; username?: string; id?: string };
let asked: Message[] = [], answers: Record<string, unknown> = {}, version: string | undefined;
/** Faz o papel do script da extensão: nesta janela as mensagens do jsdom não trazem origem nem source. */
const say = (data: object) => window.dispatchEvent(new MessageEvent("message", { data: { source: "avanca-extensao", ...data }, origin: window.location.origin, source: window }));
beforeEach(() => {
  asked = []; answers = {}; version = "1.5.0";
  Object.assign(readerTiming, { hello: 5, tries: 2, answer: 30 });
  vi.spyOn(window, "postMessage").mockImplementation(((message: Message & { source: string }) => {
    if (message.type !== "oi") asked.push(message);
    queueMicrotask(() => {
      if (message.type === "oi" && version) say({ type: "versao", version });
      if (message.type === "ler_perfil" && message.username! in answers) say({ type: "perfil_lido", id: message.id, answer: answers[message.username!] });
    });
  }) as typeof window.postMessage);
});
afterEach(() => { resetReader(); saveReading.mockReset(); vi.restoreAllMocks(); });
const read = (...profiles: MinedProfile[]) => readProfiles("u", new QueryClient(), profiles);
const names = () => asked.filter(message => message.type === "ler_perfil").map(message => message.username);

it("reconhece a extensão, a versão antiga e a falta dela", async () => {
  for (const [value, state] of [["1.5.0", "ready"], ["1.10.0", "ready"], ["2.0", "ready"], ["1.4.9", "old"], [undefined, "missing"]] as const) {
    version = value;
    await detectExtension();
    expect(readerState().extension).toBe(state);
  }
});

it("lê um por vez, mais fundo na primeira vez, e salva cada um", async () => {
  answers = { nova: { profile: { full_name: "N" }, posts: [1] }, antiga: { problem: "private" } };
  await read(profile("nova"), profile("antiga", { checkedAt: now, followersAt: now }));
  expect(asked).toMatchObject([
    { type: "ler_perfil", username: "nova", pages: 2, followers: true }, { type: "ler_perfil", username: "antiga", pages: 1, followers: false }, { type: "ler_fim" },
  ]);
  expect(saveReading.mock.calls).toEqual([["nova", { profile: { full_name: "N" }, posts: [1] }], ["antiga", { problem: "private" }]]);
  expect(readerState()).toMatchObject({ running: false, done: 2, notice: "" });
});

it("para tudo quando o Instagram pede, salvando o que já veio", async () => {
  answers = { a: { profile: {}, posts: [], stop: "pause", until: now }, b: { profile: {} } };
  await read(profile("a"), profile("b"));
  expect(names()).toEqual(["a"]);
  expect(saveReading).toHaveBeenCalledTimes(1);
  expect(readerState().notice).toContain("pediu uma pausa");
});

it("pula uma falha isolada e desiste na terceira seguida", async () => {
  answers = { b: { profile: {} }, a: { stop: "unavailable" } };
  await read(profile("a"), profile("b"));
  expect(readerState()).toMatchObject({ done: 1, notice: "" });
  await read(...["c", "d", "e", "f"].map(name => profile(name)));
  expect(names().slice(2)).toEqual(["c", "d", "e"]);
  expect(readerState().notice).toContain("não respondeu");
});

it("continua se o perfil foi removido no meio e mostra outra falha ao salvar", async () => {
  answers = { a: { profile: {} }, b: { profile: {} }, c: { profile: {} } };
  saveReading.mockRejectedValueOnce(new Error("Este perfil não está mais na sua lista.")).mockRejectedValueOnce(new Error("Sem conexão."));
  await read(profile("a"), profile("b"), profile("c"));
  expect(names()).toEqual(["a", "b"]);
  expect(readerState()).toMatchObject({ running: false, notice: "Sem conexão." });
});

it("recebe perfis novos durante a leitura, sem repetir, e para quando pedido", async () => {
  answers = { a: { profile: {} }, b: { profile: {} }, c: { profile: {} } };
  saveReading.mockImplementationOnce(async () => { void read(profile("b"), profile("c")); })
    .mockImplementationOnce(async () => { stopReading(); });
  await read(profile("a"), profile("b"));
  expect(names()).toEqual(["a", "b"]);
  expect(readerState()).toMatchObject({ total: 3, done: 2, running: false });
});

it("só lê de novo depois de seis horas", () => {
  expect([profile("a"), profile("a", { checkedAt: now }), profile("a", { checkedAt: now - 7 * 3600_000 }), profile("a", { hidden: true })].map(item => isStale(item)))
    .toEqual([true, false, true, false]);
});
