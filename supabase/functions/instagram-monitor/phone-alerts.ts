import type { SupabaseClient } from "npm:@supabase/supabase-js@2.98.0";
import { createPushKeys, type PushDevice, publicPushKey, sendPush, validDevice } from "../_shared/web-push.ts";

export type PhoneEvent = {
  kind: "stopped" | "restricted" | "request";
  state?: "reconnect" | "permissions" | "unavailable";
  account_id: string;
  username: string | null;
  flow_id?: string;
  flow_name?: string;
  person?: string;
};
type Due = { user_id: string; events: PhoneEvent[]; devices: (PushDevice & { id: string })[] };
export type DaySummary = { published: number; failed: number; uncertain: number; stopped: string[] };
type Night = DaySummary & { user_id: string; day: string; devices: Due["devices"] };
/** The notice at night: `hour` in `time_zone`. */
export type SummaryChoice = { on: boolean; hour: number; time_zone: string };
export type PhoneMessage = { title: string; body: string; url: string };
export type PhoneAlerts = {
  status(userId: string, endpoint?: string): Promise<{ key: string; devices: number; here: boolean; summary: SummaryChoice }>;
  summary(userId: string, choice: Partial<SummaryChoice>): Promise<void>;
  register(userId: string, device: PushDevice): Promise<void>;
  remove(userId: string, endpoint: string): Promise<void>;
  test(userId: string, endpoint: string): Promise<"sent" | "gone" | "failed" | "not_found">;
  notify(deadlineMs?: number): Promise<{ people: number; sent: number; removed: number; undelivered: number }>;
  notifyDay(deadlineMs?: number): Promise<{ people: number; sent: number }>;
};

const handle = (username: string | null) => `@${(username ?? "conta").replace(/^@/, "")}`;
const at = (event: PhoneEvent) => handle(event.username);
const names = (events: PhoneEvent[]) => short(events.map(at));
function short(accounts: string[]) {
  const all = [...new Set(accounts)];
  return all.length > 4 ? `${all.slice(0, 3).join(", ")} e mais ${all.length - 3}` : all.join(", ");
}
const alone = {
  reconnect: ["precisa ser reconectada", "O acesso ao Instagram venceu ou foi retirado. Sem isso ela não posta."],
  permissions: ["perdeu a permissão de postar", "Reconecte a conta e aceite todas as permissões."],
  unavailable: ["está fora do ar no Instagram", "Abra o Instagram e confira se a conta foi restringida ou desativada."],
} as const;

/** Everything that is new for one person, in one notice. */
export function composeNotice(events: PhoneEvent[]): PhoneMessage {
  const stopped = events.filter((event) => event.kind === "stopped");
  const restricted = events.filter((event) => event.kind === "restricted");
  const requests = new Map<string, PhoneEvent[]>();
  for (const event of events) {
    if (event.kind !== "request") continue;
    const key = `${event.flow_id}:${event.person}`;
    requests.set(key, [...(requests.get(key) ?? []), event]);
  }
  const parts: [string, string][] = [];
  if (stopped.length === 1) {
    const [title, body] = alone[stopped[0].state ?? "reconnect"];
    parts.push([`${at(stopped[0])} ${title}`, body]);
  } else if (stopped.length) parts.push([`${stopped.length} contas pararam e precisam de você`, names(stopped)]);
  if (restricted.length === 1) parts.push([`O Instagram restringiu ${at(restricted[0])}`, "Abra o Instagram nela e resolva o aviso. O Avança tenta de novo a cada hora."]);
  else if (restricted.length) parts.push([`O Instagram restringiu ${restricted.length} contas`, names(restricted)]);
  for (const asked of requests.values()) {
    parts.push([`${asked[0].person ?? "Uma pessoa"} quer entrar no fluxo ${asked[0].flow_name ?? ""}`.trim(),
      `${asked.length === 1 ? "1 conta espera" : `${asked.length} contas esperam`} a sua resposta: ${names(asked)}`]);
  }
  const [[title, body], ...others] = parts;
  return {
    title: title.slice(0, 120),
    body: [body, ...others.map((part) => part[0])].join("\n").slice(0, 400),
    url: stopped.length || restricted.length ? "/avanca/alertas" : "/avanca/fluxos",
  };
}

/** The day in one notice. Nothing happened and nothing is wrong: nothing to say. */
export function composeDay({ published, failed, uncertain, stopped }: DaySummary): PhoneMessage | null {
  if (!published && !failed && !uncertain && !stopped.length) return null;
  const many = (value: number, one: string, more: string) => `${value.toLocaleString("pt-BR")} ${value === 1 ? one : more}`;
  const wrong = [failed ? many(failed, "falhou", "falharam") : "", uncertain ? many(uncertain, "ficou sem confirmação", "ficaram sem confirmação") : ""].filter(Boolean);
  const lines = [wrong.join(" e "), stopped.length ? `${many(stopped.length, "conta parada", "contas paradas")}: ${short(stopped.map(handle))}` : ""].filter(Boolean);
  return {
    title: published ? `Hoje ${many(published, "post saiu", "posts saíram")}` : "Hoje nenhum post saiu",
    body: lines.length ? lines.join("\n").slice(0, 400) : "Nenhuma falha e nenhuma conta parada.",
    url: stopped.length ? "/avanca/alertas" : wrong.length ? "/avanca/scheduled" : "/avanca/dashboard",
  };
}

