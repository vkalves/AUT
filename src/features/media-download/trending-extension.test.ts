// Roda o arquivo da extensão que acha os vídeos em alta (extensions/tiktok-para-fluxo/alta.js) numa página simulada.
import { readFileSync } from "node:fs";
import { fireEvent, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Video = { id: string; link: string; views: number; at: number | null; usual: number; times: number };
type Tools = {
  profileOf(url: string): { site: string; owner: string; sure: boolean } | null;
  parseCount(text: string): number | null;
  postedAt(site: string, id: string): number | null;
  rankVideos(videos: Partial<Video>[]): Video[];
  formatTimes(times: number): string;
  readVideos(profile: unknown): Video[];
  openTrending(): void;
};
const source = ["pasta", "alta"].map(name => readFileSync(`extensions/tiktok-para-fluxo/${name}.js`, "utf8")).join("\n");
const START = /\nopenTrending\(\);\s*$/;
const sendMessage = vi.fn();
let address = "";
const tools = new Function("chrome", "location", "CSSStyleSheet",
  source.replace(START, "\nreturn { profileOf, parseCount, postedAt, rankVideos, formatTimes, readVideos, openTrending };"),
)({
  runtime: { sendMessage },
  storage: { local: { get: async () => ({}) }, onChanged: { addListener: () => {}, removeListener: () => {} } },
}, { get href() { return address; }, assign: vi.fn() }, class { replaceSync() {} }) as Tools;

const DAY = 86400;
// Fixa: se o segundo virasse no meio de um teste, o mesmo vídeo teria dois códigos.
const NOW = Math.floor(Date.now() / 1000);
const tiktokId = (daysAgo: number) => String((BigInt(NOW - daysAgo * DAY) << 32n) + 7n);
const tiktokCard = (daysAgo: number, views: string, author = "loja") =>
  `<div data-e2e="user-post-item"><a href="https://www.tiktok.com/@${author}/video/${tiktokId(daysAgo)}"><img src="https://img.example/${daysAgo}.jpg" alt=""><strong data-e2e="video-views">${views}</strong></a></div>`;
const reel = (code: string, inside: string) => `<a href="https://www.instagram.com/loja/reel/${code}/">${inside}</a>`;
const panel = () => within(document.getElementById("avanca-em-alta")!.shadowRoot!.querySelector("section") as HTMLElement);
const rows = () => panel().queryAllByRole("listitem").map((row) => row.querySelector("b")!.textContent);

beforeEach(() => {
  sendMessage.mockReset().mockResolvedValue({});
  Object.defineProperty(ShadowRoot.prototype, "adoptedStyleSheets", { configurable: true, writable: true, value: [] });
});
afterEach(() => {
  (window as unknown as { avancaAlta?: { stop(): void } }).avancaAlta?.stop();
  document.body.innerHTML = "";
});

describe("vídeos em alta: leitura", () => {
  it("termina abrindo o painel quando entra na página", () => expect(source).toMatch(START));

  it.each([
    ["12,5 mil", 12500], ["12.5K", 12500], ["98.3M", 98300000], ["1,2\u00a0mi", 1200000], ["2 bi", 2e9],
    ["1.234", 1234], ["1,234", 1234], ["1.234 mil", 1234000], ["1.234.567", 1234567], ["873", 873], ["0", 0],
  ])("lê %s", (text, count) => expect(tools.parseCount(text)).toBe(count));
  it.each(["0:34", "Fixado", "", "3 dias", "10 dicas", "@loja"])("não confunde %j com visualizações", (text) => expect(tools.parseCount(text)).toBeNull());

  it("só aceita a página de um perfil", () => {
    expect(tools.profileOf("https://www.tiktok.com/@Loja.Um?lang=pt")).toEqual({ site: "tiktok", owner: "loja.um", sure: true });
    expect(tools.profileOf("https://www.instagram.com/loja/")).toEqual({ site: "instagram", owner: "loja", sure: false });
    expect(tools.profileOf("https://www.instagram.com/loja/reels/")).toEqual({ site: "instagram", owner: "loja", sure: true });
    for (const url of ["https://www.tiktok.com/search?q=a", "https://www.tiktok.com/@loja/video/7300000000000000000",
      "https://www.instagram.com/reels/", "https://www.instagram.com/explore/", "https://www.instagram.com/p/ABCDEFGHIJK/", "https://tiktok.com.exemplo.com/@loja"]) {
      expect(tools.profileOf(url)).toBeNull();
    }
  });

  it("descobre a data pelo código da publicação", () => {
    expect(new Date(tools.postedAt("tiktok", "7106594312292453675")!).toISOString().slice(0, 7)).toBe("2022-06");
    const at = Date.UTC(2026, 5, 10);
    const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let id = BigInt(at - 1314220021721) << 23n, code = "";
    for (; id; id >>= 6n) code = letters[Number(id & 63n)] + code;
    expect(tools.postedAt("instagram", code)).toBe(at);
  });

  it("no Instagram lê o número do ícone e ignora curtidas e comentários do mouse em cima", () => {
    const icon = '<div><svg aria-label="View Count Icon"></svg><span>12,5 mil</span></div>';
    document.body.innerHTML = [
      reel("AAAAAAAAAA1", icon), reel("AAAAAAAAAA2", `<ul><li>900</li><li>31</li></ul>${icon}`),
      reel("AAAAAAAAAA3", "<span>4.321</span>"), reel("AAAAAAAAAA4", "<ul><li>900</li><li>31</li></ul>"),
    ].join("");
    const read = (url: string) => tools.readVideos(tools.profileOf(url)).map((video) => video.views);
    expect(read("https://www.instagram.com/loja/reels/")).toEqual([12500, 12500, 4321, null]);
    // Fora da aba Reels um número solto pode ser de curtidas.
    expect(read("https://www.instagram.com/loja/")).toEqual([12500, 12500, null, null]);
  });
});

describe("vídeos em alta: cálculo", () => {
  it("compara com os vídeos da mesma época quando o perfil cresceu", () => {
    const old = Array.from({ length: 60 }, (_, i) => ({ id: `old${i}`, at: 1000 - i, views: 1000 }));
    const recent = Array.from({ length: 40 }, (_, i) => ({ id: `new${i}`, at: 5000 - i, views: 50000 }));
    old[30].views = 9000; recent[5].views = 200000;
    const ranked = tools.rankVideos([...old, ...recent]);
    expect(ranked.filter((video) => video.times >= 3).map((video) => [video.id, video.times])).toEqual([["new5", 4], ["old30", 9]]);
  });
  it("arredonda para baixo, para combinar com o filtro", () => {
    expect([2.96, 3, 8.25, 24.9].map(tools.formatTimes)).toEqual(["2,9x", "3x", "8,2x", "24x"]);
  });
});

describe("vídeos em alta: painel", () => {
  it("mostra do mais forte para o mais fraco e envia só os marcados", async () => {
    address = "https://www.tiktok.com/@loja";
    document.body.innerHTML = Array.from({ length: 12 }, (_, i) => tiktokCard(i + 1, i === 3 ? "80K" : i === 7 ? "35K" : "10K")).join("")
      + tiktokCard(20, "5M", "outro.autor");
    tools.openTrending();
    expect(rows()).toEqual(["8x o normal", "3,5x o normal"]);
    expect(panel().getByText("@loja · 12 vídeos lidos Normal deste perfil: 10 mil views")).toBeInTheDocument();
    expect(panel().getByText("80 mil views · há 4 dias")).toBeInTheDocument();
    expect(panel().getByRole("button", { name: "Enviar ao Fluxo" })).toBeDisabled();
    fireEvent.click(panel().getAllByRole("checkbox")[0]);
    fireEvent.click(panel().getByRole("button", { name: "Enviar 1 ao Fluxo" }));
    expect(sendMessage).toHaveBeenCalledWith({ type: "lote", links: [`https://www.tiktok.com/@loja/video/${tiktokId(4)}`] });
    await waitFor(() => expect(panel().getAllByRole("checkbox")[0]).toBeDisabled());
    expect(panel().getByText("Enviado para a fila")).toBeInTheDocument();
    // O que já foi enviado não entra de novo.
    fireEvent.click(panel().getByRole("button", { name: "Marcar todos" }));
    expect(panel().getByRole("button", { name: "Enviar 1 ao Fluxo" })).toBeEnabled();
  });

  it("muda o filtro e continua lendo enquanto a página rola, mesmo que as miniaturas antigas saiam", async () => {
    address = "https://www.tiktok.com/@loja";
    document.body.innerHTML = Array.from({ length: 10 }, (_, i) => tiktokCard(i + 1, i === 2 ? "25K" : "10K")).join("");
    tools.openTrending();
    expect(rows()).toEqual([]);
    expect(panel().getByRole("status")).toHaveTextContent("Nenhum vídeo chegou a 3x. O mais alto fez 2,5x.");
    fireEvent.click(panel().getByRole("button", { name: "2x+" }));
    expect(rows()).toEqual(["2,5x o normal"]);
    document.body.innerHTML = Array.from({ length: 10 }, (_, i) => tiktokCard(i + 30, i === 0 ? "120K" : "10K")).join("");
    await waitFor(() => expect(rows()).toEqual(["12x o normal", "2,5x o normal"]));
    expect(panel().getByText(/20 vídeos lidos/)).toBeInTheDocument();
  });

  it("recomeça quando a pessoa passa para outro perfil", async () => {
    address = "https://www.tiktok.com/@loja";
    document.body.innerHTML = Array.from({ length: 9 }, (_, i) => tiktokCard(i + 1, i ? "10K" : "90K")).join("");
    tools.openTrending();
    fireEvent.click(panel().getAllByRole("checkbox")[0]);
    address = "https://www.tiktok.com/@outra";
    document.body.innerHTML = tiktokCard(2, "10K", "outra");
    await waitFor(() => expect(panel().getByText("@outra · 1 vídeo lido")).toBeInTheDocument());
    expect(panel().getByRole("status")).toHaveTextContent("Preciso de pelo menos 8 vídeos");
    expect(rows()).toEqual([]);
  });

  it("explica quando o Instagram não mostra as visualizações e quando a página mudou", () => {
    address = "https://www.instagram.com/loja/";
    document.body.innerHTML = '<a href="https://www.instagram.com/loja/reels/">Reels</a>' + Array.from({ length: 9 }, (_, i) => reel(`AAAAAAAAAA${i}`, "<i></i>")).join("");
    const tab = vi.fn((event: Event) => event.preventDefault());
    document.querySelector("a")!.addEventListener("click", tab);
    tools.openTrending();
    fireEvent.click(panel().getByRole("button", { name: "Abrir a aba Reels" }));
    expect(tab).toHaveBeenCalledOnce();
    fireEvent.click(panel().getByRole("button", { name: "Fechar vídeos em alta" }));
    expect(document.getElementById("avanca-em-alta")).toBeNull();
    address = "https://www.instagram.com/loja/reels/";
    tools.openTrending();
    expect(panel().getByRole("status")).toHaveTextContent("Não consegui ler as visualizações nesta página.");
  });
});
