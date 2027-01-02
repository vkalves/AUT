import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectExtension, enqueue, queueTiming, resetSendQueue, retrySend, sendQueue } from "./send-queue";
import { readDestination } from "./extension";
import { BUSY_MESSAGE, HD_MESSAGE, PROVIDER_MESSAGE } from "./tiktok";

const { download, add, folders, instagram } = vi.hoisted(() => ({ download: vi.fn(), add: vi.fn(), folders: vi.fn(), instagram: vi.fn() }));
vi.mock("./client", () => ({ getTikTokVideo: download }));
vi.mock("./instagram-client", () => ({ getInstagramMedia: instagram }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({ addMedia: add, loadFlowFolders: folders }));
vi.mock("@/features/x/clean-video", () => ({ prepareVideoEngine: async () => {} }));

const video = (n: number) => `https://www.tiktok.com/@perfil/video/71065943122924536${String(n).padStart(2, "0")}`;
const file = new File(["video"], "tiktok.mp4", { type: "video/mp4" });
const defaults = { ...queueTiming };
let cache: QueryClient;

beforeEach(() => {
  Object.assign(queueTiming, { lookupGap: 0, instagramGap: 0, retries: [0, 0, 0], comeback: 0 });
  cache = new QueryClient();
  download.mockResolvedValue(file);
  add.mockResolvedValue({ ids: ["media"], errors: [] });
  folders.mockResolvedValue(["", "Loja"]);
});
afterEach(() => {
  resetSendQueue();
  Object.assign(queueTiming, defaults);
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetAllMocks();
  localStorage.clear();
});

const send = (...numbers: number[]) => enqueue("owner", cache, numbers.map(n => ({ link: video(n) })));
const statuses = () => sendQueue().map(item => item.status);
function message(data: unknown, origin = window.location.origin, source: unknown = window) {
  const event = new MessageEvent("message", { origin, data });
  Object.defineProperty(event, "source", { value: source });
  window.dispatchEvent(event);
}

it("leva oito vídeos ao mesmo tempo, todos pela limpeza de metadados, e atualiza a biblioteca", async () => {
  const waiting: (() => void)[] = [];
  download.mockImplementation(() => new Promise<File>(resolve => waiting.push(() => resolve(file))));
  const invalidate = vi.spyOn(cache, "invalidateQueries");
  send(1, 2, 3, 4, 5, 6, 7, 8, 9, 10);
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(8));
  expect(statuses()).toEqual([...Array(8).fill("working"), "waiting", "waiting"]);
  const finish = setInterval(() => waiting.shift()?.(), 1);
  await vi.waitFor(() => expect(statuses()).toEqual(Array(10).fill("done")));
  clearInterval(finish);
  // addMedia é o caminho da biblioteca que limpa os metadados antes de enviar.
  expect(add).toHaveBeenCalledTimes(10);
  expect(add).toHaveBeenCalledWith([file], "owner", "posts", "", expect.any(Function), expect.any(Object));
  expect(invalidate).toHaveBeenCalledWith({ queryKey: ["ig-flows", "owner"] });
});

it("espaça as consultas ao TikWM", async () => {
  vi.useFakeTimers();
  queueTiming.lookupGap = 1100;
  send(1, 2, 3);
  await vi.advanceTimersByTimeAsync(0);
  expect(download).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1100);
  expect(download).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1100);
  expect(download).toHaveBeenCalledTimes(3);
});

it("espera e tenta de novo quando o TikWM limita as consultas", async () => {
  download.mockRejectedValueOnce(new Error(BUSY_MESSAGE)).mockRejectedValueOnce(new Error(BUSY_MESSAGE));
  send(1);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(download).toHaveBeenCalledTimes(3);
});

