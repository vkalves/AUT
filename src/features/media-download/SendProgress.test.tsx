import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExtensionFolders } from "./ExtensionFolders";
import { writeDestination } from "./extension";
import { SendProgress } from "./SendProgress";

const { folders } = vi.hoisted(() => ({ folders: vi.fn() }));
vi.mock("@/features/instagram-publisher/flows-api", () => ({ loadFlowFolders: folders }));

/** As duas abas: o que uma posta, as outras ouvem na hora. */
const channels = new Set<Channel>();
class Channel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor() { channels.add(this); }
  addEventListener() {}
  postMessage(data: unknown) { channels.forEach(other => { if (other !== this) other.onmessage?.({ data }); }); }
  close() { channels.delete(this); }
}
beforeEach(() => vi.stubGlobal("BroadcastChannel", Channel));
afterEach(() => {
  cleanup();
  channels.clear();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

const tell = (values: object) => act(() => new Channel().postMessage({ userId: "owner", total: 100, saved: 0, failed: 0, smaller: 0, firstAt: Date.now(), ...values }));

it("mostra na biblioteca quantas mídias já chegaram e quanto falta", () => {
  const finished = vi.fn();
  render(<SendProgress userId="owner" onFinish={finished} />);
  expect(screen.queryByRole("status")).toBeNull();
  tell({ userId: "outra" });
  expect(screen.queryByRole("status")).toBeNull();
  tell({ saved: 28, firstAt: Date.now() - 54000 });
  expect(screen.getByRole("status")).toHaveTextContent("Recebendo mídias: 28 de 100 · faltam cerca de 3 min");
  expect(screen.getByRole("progressbar", { name: "Mídias recebidas" })).toHaveAttribute("aria-valuenow", "28");
  expect(finished).not.toHaveBeenCalled();
  tell({ saved: 98, failed: 2 });
  expect(screen.getByRole("status")).toHaveTextContent("98 de 100 mídias recebidas · 2 com erro");
  expect(finished).toHaveBeenCalledTimes(1);
  expect(screen.queryByText(/qualidade menor/)).toBeNull();
  tell({ saved: 100, smaller: 7 });
  expect(screen.getByText("Tudo salvo na biblioteca. 7 em qualidade menor que 1080p, a maior disponível.")).toBeInTheDocument();
  tell({ total: 0 });
  expect(screen.queryByRole("status")).toBeNull();
});

it("some quando a aba que enviava foi fechada", () => {
  vi.useFakeTimers();
  render(<SendProgress userId="owner" onFinish={() => {}} />);
  tell({ saved: 28 });
  act(() => { vi.advanceTimersByTime(20000); });
  expect(screen.queryByRole("status")).toBeNull();
});

it("manda as pastas para a extensão, e de novo quando a escolha muda, só se ela estiver instalada", async () => {
  folders.mockResolvedValue(["", "helena", "sarah"]);
  const posted = vi.spyOn(window, "postMessage").mockImplementation(() => {});
  render(<QueryClientProvider client={new QueryClient()}><ExtensionFolders userId="owner" /></QueryClientProvider>);
  expect(posted).toHaveBeenCalledWith({ source: "avanca-site", type: "oi" }, window.location.origin);
  expect(folders).not.toHaveBeenCalled();
  const answer = new MessageEvent("message", { origin: window.location.origin, data: { source: "avanca-extensao", type: "versao", version: "1.7.0" } });
  Object.defineProperty(answer, "source", { value: window });
  act(() => { window.dispatchEvent(answer); });
  await vi.waitFor(() => expect(posted).toHaveBeenLastCalledWith({ source: "avanca-site", type: "pastas", names: ["helena", "sarah"], kind: "posts", folder: "" }, window.location.origin));
  act(() => writeDestination("owner", { kind: "stories", folder: "sarah" }));
  expect(posted).toHaveBeenLastCalledWith({ source: "avanca-site", type: "pastas", names: ["helena", "sarah"], kind: "stories", folder: "sarah" }, window.location.origin);
});
