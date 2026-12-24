// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// The claim with many connected accounts, on the same schema as production.
const root = new URL("../../../", import.meta.url);
const owner = "10000000-0000-4000-8000-000000000001";
const accounts = ["a1", "a2", "a3"].map((end) => `20000000-0000-4000-8000-0000000000${end}`);
const [flow, otherFlow] = ["f1", "f2"].map((end) => `30000000-0000-4000-8000-0000000000${end}`);
const db = new PGlite();

type Post = { account: string; url: string; flow?: string; container?: string | null; minutesLate?: number };
const insert = async (post: Post) => {
  await db.query(
    `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,status,flow_cycle,container_id)
     values(gen_random_uuid(),$1,$2,'','Reel',array[$3],now()-make_interval(mins=>$4),now()-make_interval(mins=>$4),$5,'scheduled',1,$6)`,
    [owner, post.account, `storage://${owner}/${post.url}.mp4`, post.minutesLate ?? 1, post.flow ?? flow, post.container ?? null],
  );
};
const claim = async () =>
  (await db.query<{ account_id: string; container_id: string | null }>(
    "select account_id,container_id from ig_claim_job_partition(gen_random_uuid(),0,1)")).rows[0];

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
  for (const [index, account] of accounts.entries()) {
    await db.query("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, owner, `perfil${index}`]);
    await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await db.query(
      "insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')",
      [account, owner, String(100 + index)]);
  }
}, 60_000);
beforeEach(async () => {
  await db.exec("delete from ig_publication_jobs; delete from ig_flows;");
  await db.exec("update ig_publisher_connections set last_worker_at=null");
  await db.query(
    `insert into ig_flows(id,user_id,name,settings)
     values($1,$3,'one','{"schedule":"gap","gapMinutes":30}'),($2,$3,'two','{"schedule":"gap","gapMinutes":30}')`,
    [flow, otherFlow, owner]);
});
afterAll(() => db.close());

