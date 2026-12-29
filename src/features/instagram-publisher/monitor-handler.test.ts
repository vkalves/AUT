import { describe, expect, it, vi } from "vitest";
import {
  monitorHandler,
  type MonitorRepository,
} from "../../../supabase/functions/instagram-monitor/handler";
const user = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
function setup() {
  const repo: MonitorRepository = {
    authenticate: vi.fn(async () => user),
    workerKey: vi.fn(async () => "worker-key"),
    worker: vi.fn(async () => ({ checked: 2, failures: 0 })),
    status: vi.fn(async () => ({ health: [], alerts: [] })),
    read: vi.fn(async () => 2),
    refresh: vi.fn(async () => "checked" as const),
  };
  const handler = monitorHandler(
    repo,
    new Set(["https://www.organizafy.site"]),
  );
  const request = (
    body: unknown,
    headers: Record<string, string> = { Authorization: "Bearer user-jwt" },
  ) =>
    handler(
      new Request("https://example.test", {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      }),
    );
  return { repo, handler, request };
}
describe("Instagram monitor endpoint", () => {
  it("rejects missing and invalid sessions before reading or mutating user data", async () => {
    const { repo, request } = setup();
    expect((await request({ action: "status" }, {})).status).toBe(401);
    vi.mocked(repo.authenticate).mockResolvedValue(null);
    expect((await request({ action: "read_all" })).status).toBe(401);
    expect(repo.status).not.toHaveBeenCalled();
    expect(repo.read).not.toHaveBeenCalled();
  });
  it("binds reads and mutations to the authenticated owner, ignoring supplied ownership", async () => {
    const { repo, request } = setup();
    await request({ action: "status", user_id: "attacker" });
    await request({ action: "read", id, user_id: "attacker" });
    expect(repo.status).toHaveBeenCalledWith(user);
    expect(repo.read).toHaveBeenCalledWith(user, id);
    expect(await (await request({ action: "read_all" })).json()).toEqual({
      ok: true,
      updated: 2,
    });
    expect(repo.read).toHaveBeenLastCalledWith(user);
  });
  it("propagates database failures instead of reporting successful bulk reads", async () => {
    const { repo, request } = setup();
    vi.mocked(repo.read).mockRejectedValue(new Error("db"));
    expect((await request({ action: "read_all" })).status).toBe(500);
  });
  it("validates IDs and payloads, and does not expose other owners through refresh", async () => {
    const { repo, request } = setup();
    expect((await request(null)).status).toBe(400);
    expect((await request({ action: "read", id: "invalid" })).status).toBe(400);
    expect((await request({ action: "refresh", id: "invalid" })).status).toBe(
      400,
    );
    expect(repo.refresh).not.toHaveBeenCalled();
    vi.mocked(repo.refresh).mockResolvedValue("not_found");
    expect(
      (await request({ action: "refresh", id, user_id: "attacker" })).status,
    ).toBe(404);
    expect(repo.refresh).toHaveBeenCalledWith(user, id);
  });
  it("returns cooldown and in-flight check statuses without claiming a new result", async () => {
    const { repo, request } = setup();
    for (const status of ["recent", "busy"] as const) {
      vi.mocked(repo.refresh).mockResolvedValue(status);
      expect(await (await request({ action: "refresh", id })).json()).toEqual({
        status,
      });
    }
  });
  it("propagates the authenticated worker deadline and caps excessive values", async () => {
    const { repo, request } = setup();
    const started = Date.now();
    for (const ms of [40_000, 900_000]) {
      await request({ action: "worker" }, {
        "x-worker-secret": "worker-key",
        "x-worker-deadline-ms": String(started + ms),
      });
    }
    const calls = vi.mocked(repo.worker).mock.calls;
    expect(calls[0][0]).toBe(started + 40_000);
    expect(calls[1][0]).toBeLessThanOrEqual(Date.now() + 120_000);
  });
  it("requires the separate worker secret, and returns 503 for infrastructure failures", async () => {
    const { repo, request } = setup();
    expect((await request({ action: "worker" })).status).toBe(401);
    expect(repo.worker).not.toHaveBeenCalled();
    vi.mocked(repo.worker).mockResolvedValue({ checked: 1, failures: 1 });
    expect(
      (await request({ action: "worker" }, { "x-worker-secret": "worker-key" }))
        .status,
    ).toBe(503);
    expect(repo.authenticate).not.toHaveBeenCalled();
  });
  it("answers the phone alerts only for who is signed in, and only for real devices", async () => {
    const { repo } = setup();
    const phone = {
      status: vi.fn(async () => ({ key: "k", devices: 0, here: false, summary: { on: true, hour: 21, time_zone: "UTC" } })), register: vi.fn(async () => {}), remove: vi.fn(async () => {}),
      test: vi.fn(async () => "sent" as const), notify: vi.fn(async () => ({ people: 1, sent: 1, removed: 0, undelivered: 0 })),
      summary: vi.fn(async () => {}), notifyDay: vi.fn(async () => ({ people: 0, sent: 0 })),
    };
    const handler = monitorHandler(repo, new Set(), phone);
    const send = (body: unknown, headers: Record<string, string> = { Authorization: "Bearer user-jwt" }) =>
      handler(new Request("https://example.test", { method: "POST", headers, body: JSON.stringify(body) }));
    expect((await send({ action: "notify" })).status).toBe(401);
    expect((await send({ action: "notify" }, { "x-worker-secret": "worker-key" })).status).toBe(200);
    expect(phone.notify).toHaveBeenCalledOnce();
    expect((await send({ action: "phone_status" }, {})).status).toBe(401);
    const device = { endpoint: "https://fcm.googleapis.com/x", p256dh: "B" + "A".repeat(86), auth: "A".repeat(22) };
    expect((await send({ action: "phone_on", ...device, endpoint: "https://10.0.0.1/x" })).status).toBe(400);
    expect(phone.register).not.toHaveBeenCalled();
    expect((await send({ action: "phone_on", ...device, user_id: "attacker" })).status).toBe(200);
    expect(phone.register).toHaveBeenCalledWith(user, device);
    expect((await send({ action: "phone_off" })).status).toBe(400);
    expect(phone.notifyDay).toHaveBeenCalledOnce();
    expect((await send({ action: "phone_summary", hour: 19, time_zone: "America/Sao_Paulo", user_id: "attacker" })).status).toBe(200);
    expect(phone.summary).toHaveBeenCalledWith(user, { on: undefined, hour: 19, time_zone: "America/Sao_Paulo" });
    for (const wrong of [{ hour: 24 }, { hour: "19" }, { on: "yes" }, { time_zone: "Lua/Norte" }, { hour: null }])
      expect((await send({ action: "phone_summary", ...wrong })).status).toBe(400);
    expect(phone.summary).toHaveBeenCalledOnce();
    expect(await (await send({ action: "phone_test", endpoint: device.endpoint })).json()).toEqual({ status: "sent" });
    // Without the feature the page hears that the server does not know it.
    expect(await (await setup().request({ action: "phone_status" })).json()).toEqual({ error: "invalid_action" });
  });
});
