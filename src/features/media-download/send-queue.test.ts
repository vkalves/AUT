import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { connectExtension, enqueue, queueTiming, resetSendQueue, retrySend, sendQueue } from "./send-queue";
import { BUSY_MESSAGE } from "./tiktok";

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
  Object.assign(queueTiming, { lookupGap: 0, instagramGap: 0, retries: [0, 0, 0] });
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

it("envia três vídeos por vez, todos pela limpeza de metadados, e atualiza a biblioteca", async () => {
  const waiting: (() => void)[] = [];
  download.mockImplementation(() => new Promise<File>(resolve => waiting.push(() => resolve(file))));
  const invalidate = vi.spyOn(cache, "invalidateQueries");
  send(1, 2, 3, 4, 5);
  await vi.waitFor(() => expect(download).toHaveBeenCalledTimes(3));
  expect(statuses()).toEqual(["working", "working", "working", "waiting", "waiting"]);
  const finish = setInterval(() => waiting.shift()?.(), 1);
  await vi.waitFor(() => expect(statuses()).toEqual(Array(5).fill("done")));
  clearInterval(finish);
  // addMedia é o caminho da biblioteca que limpa os metadados antes de enviar.
  expect(add).toHaveBeenCalledTimes(5);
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
  expect(download).toHaveBeenCalledTimes(4);
  expect(sendQueue()[0].detail).toBe(BUSY_MESSAGE);
  expect(add).not.toHaveBeenCalled();
  download.mockResolvedValue(file);
  retrySend(sendQueue()[0].key);
  await vi.waitFor(() => expect(statuses()).toEqual(["done"]));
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
