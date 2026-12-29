import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ExploreNiche from "./ExploreNiche";
import { nicheTiming } from "@/features/explore/tiktok-niche";
import { resetNicheSearch } from "@/features/explore/niche-store";

vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));

const timing = { ...nicheTiming };
const day = 86400;
let requests: string[] = [];
let broken: (url: URL) => boolean = () => false;

function item(number: number, changes: Record<string, unknown> = {}) {
  return {
    video_id: String(7000000000000000000n + BigInt(number)), region: "BR", title: `Vídeo ${number}`, duration: 65,
    create_time: Math.floor(Date.now() / 1000) - 5 * day, play_count: number * 1000, digg_count: 5, comment_count: 1, share_count: 1,
    author: { unique_id: number % 2 ? "impar" : "par", nickname: number % 2 ? "Ímpar" : "Par" }, ...changes,
  };
}
/** Duas hashtags: a segunda repete um vídeo da primeira e tem uma página a mais. */
function answer(url: URL) {
  if (url.pathname.endsWith("/challenge/search")) {
    const niche = url.searchParams.get("keywords")!;
    return niche === "nada" ? { challenge_list: [] }
      : { challenge_list: [{ id: "1", cha_name: niche, view_count: 5e9 }, { id: "2", cha_name: niche + "s", view_count: 2e6 }] };
  }
  if (url.searchParams.get("challenge_id") === "1") return { videos: [item(1), item(2), item(9, { region: "US" })], cursor: 20, hasMore: false };
  const cursor = Number(url.searchParams.get("cursor"));
  return { videos: cursor ? [item(100 + cursor)] : [item(2), item(4, { create_time: Math.floor(Date.now() / 1000) - 200 * day })], cursor: cursor + 20, hasMore: true };
}
beforeEach(() => {
  Object.assign(nicheTiming, { gap: 0, retries: [0] });
  requests = [];
  broken = () => false;
  vi.stubGlobal("fetch", vi.fn(async (input: string) => {
    const url = new URL(input);
    requests.push(url.pathname.split("/").pop() + "?" + (url.searchParams.get("keywords") ?? url.searchParams.get("challenge_id") + ":" + url.searchParams.get("cursor")));
    return broken(url) ? new Response("", { status: 403 }) : new Response(JSON.stringify({ code: 0, data: answer(url) }));
  }));
});
afterEach(() => { cleanup(); resetNicheSearch(); Object.assign(nicheTiming, timing); vi.unstubAllGlobals(); localStorage.clear(); });

const show = (path = "/avanca/explorar") => render(<MemoryRouter initialEntries={[path]}><ExploreNiche /></MemoryRouter>);
const done = () => waitFor(() => expect(screen.queryByRole("status")).toBeNull());
const cards = () => within(screen.getByRole("list", { name: "Principais vídeos" })).getAllByRole("button").map(button => button.getAttribute("aria-label"));
function look(niche: string) {
  fireEvent.change(screen.getByLabelText("Nicho"), { target: { value: niche } });
  fireEvent.click(screen.getByRole("button", { name: "Pesquisar" }));
}

it("só pesquisa quando há um nicho e mostra os vídeos mais vistos, sem repetir", async () => {
  show();
  expect(requests).toEqual([]);
  look("#bolo");
  await screen.findByRole("list", { name: "Principais vídeos" });
  await done();
  expect(requests[0]).toBe("search?bolo");
  // 9 páginas por rodada: uma da primeira hashtag, que acabou, e oito da segunda.
  expect(requests).toHaveLength(10);
  const labels = cards();
  expect(labels.slice(-2)).toEqual(["Assistir: Vídeo 2", "Assistir: Vídeo 1"]);
  expect(new Set(labels).size).toBe(labels.length);
  expect(labels).not.toContain("Assistir: Vídeo 9");
  expect(labels).not.toContain("Assistir: Vídeo 4");
  fireEvent.change(screen.getByLabelText("País"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("Período"), { target: { value: "0" } });
  expect(cards()).toEqual(expect.arrayContaining(["Assistir: Vídeo 9", "Assistir: Vídeo 4"]));
  fireEvent.click(screen.getByRole("button", { name: "Buscar mais" }));
  await done();
  expect(requests).toHaveLength(19);
});

it("mostra os principais perfis e abre o vídeo no player do TikTok", async () => {
  show("/avanca/explorar?nicho=bolo");
  await screen.findByRole("list", { name: "Principais vídeos" });
  await done();
  fireEvent.click(screen.getByRole("tab", { name: /Perfis/ }));
  const profiles = within(screen.getByRole("list", { name: "Principais perfis" }));
  expect(profiles.getAllByRole("link").map(link => link.getAttribute("href"))).toEqual(["https://www.tiktok.com/@par", "https://www.tiktok.com/@impar"]);
  fireEvent.click(profiles.getByRole("button", { name: "Assistir: Vídeo 1" }));
  const dialog = await screen.findByRole("dialog");
  expect(within(dialog).getByTitle("Vídeo 1")).toHaveAttribute("src", expect.stringMatching(/^https:\/\/www\.tiktok\.com\/player\/v1\/7000000000000000001\?/));
  expect(within(dialog).getByRole("link", { name: "Abrir no TikTok" })).toHaveAttribute("href", "https://www.tiktok.com/@impar/video/7000000000000000001");
  expect(screen.queryByText(/Fluxo|biblioteca/i)).toBeNull();
});

it("abre com o último nicho, troca entre os salvos e esquece o removido", async () => {
  localStorage.setItem("avanca.nichos.owner", JSON.stringify(["bolo", "pizza"]));
  show();
  await waitFor(() => expect(requests[0]).toBe("search?bolo"));
  await done();
  fireEvent.click(screen.getByRole("button", { name: "pizza" }));
  await waitFor(() => expect(requests).toContain("search?pizza"));
  await done();
  expect(JSON.parse(localStorage.getItem("avanca.nichos.owner")!)).toEqual(["pizza", "bolo"]);
  fireEvent.click(screen.getByRole("button", { name: "Remover pizza" }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "pizza" })).toBeNull());
  await done();
  expect(JSON.parse(localStorage.getItem("avanca.nichos.owner")!)).toEqual(["bolo"]);
  fireEvent.click(screen.getByRole("button", { name: "Remover bolo" }));
  await waitFor(() => expect(screen.queryByRole("tab", { name: /Vídeos/ })).toBeNull());
  expect(JSON.parse(localStorage.getItem("avanca.nichos.owner")!)).toEqual([]);
});

it("mantém o resultado ao sair da tela e voltar", async () => {
  const page = show("/avanca/explorar?nicho=bolo");
  await screen.findByRole("list", { name: "Principais vídeos" });
  await done();
  const before = requests.length;
  page.unmount();
  show("/avanca/explorar?nicho=bolo");
  expect(cards().length).toBeGreaterThan(2);
  expect(requests).toHaveLength(before);
});

it("aproveita as hashtags que responderam e avisa quando nenhuma responde", async () => {
  broken = url => url.searchParams.get("challenge_id") === "2";
  show("/avanca/explorar?nicho=bolo");
  await screen.findByRole("list", { name: "Principais vídeos" });
  await done();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(cards()).toHaveLength(2);
  broken = () => true;
  look("pizza");
  expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível pesquisar agora");
  broken = () => false;
  fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
  await screen.findByRole("list", { name: "Principais vídeos" });
  await done();
  look("nada");
  expect(await screen.findByText(/Nada encontrado para "nada"/)).toBeInTheDocument();
});
