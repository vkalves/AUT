import { AVANCA_SITE_ORIGIN } from "../_shared/integration-origins.ts";
import { validDevice } from "../_shared/web-push.ts";
import { isValidTimeZone } from "../instagram-publisher/schedule.ts";
import type { PhoneAlerts } from "./phone-alerts.ts";
export type MonitorRepository = {
  authenticate: (jwt: string) => Promise<string | null>;
  workerKey: () => Promise<string | null>;
  worker: (deadlineMs?: number) => Promise<{ checked: number; failures: number; deferred?: number }>;
  status: (userId: string) => Promise<unknown>;
  read: (userId: string, id?: string) => Promise<number>;
  refresh: (
    userId: string,
    accountId: string,
  ) => Promise<"checked" | "recent" | "busy" | "not_found">;
  refreshAll?: (
    userId: string,
  ) => Promise<{ checked: number; skipped: number }>;
};
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function monitorHandler(
  repo: MonitorRepository,
  origins = new Set<string>(),
  phone?: PhoneAlerts,
) {
  return async (req: Request) => {
    const origin = req.headers.get("origin") || "";
    const headers = {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": origins.has(origin)
        ? origin
        : AVANCA_SITE_ORIGIN,
      "Access-Control-Allow-Headers":
        "authorization,apikey,content-type,x-client-info",
      "Access-Control-Allow-Methods": "POST,OPTIONS",
      Vary: "Origin",
    };
    const reply = (data: unknown, status = 200) =>
      new Response(JSON.stringify(data), { status, headers });
    if (req.method === "OPTIONS") return new Response(null, { headers });
    if (req.method !== "POST") {
      return reply({ error: "method_not_allowed" }, 405);
    }
    try {
      const raw = await req.text();
      if (raw.length > 2000) return reply({ error: "request_too_large" }, 413);
      let body;
      try {
        body = JSON.parse(raw);
      } catch {
        return reply({ error: "invalid_request" }, 400);
      }
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return reply({ error: "invalid_request" }, 400);
      }
      if (body.action === "worker" || body.action === "notify") {
        const key = await repo.workerKey();
        if (!key || req.headers.get("x-worker-secret") !== key) {
          return reply({ error: "unauthorized" }, 401);
        }
        const requested = Number(req.headers.get("x-worker-deadline-ms"));
        const latest = Date.now() + 120_000;
        const deadline = Number.isSafeInteger(requested) && requested > 0 ? Math.min(requested, latest) : latest;
        if (body.action === "notify") {
          if (!phone) return reply({ error: "invalid_action" }, 400);
          const report = await phone.notify(deadline);
          // The summary of the day never holds back the notice of a problem.
          return reply({ ...report, day: await phone.notifyDay(deadline) });
        }
        const result = await repo.worker(deadline);
        return reply(result, result.failures ? 503 : 200);
      }
      const jwt = req.headers.get("authorization")?.replace(/^Bearer /i, "");
      if (!jwt) return reply({ error: "unauthorized" }, 401);
      const userId = await repo.authenticate(jwt);
      if (!userId) return reply({ error: "unauthorized" }, 401);
      if (body.action === "status") return reply(await repo.status(userId));
      if (body.action === "read_all") {
        return reply({ ok: true, updated: await repo.read(userId) });
      }
      if (
        body.action === "read" && typeof body.id === "string" &&
        uuid.test(body.id)
      ) {
        return reply({ ok: true, updated: await repo.read(userId, body.id) });
      }
      if (body.action === "refresh_all" && repo.refreshAll) {
        return reply(await repo.refreshAll(userId));
      }
      if (
        body.action === "refresh" && typeof body.id === "string" &&
        uuid.test(body.id)
      ) {
        const status = await repo.refresh(userId, body.id);
        return reply({ status }, status === "not_found" ? 404 : 200);
      }
      if (phone && typeof body.action === "string" && body.action.startsWith("phone_")) {
        const endpoint = typeof body.endpoint === "string" && body.endpoint.length <= 1000 ? body.endpoint : undefined;
        if (body.action === "phone_status") return reply(await phone.status(userId, endpoint));
        if (body.action === "phone_summary") {
          const { on, hour, time_zone } = body;
          if ((on !== undefined && typeof on !== "boolean") || (hour !== undefined && (!Number.isInteger(hour) || hour < 0 || hour > 23)) ||
            (time_zone !== undefined && !isValidTimeZone(time_zone))) return reply({ error: "invalid_summary" }, 400);
          await phone.summary(userId, { on, hour, time_zone });
          return reply({ ok: true });
        }
        if (!endpoint) return reply({ error: "invalid_device" }, 400);
        if (body.action === "phone_on") {
          if (!validDevice(body)) return reply({ error: "invalid_device" }, 400);
          await phone.register(userId, { endpoint, p256dh: body.p256dh, auth: body.auth });
          return reply({ ok: true });
        }
        if (body.action === "phone_off") {
          await phone.remove(userId, endpoint);
          return reply({ ok: true });
        }
        if (body.action === "phone_test") return reply({ status: await phone.test(userId, endpoint) });
      }
      return reply({ error: "invalid_action" }, 400);
    } catch {
      return reply({ error: "monitor_unavailable" }, 500);
    }
  };
}
