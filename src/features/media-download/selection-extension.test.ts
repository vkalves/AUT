// Roda a marcação de vários e o selo "em alta" da extensão numa grade simulada, com o tamanho das caixas definido aqui.
import { readFileSync } from "node:fs";
import { fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const source = (name: string) => readFileSync(`extensions/tiktok-para-fluxo/${name}`, "utf8");
const background = source("background.js");
const start = background.indexOf("function startSelection(");
const sendMessage = vi.fn();
const startSelection = new Function("chrome", background.slice(start, background.indexOf("\n}\n", start) + 2) + "\nreturn startSelection;")(
  { runtime: { sendMessage } }) as (grid: object) => void;
const framed = new Function(source("alta.js").replace(/\nopenTrending\(\);\s*$/, "\nreturn framed;"))() as (card: Element) => boolean;

const LINK = "https://www.tiktok.com/@loja/video/7300000000000000000";
const grid = { selector: 'a[href*="/video/"]', id: "/video/(\\d{15,22})", empty: "Clique nos vídeos para marcar" };
// O jsdom não calcula tamanhos: cada caixa diz o seu em data-box, e a de fora é a que tem position.
function show(frame: string, link = "position: static") {
  document.body.innerHTML = `<div style="position:absolute" data-box="${frame}"><a href="${LINK}" style="${link}" data-box="10,20,200,270"><img alt=""></a></div>`;
  return document.querySelector("a")!;
}

beforeEach(() => {
  sendMessage.mockReset();
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [x, y, width, height] = (this.getAttribute("data-box") ?? "0,0,0,0").split(",").map(Number);
    return { x, y, left: x, top: y, width, height, right: x + width, bottom: y + height } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
    return this.parentElement!.closest('[style*="position"]');
  });
});
afterEach(() => {
  (window as unknown as { avancaSelecao?: { stop(): void } }).avancaSelecao?.stop();
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

it("não mexe na posição do link quando a caixa de fora tem o tamanho da miniatura, senão o TikTok esconde a capa", () => {
  const card = show("10,20,200,270");
  expect(framed(card)).toBe(true);
  startSelection(grid);
  expect(card.style.position).toBe("static");
  fireEvent.click(card.querySelector("img")!);
  expect(card.querySelector(".avanca-marca")).toHaveTextContent("✓");
  fireEvent.click(within(document.documentElement).getByRole("button", { name: "Enviar 1" })); // a barra fica fora do body
  expect(sendMessage).toHaveBeenCalledWith({ type: "lote", links: [LINK] });
  expect(document.querySelector(".avanca-marca")).toBeNull();
});

it("prende a marca ao link quando a caixa de fora é outra", () => {
  const card = show("0,0,1200,900");
  expect(framed(card)).toBe(false);
  startSelection(grid);
  expect(card.style.position).toBe("relative");
});

it("respeita a posição que o site já deu ao link", () => {
  const card = show("0,0,1200,900", "position: absolute");
  expect(framed(card)).toBe(true);
  startSelection(grid);
  expect(card.style.position).toBe("absolute");
});