it("desiste depois das tentativas, sem gravar nada, e deixa tentar de novo", async () => {
  download.mockRejectedValue(new Error(BUSY_MESSAGE));
  send(1);
  await vi.waitFor(() => expect(statuses()).toEqual(["error"]));
  // Quatro consultas em cada uma das três passagens pela fila.
  expect(download).toHaveBeenCalledTimes(12);
  expect(sendQueue()[0].detail).toBe(BUSY_MESSAGE);
  expect(add).not.toHaveBeenCalled();
  download.mockResolvedValue(file);
  retrySend(sendQueue()[0].key);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
});

it.each([
  ["o TikWM falha", () => download.mockRejectedValueOnce(new Error(PROVIDER_MESSAGE))],
  ["a conexão cai", () => download.mockRejectedValueOnce(new TypeError("Failed to fetch"))],
  ["o envio do arquivo falha", () => add.mockResolvedValueOnce({ ids: [], errors: [{ message: "Falha ao enviar o arquivo." }] })],
  ["o limpador não carrega", () => add.mockResolvedValueOnce({ ids: [], errors: [{ message: "Não foi possível limpar o arquivo. Ele não foi enviado." }] })],
])("quando %s, a mídia volta ao fim da fila sozinha e só responde quando termina", async (_, fail) => {
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  fail();
  enqueue("owner", cache, [{ link: video(1), reply: { id: "a" } }, { link: video(2), reply: { id: "b" } }]);
  await vi.waitFor(() => expect(statuses()).toEqual(["done", "done"]));
  expect(sendQueue().map(item => item.link)).toEqual([video(2), video(1)]);
  expect(posted.mock.calls.map(call => call[0]).sort((a, b) => a.id.localeCompare(b.id))).toMatchObject([{ id: "a", ok: true }, { id: "b", ok: true }]);
});

it("insiste na HD antes de desistir, e só salva a menor quando a pessoa aceita", async () => {
  download.mockRejectedValue(new Error(HD_MESSAGE));
  send(1);
  await vi.waitFor(() => expect(statuses()).toEqual(["error"]));
  // Na última passagem aceita que a HD não exista; se ela existe e falha, continua a ser erro.
  expect(download.mock.calls.map(call => [call[4].insist, call[4].smaller])).toEqual([[true, undefined], [true, undefined], [false, undefined]]);
  expect(sendQueue()[0].detail).toBe(HD_MESSAGE);
  expect(add).not.toHaveBeenCalled();
  download.mockImplementation(async (...args) => { args[4].onSmaller(576); return file; });
  retrySend(sendQueue()[0].key, true);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(download.mock.calls.at(-1)![4]).toMatchObject({ insist: false, smaller: true });
  expect(sendQueue()[0].detail).toContain("Sem pasta. Qualidade 576p. (");
});

it("diz quando o TikTok só tem a versão menor", async () => {
  download.mockImplementationOnce(async (...args) => { args[4].onSmaller(576); return file; });
  send(1, 2);
  await vi.waitFor(() => expect(statuses()).toEqual(["done", "done"]));
  expect(sendQueue()[0].detail).toContain("Qualidade 576p, a maior disponível.");
  expect(sendQueue()[1].detail).not.toContain("Qualidade");
});

it("quem voltou à fila descansa antes de tentar de novo", async () => {
  vi.useFakeTimers();
  queueTiming.comeback = 10000;
  download.mockRejectedValueOnce(new Error(PROVIDER_MESSAGE));
  send(1);
  await vi.advanceTimersByTimeAsync(9900);
  expect(download).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(download).toHaveBeenCalledTimes(2);
});

it("uma recusa do TikWM segura as consultas dos outros também", async () => {
  vi.useFakeTimers();
  queueTiming.lookupGap = 1000;
  queueTiming.retries = [5000];
  download.mockRejectedValueOnce(new Error(BUSY_MESSAGE));
  send(1, 2, 3);
  await vi.advanceTimersByTimeAsync(4900);
  expect(download).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(200);
  expect(download).toHaveBeenCalledTimes(2);
});

