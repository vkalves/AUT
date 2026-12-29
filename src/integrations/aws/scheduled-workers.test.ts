// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runScheduledWorkers } from "../../../infra/aws/lambda/scheduled-workers";
import { handleRestRequest } from "../../../infra/aws/lambda/api-gateway";

const setup = () => ({
  apiUrl: "https://example.test",
  deadlineMs: Date.now() + 100_000,
  readWorkerKey: vi.fn(async () => "worker-secret"),
  publisher: vi.fn(async (_req: Request) => Response.json({ processed: 1, errors: 0 })),
  monitor: vi.fn(async (_req: Request) => Response.json({ checked: 1, failures: 0 })),
  cleanup: vi.fn(async () => undefined),
});

describe("Instagram scheduled jobs in Lambda", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts publishing even when maintenance has not finished, passing the same deadline to all workers", async () => {
    const schedule = setup();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const actions: string[] = [];
    schedule.publisher.mockImplementation(async (req) => {
      const body = await req.json();
      actions.push(body.action);
      if (body.action === "maintenance") {
        await pending;
        return Response.json({ skipped: true });
      }
      return Response.json({ processed: 1, errors: 0 });
    });
    const response = runScheduledWorkers(schedule);
    await vi.waitFor(() => {
      expect(actions.sort()).toEqual(["maintenance", "worker"]);
      expect(schedule.monitor).toHaveBeenCalledTimes(2);
      expect(schedule.cleanup).toHaveBeenCalledOnce();
    });
    for (const [req] of [...schedule.publisher.mock.calls, ...schedule.monitor.mock.calls]) {
      expect(req.headers.get("x-worker-deadline-ms")).toBe(String(schedule.deadlineMs));
      expect(req.headers.get("x-worker-secret")).toBe("worker-secret");
    }
    finish();
    const res = await response;
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toMatchObject({
      ok: true, results: { maintenance: { skipped: true }, instagram_publisher: { processed: 1 } },
    });
  });
  it("sends the phone alerts once per minute, and a failure there is not a failure of the robot", async () => {
    const schedule = setup();
    schedule.monitor.mockImplementation(async (req) =>
      (await req.json()).action === "notify" ? Response.json({ error: "monitor_unavailable" }, { status: 500 }) : Response.json({ checked: 1, failures: 0 }));
    const response = await runScheduledWorkers(schedule);
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toMatchObject({ ok: true, failures: [], results: { phone_alerts: { error: "monitor_unavailable" } } });
    schedule.monitor.mockClear();
    await runScheduledWorkers({ ...schedule, partition: { shard: 1, shards: 2 } });
    await runScheduledWorkers({ ...schedule, dedicated: true });
    expect(schedule.monitor).not.toHaveBeenCalled();
  });
  it("records a failed maintenance and monitor without abandoning or repeating dispatch", async () => {
    const schedule = setup();
    schedule.publisher.mockImplementation(async (req) => {
      if ((await req.json()).action === "maintenance") throw new Error("worker-secret");
      return Response.json({ processed: 12, errors: 0 });
    });
    schedule.monitor.mockResolvedValue(Response.json({ checked: 7, failures: 2 }, { status: 503 }));
    const res = await runScheduledWorkers(schedule);
    expect(res.statusCode).toBe(503);
    expect(schedule.publisher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(res.body)).toMatchObject({
      ok: false,
      results: { instagram_publisher: { processed: 12 } },
      failures: expect.arrayContaining(["maintenance", "instagram_monitor"]),
    });
    expect(res.body).not.toContain("worker-secret");
    expect(console.error).toHaveBeenCalledOnce();
  });
  it("fails closed when the worker key is unavailable", async () => {
    const schedule = setup();
    schedule.readWorkerKey.mockRejectedValue(new Error("db fault"));
    const res = await runScheduledWorkers(schedule);
    expect(res.statusCode).toBe(503);
    expect(schedule.publisher).not.toHaveBeenCalled();
    expect(schedule.cleanup).toHaveBeenCalledOnce();
    expect(JSON.parse(res.body)).toMatchObject({ ok: false, results: { error: "worker_key_unavailable" } });
  });
  it("with several robots, each publishes its slice and only the first does the shared work", async () => {
    for (const shard of [0, 1, 2]) {
      const schedule = setup();
      await runScheduledWorkers({ ...schedule, partition: { shard, shards: 3 } });
      const bodies = await Promise.all(schedule.publisher.mock.calls.map(([req]) => req.json()));
      expect(bodies.filter((body) => body.action === "worker")).toEqual([{ action: "worker", shard, shards: 3 }]);
      const shared = shard === 0 ? 1 : 0;
      expect(bodies.filter((body) => body.action === "maintenance")).toHaveLength(shared);
      // The check of the accounts and the phone alerts.
      expect(schedule.monitor).toHaveBeenCalledTimes(shared * 2);
      expect(schedule.cleanup).toHaveBeenCalledTimes(shared);
    }
  });
  it("the dedicated robot publishes and does none of the shared work", async () => {
    const schedule = setup();
    const res = await runScheduledWorkers({ ...schedule, dedicated: true });
    expect(res.statusCode).toBe(200);
    expect(schedule.publisher).toHaveBeenCalledOnce();
    expect(await schedule.publisher.mock.calls[0][0].json()).toEqual({ action: "worker", dedicated: true });
    expect(schedule.monitor).not.toHaveBeenCalled();
    expect(schedule.cleanup).not.toHaveBeenCalled();
  });
  it("reports partial processing errors even on HTTP 200", async () => {
    const schedule = setup();
    schedule.publisher.mockResolvedValueOnce(Response.json({ processed: 2, errors: 1 }));
    const res = await runScheduledWorkers(schedule);
    expect(JSON.parse(res.body).failures).toEqual(["instagram_publisher"]);
  });
  it("deletes private staging batches without reading the whole plan back into memory", async () => {
    const sql: string[] = [];
    const exec = { query: async (stmt: string) => {
      if (stmt.startsWith("DELETE")) sql.push(stmt);
      return { rows: [] };
    } };
    for (const selection of ["", "&select=plan_id"]) {
      const req = new Request("https://example.test/rest/v1/ig_flow_job_batches?plan_id=eq.pending" + selection, {method: "DELETE"});
      const res = await handleRestRequest(req, exec, {role: "service_role", userId: null});
      expect(res.ok).toBe(true);
    }
    expect(sql[0]).toBe('DELETE FROM public."ig_flow_job_batches" WHERE "plan_id" = $1');
    expect(sql[1]).toBe(sql[0] + ' RETURNING "plan_id"');
  });
});
