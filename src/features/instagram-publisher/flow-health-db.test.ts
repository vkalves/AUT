// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";
import type { FlowAccountHealth, FlowHealthReport } from "./flow-health";

const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, friend] = [id("1", 1), id("1", 2)];
const [flow, foreign, stopped] = [id("3", 1), id("3", 2), id("3", 3)];
const STATES = ["ready", "paused", "reconnect", "expired", "permissions", "unavailable", "waiting", "restricted", "temporary"];
const mine = STATES.map((_, n) => id("2", n + 1));
const [removed, sharedOk, sharedPaused] = [id("2", 40), id("2", 50), id("2", 51)];
const db = new PGlite();

async function account(account: string, user: string, name: string) {
  await db.query("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, name]);
  await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
  await db.query("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'facebook')", [account, user, account.slice(-6)]);
}
const job = (user: string, target: string, inFlow: string, status: string, minutes: number, error: string | null = null) => db.query(
  `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_base_at,flow_id,status,flow_cycle,published_at,error_code,shared_account_owner)
   values(gen_random_uuid(),$1::uuid,$2::uuid,'','Reel',array['storage://'||$1::uuid::text||'/'||gen_random_uuid()||'.mp4'],now()+make_interval(mins=>$3::int+5),now()+make_interval(mins=>$3::int),$4::uuid,$5::text,1,
     case when $5::text='published' then now()+make_interval(mins=>$3::int+6) end,$6,(select account_owner from ig_flow_shared_accounts where flow_id=$4::uuid and account_id=$2::uuid))`,
  [user, target, minutes, inFlow, status, error]);

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  await db.exec(readFileSync(new URL("20261227000001_flow_health.sql", folder), "utf8"));
  for (const [user, mail] of [[owner, "owner@test"], [friend, "friend@test"]]) {
    await db.query("insert into auth.users(id,email) values($1,$2)", [user, mail]);
    await db.query("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [n, target] of mine.entries()) await account(target, owner, `meu.${STATES[n]}`);
  await account(sharedOk, friend, "amigo.ok");
  await account(sharedPaused, friend, "amigo.parado");
  const settings = (accountIds: string[]) => JSON.stringify({ schedule: "slots", slots: ["06:00"], gapMinutes: 3, repeat: "loop", accountIds, mediaIds: [] });
  await db.query("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,'meu',$3,'active'),($4,$5,'dele',$6,'active'),($7,$2,'velho',$3,'stopped')",
    [flow, owner, settings([...mine, removed, sharedOk, sharedPaused]), foreign, friend, settings([sharedOk]), stopped]);
  await db.query("insert into ig_flow_shared_accounts(flow_id,account_id,account_owner) values($1,$2,$4),($1,$3,$4)", [flow, sharedOk, sharedPaused, friend]);
  await job(owner, mine[0], flow, "published", -1500);
  await job(owner, mine[0], flow, "published", -120);
  await job(owner, mine[0], flow, "failed", -60, "meta_25");
  await job(owner, mine[0], flow, "scheduled", 240);
  await job(owner, mine[0], flow, "scheduled", 600);
  await job(owner, mine[7], flow, "scheduled", 240, "account_restricted");
  await job(friend, sharedOk, foreign, "published", -10);
  await job(owner, sharedOk, flow, "scheduled", 240);
  await db.exec(`
    update ig_publisher_connections set paused=true where account_id in ('${mine[1]}','${sharedPaused}');
    update ig_publisher_connections set reconnect_required=true where account_id='${mine[2]}';
    update ig_publisher_connections set token_expires_at=now()-interval '1 day' where account_id='${mine[3]}';
    update ig_publisher_connections set publish_retry_at=now()+interval '1 hour' where account_id in ('${mine[6]}','${mine[7]}');`);
  for (const [target, state] of [[mine[4], "permissions"], [mine[5], "unavailable"], [mine[8], "temporary"]]) {
    await db.query("insert into ig_account_health(account_id,user_id,state) values($1,$2,$3) on conflict (account_id) do update set state=excluded.state", [target, owner, state]);
  }
}, 60_000);
afterAll(() => db.close());

it("diz por que cada conta posta ou não, igual à regra do robô, sem expor contas de outras pessoas", async () => {
  const publisher = await flowWorkerHarness(db, owner);
  const report = await publisher.request({ action: "flow_health" }) as FlowHealthReport;
  vi.unstubAllGlobals();
  // Neither another person's flow nor a closed one.
  expect(Object.keys(report.flows)).toEqual([flow]);
  const rows = new Map(report.flows[flow].map((row): [string, FlowAccountHealth] => [row.account_id, row]));
  expect(mine.map((target) => rows.get(target)!.state)).toEqual(
    ["ready", "paused", "reconnect", "reconnect", "permissions", "unavailable", "waiting", "restricted", "ready"]);
  expect(rows.get(removed)!.state).toBe("disconnected");
  expect(rows.get(sharedOk)).toMatchObject({ state: "ready", shared: true, username: "amigo.ok", pending: 1, last_at: null, posted_day: 0 });
  // The owner of the flow learns that it cannot post, not why.
  expect(rows.get(sharedPaused)).toMatchObject({ state: "shared_blocked", shared: true, username: "amigo.parado" });
  expect(rows.get(mine[0])!.username).toBeNull();

  for (const [target, row] of rows) {
    const { rows: [robot] } = await db.query<{ ok: boolean }>("select ig_flow_destination_ready($1,$2,$3) as ok", [owner, flow, target]);
    expect([row.state, ["ready", "waiting", "restricted"].includes(row.state)]).toEqual([row.state, robot.ok]);
  }
});

it("conta o último dia, a rodada da última postagem e a próxima", async () => {
  const { rows: [{ report }] } = await db.query<{ report: FlowHealthReport }>("select ig_flow_health($1) as report", [owner]);
  const row = report.flows[flow].find((item) => item.account_id === mine[0])!;
  const minutes = (value: string | null) => Math.round((Date.parse(value!) - Date.parse(report.checked_at)) / 60_000);
  expect(row).toMatchObject({ pending: 2, posted_day: 1, failed_day: 1 });
  expect([row.last_base, row.last_at, row.next_base].map(minutes)).toEqual([-120, -114, 240]);
  const none = await db.query<{ report: FlowHealthReport }>("select ig_flow_health($1) as report", [id("1", 9)]);
  expect(none.rows[0].report.flows).toEqual({});
});