it("tenta de novo de uma vez todos os que falharam", async () => {
  add.mockResolvedValueOnce({ ids: [], errors: [{ message: "Arquivo recusado" }] }).mockResolvedValueOnce({ ids: [], errors: [{ message: "Arquivo recusado" }] });
  send(1, 2, 3);
  await vi.waitFor(() => expect(statuses()).toEqual(["error", "error", "done"]));
  retrySend();
  await vi.waitFor(() => expect(statuses()).toEqual(["done", "done", "done"]));
  expect(add).toHaveBeenCalledTimes(5);
});

it("salva cada envio da extensão na pasta escolhida para ele e guarda a última", async () => {
  folders.mockResolvedValue(["", "Loja", "sarah"]);
  localStorage.setItem("avanca:extensao-destino:owner", JSON.stringify({ kind: "stories", folder: "Loja" }));
  connectExtension("owner", cache);
  const ask = (n: number, folder?: string) => message({ source: "avanca-extensao", type: "link", id: String(n), link: video(n), folder });
  ask(1);
  ask(2, "sarah");
  ask(3, "");
  await vi.waitFor(() => expect(statuses()).toEqual(["done", "done", "done"]));
  expect(add.mock.calls.map(call => [call[2], call[3]])).toEqual([["stories", "Loja"], ["stories", "sarah"], ["stories", ""]]);
  expect(readDestination("owner")).toEqual({ kind: "stories", folder: "" });
});

it("reconhece uma pasta criada agora em outra aba", async () => {
  cache.setQueryData(["download-folders", "owner"], ["", "Loja"], { updatedAt: Date.now() - 10000 });
  folders.mockResolvedValue(["", "Loja", "nova"]);
  enqueue("owner", cache, [{ link: video(1), folder: "nova" }]);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(add.mock.calls[0][3]).toBe("nova");
});

it("segura uma trava enquanto trabalha, para o Chrome não congelar a aba escondida", async () => {
  let held: Promise<void> | undefined;
  const request = vi.fn((_name: string, _options: object, hold: () => Promise<void>) => (held = hold()));
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { locks: { request } }));
  send(1, 2);
  expect(request).toHaveBeenCalledTimes(1);
  const released = vi.fn();
  void held!.then(released);
  await vi.waitFor(() => expect(statuses()).toEqual(["done", "done"]));
  await vi.waitFor(() => expect(released).toHaveBeenCalled());
  vi.unstubAllGlobals();
});

it("um vídeo que a biblioteca recusa não para os outros", async () => {
  add.mockResolvedValueOnce({ ids: [], errors: [{ message: "Limite de armazenamento" }] });
  send(1, 2);
  await vi.waitFor(() => expect(statuses()).toEqual(["error", "done"]));
  expect(sendQueue()[0].detail).toBe("Limite de armazenamento");
});

it("não baixa duas vezes um vídeo que já está a caminho e responde a cada pedido", async () => {
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  enqueue("owner", cache, [{ link: video(1), reply: { id: "a" } }]);
  enqueue("owner", cache, [{ link: video(1), reply: { id: "b" } }]);
  await vi.waitFor(() => expect(posted).toHaveBeenCalledTimes(2));
  expect(download).toHaveBeenCalledTimes(1);
  expect(posted.mock.calls.map(call => (call[0] as { id: string }).id)).toEqual(["a", "b"]);
});

it("aceita envios da extensão só desta janela e origem", async () => {
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  connectExtension("owner", cache);
  expect(posted).toHaveBeenCalledWith({ source: "avanca-site", type: "pronto" }, window.location.origin);
  const request = { source: "avanca-extensao", type: "tiktok", id: "a", link: video(1) };
  message(request, "https://exemplo.test");
  message(request, window.location.origin, null);
  expect(sendQueue()).toEqual([]);
  message(request);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(posted).toHaveBeenLastCalledWith(
    { source: "avanca-site", type: "resultado", ok: true, message: "Salvo no Modo Fluxo: Posts e Reels · Sem pasta.", id: "a" },
    window.location.origin,
  );
});

it("usa o destino guardado e salva sem pasta quando ela já não existe", async () => {
  localStorage.setItem("avanca:extensao-destino:owner", JSON.stringify({ kind: "stories", folder: "Apagada" }));
  send(1);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(add).toHaveBeenCalledWith([file], "owner", "stories", "", expect.any(Function), expect.any(Object));
});

