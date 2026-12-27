// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "@/features/instagram-publisher/flow-worker-harness";
import type { DashboardActivity } from "./dashboard-activity";

const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, other] = [id("1", 1), id("1", 2)];
const [flow, paused] = [id("3", 1), id("3", 2)];
const [good, second, stuck, foreign] = [id("2", 1), id("2", 2), id("2", 3), id("2", 9)];
const zone = "America/Sao_Paulo";
const db = new PGlite();
let n = 0;

/** `at` is a SQL expression; `day0` is midnight of today in the zone. */
const job = (user: string, account: string, inFlow: string | null, status: string, at: string, base: string | null = null, format = "Reel") => db.query(
  `with d as (select (now() at time zone '${zone}')::date::timestamp at time zone '${zone}' as day0)
   insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_base_at,flow_id,status,flow_cycle,published_at)
   select $1::uuid,$2::uuid,$3::uuid,'',$4,array['storage://'||$2::text||'/'||$1::text||'.mp4'],${at},${base ?? "null"},$5::uuid,$6::text,1,
     case when $6::text='published' then ${at} end from d`,
  [id("5", ++n), user, account, format, inFlow, status]);
const ask = async (user = owner) => (await db.query<{ data: DashboardActivity }>("select ig_dashboard_activity($1,$2) as data", [user, zone])).rows[0].data;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  await db.exec(readFileSync(new URL("20261227000002_dashboard_activity.sql", folder), "utf8"));
  for (const user of [owner, other]) {
    await db.query("insert into auth.users(id,email) values($1::uuid,$1::text||'@test')", [user]);
    await db.query("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user] of [[good, owner], [second, owner], [stuck, owner], [foreign, other]]) {
    await db.query("insert into instagram_accounts(id,user_id,username,name) values($1::uuid,$2::uuid,right($1::text,2),'x')", [account, user]);
    await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await db.query("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1::uuid,$2::uuid,'77'||right($1::text,2),$1::uuid,'facebook')", [account, user]);
  }
  const settings = JSON.stringify({ schedule: "slots", slots: ["06:00"], gapMinutes: 3, repeat: "loop", accountIds: [good, second, stuck], mediaIds: [] });
  await db.query("insert into ig_flows(id,user_id,name,settings,state) values($1,$3,'vivo',$4,'active'),($2,$3,'parado',$4,'active')", [flow, paused, owner, settings]);

  await job(owner, good, flow, "published", "d.day0 - interval '1 minute'"); // 23:59 yesterday
  await job(owner, good, flow, "published", "d.day0 - interval '1 day'"); // 00:00 yesterday
  await job(owner, good, null, "published", "d.day0 - interval '6 days'", null, "Story"); // first minute of the 7 days
  await job(owner, good, flow, "published", "d.day0 - interval '7 days'"); // the day before them
  await job(owner, good, flow, "published", "d.day0 - interval '20 days'");
  await job(owner, good, flow, "failed", "d.day0 - interval '2 hours'");
  await job(owner, good, flow, "cancelled", "d.day0 - interval '3 hours'");
  await job(other, foreign, null, "published", "d.day0 - interval '1 hour'");
  // The next round: two accounts, each a few minutes after it.
  const base = `'${new Date(Date.now() + 30 * 3_600_000).toISOString()}'::timestamptz`;
  await job(owner, good, flow, "scheduled", `${base} + interval '4 minutes'`, base);
  await job(owner, second, flow, "scheduled", `${base} + interval '2 minutes'`, base);
  await job(owner, good, null, "scheduled", "now() + interval '40 hours'");
  // None of these goes out as things are.
  await job(owner, stuck, flow, "scheduled", `${base} + interval '1 minute'`, base);
  await job(owner, good, paused, "scheduled", "now() + interval '29 hours'");
  await job(owner, good, flow, "scheduled", "now() - interval '3 hours'");
  await job(other, foreign, null, "scheduled", "now() + interval '28 hours'");
  await db.query("update ig_publisher_connections set reconnect_required=true where account_id=$1", [stuck]);
  await db.query("update ig_flows set state='paused' where id=$1", [paused]);
}, 60_000);
afterAll(() => db.close());

it("conta cada publicação no dia certo do fuso, sem misturar outra pessoa", async () => {
  const data = await ask();
  const day = (by: number) => new Date(Date.parse(`${data.today}T12:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);
  expect(data.today).toBe(new Date().toLocaleDateString("sv-SE", { timeZone: zone }));
  expect(data.days).toEqual([
    { day: day(-7), published: 1, stories: 0, failed: 0, scheduled: 0 },
    { day: day(-6), published: 1, stories: 1, failed: 0, scheduled: 0 },
    { day: day(-1), published: 2, stories: 0, failed: 1, scheduled: 0 },
  ]);
  expect(data.hours).toEqual([
    { day: day(-1), hour: 0, published: 1, failed: 0, scheduled: 0 },
    { day: day(-1), hour: 22, published: 0, failed: 1, scheduled: 0 },
    { day: day(-1), hour: 23, published: 1, failed: 0, scheduled: 0 },
  ]);
  // 00:00 yesterday already counts at any time of today; 23:59 only at the end of it.
  expect(data.before.today).toBeGreaterThanOrEqual(1);
  expect(data.before).toMatchObject({ yesterday: 0, "7d": 1 });
});

it("junta a rodada em uma linha e deixa fora o que não vai sair", async () => {
  const { next } = await ask();
  expect(next.map(({ flow_id, posts, accounts }) => ({ flow_id, posts, accounts }))).toEqual([
    { flow_id: flow, posts: 2, accounts: 2 }, { flow_id: null, posts: 1, accounts: 1 }]);
  // The first one to leave, which is what the countdown shows.
  expect(Date.parse(next[0].starts) - Date.parse(next[0].at)).toBe(2 * 60_000);
});

it("conta o que ainda sai hoje, inclusive o que está atrasado alguns minutos", async () => {
  await db.query("begin");
  await job(owner, second, flow, "scheduled", "now() - interval '5 minutes'");
  const data = await ask();
  await db.query("rollback");
  expect(data.days.find((row) => row.day === data.today)).toMatchObject({ scheduled: 1 });
  expect(data.next[0]).toMatchObject({ posts: 1, flow_id: flow });
});

it("responde pela ação do site, só com os dados de quem pediu, e recusa fuso inválido", async () => {
  const publisher = await flowWorkerHarness(db, owner);
  const data = await publisher.request({ action: "dashboard_activity", timezone: zone }) as DashboardActivity;
  const invalid = await publisher.request({ action: "dashboard_activity", timezone: "Marte/Base" }).catch((error: Error) => ({ error: error.message }));
  vi.unstubAllGlobals();
  expect(data.days.reduce((sum, row) => sum + row.published, 0)).toBe(4);
  expect(JSON.stringify(invalid)).toContain("invalid_timezone");
  const empty = await ask(id("1", 9));
  expect(empty).toMatchObject({ days: [], hours: [], next: [], before: { today: 0, yesterday: 0, "7d": 0 } });
});
