// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// Meta refusing one account must not lose its videos nor stop the other accounts.
const root = new URL("../../../", import.meta.url);
const owner = "10000000-0000-4000-8000-000000000001";
const [blocked, healthy] = ["a1", "a2"].map((end) => `20000000-0000-4000-8000-0000000000${end}`);
const flow = "30000000-0000-4000-8000-0000000000f1";
const db = new PGlite();
const rows = async <T>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
const jobs = (account: string) =>
  rows<{ status: string; error_code: string | null; container_id: string | null }>(
    "select status,error_code,container_id from ig_publication_jobs where account_id=$1 order by scheduled_at", [account]);
const waitMinutes = async (account: string) =>
  (await rows<{ wait: number }>(
    "select greatest(0,extract(epoch from publish_retry_at-now())/60)::float8 as wait from ig_publisher_connections where account_id=$1", [account]))[0].wait;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) {
    await db.exec(readFileSync(new URL(name, folder), "utf8"));
  }
  await db.query("insert into auth.users(id,email) values($1,'owner@test')", [owner]);
  await db.query(
    `insert into avanca_account_approvals(user_id,status) values($1,'approved')
     on conflict (user_id) do update set status='approved'`, [owner]);
  for (const [index, account] of [blocked, healthy].entries()) {
    await db.query("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, owner, `perfil${index}`]);
    await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await db.query(
      "insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')",
      [account, owner, String(100 + index)]);
  }
  await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
}, 60_000);
beforeEach(async () => {
  vi.resetModules();
  await db.exec(`delete from ig_publication_jobs; delete from ig_flows; delete from ig_account_health;
    update vault.secrets set secret='token' where id in (select secret_id from ig_publisher_connections);
    update ig_publisher_connections set last_worker_at=null,publish_retry_at='-infinity',reconnect_required=false,
      token_expires_at=null,token_refresh_at='-infinity'`);
  await db.query("insert into ig_flows(id,user_id,name,settings) values($1,$2,'one',$3)", [flow, owner, JSON.stringify({
    schedule: "gap", gapMinutes: 3, repeat: "once", accountIds: [blocked, healthy], mediaIds: [],
  })]);
  for (const account of [blocked, healthy]) {
    for (let n = 0; n < 3; n++) {
      await db.query(
        `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,status,flow_cycle)
         values(gen_random_uuid(),$1,$2,'','Reel',array[$3],now()-make_interval(mins=>$4),now()-interval '1 hour',$5,'scheduled',1)`,
        [owner, account, `storage://${owner}/v${n}.mp4`, 3 - n, flow]);
    }
  }
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => db.close());

async function publisher(reply: (path: string) => Response | undefined) {
  const worker = await flowWorkerHarness(db, owner);
  const normal = worker.graph.getMockImplementation()!;
  worker.graph.mockImplementation(async (target: URL) => reply(target.pathname) ?? normal(target));
  return worker;
}

describe("an account refused by Meta", () => {
  it.each([
    ["restricted", { code: 25, error_subcode: 2207050 }],
    ["suspected of spam", { code: 4, error_subcode: 2207051 }],
    ["out of reach of the token", { code: 100, error_subcode: 33 }],
    ["blocked by policy", { code: 368 }],
  ])("%s keeps every video and leaves the other accounts alone", async (_name, error) => {
    const worker = await publisher((path) =>
      path.endsWith("/100/media") ? Response.json({ error }, { status: 400 }) : undefined);
    await worker.tick();

    const waiting = await jobs(blocked);
    expect(waiting.map((job) => job.status)).toEqual(["scheduled", "scheduled", "scheduled"]);
    expect(waiting[0].error_code).toBe("account_restricted");
    expect(await waitMinutes(blocked)).toBeGreaterThan(55);
    // One attempt, not one per video.
    expect(worker.graph.mock.calls.filter(([url]) => url.pathname.endsWith("/100/media"))).toHaveLength(1);

    expect((await jobs(healthy))[0].status).toBe("published");
    expect(await waitMinutes(healthy)).toBe(0);
  });

  it("still makes every account of the app wait on the app limit", async () => {
    const worker = await publisher((path) =>
      path.endsWith("/100/media") ? Response.json({ error: { code: 4 } }, { status: 400 }) : undefined);
    await worker.tick();
    expect((await jobs(blocked))[0]).toMatchObject({ status: "scheduled", error_code: "meta_4" });
    expect(await waitMinutes(healthy)).toBeGreaterThan(0);
  });
});

describe("a video Meta could not process", () => {
  const again = () => db.exec("update ig_publication_jobs set next_attempt_at=now()-interval '1 minute' where error_code is not null");

  it("is sent once more from scratch and then published", async () => {
    let first = true;
    const worker = await publisher((path) => {
      if (!path.endsWith("/container") || !first) return undefined;
      first = false;
      return Response.json({ status_code: "ERROR" });
    });
    await db.query("delete from ig_publication_jobs where account_id=$1", [healthy]);
    await worker.tick();
    expect((await jobs(blocked))[0]).toEqual({ status: "scheduled", error_code: "container_ERROR", container_id: null });
    await again();
    await worker.tick();
    expect((await jobs(blocked))[0]).toMatchObject({ status: "published", error_code: null });
  });

  it("is given up on the second time, and the next video follows", async () => {
    const worker = await publisher((path) =>
      path.endsWith("/container") ? Response.json({ status_code: "ERROR" }) : undefined);
    await db.query("delete from ig_publication_jobs where account_id=$1", [healthy]);
    await worker.tick();
    await again();
    await worker.tick();
    const [broken, next] = await jobs(blocked);
    expect(broken).toMatchObject({ status: "failed", error_code: "container_ERROR" });
    expect(next).toMatchObject({ status: "scheduled", error_code: "container_ERROR" });
  });
});

describe("Instagram Login token renewal", () => {
  const connection = async () => (await rows<{ secret: string; days: number; tries_again: boolean }>(
    `select s.secret,extract(epoch from c.token_expires_at-now())/86400 as days,c.token_refresh_at>now() as tries_again
     from ig_publisher_connections c join vault.secrets s on s.id=c.secret_id where c.account_id=$1`, [blocked]))[0];
  const expiresIn = (days: number) =>
    db.query("update ig_publisher_connections set token_expires_at=now()+make_interval(days=>$2) where account_id=$1", [blocked, days]);
  const renewal = (reply: () => Response) =>
    publisher((path) => (path.endsWith("/refresh_access_token") ? reply() : undefined));
  const calls = (worker: Awaited<ReturnType<typeof renewal>>) =>
    worker.graph.mock.calls.filter(([url]) => url.pathname === "/refresh_access_token").length;

  it("renews a token close to its end and only once", async () => {
    await expiresIn(20);
    const worker = await renewal(() => Response.json({ access_token: "renewed", expires_in: 60 * 86_400 }));
    await worker.tick("maintenance");
    await worker.tick("maintenance");
    const saved = await connection();
    expect(saved.secret).toBe("renewed");
    expect(Number(saved.days)).toBeGreaterThan(59);
    expect(calls(worker)).toBe(1);
  });

  it("leaves a token alone while it is far from its end", async () => {
    await expiresIn(45);
    const worker = await renewal(() => Response.json({ access_token: "renewed", expires_in: 60 * 86_400 }));
    await worker.tick("maintenance");
    expect((await connection()).secret).toBe("token");
    expect(calls(worker)).toBe(0);
  });

  it("keeps the current token when Meta refuses, and waits a day", async () => {
    await expiresIn(20);
    const worker = await renewal(() => Response.json({ error: { code: 190 } }, { status: 400 }));
    await worker.tick("maintenance");
    await worker.tick("maintenance");
    expect(await connection()).toMatchObject({ secret: "token", tries_again: true });
    expect(calls(worker)).toBe(1);
  });

  it("never overwrites an account reconnected in the meantime", async () => {
    await expiresIn(20);
    await db.query("update vault.secrets set secret='reconnected' where id=$1", [blocked]);
    const [{ saved }] = await rows<{ saved: boolean }>(
      "select ig_save_refreshed_token($1,'token','renewed',now()+interval '60 days') as saved", [blocked]);
    expect(saved).toBe(false);
    expect((await connection()).secret).toBe("reconnected");
  });
});