it("avisa antes de fechar a aba só enquanto há vídeos a caminho", async () => {
  const leaving = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  send(1);
  expect(leaving()).toBe(true);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(leaving()).toBe(false);
});

const reel = "https://www.instagram.com/reel/DY2PcmxiBE2/";

it("leva um Reel do Instagram pelo mesmo caminho de limpeza, sem passar pelo TikWM", async () => {
  instagram.mockResolvedValue([file]);
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  connectExtension("owner", cache);
  message({ source: "avanca-extensao", type: "link", id: "a", link: reel });
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(instagram).toHaveBeenCalledWith(reel, expect.any(AbortSignal));
  expect(download).not.toHaveBeenCalled();
  expect(add).toHaveBeenCalledWith([file], "owner", "posts", "", expect.any(Function), expect.any(Object));
  expect(posted).toHaveBeenLastCalledWith(expect.objectContaining({ type: "resultado", ok: true, id: "a" }), window.location.origin);
});

it("salva todos os itens de um carrossel e diz quantos foram", async () => {
  const parts = [1, 2, 3].map(n => new File([`foto ${n}`], `${n}.jpg`, { type: "image/jpeg" }));
  instagram.mockResolvedValue(parts);
  add.mockImplementation(async (files: File[], _user, _kind, _folder, _progress, callbacks) => {
    files.forEach((_, index) => callbacks.onItem({ index, status: "done" }));
    return { ids: files.map(part => part.name), errors: [] };
  });
  enqueue("owner", cache, [{ link: reel }]);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(add.mock.calls[0][0]).toEqual(parts);
  expect(sendQueue()[0].detail).toContain("Salvos 3 arquivos no Modo Fluxo: Posts e Reels · Sem pasta.");
});

it("numa nova tentativa de um carrossel, o que já foi salvo não entra outra vez", async () => {
  const parts = [1, 2, 3].map(n => new File([`foto ${n}`], `${n}.jpg`, { type: "image/jpeg" }));
  instagram.mockResolvedValue(parts);
  add.mockImplementationOnce(async (_files, _user, _kind, _folder, _progress, callbacks) => {
    callbacks.onItem({ index: 0, status: "done" });
    callbacks.onItem({ index: 1, status: "error" });
    callbacks.onItem({ index: 2, status: "done" });
    return { ids: ["a", "c"], errors: [{ name: "2.jpg", message: "Falha no upload." }] };
  });
  enqueue("owner", cache, [{ link: reel }]);
  await vi.waitFor(() => expect(statuses()).toEqual(["error"]));
  expect(sendQueue()[0].detail).toBe("2 de 3 salvos. Falha no upload.");
  add.mockImplementation(async (files: File[], _user, _kind, _folder, _progress, callbacks) => {
    files.forEach((_, index) => callbacks.onItem({ index, status: "done" }));
    return { ids: files.map(part => part.name), errors: [] };
  });
  retrySend(sendQueue()[0].key);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
  expect(add.mock.calls[1][0]).toEqual([parts[1]]);
});

it("não insiste sozinha quando o Instagram recusa", async () => {
  instagram.mockRejectedValue(new Error("O Instagram não disponibilizou este Reel."));
  enqueue("owner", cache, [{ link: reel }]);
  await vi.waitFor(() => expect(statuses()).toEqual(["error"]));
  expect(instagram).toHaveBeenCalledTimes(1);
  expect(add).not.toHaveBeenCalled();
});

it("espaça mais os pedidos ao Instagram", async () => {
  vi.useFakeTimers();
  instagram.mockResolvedValue([file]);
  queueTiming.instagramGap = 2500;
  enqueue("owner", cache, [{ link: reel }, { link: "https://www.instagram.com/reel/AAAAAAAAAAA/" }]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(instagram).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(600);
  expect(instagram).toHaveBeenCalledTimes(2);
});
