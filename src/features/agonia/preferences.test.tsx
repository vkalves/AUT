import type { ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const server = vi.hoisted(() => ({ row: null as Record<string, unknown> | null, offline: false, saves: [] as Record<string, unknown>[] }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({
  select: () => ({ eq: () => ({ maybeSingle: async () => server.offline ? { data: null, error: new Error("offline") } : { data: server.row && { ...server.row }, error: null } }) }),
  upsert: async (values: Record<string, unknown>) => {
    if (server.offline) return { error: new Error("offline") };
    server.saves.push(values);
    server.row = { display_name: null, avatar: null, settings: null, ...server.row, ...values };
    return { error: null };
  },
}) } }));
import { usePreferencesSync, useSavePreferences, useSavedSettings } from "./preferences";
import { loadAgoniaProfile, loadSettings, saveAgoniaProfile, saveSettings } from "./schedule";

const clients: QueryClient[] = [];
/** A device: its own browser storage and its own cache. */
function device() {
  localStorage.clear();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  return ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}
const settings = { timezone: "Europe/Lisbon", intervalMinutes: 9, defaultCaption: "Oi" };
beforeEach(() => { server.row = null; server.offline = false; server.saves = []; });
afterEach(() => { cleanup(); clients.splice(0).forEach((client) => client.clear()); });

it("envia uma vez o que só existia neste navegador e leva para o outro aparelho", async () => {
  const first = device();
  saveAgoniaProfile("u", { username: "Ana", avatarDataUrl: "" });
  saveSettings("u", settings);
  const sync = renderHook(() => usePreferencesSync("u"), { wrapper: first });
  await waitFor(() => expect(server.saves).toEqual([{ user_id: "u", display_name: "Ana", settings }]));
  sync.rerender();
  await act(async () => {});
  expect(server.saves).toHaveLength(1);
  sync.unmount();

  const second = device();
  const { result } = renderHook(() => { usePreferencesSync("u"); return useSavedSettings("u"); }, { wrapper: second });
  await waitFor(() => expect(result.current).toEqual(settings));
  expect(loadAgoniaProfile("u", "email").username).toBe("Ana");
  expect(server.saves).toHaveLength(1);
});

it("o que está no servidor vale mais que a cópia antiga do navegador, inclusive foto removida", async () => {
  const wrapper = device();
  server.row = { display_name: "Bia", avatar: "", settings: null };
  saveAgoniaProfile("u", { username: "Ana", avatarDataUrl: "data:image/png;base64,AAAA" });
  renderHook(() => usePreferencesSync("u"), { wrapper });
  await waitFor(() => expect(loadAgoniaProfile("u", "email")).toEqual({ username: "Bia", avatarDataUrl: "" }));
  expect(server.saves).toEqual([]);
});

it("um aparelho sem nada salvo não cria um registro vazio que esconderia o outro", async () => {
  const wrapper = device();
  renderHook(() => usePreferencesSync("u"), { wrapper });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  expect(server.saves).toEqual([]);
});

it("sem servidor, nada parece salvo e a cópia do navegador continua", async () => {
  const wrapper = device();
  saveSettings("u", settings);
  server.offline = true;
  const { result } = renderHook(() => { usePreferencesSync("u"); return useSavePreferences("u"); }, { wrapper });
  await expect(result.current({ settings: { ...settings, intervalMinutes: 30 } })).rejects.toThrow("Não foi possível salvar");
  expect(loadSettings("u")).toEqual(settings);
  server.offline = false;
  await act(async () => { await result.current({ settings: { ...settings, intervalMinutes: 30 } }); });
  expect(loadSettings("u").intervalMinutes).toBe(30);
  expect(server.row?.settings).toMatchObject({ intervalMinutes: 30 });
});
