// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// A flow that favours the videos that perform and the best hours, from the numbers saved to
// the queue, on the same schema as production.
const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, friend] = [id("1", 1), id("1", 2)];
const flow = id("3", 1);
const accounts = [1, 2, 3].map((n) => id("2", n));
const theirs = id("2", 9);
const media = Array.from({ length: 12 }, (_, i) => id("4", i + 1));
const url = (n: number) => `storage://${owner}/${n}.mp4`;
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
let site: Awaited<ReturnType<typeof flowWorkerHarness>>;

const settings = (extra: Record<string, unknown> = {}) => JSON.stringify({
  id: flow, name: "Loja", accountIds: accounts, mediaIds: media, gapMinutes: 60, distribution: "all", random: false,
  format: "auto", kind: "posts", caption: "", variations: [], startAt: null, coverId: null, repeat: "loop", favor: true, ...extra,
});
let posts = 0;
/** A post that went out and what Instagram said about it. `days` ago, read `read` days after. */
async function published(account: string, video: number, views: number | null, { days = 5, read = 2, hour = 12, cycle = 1, inFlow = true, user = owner, shared = null as string | null } = {}) {
  const code = `m${++posts}`;
  const at = `(date_trunc('day',now())-make_interval(days=>$1::int)+make_interval(hours=>$2::int))`;
  await rows(`insert into ig_publication_jobs(id,user_id,account_id,flow_id,format,caption,media_urls,scheduled_at,flow_base_at,status,published_at,flow_cycle,media_id,shared_account_owner)
    select gen_random_uuid(),$3,$4,$5,'Reel','x',array[$6::text],at,at,'published',at,$7,$8,$9 from (select ${at} as at) t`,
  [days, hour, user, account, inFlow && user === owner ? flow : null, url(video), cycle, code, shared]);
  await rows(`insert into ig_video_metrics_snapshots(account_id,media_id,account_owner,timestamp,views,updated_at)
    select $3,$4,$5,at,$6,at+make_interval(days=>$7::int) from (select ${at} as at) t`, [days, hour, account, code, owner, views, read]);
}
/** Two turns of every video in every account: 1 wins, 12 is weak, the rest is the usual of each account. */
async function history() {
  for (const cycle of [1, 2]) for (const [index, account] of accounts.entries()) for (let video = 1; video <= 12; video++) {
    const usual = [100, 2_000, 30_000][index];
    await published(account, video, video === 1 ? usual * 3 : video === 12 ? usual / 10 : usual, { cycle, days: 12 - cycle * 3 });
  }
}
const results = async () => {
  const answer = await site.request({ action: "flow_results", id: flow });
  return { ...answer, by: new Map(answer.results?.map((row: { id: string }) => [Number(row.id.slice(-2)), row])) };
};
const waiting = async (account: string) => (await rows<{ video: string }>(
  `select substring(media_urls[1] from '(\\d+)\\.mp4') as video from ig_publication_jobs
   where account_id=$1 and flow_id=$2 and status='scheduled' order by flow_base_at`, [account, flow])).map((row) => Number(row.video));

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort();
  for (const name of files) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  for (const name of files.filter((file) => file >= "20261229000004")) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user] of [...accounts.map((account) => [account, owner]), [theirs, friend]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1::uuid,$2,'c'||right($1::text,2),'c')", [account, user]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')", [account, user, account.slice(-6)]);
  }
  for (const [n, item] of media.entries())
    await rows("insert into ig_flow_library(id,user_id,url,kind,folder) values($1,$2,$3,'posts','')", [item, owner, url(n + 1)]);
  await rows("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,'Loja',$3,'active')", [flow, owner, settings()]);
  site = await flowWorkerHarness(db, owner);
}, 90_000);
beforeEach(async () => {
  await db.exec(`delete from ig_publication_jobs; delete from ig_video_metrics_snapshots; delete from publisher_maintenance_lease;
    update ig_publisher_connections set results_checked_at=now(),reconnect_required=false;`);
  await rows("update ig_flows set state='active',last_error=null,plan_token=null,cycle=2,settings=$2 where id=$1", [flow, settings()]);
});
afterAll(async () => { vi.unstubAllGlobals(); await db.close(); });

