// Roda a marcação de vários e o selo "em alta" da extensão numa grade simulada, com o tamanho das caixas definido aqui.
import { readFileSync } from "node:fs";
import { fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EXTENSION_VERSION } from "./extension";

const source = (name: string) => readFileSync(`extensions/tiktok-para-fluxo/${name}`, "utf8");
const background = source("background.js");
const start = background.indexOf("function startSelection(");
const sendMessage = vi.fn();
const { version } = JSON.parse(source("manifest.json"));
type Folders = { names: string[]; folder: string; kind: string };
let folders: Folders | undefined;
let changed: ((changes: object, area: string) => void) | undefined;
const chrome = {
  runtime: { sendMessage, getManifest: () => ({ version }) },
  storage: {
    local: { get: async () => ({ folders }) },
    onChanged: { addListener: (listener: typeof changed) => { changed = listener; }, removeListener: () => { changed = undefined; } },
  },
};
const publish = (next: Folders) => changed!({ folders: { newValue: next } }, "local");
const startSelection = new Function("chrome", source("pasta.js") + background.slice(start, background.indexOf("\n}\n", start) + 2) + "\nreturn startSelection;")(chrome) as (grid: object) => void;
const showTrending = new Function("chrome", "location", "CSSStyleSheet", source("pasta.js") + source("alta.js"))
  .bind(null, chrome, { href: "https://www.tiktok.com/@loja" }, class { replaceSync() {} }) as () => void;

const grid = { selector: 'a[href*="/video/"]', id: "/video/(\\d{15,22})", empty: "Clique nos vídeos para marcar" };
const link = (index: number) => `https://www.tiktok.com/@loja/video/${7300000000000000000n + BigInt(index)}`;
// O jsdom não calcula tamanhos: cada caixa diz o seu em data-box, e a marca fica onde left e top mandam dentro da caixa de fora.
function show(frame: string, style = "") {
  document.body.innerHTML = Array.from({ length: 9 }, (_, index) =>
    `<div data-frame data-box="${frame}"><a href="${link(index)}" style="${style}" data-box="10,20,200,270"><img alt=""><strong data-e2e="video-views">${index ? "10K" : "90K"}</strong></a></div>`).join("");
  return document.querySelector("a")!;
}
const boxOf = (element: Element) => (element.getAttribute("data-box") ?? "0,0,0,0").split(",").map(Number);
const place = (mark: HTMLElement) => [mark.style.left, mark.style.top];
const bar = () => within(document.getElementById("avanca-selecao")!);

beforeEach(() => {
  sendMessage.mockReset().mockResolvedValue({});
  folders = undefined;
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", { configurable: true, writable: true, value: [] });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    let [x, y, width, height] = boxOf(this);
    if (this instanceof HTMLElement && /^avanca-(marca|alta)$/.test(this.className)) {
      const [left, top] = boxOf(this.closest("[data-frame]")!);
      [x, y, width, height] = [left + parseFloat(this.style.left), top + parseFloat(this.style.top), 32, 32];
    }
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
  });
});
afterEach(() => {
  const open = window as unknown as Record<"avancaSelecao" | "avancaAlta", { stop(): void } | undefined>;
  open.avancaSelecao?.stop();
  open.avancaAlta?.stop();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

const ways = [["marcação de vários", () => startSelection(grid), ".avanca-marca"], ["vídeos em alta", showTrending, ".avanca-alta"]] as const;

it.each(ways)("%s: não mexe no estilo do link, senão o TikTok esconde a capa", (_, open, mark) => {
  const card = show("10,20,200,270");
  open();
  expect(card.style.position).toBe("");
  expect(place(card.querySelector<HTMLElement>(mark)!)).toEqual(["8px", "8px"]);
});

it.each(ways)("%s: acha o canto da miniatura quando a caixa de fora é outra", (_, open, mark) => {
  const card = show("0,0,1200,900");
  open();
  expect(card.style.position).toBe("");
  expect(place(card.querySelector<HTMLElement>(mark)!)).toEqual(["18px", "28px"]);
});

it.each(ways)("%s: devolve a capa que uma versão antiga escondeu nesta aba", (_, open) => {
  const card = show("10,20,200,270", "position: relative");
  open();
  expect(card.style.position).toBe("");
});

it("marca, envia e limpa a página", () => {
  const card = show("10,20,200,270");
  startSelection(grid);
  fireEvent.click(card.querySelector("img")!);
  expect(card.querySelector(".avanca-marca")).toHaveTextContent("✓");
  fireEvent.click(bar().getByRole("button", { name: "Enviar 1" }));
  // Ainda sem a lista de pastas: o site usa a que já estava escolhida nele.
  expect(sendMessage).toHaveBeenCalledWith({ type: "lote", links: [link(0)], folder: undefined });
  expect(document.querySelector(".avanca-marca, #avanca-selecao")).toBeNull();
});

it("mostra na barra a versão que está rodando, a mesma que o site oferece", () => {
  show("10,20,200,270");
  startSelection(grid);
  expect(bar().getByText(`v${EXTENSION_VERSION}`)).toBeInTheDocument();
});

const opened = { "marcação de vários": () => bar(), "vídeos em alta": () => within(document.getElementById("avanca-em-alta")!.shadowRoot as unknown as HTMLElement) };
it.each(ways)("%s: a pasta é escolhida antes de enviar e abre na última usada", async (name, open) => {
  folders = { names: ["helena", "sarah"], folder: "helena", kind: "posts" };
  show("10,20,200,270");
  open();
  const select = opened[name]().getByLabelText("Pasta") as HTMLSelectElement;
  await vi.waitFor(() => expect(select).toBeEnabled());
  expect([...select.options].map(option => option.textContent)).toEqual(["Sem pasta", "helena", "sarah"]);
  expect(select).toHaveValue("helena");
  fireEvent.change(select, { target: { value: "sarah" } });
  // Uma pasta nova, criada no site, aparece sem perder a escolha.
  publish({ names: ["helena", "nova", "sarah"], folder: "", kind: "posts" });
  expect([...select.options].map(option => option.value)).toEqual(["", "helena", "nova", "sarah"]);
  expect(select).toHaveValue("sarah");
  fireEvent.click(opened[name]().getByRole("button", { name: "Marcar todos" }));
  fireEvent.click(opened[name]().getByRole("button", { name: /^Enviar \d/ }));
  expect(sendMessage).toHaveBeenCalledWith({ type: "lote", links: expect.arrayContaining([link(0)]), folder: "sarah" });
});

it("avisa na escolha da pasta quando os envios estão indo para Stories", async () => {
  folders = { names: ["sarah"], folder: "", kind: "stories" };
  show("10,20,200,270");
  startSelection(grid);
  expect(await bar().findByLabelText("Pasta (Stories)")).toHaveValue("");
});

it("mostra a lista assim que o site a manda e ignora uma pasta apagada", () => {
  show("10,20,200,270");
  startSelection(grid);
  const select = bar().getByLabelText("Pasta");
  expect(select).toBeDisabled();
  publish({ names: ["sarah"], folder: "apagada", kind: "posts" });
  expect(select).toBeEnabled();
  expect(select).toHaveValue("");
});
