import { supabase } from "@/integrations/supabase/client";

export type PhoneSupport = "ok" | "install_first" | "unsupported";
export type SummaryChoice = { on: boolean; hour: number; time_zone: string };
/** `summary` is missing while the server is still the one from before it. */
export type PhoneStatus = { key: string; devices: number; here: boolean; summary?: SummaryChoice };

const messages: Record<string, string> = {
  blocked: "Os avisos estão bloqueados neste navegador. Libere as notificações deste site nas configurações dele e tente de novo.",
  dismissed: "Você precisa permitir as notificações para receber os avisos.",
  invalid_summary: "Escolha um horário da lista.",
  invalid_action: "O servidor ainda está recebendo esta novidade. Tente de novo em alguns minutos.",
  invalid_device: "Este navegador usa um serviço de avisos que o site não reconhece. Tente pelo Chrome, Edge, Firefox ou Safari.",
  not_found: "Este aparelho não está mais ligado. Ative os avisos de novo.",
  gone: "Este aparelho não aceita mais os avisos. Ative de novo.",
  failed: "O aviso não saiu agora. Tente de novo em um minuto.",
};
export class PhoneError extends Error {
  constructor(readonly code: string) { super(messages[code] ?? "Não foi possível falar com o servidor. Tente de novo."); }
}

async function ask<T>(action: string, values: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("instagram-monitor", { body: { action, ...values } });
  if (error || data?.error || !data) {
    const context = (error as { context?: Response } | null)?.context;
    const body = context && typeof context.json === "function" ? await context.json().catch(() => null) : null;
    throw new PhoneError(String(data?.error ?? body?.error ?? "unavailable"));
  }
  return data as T;
}

/** An iPhone only lets a site send notices after it is on the Home Screen. */
export function phoneSupport(): PhoneSupport {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) return "ok";
  const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const installed = window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;
  return apple && !installed ? "install_first" : "unsupported";
}

async function current(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.getRegistration("/");
  return await registration?.pushManager.getSubscription() ?? null;
}
function bytes(key: string) {
  const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (char) => char.charCodeAt(0));
}
function sameKey(subscription: PushSubscription, key: string) {
  const saved = subscription.options?.applicationServerKey;
  return !saved || String.fromCharCode(...new Uint8Array(saved)) === String.fromCharCode(...bytes(key));
}

export async function phoneStatus(): Promise<PhoneStatus> {
  const subscription = phoneSupport() === "ok" ? await current().catch(() => null) : null;
  const status = await ask<PhoneStatus>("phone_status", { endpoint: subscription?.endpoint });
  return { ...status, here: status.here && !!subscription && sameKey(subscription, status.key) && Notification.permission === "granted" };
}

export async function turnPhoneOn(): Promise<void> {
  // Asked first: the browser only shows the question right after the tap.
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new PhoneError(permission === "denied" ? "blocked" : "dismissed");
  const { key } = await ask<PhoneStatus>("phone_status");
  await navigator.serviceWorker.register("/sw-push.js", { scope: "/" });
  const { pushManager } = await navigator.serviceWorker.ready;
  let subscription = await pushManager.getSubscription();
  if (subscription && !sameKey(subscription, key)) {
    await subscription.unsubscribe();
    subscription = null;
  }
  subscription ??= await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) });
  const { endpoint, keys } = subscription.toJSON();
  await ask("phone_on", { endpoint, p256dh: keys?.p256dh, auth: keys?.auth });
  // The summary of the day follows the clock of who turned it on. Without it, Brazil's.
  await saveSummary({}).catch(() => undefined);
}

export async function saveSummary(choice: Partial<Pick<SummaryChoice, "on" | "hour">>): Promise<void> {
  await ask("phone_summary", { ...choice, time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone });
}

export async function turnPhoneOff(): Promise<void> {
  const subscription = await current();
  if (!subscription) return;
  await ask("phone_off", { endpoint: subscription.endpoint });
  await subscription.unsubscribe();
}

export async function testPhone(): Promise<void> {
  const subscription = await current();
  const { status } = subscription ? await ask<{ status: string }>("phone_test", { endpoint: subscription.endpoint }) : { status: "not_found" };
  if (status !== "sent") throw new PhoneError(status);
}

/** Whoever leaves this browser stops being told in it. Never holds the way out for long. */
export async function forgetPhone(): Promise<void> {
  if (phoneSupport() !== "ok") return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    turnPhoneOff().catch(() => undefined),
    new Promise<void>((done) => { timer = setTimeout(done, 2500); }),
  ]);
  clearTimeout(timer);
}