describe("what the videos did", () => {
  it("compares each video with the usual of the accounts it went out in", async () => {
    await history();
    const { by, turns, read_at } = await results();
    expect(by.get(1)).toMatchObject({ posts: 6, views: 2 * 3 * 32_100, score: 3 });
    expect(by.get(12)).toMatchObject({ posts: 6, score: 0.1 });
    expect(by.get(5)).toMatchObject({ posts: 6, score: 1 });
    expect(turns).toEqual(Object.fromEntries(accounts.map((account) => [account, 2])));
    expect(Date.parse(read_at)).toBeGreaterThan(0);
  });

  it("leaves out posts read too soon, without a number, or older than the last weeks of the video", async () => {
    await history();
    const before = (await results()).by.get(3);
    await published(accounts[0], 3, 9, { read: 0 });
    await published(accounts[0], 3, null);
    await published(accounts[0], 3, 9_000, { days: 80 });
    expect((await results()).by.get(3)).toEqual(before);
  });

  it("does not let one viral post make a champion", async () => {
    await history();
    await published(accounts[0], 5, 5_000_000);
    // 100 is the usual of this account: the post counts as 1,000.
    expect((await results()).by.get(5).score).toBeLessThan(1.05);
  });

  it("counts the posts of the video in other flows and on their own, and never those of someone else", async () => {
    await history();
    await published(accounts[0], 3, 100, { inFlow: false });
    await published(theirs, 3, 100, { user: friend, inFlow: false });
    expect((await results()).by.get(3)).toMatchObject({ posts: 7 });
    vi.resetModules();
    const other = await flowWorkerHarness(db, friend);
    expect(await other.request({ action: "flow_results", id: flow })).toEqual({ error: "invalid_flow" });
    vi.resetModules();
    site = await flowWorkerHarness(db, owner);
  });

  it("is closed to the browser", async () => {
    for (const call of ["ig_flow_results(uuid,uuid)", "ig_results_due(integer)", "ig_best_hours(uuid,uuid[],text)", "ig_edit_flow(uuid,uuid,jsonb)"])
      expect(await rows("select has_function_privilege('authenticated',$1,'execute') as user,has_function_privilege('anon',$1,'execute') as anon,has_function_privilege('service_role',$1,'execute') as server", [`public.${call}`]))
        .toEqual([{ user: false, anon: false, server: true }]);
  });
});

