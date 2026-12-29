// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// "Tentar de novo", from the HTTP request to the post going out, on the same schema as production.
const root = new URL("../../../", import.meta.url);
const owner = "10000000-0000-4000-8000-000000000001", friend = "10000000-0000-4000-8000-000000000002";
const [mine, theirs] = ["a1", "a2"].map((end) => `20000000-0000-4000-8000-0000000000${end}`);
const flow = "30000000-0000-4000-8000-0000000000f1";
const post = "40000000-0000-4000-8000-000000000001";
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
const saved = async (id = post) => (await rows<Record<string, unknown>>("select * from ig_publication_jobs where id=$1", [id]))[0];
let site: Awaited<ReturnType<typeof flowWorkerHarness>>;
const retry = (accepted: string[] = [], id = post) => site.request({ action: "retry_post", id, accepted });

async function failed(values: Record<string, unknown> = {}) {
  const row = { id: post, user_id: owner, account_id: mine, caption: "Oi", format: "Reel", media_urls: [`storage://${owner}/v.mp4`],
    scheduled_at: new Date(Date.now() - 7_200_000).toISOString(), status: "scheduled", ...values };
  const names = Object.keys(row);
  await rows(`insert into ig_publication_jobs(${names}) values(${names.map((_, n) => `$${n + 1}`)})`, Object.values(row));
}
/** Meta was told to publish it `minutes` ago and the answer was lost. */
const doubtful = (minutes: number, values = {}) => failed({ status: "uncertain", container_id: "container", publish_started: true,
  flow_dispatch_at: new Date(Date.now() - minutes * 60_000).toISOString(), lock_token: crypto.randomUUID(), error_code: "network_error", ...values });
