import type { ApiGatewayV2Result } from "./api-gateway";

type Handler = (req: Request) => Promise<Response> | Response;
type Schedule = {
  apiUrl: string;
  readWorkerKey: () => Promise<string | null>;
  publisher?: Handler;
  monitor?: Handler;
  cleanup: () => Promise<void>;
  deadlineMs: number;
  // Which slice of the accounts this invocation publishes. Absent: all of them.
  partition?: { shard: number; shards: number };
  // An extra robot, only for the logins that have one: it publishes and nothing else.
  dedicated?: boolean;
};

export async function runScheduledWorkers(schedule: Schedule): Promise<ApiGatewayV2Result> {
  const results: Record<string, unknown> = {};
  const failures: string[] = [];
  let workerKey: string | null = null;
  try {
    workerKey = await schedule.readWorkerKey();
  } catch {
    results.error = "worker_key_unavailable";
  }
  async function invoke(
    name: string, handler: Handler | undefined, path: string, body: Record<string, unknown>,
    // A notice that did not go out never makes the publishing run look broken.
    failed = () => { failures.push(name); },
  ) {
    if (!handler || !workerKey) {
      results[name] = { error: "handler_unavailable" };
      failed();
      return;
    }
    try {
      const response = await handler(
        new Request(`${schedule.apiUrl}/functions/v1/${path}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-worker-secret": workerKey,
            "x-worker-deadline-ms": String(schedule.deadlineMs),
          },
          body: JSON.stringify(body),
        }),
      );
      const data = await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid_response");
      results[name] = data;
      if (!response.ok || data.error || data.ok === false || data.errors > 0 || data.failures > 0) {
        failed();
      }
    } catch {
      results[name] = { error: "worker_request_failed" };
      failed();
    }
  }

  const { shard, shards } = schedule.partition ?? { shard: 0, shards: 1 };
  // With several robots, the work that is not split by account runs only once.
  const first = shard === 0 && !schedule.dedicated;
  const tasks: Promise<void>[] = [];
  if (workerKey) {
    // The SQL claim and final dispatch both enforce the current schedule and
    // account state. A slow reconciliation must never consume the worker's
    // time budget. Leases coordinate overlapping EventBridge invocations.
    tasks.push(
      invoke("instagram_publisher", schedule.publisher, "instagram-publisher",
        schedule.dedicated ? { action: "worker", dedicated: true } : { action: "worker", shard, shards }),
    );
    if (first) tasks.push(
      invoke("maintenance", schedule.publisher, "instagram-publisher", { action: "maintenance" }),
      invoke("instagram_monitor", schedule.monitor, "instagram-monitor", { action: "worker" }),
      invoke("phone_alerts", schedule.monitor, "instagram-monitor", { action: "notify" }, () => {}),
    );
  } else {
    results.error ??= "missing_ig_worker_key";
    failures.push("worker_key");
  }
  if (first) tasks.push(Promise.resolve().then(schedule.cleanup).catch(() => {
    failures.push("cleanup");
  }));
  await Promise.all(tasks);

  const ok = failures.length === 0;
  const report = { ok, results, failures };
  const entry = JSON.stringify({ event: "aws_scheduled_workers", ...report });
  if (ok) console.info(entry);
  else console.error(entry);
  return {
    statusCode: ok ? 200 : 503,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(report),
  };
}