describe("the next turn of a flow", () => {
  it("brings the champion back, half of the others and leaves the weak one out", async () => {
    await history();
    await site.tick("maintenance");
    // Turn 3 of each account.
    for (const account of accounts) expect(await waiting(account)).toEqual([1, 3, 5, 7, 9, 11]);
    await rows("update ig_publication_jobs set status='published',published_at=now() where status='scheduled'");
    await site.tick("maintenance");
    for (const account of accounts) expect(await waiting(account)).toEqual([1, 2, 4, 6, 8, 10]);
  });

  it("repeats everything when the option is off, as always", async () => {
    await history();
    await rows("update ig_flows set settings=$2 where id=$1", [flow, settings({ favor: false })]);
    await site.tick("maintenance");
    expect(await waiting(accounts[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("repeats everything while there are no numbers", async () => {
    await site.tick("maintenance");
    expect(await waiting(accounts[0])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it("follows what the person decided, from the edit window to the queue", async () => {
    await history();
    const rules = { [media[0]]: "stop", [media[11]]: "more", [media[1]]: "stop" };
    expect(await site.request({ action: "edit_flow", id: flow, changes: { favor: { on: true, rules } } })).toMatchObject({ retimed: 0 });
    await site.tick("maintenance");
    expect(await waiting(accounts[0])).toEqual([4, 6, 8, 10, 12]);
  });

  it("does not accept a flow with every video stopped, nor unknown choices", async () => {
    const all = Object.fromEntries(media.map((item) => [item, "stop"]));
    expect(await site.request({ action: "edit_flow", id: flow, changes: { favor: { on: true, rules: all } } })).toEqual({ error: "no_video_left" });
    expect(await site.request({ action: "edit_flow", id: flow, changes: { favor: { on: true, rules: { x: "never" } } } })).toEqual({ error: "invalid_campaign" });
    expect(await site.request({ action: "edit_flow", id: flow, changes: { favor: { on: "yes", rules: {} } } })).toEqual({ error: "invalid_campaign" });
  });

  it("does not give a stopped video to an account that joins", async () => {
    await history();
    await rows("update ig_flows set settings=$2 where id=$1", [flow, settings({ accountIds: accounts.slice(0, 2) })]);
    await rows("update ig_publication_jobs set flow_id=null where account_id=$1", [accounts[2]]);
    const options = await site.request({ action: "flow_entry_options", id: flow });
    expect(options.videos.all).toBe(11);
    await site.request({ action: "add_flow_accounts", id: flow, account_ids: [accounts[2]] });
    expect(await waiting(accounts[2])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
  });
});

describe("reading the numbers without the metrics screen", () => {
  const answer = (views: number | undefined, code = "m-new") => ({ data: [{ id: code, media_type: "VIDEO", media_product_type: "REELS", caption: "x",
    timestamp: new Date(Date.now() - 3 * 86_400_000).toISOString(), permalink: "https://instagram.com/reel/1", like_count: 1, comments_count: 0,
    ...(views === undefined ? {} : { insights: { data: [{ name: "views", values: [{ value: views }] }] } }) }] });

  it("reads each account of a flow that needs them once a day", async () => {
    await rows("update ig_publisher_connections set results_checked_at=null");
    const asked: string[] = [];
    const usual = site.graph.getMockImplementation()!;
    site.graph.mockImplementation(async (target: URL) => {
      if (!target.pathname.endsWith("/media") || !target.searchParams.get("fields")) return usual(target);
      asked.push(target.pathname);
      return Response.json(answer(777));
    });
    await site.tick("maintenance");
    expect(asked).toHaveLength(3);
    expect(await rows("select distinct views,account_owner from ig_video_metrics_snapshots")).toEqual([{ views: 777, account_owner: owner }]);
    await site.tick("maintenance");
    expect(asked).toHaveLength(3);
    // Someone else's account, which is in no flow of this kind, is left alone.
    expect(await rows("select results_checked_at from ig_publisher_connections where account_id=$1", [theirs])).toEqual([{ results_checked_at: null }]);
    site.graph.mockImplementation(usual);
  });

  it("leaves everything alone when no flow uses them, and survives an account that does not answer", async () => {
    await rows("update ig_publisher_connections set results_checked_at=null");
    await rows("update ig_flows set settings=$2 where id=$1", [flow, settings({ favor: false })]);
    await site.tick("maintenance");
    expect(await rows("select 1 from ig_publisher_connections where results_checked_at is not null")).toEqual([]);
    await rows("update ig_flows set settings=$2 where id=$1", [flow, settings()]);
    const usual = site.graph.getMockImplementation()!;
    site.graph.mockImplementation(async (target: URL) => {
      if (target.pathname.endsWith("/media") && target.searchParams.get("fields")) throw new Error("offline");
      return usual(target);
    });
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await site.tick("maintenance")).toEqual({ ok: true });
    quiet.mockRestore();
    site.graph.mockImplementation(usual);
    expect(await waiting(accounts[0])).toHaveLength(12);
  });
});

describe("the best hours", () => {
  const ask = (extra: Record<string, unknown> = {}) => site.request({ action: "best_hours", account_ids: accounts, time_zone: "UTC", count: 2, ...extra });
  it("answers with the hours that beat the usual of each account, in the time zone asked", async () => {
    for (const [index, account] of accounts.entries()) for (let day = 3; day < 10; day++)
      for (const [hour, factor] of [[9, 1], [15, 1], [18, 3], [22, 2]])
        await published(account, 1 + (day % 12), [100, 2_000, 30_000][index] * factor, { days: day, hour });
    expect(await ask()).toEqual({ slots: ["18:00", "22:00"], posts: 84, hours: 4 });
    expect(await ask({ time_zone: "America/Sao_Paulo" })).toMatchObject({ slots: ["15:00", "19:00"] });
    // Nothing of someone else's account.
    expect(await ask({ account_ids: [theirs] })).toEqual({ slots: [], posts: 0, hours: 0 });
  });
  it("uses only the person's own posts in an account of someone else", async () => {
    for (let n = 0; n < 40; n++) await published(theirs, 1, 100 + n, { days: 3 + (n % 5), hour: n % 2 ? 10 : 20, shared: friend });
    for (let n = 0; n < 40; n++) await published(theirs, 1, 9_999, { days: 3 + (n % 5), hour: 4, user: friend });
    expect(await ask({ account_ids: [theirs] })).toMatchObject({ slots: ["10:00", "20:00"], posts: 40 });
  });
  it("says there is not enough yet, and refuses a strange question", async () => {
    expect(await ask()).toEqual({ slots: [], posts: 0, hours: 0 });
    expect(await ask({ time_zone: "Lua/Norte" })).toEqual({ error: "invalid_timezone" });
    expect(await ask({ account_ids: [] })).toEqual({ error: "invalid_accounts" });
  });
});
