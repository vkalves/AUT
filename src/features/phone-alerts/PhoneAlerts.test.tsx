import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PhoneAlerts } from "./PhoneAlerts";
import { forgetPhone } from "./phone";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const endpoint = "https://fcm.googleapis.com/fcm/send/1";
let subscription: { endpoint: string; options: object; unsubscribe: () => Promise<boolean>; toJSON: () => object } | null;
let summary: { on: boolean; hour: number; time_zone: string } | undefined;
let saved: boolean, permission: NotificationPermission, answer: NotificationPermission;
const subscribe = vi.fn();
const calls = () => invoke.mock.calls.map(([, { body }]) => body);

function browser() {
  const pushManager = { getSubscription: async () => subscription, subscribe };
  const registration = { pushManager };
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: {
    getRegistration: async () => registration, register: vi.fn(async () => registration), ready: Promise.resolve(registration) } });
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", { get permission() { return permission; }, requestPermission: vi.fn(async () => (permission = answer)) });
}
beforeEach(() => {
  summary = { on: true, hour: 21, time_zone: "America/Sao_Paulo" };
  subscription = null; saved = false; permission = "default"; answer = "granted";
  subscribe.mockReset().mockImplementation(async () => (subscription = {
    endpoint, options: {}, unsubscribe: vi.fn(async () => { subscription = null; return true; }), toJSON: () => ({ endpoint, keys: { p256dh: "P", auth: "A" } }) }));
  invoke.mockReset().mockImplementation(async (_name: string, { body }: { body: Record<string, string> }) => {
    if (body.action === "phone_status") return { data: { key: "BAAA", devices: saved ? 1 : 0, here: saved && body.endpoint === endpoint, summary }, error: null };
    if (body.action === "phone_summary" && !summary) return { data: { error: "invalid_action" }, error: null };
    if (body.action === "phone_summary") { const { action: _action, ...choice } = body; summary = { ...summary!, ...choice }; }
    if (body.action === "phone_on") saved = true;
    if (body.action === "phone_off") saved = false;
    return { data: body.action === "phone_test" ? { status: "sent" } : { ok: true }, error: null };
  });
});
afterEach(() => { vi.unstubAllGlobals(); delete (navigator as unknown as Record<string, unknown>).serviceWorker; });
const mount = () => render(<QueryClientProvider client={new QueryClient()}><PhoneAlerts userId="u" /></QueryClientProvider>);

describe("phone alerts panel", () => {
  it("turns on, tests and turns off in this device", async () => {
    browser(); mount();
    const on = await screen.findByRole("button", { name: "Ligar neste aparelho" });
    await waitFor(() => expect(on).toBeEnabled());
    fireEvent.click(on);
    expect(await screen.findByText("Ligado neste aparelho.")).toBeInTheDocument();
    expect(calls()).toContainEqual({ action: "phone_on", endpoint, p256dh: "P", auth: "A" });
    expect(subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }));
    fireEvent.click(screen.getByRole("button", { name: "Enviar um teste" }));
    await waitFor(() => expect(calls()).toContainEqual({ action: "phone_test", endpoint }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Desligar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Desligar" }));
    expect(await screen.findByRole("button", { name: "Ligar neste aparelho" })).toBeInTheDocument();
    expect(calls()).toContainEqual({ action: "phone_off", endpoint });
    expect(subscription).toBeNull();
  });
  it("chooses the time of the summary of the day, or turns it off", async () => {
    browser(); mount();
    const on = await screen.findByRole("button", { name: "Ligar neste aparelho" });
    await waitFor(() => expect(on).toBeEnabled());
    expect(screen.queryByText(/Resumo do dia/)).toBeNull();
    fireEvent.click(on);
    const box = await screen.findByRole("checkbox", { name: /Resumo do dia/ });
    const time_zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(calls()).toContainEqual({ action: "phone_summary", time_zone });
    fireEvent.change(screen.getByRole("combobox", { name: "Horário do resumo" }), { target: { value: "19" } });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Horário do resumo" })).toHaveValue("19"));
    expect(calls()).toContainEqual({ action: "phone_summary", hour: 19, time_zone });
    await waitFor(() => expect(box).toBeEnabled());
    fireEvent.click(box);
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Horário do resumo" })).toBeNull());
    expect(calls()).toContainEqual({ action: "phone_summary", on: false, time_zone });
  });
  it("still turns on while the server does not know the summary", async () => {
    browser(); summary = undefined; mount();
    const on = await screen.findByRole("button", { name: "Ligar neste aparelho" });
    await waitFor(() => expect(on).toBeEnabled());
    fireEvent.click(on);
    expect(await screen.findByText("Ligado neste aparelho.")).toBeInTheDocument();
    expect(screen.queryByText(/Resumo do dia/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });
  it("explains a refused permission without registering anything", async () => {
    browser(); answer = "denied"; mount();
    const on = await screen.findByRole("button", { name: "Ligar neste aparelho" });
    await waitFor(() => expect(on).toBeEnabled());
    fireEvent.click(on);
    expect(await screen.findByRole("alert")).toHaveTextContent("bloqueados neste navegador");
    expect(subscribe).not.toHaveBeenCalled();
  });
  it("says so while the server is older than the page", async () => {
    browser();
    invoke.mockResolvedValue({ data: null, error: { context: new Response(JSON.stringify({ error: "invalid_action" }), { status: 400 }) } });
    mount();
    expect(await screen.findByRole("alert")).toHaveTextContent("ainda está recebendo esta novidade");
  });
  it("teaches the iPhone step, and does not offer a button that cannot work", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)");
    mount();
    expect(await screen.findByText(/Adicionar à Tela de Início/)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    vi.restoreAllMocks();
  });
  it("leaves nothing behind when the person signs out", async () => {
    browser(); await subscribe(); saved = true; permission = "granted";
    await forgetPhone();
    expect(saved).toBe(false);
    expect(subscription).toBeNull();
    // Without internet the person still gets out.
    await subscribe();
    invoke.mockRejectedValue(new Error("offline"));
    await expect(forgetPhone()).resolves.toBeUndefined();
  });
});
