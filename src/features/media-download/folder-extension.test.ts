// Roda a fila da extensão (background.js) com um Chrome de mentira: a pasta vai junto de cada envio até o site.
import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";

const code = readFileSync("extensions/tiktok-para-fluxo/background.js", "utf8");
const SITE = "https://xn--avana-1ra.online/avanca/baixar-midias";
const PROFILE = "https://www.tiktok.com/@loja";
const link = (index: number) => `${PROFILE}/video/${7300000000000000000n + BigInt(index)}`;

function start(local: Record<string, unknown> = {}) {
  const store: Record<string, Record<string, unknown>> = { local, session: {} };
  const area = (name: string) => ({
    get: async (keys: string | string[]) => structuredClone(Object.fromEntries([keys].flat().filter(key => key in store[name]).map(key => [key, store[name][key]]))),
    set: async (values: object) => { Object.assign(store[name], structuredClone(values)); },
  });
  let listen: (message: unknown, sender: unknown, reply: (value: unknown) => void) => void = () => {};
  let click: (tab: object) => Promise<void> = async () => {};
  const event = { addListener: () => {} };
  const tabs = [{ id: 1, url: PROFILE, active: true }];
  const executeScript = vi.fn(async ({ files }: { files?: string[]; func?: () => void }) => files ? [] : [{ result: 9 }]);
  const sendMessage = vi.fn(async (_tab: number, _message: object) => {});
  const chrome = {
    runtime: { onMessage: { addListener: (listener: typeof listen) => { listen = listener; } }, onInstalled: event, onStartup: event, getPlatformInfo: () => {} },
    storage: { local: area("local"), session: area("session") },
    tabs: {
      query: async () => tabs, get: async (id: number) => tabs.find(tab => tab.id === id) ?? Promise.reject(new Error("no tab")),
      create: vi.fn(async ({ url }: { url: string }) => { const tab = { id: 2, url, active: false }; tabs.push(tab); return tab; }),
      update: vi.fn(async () => {}), remove: vi.fn(async (id: number) => { tabs.splice(tabs.findIndex(tab => tab.id === id), 1); }), onRemoved: event, onUpdated: event, sendMessage,
    },
    scripting: { executeScript }, contextMenus: { removeAll: () => {}, create: () => {}, onClicked: event },
    action: { onClicked: { addListener: (listener: typeof click) => { click = listener; } }, setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {}, setTitle: async () => {} },
  };
  new Function("chrome", code)(chrome);
  const ask = (message: object, tab: number, url: string) => new Promise(resolve => listen(message, { url, tab: { id: tab, url } }, resolve));
  return { store, chrome, tabs, sendMessage, executeScript, open: () => click(tabs[0]), fromPage: (message: object) => ask(message, 1, PROFILE), fromSite: (message: object, tab = 2) => ask(message, tab, SITE) };
}

const folders = { names: ["helena", "sarah"], folder: "helena", kind: "posts" };

it("leva a pasta de cada envio até o site e lembra a última", async () => {
  const { fromPage, fromSite, store, chrome, sendMessage } = start({ folders });
  await fromPage({ type: "lote", links: [link(1), link(2)], folder: "sarah" });
  await vi.waitFor(() => expect(chrome.tabs.create).toHaveBeenCalledTimes(1));
  expect(await fromSite({ type: "site" })).toEqual({ pedido: true });
  expect(await fromSite({ type: "pronto" })).toMatchObject({ items: [{ link: link(1), folder: "sarah" }, { link: link(2), folder: "sarah" }] });
  expect(store.local.folders).toEqual({ ...folders, folder: "sarah" });
  // Outro envio, com o primeiro ainda a caminho, pode ir para outra pasta.
  await fromPage({ type: "lote", links: [link(3)], folder: "" });
  await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledWith(2, { type: "novos", items: [{ id: expect.any(String), link: link(3), folder: "" }] }));
});

it("guarda a lista que o site manda, só se vier do site", async () => {
  const { fromPage, fromSite, store } = start();
  await fromPage({ type: "pastas", names: ["falsa"], folder: "", kind: "posts" });
  expect(store.local.folders).toBeUndefined();
  await fromSite({ type: "pastas", names: ["sarah", "", 5], folder: "sarah", kind: "stories" }, 9);
  expect(store.local.folders).toEqual({ names: ["sarah"], folder: "sarah", kind: "stories" });
});

it("recém-instalada, abre a aba da Avança para trazer as pastas; com a lista guardada, não", async () => {
  const known = start({ folders });
  await known.open();
  expect(known.executeScript).toHaveBeenCalledWith({ target: { tabId: 1 }, files: ["pasta.js"] });
  expect(known.chrome.tabs.create).not.toHaveBeenCalled();
  const fresh = start();
  await fresh.open();
  expect(fresh.chrome.tabs.create).toHaveBeenCalledTimes(1);
  // Ela se fecha sozinha se nada for enviado.
  expect(await fresh.fromSite({ type: "site" })).toEqual({ pedido: false, idle: expect.any(Number) });
  await fresh.fromSite({ type: "pronto" });
  await fresh.fromSite({ type: "fechar" });
  expect(fresh.tabs).toHaveLength(1);
});
