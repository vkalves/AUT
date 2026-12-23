// Only imported by the node integration suite. Run the actual HTTP publisher,
// AWS request builder, REST translator and SQL. No outside network calls.
import type { PGlite } from "@electric-sql/pglite";
import { vi } from "vitest";
import { handleRestRequest, type SqlExecutor } from "../../../infra/aws/lambda/api-gateway";
import { createAwsClient } from "../../integrations/aws/client";

export async function flowWorkerHarness(pg: PGlite, userId: string) {
  const aws: SqlExecutor = {
    async query<T>(sql: string, args: unknown[] = []) {
      const result = await pg.query<T>(sql, args);
      return { rows: result.rows, rowCount: result.affectedRows ?? result.rows.length };
    },
  };
  const storage = vi.fn(async () => Response.json({ signedUrl: "https://example.test/clean.mp4" }));
  let pending = Promise.resolve();
  const client = createAwsClient({
    apiUrl: "https://api.example.test",
    clientKey: "test",
    fetch: async (target, init) => {
      const req = new Request(target, init);
      if (new URL(req.url).pathname.endsWith("/s3-storage")) return storage();
      // PGlite shares a single session. Do not mix separate HTTP transactions.
      const res = pending.then(() => handleRestRequest(req, aws, { role: "service_role", userId: null }));
      pending = res.then(() => {}, () => {});
      return res;
    },
  });
  Object.assign(client.auth, { getUser: async () => ({data:{user:{id:userId}},error:null}) });
  const graph = vi.fn(async (target: URL) => {
    const path = target.pathname;
    if (path.endsWith("/content_publishing_limit")) return Response.json({ data: [] });
    if (path.endsWith("/media")) return Response.json({ id: "container" });
    if (path.endsWith("/media_publish")) return Response.json({ id: "published" });
    if (path.endsWith("/container")) return Response.json({ status_code: "FINISHED" });
    throw new Error("unexpected_graph_request");
  });
  const env = { AWS_API_URL: "https://api.example.test", AWS_S3_BUCKET: "test" };
  let handler: (request: Request) => Promise<Response>;
  vi.stubGlobal("Deno", {
    env: { get: (name: keyof typeof env) => env[name] },
    serve: (fn: typeof handler) => { handler = fn; },
  });
  vi.stubGlobal("fetch", graph);
  vi.stubGlobal("__AVANCA_CREATE_BACKEND_CLIENT__", () => client);
  await import("../../../supabase/functions/instagram-publisher/index");
  return {
    graph, storage,
    async request(body: Record<string, unknown>) {
      const res = await handler(new Request("https://api.example.test/functions/v1/instagram-publisher", {
        method:"POST", headers:{authorization:"Bearer test"}, body:JSON.stringify(body),
      }));
      return res.json();
    },
    async tick(action = "worker", deadline = Date.now() + 120000, extra: Record<string, unknown> = {}) {
      const response = await handler(new Request("https://api.example.test/functions/v1/instagram-publisher", {
        method: "POST",
        headers: { "x-worker-secret": "test-key", "x-worker-deadline-ms": String(deadline) },
        body: JSON.stringify({ action, ...extra }),
      }));
      return response.json();
    },
  };
}