describe("claim with many connected accounts", () => {
  it("publishes a prepared video before preparing one for an account never served", async () => {
    // accounts[0] already has its video at Meta and was served a moment ago.
    await db.query("update ig_publisher_connections set last_worker_at=now() where account_id=$1", [accounts[0]]);
    await insert({ account: accounts[0], url: "ready", container: "c1" });
    await insert({ account: accounts[1], url: "new", minutesLate: 10 });
    await insert({ account: accounts[2], url: "new2", minutesLate: 10 });

    expect(await claim()).toEqual({ account_id: accounts[0], container_id: "c1" });
    // Then the new work, one account at a time.
    expect((await claim()).container_id).toBeNull();
    expect((await claim()).container_id).toBeNull();
    expect(await claim()).toBeUndefined();
  });

  it("moves on to the next account when the first one is busy in another flow", async () => {
    await insert({ account: accounts[0], url: "one", minutesLate: 10 });
    await insert({ account: accounts[0], url: "two", flow: otherFlow, minutesLate: 9 });
    await insert({ account: accounts[1], url: "three" });

    expect((await claim()).account_id).toBe(accounts[0]);
    expect((await claim()).account_id).toBe(accounts[1]);
    expect(await claim()).toBeUndefined();
  });

  it("skips accounts that are not due and still finds the one that is", async () => {
    for (const account of accounts.slice(0, 2)) {
      await insert({ account, url: "waiting", minutesLate: 5 });
      // Published a moment ago: this account waits for the flow interval.
      await db.query(
        `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_id,status,flow_cycle,published_at,publish_started)
         values(gen_random_uuid(),$1,$2,'','Reel',array['storage://x/done.mp4'],now()-interval '40 minutes',$3,'published',1,now()-interval '1 minute',true)`,
        [owner, account, flow]);
    }
    await insert({ account: accounts[2], url: "due" });

    expect((await claim()).account_id).toBe(accounts[2]);
    expect(await claim()).toBeUndefined();
  });

  it("the dedicated robot takes only the work of a listed login, and nobody's when none is listed", async () => {
    const other = "10000000-0000-4000-8000-000000000002";
    const account = "20000000-0000-4000-8000-0000000000b1";
    const flowId = "30000000-0000-4000-8000-0000000000b1";
    await db.query("insert into auth.users(id,email) values($1,'Extra@Test')", [other]);
    await db.query(
      `insert into avanca_account_approvals(user_id,status) values($1,'approved')
       on conflict (user_id) do update set status='approved'`, [other]);
    await db.query("insert into instagram_accounts(id,user_id,username,name) values($1,$2,'extra','extra')", [account, other]);
    await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await db.query(
      "insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,'200',$1,'instagram')",
      [account, other]);
    await db.query(
      `insert into ig_flows(id,user_id,name,settings) values($1,$2,'extra','{"schedule":"gap","gapMinutes":30}')`,
      [flowId, other]);
    await insert({ account: accounts[0], url: "everyone", minutesLate: 10 });
    await db.query(
      `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,status,flow_cycle)
       values(gen_random_uuid(),$1,$2,'','Reel',array['storage://x/extra.mp4'],now()-interval '1 minute',now()-interval '1 minute',$3,'scheduled',1)`,
      [other, account, flowId]);
    const dedicated = async () =>
      (await db.query<{ account_id: string }>("select account_id from ig_claim_job_dedicated(gen_random_uuid())")).rows[0];

    // The login is not listed yet: the extra robot must not fall back to everyone.
    expect(await dedicated()).toBeUndefined();

    await db.query("insert into avanca_dedicated_robots values(encode(sha256(convert_to('extra@test','utf8')),'hex'))");
    expect((await dedicated()).account_id).toBe(account);
    expect(await dedicated()).toBeUndefined();
    // The main robot still serves everyone else.
    expect((await claim()).account_id).toBe(accounts[0]);
    expect(await claim()).toBeUndefined();

    // Through the publisher, as the scheduled event calls it.
    await db.exec("update ig_publication_jobs set status='scheduled', lock_token=null, locked_at=null");
    await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
    // The publisher registers its handler when first loaded: load it again for each harness.
    vi.resetModules();
    const publisher = await flowWorkerHarness(db, owner);
    expect(await publisher.tick("worker", Date.now() + 120_000, { dedicated: true })).toMatchObject({ errors: 0 });
    const touched = await db.query<{ account_id: string }>(
      "select account_id from ig_publication_jobs where status<>'scheduled' or container_id is not null");
    expect(touched.rows.map((row) => row.account_id)).toEqual([account]);
    vi.unstubAllGlobals();
    await db.exec("delete from avanca_dedicated_robots where email_sha256=encode(sha256(convert_to('extra@test','utf8')),'hex')");
  });

  it("gives the totals of each account and a short campaign summary equal to the full report", async () => {
    await insert({ account: accounts[0], url: "p1" });
    await insert({ account: accounts[0], url: "p2" });
    await insert({ account: accounts[1], url: "p3", flow: otherFlow });
    await insert({ account: accounts[1], url: "p4", flow: otherFlow });
    await insert({ account: accounts[1], url: "p5", minutesLate: -60 });
    await db.query("insert into ig_flow_library(id,user_id,url,kind) values(gen_random_uuid(),$1,$2,'posts')", [owner, `storage://${owner}/p1.mp4`]);
    await db.exec(`update ig_publication_jobs set status='published',published_at=now() where media_urls[1] like '%p1.mp4';
      update ig_publication_jobs set status='published',published_at=now()-interval '40 days' where media_urls[1] like '%p3.mp4';
      update ig_publication_jobs set status='uncertain' where media_urls[1] like '%p4.mp4'`);
    vi.resetModules();
    const publisher = await flowWorkerHarness(db, owner);

    const counts = await publisher.request({ action: "queue_counts", since: new Date(Date.now() - 3_600_000).toISOString() });
    expect(counts).toMatchObject({ scheduled: 2, queued_accounts: 2, published: 2, published_today: 1, failed: 1, cancelled: 0 });
    expect(Object.keys(counts.accounts).sort()).toEqual([accounts[0], accounts[1]]);
    expect(counts.accounts[accounts[0]]).toMatchObject({ scheduled: 1, published_today: 1, published_month: 1, failed: 0 });
    expect(counts.accounts[accounts[1]]).toMatchObject({ scheduled: 1, published_today: 0, published_month: 0, failed: 1 });
    expect(counts.accounts[accounts[1]].last_published_at).toBeTruthy();

    type Report = { flows: { id: string }[]; usage?: unknown[] };
    const byId = (report: Report) => [...report.flows].sort((a, b) => a.id.localeCompare(b.id));
    const full = await publisher.request({ action: "campaign_report" }) as Report;
    const summary = await publisher.request({ action: "campaign_report", summary: true }) as Report;
    expect(full.usage).toHaveLength(1);
    expect(summary.usage).toBeUndefined();
    expect(byId(summary)).toEqual(byId(full));
    expect(byId(summary)).toEqual([
      { id: flow, published: 1, pending: 2, review: 0 }, { id: otherFlow, published: 1, pending: 0, review: 1 }]);
    vi.unstubAllGlobals();
  });

  it("counts and cancels the whole queue through the publisher, not only a loaded page", async () => {
    for (let n = 0; n < 310; n++) {
      // Negative lateness: due in the future.
      await insert({ account: accounts[n % 3], url: `q${n}`, minutesLate: -60 - n });
    }
    // The publisher registers its handler when first loaded: load it again for each harness.
    vi.resetModules();
    const publisher = await flowWorkerHarness(db, owner);
    const counts = () => publisher.request({ action: "queue_counts", since: new Date().toISOString() });

    expect(await counts()).toMatchObject({ scheduled: 310, queued_accounts: 3, published: 0, cancelled: 0 });
    expect(await publisher.request({ action: "cancel_scheduled" })).toEqual({ ok: true, cancelled: 310 });
    expect(await counts()).toMatchObject({ scheduled: 0, queued_accounts: 0, cancelled: 310 });
    vi.unstubAllGlobals();
  });
});