export function createPhoneAlerts(db: SupabaseClient, site: string, transport: typeof fetch = fetch): PhoneAlerts {
  function checked<T>({ data, error }: { data: T; error: unknown }): T {
    if (error) throw new Error("database_error");
    return data;
  }
  async function keys(): Promise<string> {
    const saved = checked(await db.rpc("avanca_push_key"));
    return saved || checked(await db.rpc("avanca_push_key", { p_new: await createPushKeys() }));
  }
  const drop = async (ids: string[]) => {
    if (ids.length) checked(await db.from("avanca_push_devices").delete().in("id", ids));
  };
  return {
    async status(userId, endpoint) {
      const devices = checked(await db.from("avanca_push_devices").select("endpoint").eq("user_id", userId)) as { endpoint: string }[];
      const saved = checked(await db.from("avanca_push_summary").select("enabled,hour,time_zone").eq("user_id", userId).maybeSingle()) as
        { enabled: boolean; hour: number; time_zone: string } | null;
      return {
        key: publicPushKey(await keys()), devices: devices.length, here: devices.some((device) => device.endpoint === endpoint),
        summary: { on: saved?.enabled ?? true, hour: saved?.hour ?? 21, time_zone: saved?.time_zone ?? "America/Sao_Paulo" },
      };
    },
    async summary(userId, choice) {
      const { on = null, hour = null, time_zone = null } = choice;
      checked(await db.rpc("avanca_summary_set", { p_user: userId, p_enabled: on, p_hour: hour, p_zone: time_zone }));
    },
    async register(userId, device) {
      if (!validDevice(device)) throw new Error("invalid_device");
      checked(await db.rpc("avanca_push_register", { p_user: userId, p_endpoint: device.endpoint, p_p256dh: device.p256dh, p_auth: device.auth }));
    },
    async remove(userId, endpoint) {
      checked(await db.from("avanca_push_devices").delete().eq("user_id", userId).eq("endpoint", endpoint));
    },
    async test(userId, endpoint) {
      const device = checked(await db.from("avanca_push_devices").select("id,endpoint,p256dh,auth")
        .eq("user_id", userId).eq("endpoint", endpoint).maybeSingle()) as Due["devices"][number] | null;
      if (!device) return "not_found";
      const result = await sendPush(device, { title: "Avisos ligados", body: "É assim que o Avança vai chamar você quando uma conta parar.", url: "/avanca/alertas" },
        await keys(), site, transport);
      if (result === "gone") await drop([device.id]);
      return result;
    },
    async notify(deadlineMs = Date.now() + 60_000) {
      const report = { people: 0, sent: 0, removed: 0, undelivered: 0 };
      // Who is not reached now is tried again in ten minutes, with whatever else is new.
      if (Date.now() + 20_000 > deadlineMs) return report;
      const due = (checked(await db.rpc("avanca_push_due")) ?? []) as Due[];
      if (!due.length) return report;
      const identity = await keys();
      report.people = due.length;
      for (let i = 0; i < due.length && Date.now() + 12_000 < deadlineMs; i += 10) {
        await Promise.all(due.slice(i, i + 10).map(async ({ user_id, events, devices }) => {
          const notice = composeNotice(events);
          const results = await Promise.all(devices.map((device) => sendPush(device, notice, identity, site, transport)));
          const sent = results.filter((result) => result === "sent").length;
          const gone = devices.filter((_, n) => results[n] === "gone").map((device) => device.id);
          if (sent) checked(await db.rpc("avanca_push_done", { p_user: user_id, p_events: events }));
          await drop(gone);
          report.sent += sent;
          report.removed += gone.length;
          report.undelivered += results.length - sent - gone.length;
        }));
      }
      return report;
    },
    async notifyDay(deadlineMs = Date.now() + 60_000) {
      const report = { people: 0, sent: 0 };
      if (Date.now() + 20_000 > deadlineMs) return report;
      const due = (checked(await db.rpc("avanca_summary_due")) ?? []) as Night[];
      if (!due.length) return report;
      const identity = await keys();
      report.people = due.length;
      await Promise.all(due.map(async ({ user_id, day, devices, ...numbers }) => {
        const notice = composeDay(numbers);
        const results = notice ? await Promise.all(devices.map((device) => sendPush(device, notice, identity, site, transport))) : [];
        const sent = results.filter((result) => result === "sent").length;
        if (sent || !notice) checked(await db.from("avanca_push_summary").update({ told_on: day }).eq("user_id", user_id));
        await drop(devices.filter((_, n) => results[n] === "gone").map((device) => device.id));
        report.sent += sent;
      }));
      return report;
    },
  };
}