const meta = (reply: (path: string) => Response | undefined) => {
  const normal = site.graph.getMockImplementation()!;
  site.graph.mockImplementation(async (target: URL) => reply(target.pathname) ?? normal(target));
};
const says = (status_code: string) => meta((path) => path.endsWith("/container") ? Response.json({ status_code }) : undefined);

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  await db.exec(readFileSync(new URL("20270101000002_retry_post.sql", folder), "utf8"));
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("update avanca_account_approvals set status='approved' where user_id=$1", [user]);
  }
  for (const [account, user, graph] of [[mine, owner, "100"], [theirs, friend, "200"]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, `perfil${graph}`]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')", [account, user, graph]);
  }
  await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
}, 60_000);
beforeEach(async () => {
  vi.resetModules();
  await db.exec(`delete from ig_publication_jobs; delete from ig_flow_shared_accounts; delete from ig_flows;
    update ig_publisher_connections set last_worker_at=null,publish_retry_at='-infinity',reconnect_required=false,paused=false`);
  await rows("insert into ig_flows(id,user_id,name,settings) values($1,$2,'Loja',$3)", [flow, owner, JSON.stringify({
    schedule: "gap", gapMinutes: 60, repeat: "loop", accountIds: [mine], mediaIds: [] })]);
  site = await flowWorkerHarness(db, owner);
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => db.close());

describe("sending a failed post again", () => {
  it("puts a refused post back in the queue and it goes out in the next turn, once", async () => {
    await failed({ status: "failed", error_code: "container_ERROR", container_id: "old", container_checks: 9, attempts: 3 });
    expect(await retry()).toMatchObject({ ok: true, status: "scheduled" });
    expect(await saved()).toMatchObject({ status: "scheduled", container_id: null, error_code: null, attempts: 0, flow_origin: null, flow_id: null });
    // The second click finds it waiting: nothing to resend.
    expect(await retry()).toEqual({ error: "cannot_retry" });
    await site.tick(); await site.tick();
    expect(await saved()).toMatchObject({ status: "published", media_id: "published" });
    expect(site.graph.mock.calls.filter(([url]) => url.pathname.endsWith("/media_publish"))).toHaveLength(1);
  });

  it("takes a flow post out of the flow, keeping the clean copy, and lets the flow use the video again", async () => {
    await failed({ status: "scheduled", flow_id: flow, flow_base_at: new Date().toISOString() });
    await rows("update ig_publication_jobs set status='failed',error_code='container_ERROR'");
    expect(await rows("select ig_flow_media_skipped($1,$2,media_urls) s from ig_publication_jobs", [flow, mine])).toEqual([{ s: true }]);
    await retry();
    expect(await saved()).toMatchObject({ status: "scheduled", flow_id: null, flow_base_at: null, flow_origin: { clean: true } });
    expect(await rows("select ig_flow_media_skipped($1,$2,media_urls) s from ig_publication_jobs", [flow, mine])).toEqual([{ s: false }]);
    await site.tick(); await site.tick();
    expect((await saved()).status).toBe("published");
  });

  it("keeps a trial Reel a trial, even after its flow was deleted", async () => {
    await db.exec("alter table ig_flows disable trigger user");
    await rows("update ig_flows set settings=settings||'{\"trialReels\":true,\"trialGraduation\":\"SS_PERFORMANCE\"}' where id=$1", [flow]);
    await db.exec("alter table ig_flows enable trigger user; alter table ig_publication_jobs disable trigger user");
    await failed({ status: "failed", flow_id: flow, flow_base_at: new Date().toISOString() });
    await db.exec("alter table ig_publication_jobs enable trigger user");
    await rows("select ig_delete_flow($1,$2)", [owner, flow]);
    expect(await retry()).toMatchObject({ status: "scheduled" });
    await site.tick();
    const [, init] = site.graph.mock.calls.find(([url]) => url.pathname.endsWith("/100/media"))! as unknown as [URL, RequestInit];
    expect(String(init.body)).toContain("SS_PERFORMANCE");
  });

  it("asks before resending a Reel whose deleted flow left no trace", async () => {
    await failed({ status: "failed", flow_base_at: new Date().toISOString() });
    expect(await retry()).toEqual({ error: "retry_deleted_flow" });
    expect((await saved()).status).toBe("failed");
    expect(await retry(["retry_deleted_flow"])).toMatchObject({ status: "scheduled" });
    expect((await saved()).flow_origin).toEqual({ clean: true });
  });

  it("does not send again what Meta says is out: the list is corrected", async () => {
    await doubtful(5);
    says("PUBLISHED");
    expect(await retry()).toEqual({ ok: true, status: "published" });
    const now = await saved();
    expect(now).toMatchObject({ status: "published", error_code: null });
    expect(now.published_at).toEqual(now.flow_dispatch_at);
  });

  it.each(["FINISHED", "IN_PROGRESS", ""])("waits an hour while Meta answers %j", async (state) => {
    await doubtful(30);
    if (state) says(state); else meta((path) => path.endsWith("/container") ? Response.json({ error: { code: 25 } }, { status: 400 }) : undefined);
    expect(await retry(["retry_unconfirmed"])).toEqual({ error: "retry_too_early" });
    expect((await saved()).status).toBe("uncertain");
  });

  it.each([["EXPIRED", 5], ["ERROR", 5], ["FINISHED", 90]])("sends again when Meta says %s, never published", async (state, minutes) => {
    await doubtful(minutes as number);
    says(state as string);
    expect(await retry()).toMatchObject({ status: "scheduled" });
    expect(await saved()).toMatchObject({ publish_started: false, container_id: null, flow_dispatch_at: null });
  });

  it("asks the person to look at the profile when Meta gives no answer", async () => {
    await doubtful(600);
    meta((path) => path.endsWith("/container") ? Response.json({ error: { code: 25, error_subcode: 2207050 } }, { status: 400 }) : undefined);
    expect(await retry()).toEqual({ error: "retry_unconfirmed" });
    expect((await saved()).status).toBe("uncertain");
    expect(await retry(["retry_unconfirmed"])).toMatchObject({ status: "scheduled" });
  });

  it("spaces several posts of the same account", async () => {
    const second = "40000000-0000-4000-8000-000000000002";
    await failed({ status: "failed" });
    await failed({ status: "failed", id: second });
    await retry(); await retry([], second);
    const [{ gap }] = await rows("select round(extract(epoch from max(scheduled_at)-min(scheduled_at)))::int gap from ig_publication_jobs");
    expect(gap).toBe(180);
  });

  it("refuses what it cannot send, and leaves the post as it was", async () => {
    await failed({ status: "failed" });
    site.storage.mockImplementation(async () => Response.json({ error: "not_found" }, { status: 404 }));
    expect(await retry()).toEqual({ error: "retry_media_missing" });
    site.storage.mockImplementation(async () => Response.json({ error: "request_failed" }, { status: 503 }));
    expect(await retry()).toEqual({ error: "storage_error" });
    await rows("update ig_publisher_connections set reconnect_required=true where account_id=$1", [mine]);
    expect(await retry()).toEqual({ error: "account_not_connected" });
    expect((await saved()).status).toBe("failed");
    const other = "40000000-0000-4000-8000-000000000003";
    await failed({ id: other, user_id: friend, account_id: theirs, status: "failed" });
    expect(await retry([], other)).toEqual({ error: "cannot_retry" });
    expect(await retry([], "not-an-id")).toEqual({ error: expect.any(String) });
  });

  it("never posts on an account that belongs to someone else", async () => {
    await rows("insert into ig_flow_shared_accounts(flow_id,account_id,account_owner) values($1,$2,$3)", [flow, theirs, friend]);
    await failed({ flow_id: flow, account_id: theirs, shared_account_owner: friend });
    await rows("update ig_publication_jobs set status='failed'");
    expect(await retry()).toEqual({ error: "retry_shared_account" });
    await expect(rows("select ig_retry_post($1,$2,null)", [owner, post])).rejects.toThrow("retry_shared_account");
  });
});
