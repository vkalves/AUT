// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// Accounts joining an active flow, from the HTTP request to the queue, on the same
// schema as production.
const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, friend] = [id("1", 1), id("1", 2)];
const flow = id("3", 1);
const [old, second, bea, caio, dri] = [1, 2, 3, 4, 5].map((n) => id("2", n));
const theirs = id("2", 9);
const media = [1, 2, 3, 4, 5, 6].map((n) => id("4", n));
const url = (n: number) => `storage://${owner}/${n}.mp4`;
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
let asOwner: Awaited<ReturnType<typeof flowWorkerHarness>>, asFriend: typeof asOwner;
type Result = { added: number; queued: number; first_at: string | null; refused: { id: string; username: string | null; state: string }[]; error?: string };
const add = (accounts: string[], extra: Record<string, unknown> = {}): Promise<Result> =>
  asOwner.request({ action: "add_flow_accounts", id: flow, account_ids: accounts, ...extra });
const options = () => asOwner.request({ action: "flow_entry_options", id: flow });

async function config(settings: Record<string, unknown> = {}) {
  await rows("update ig_flows set state='active',cycle=1,settings=$2 where id=$1", [flow, JSON.stringify({
    id: flow, name: "Loja", accountIds: [old], mediaIds: media, gapMinutes: 60, distribution: "all", random: false,
    format: "auto", kind: "posts", caption: "Geral", variations: [], startAt: null, coverId: null, repeat: "once", ...settings,
  })]);
}
/** [account, video, minutes from now, status, cycle] */
const queue = async (...jobs: [string, number, number, string?, number?][]) => {
  for (const [account, video, minutes, status = "scheduled", cycle = 1] of jobs) await rows(
    `insert into ig_publication_jobs(id,user_id,account_id,flow_id,format,caption,media_urls,scheduled_at,flow_base_at,status,published_at,flow_cycle)
     values(gen_random_uuid(),$1,$2,$3,'Reel','x',array[$4::text],now()+make_interval(mins=>$5::int+5),now()+make_interval(mins=>$5::int),$6::text,
       case when $6::text='published' then now()+make_interval(mins=>$5::int+5) end,$7)`,
    [owner, account, flow, url(video), minutes, status, cycle]);
};
/** What waits for an account: the video and the minutes until its planned time. */
const waiting = async (account: string) => (await rows<{ video: string; minutes: number; caption: string; jitter: boolean; cycle: number }>(
  `select substring(media_urls[1] from '(\\d+)\\.mp4') as video,round(extract(epoch from flow_base_at-now())/60)::int as minutes,caption,
     scheduled_at-flow_base_at between interval '1 minute' and interval '15 minutes' as jitter,flow_cycle as cycle
   from ig_publication_jobs where account_id=$1 and flow_id=$2 and status='scheduled' order by flow_base_at`, [account, flow]));
const videos = async (account: string) => (await waiting(account)).map((job) => Number(job.video));
const members = async () => (await rows<{ ids: string[] }>("select settings->'accountIds' ids from ig_flows where id=$1", [flow]))[0].ids;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  for (const name of ["20261222000001_flow_review_fixes.sql", "20261229000002_flow_account_entry.sql", "20261229000003_flow_entry_two_hours.sql", "20261229000004_manage_flow.sql", "20270101000003_flow_join_requests.sql"])
    await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user, name] of [[old, owner, "ana"], [second, owner, "bia"], [bea, owner, "bea"], [caio, owner, "caio"], [dri, owner, "dri"], [theirs, friend, "amiga"]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, name]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'facebook')", [account, user, account.slice(-6)]);
  }
  for (const [n, item] of media.entries())
    await rows("insert into ig_flow_library(id,user_id,url,kind,folder) values($1,$2,$3,'posts','Ofertas')", [item, owner, url(n + 1)]);
  await rows("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,'Loja','{\"accountIds\":[]}','active')", [flow, owner]);
  asOwner = await flowWorkerHarness(db, owner);
  vi.resetModules();
  asFriend = await flowWorkerHarness(db, friend);
}, 90_000);
beforeEach(async () => {
  await db.exec(`delete from ig_publication_jobs; delete from ig_flow_shared_accounts; delete from ig_account_health; delete from ig_flow_invites;
    update ig_publisher_connections set paused=false,reconnect_required=false,token_expires_at=null;`);
  await config();
});
afterAll(async () => { vi.unstubAllGlobals(); await db.close(); });

describe("accounts joining an active flow", () => {
  it("gives the new account every video of the flow, one post after the next one", async () => {
    await queue([old, 1, -120, "published"], [old, 2, -60, "published"], [old, 3, 30], [old, 4, 90], [old, 5, 150], [old, 6, 210]);
    const before = await rows("select * from ig_publication_jobs order by id");
    const result = await add([second]);
    expect(result).toMatchObject({ added: 1, queued: 6, refused: [] });
    expect(Math.round((Date.parse(result.first_at!) - Date.now()) / 60_000)).toBe(90);
    const jobs = await waiting(second);
    expect(jobs.map((job) => [Number(job.video), job.minutes])).toEqual([[1, 90], [2, 150], [3, 210], [4, 270], [5, 330], [6, 390]]);
    expect(jobs.every((job) => job.jitter && job.caption === "Geral")).toBe(true);
    // Whoever was already in the flow keeps the same queue.
    expect(await rows("select * from ig_publication_jobs where account_id=$1 order by id", [old])).toEqual(before);
    // Repeating the request changes nothing.
    expect(await add([second])).toMatchObject({ added: 0, queued: 0, refused: [] });
    expect(await waiting(second)).toHaveLength(6);
    expect(await rows("select plan_id from ig_flow_job_batches")).toEqual([]);
  });
  it("can follow only what is left and start with the next post", async () => {
    await queue([old, 1, -60, "published"], [old, 2, 30], [old, 4, 90]);
    expect(await options()).toMatchObject({ split: false, videos: { all: 6, remaining: 2 } });
    expect(await add([second], { media: "remaining", start: "next" })).toMatchObject({ added: 1, queued: 2 });
    expect((await waiting(second)).map((job) => [Number(job.video), job.minutes])).toEqual([[2, 30], [4, 90]]);
  });
  it("joins the next post when it is more than two hours away, and skips it otherwise", async () => {
    await config({ gapMinutes: 180 });
    await queue([old, 1, 150], [old, 2, 330]);
    expect(await options()).toMatchObject({ start: "next" });
    await add([second]);
    expect((await waiting(second)).slice(0, 2).map((job) => job.minutes)).toEqual([150, 330]);
    // A choice made in the window wins.
    await add([bea], { start: "skip" });
    expect((await waiting(bea))[0].minutes).toBe(330);
    await rows("update ig_publication_jobs set flow_base_at=flow_base_at-interval '1 hour',scheduled_at=scheduled_at-interval '1 hour'");
    expect(await options()).toMatchObject({ start: "skip" });
    await add([caio]);
    expect((await waiting(caio))[0].minutes).toBe(270);
  });
  it("applies the same rule when the videos are divided", async () => {
    for (const [next, first] of [[150, 150], [110, 290]]) {
      await db.exec("delete from ig_publication_jobs");
      await config({ distribution: "split", gapMinutes: 180 });
      await queue([old, 1, next], [old, 2, next + 180], [old, 3, next + 360], [old, 4, next + 540]);
      expect(await add([second])).toMatchObject({ added: 1, queued: 2 });
      expect((await waiting(second)).map((job) => job.minutes)).toEqual([first, first + 180]);
      expect([...await videos(old), ...await videos(second)].sort()).toEqual([1, 2, 3, 4]);
    }
  });
  it("draws the order and the caption of each account instead of repeating one queue", async () => {
    await config({ random: true, caption: "", folderCaptions: { Ofertas: ["a", "b", "c", "d", "e", "f"] } });
    await queue(...[1, 2, 3, 4, 5, 6].map((n) => [old, n, n * 60] as [string, number, number]));
    expect(await add([second, bea, caio, dri])).toMatchObject({ added: 4, queued: 24 });
    const queues = await Promise.all([second, bea, caio, dri].map(waiting));
    for (const jobs of queues) expect(jobs.map((job) => job.video).sort()).toEqual(["1", "2", "3", "4", "5", "6"]);
    expect(new Set(queues.map((jobs) => jobs.map((job) => job.video).join())).size).toBeGreaterThan(1);
    expect(new Set(queues.map((jobs) => jobs.map((job) => job.caption).join())).size).toBe(4);
  });
  it("replaces an account that stopped working, even with the whole queue late", async () => {
    await queue([old, 1, -300, "published"], [old, 2, -240], [old, 3, -180]);
    await rows("update ig_publisher_connections set reconnect_required=true where account_id=$1", [old]);
    expect((await options()).videos).toEqual({ all: 6, remaining: 2 });
    expect(await add([second], { media: "remaining" })).toMatchObject({ added: 1, queued: 2 });
    const jobs = await waiting(second);
    expect(jobs.map((job) => Number(job.video))).toEqual([2, 3]);
    expect(jobs[0].minutes).toBeGreaterThanOrEqual(60);
  });
  it("lets the good accounts in and says why the others stayed out", async () => {
    await queue([old, 1, 30]);
    await rows("insert into ig_account_health(account_id,user_id,state) values($1,$2,'permissions') on conflict (account_id) do update set state='permissions'", [bea, owner]);
    await rows("update ig_publisher_connections set token_expires_at=now()-interval '1 day' where account_id=$1", [caio]);
    await rows("update ig_publisher_connections set paused=true where account_id=$1", [dri]);
    const states = Object.fromEntries((await options()).accounts.map((account: { username: string; state: string }) => [account.username, account.state]));
    expect(states).toEqual({ ana: "in_flow", bia: "ready", bea: "permissions", caio: "reconnect", dri: "paused" });
    const result = await add([bea, second, caio, dri, theirs]);
    expect(result).toMatchObject({ added: 1, queued: 6 });
    expect(result.refused.map((account) => [account.username, account.state])).toEqual(
      [["bea", "permissions"], ["caio", "reconnect"], ["dri", "paused"], [null, "disconnected"]]);
    expect(await members()).toEqual([old, second]);
    expect(await add([bea])).toMatchObject({ added: 0, queued: 0, refused: [{ username: "bea" }] });
  });
  it("agrees with the database about who can join", async () => {
    for (const change of ["paused=true", "reconnect_required=true", "token_expires_at=now()", "token_expires_at=now()+interval '1 day'"]) {
      await rows("update ig_publisher_connections set paused=false,reconnect_required=false,token_expires_at=null");
      await rows(`update ig_publisher_connections set ${change} where account_id=$1`, [second]);
      const listed = (await options()).accounts.find((account: { id: string }) => account.id === second).state === "ready";
      expect([change, listed]).toEqual([change, (await rows<{ ok: boolean }>("select ig_flow_account_ready($1,$2) ok", [owner, second]))[0].ok]);
    }
    await rows("update ig_publisher_connections set token_expires_at=null");
    for (const state of ["healthy", "temporary", "reconnect", "permissions", "unavailable"]) {
      await rows("insert into ig_account_health(account_id,user_id,state) values($1,$2,$3) on conflict (account_id) do update set state=excluded.state", [second, owner, state]);
      const listed = (await options()).accounts.find((account: { id: string }) => account.id === second).state === "ready";
      expect([state, listed]).toEqual([state, (await rows<{ ok: boolean }>("select ig_flow_account_ready($1,$2) ok", [owner, second]))[0].ok]);
    }
  });
  it("continues where a returning account stopped, without repeating what it posted", async () => {
    await config({ accountIds: [old, second] });
    await queue([old, 3, 30], [old, 4, 90], [old, 5, 150], [old, 6, 210],
      [second, 1, -120, "published"], [second, 5, -60, "published"], [second, 2, -30, "failed"], [second, 3, 30], [second, 4, 90]);
    await rows("select ig_disconnect_account($1,$2)", [owner, second]);
    expect(await members()).toEqual([old]);
    await rows("insert into vault.secrets(id,secret) values($1,'token') on conflict do nothing", [second]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,'000002',$1,'facebook') on conflict do nothing", [second, owner]);
    expect((await options()).accounts.find((account: { id: string }) => account.id === second)).toMatchObject({ all: 3, remaining: 3 });
    expect(await add([second])).toMatchObject({ added: 1, queued: 3 });
    expect(await videos(second)).toEqual([3, 4, 6]);
  });
  it("starts another turn in a loop for someone who had posted everything", async () => {
    await config({ repeat: "loop" });
    await rows("update ig_flows set cycle=2");
    await queue([old, 1, 30, "scheduled", 2], ...media.map((_, n) => [second, n + 1, -600 + n * 60, "published", 2] as [string, number, number, string, number]));
    expect(await add([second])).toMatchObject({ added: 1, queued: 6 });
    expect(new Set((await waiting(second)).map((job) => job.cycle))).toEqual(new Set([3]));
    expect(await rows("select cycle from ig_flows where id=$1", [flow])).toEqual([{ cycle: 3 }]);
    // Without repetition there is nothing left for it: it does not become a member that never posts.
    await db.exec("delete from ig_publication_jobs");
    await config();
    await queue([old, 1, 30], ...media.map((_, n) => [second, n + 1, -600 + n * 60, "published"] as [string, number, number, string]));
    expect(await add([second])).toMatchObject({ added: 0, refused: [{ username: "bia", state: "no_media" }] });
    expect(await members()).toEqual([old]);
  });
  it("respects the protection against reuse, account by account", async () => {
    await config({ avoidReuse: true });
    await queue([old, 1, 30]);
    await rows(`insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,status,scheduled_at,published_at)
      values(gen_random_uuid(),$1,$2,'','Reel',array[$3::text],'published',now(),now())`, [owner, second, url(2)]);
    const listed = (await options()).accounts;
    expect(listed.find((account: { id: string }) => account.id === second)).toMatchObject({ all: 5, remaining: 1 });
    expect(listed.find((account: { id: string }) => account.id === bea)).toMatchObject({ all: 6 });
    expect(await add([second, bea])).toMatchObject({ added: 2, queued: 11 });
    expect(await videos(second)).toEqual([1, 3, 4, 5, 6]);
  });
  it("keeps fixed times, one video per time", async () => {
    await config({ schedule: "slots", slots: ["09:00", "15:00", "21:00"], timeZone: "America/Sao_Paulo" });
    await rows(`insert into ig_publication_jobs(id,user_id,account_id,flow_id,caption,format,media_urls,flow_base_at,scheduled_at)
      values(gen_random_uuid(),$1,$2,$3,'','Reel',array[$4::text],(current_date+2+time '09:00') at time zone 'America/Sao_Paulo',(current_date+2+time '09:04') at time zone 'America/Sao_Paulo')`, [owner, old, flow, url(1)]);
    expect(await options()).toMatchObject({ time_zone: "America/Sao_Paulo", start: "next" });
    expect(await add([second], { start: "skip" })).toMatchObject({ added: 1, queued: 6 });
    expect(await rows(`select to_char(flow_base_at at time zone 'America/Sao_Paulo','HH24:MI') as at,(flow_base_at at time zone 'America/Sao_Paulo')::date-current_date as day
      from ig_publication_jobs where account_id=$1 order by flow_base_at`, [second])).toEqual([
      { at: "15:00", day: 2 }, { at: "21:00", day: 2 }, { at: "09:00", day: 3 }, { at: "15:00", day: 3 }, { at: "21:00", day: 3 }, { at: "09:00", day: 4 }]);
  });
  it("divides the videos of a split flow, and explains when there is nothing to divide", async () => {
    await config({ distribution: "split" });
    await queue([old, 1, 60], [old, 2, 120], [old, 3, 180], [old, 4, 240]);
    expect(await options()).toMatchObject({ split: true, movable: 4 });
    expect(await add([second])).toMatchObject({ added: 1, queued: 2, refused: [] });
    expect([...await videos(old), ...await videos(second)].sort()).toEqual([1, 2, 3, 4]);
    await db.exec("delete from ig_publication_jobs");
    await config({ distribution: "split" });
    await queue([old, 1, 60]);
    expect(await add([second])).toEqual({ error: "no_split_media" });
    expect(await members()).toEqual([old]);
  });
  it("refuses cancelled flows, flows of other people and invalid requests", async () => {
    await rows("update ig_flows set state='stopped'");
    expect(await add([second])).toEqual({ error: "campaign_not_active" });
    expect(await options()).toEqual({ error: "campaign_not_active" });
    await rows("update ig_flows set state='active'");
    expect(await add([])).toEqual({ error: "invalid_accounts" });
    expect(await asOwner.request({ action: "add_flow_accounts", id: id("3", 7), account_ids: [second] })).toEqual({ error: "invalid_flow" });
    expect(await rows("select ig_flow_entry($1,$2,$1) as entry", [friend, flow])).toEqual([{ entry: null }]);
  });
  it("saves nothing when the flow changed after the plan was made", async () => {
    await queue([old, 1, 30]);
    await expect(rows("select ig_enter_flow($1,$2,$1,$3,'{\"revision\":\"old\",\"cycles\":{}}')", [owner, flow, [second]])).rejects.toThrow("flow_changed");
    expect(await members()).toEqual([old]);
    expect(await waiting(second)).toEqual([]);
  });
  it("accepts an invitation with the same rules and only for the guest's own accounts", async () => {
    await queue([old, 1, 30], [old, 2, 90]);
    const code = (await rows<{ code: string }>("select ig_create_flow_invite($1,$2) code", [owner, flow]))[0].code;
    const accept = (accounts: string[], as = asFriend): Promise<Result> => as.request({ action: "accept_flow_invite", code, account_ids: accounts });
    // The owner cannot use the own invitation, and an account of someone else never joins.
    expect(await accept([second], asOwner)).toEqual({ error: "invalid_flow_invite" });
    expect(await accept([second])).toMatchObject({ added: 0, requested: 0, refused: [{ id: second, username: null, state: "disconnected" }] });
    expect(await rows("select * from ig_flow_join_requests")).toEqual([]);
    await expect(rows("select ig_join_flow($1,$2,$3,'{}')", [friend, code, [second]])).rejects.toThrow("account_not_connected");
    expect(await rows("select * from ig_flow_shared_accounts")).toEqual([]);

    // The code only asks: nothing enters the flow before the owner says yes.
    expect(await accept([theirs])).toEqual({ added: 0, queued: 0, requested: 1, refused: [] });
    expect(await accept([theirs])).toMatchObject({ requested: 1 });
    expect(await members()).toEqual([old]);
    expect(await rows("select 1 from ig_publication_jobs where account_id=$1", [theirs])).toEqual([]);
    await rows("update profiles set display_name='Ana Lima' where user_id=$1", [friend]);
    const list = (as: typeof asOwner) => as.request({ action: "list_flow_requests" });
    expect(await list(asOwner)).toEqual({ sent: [], received: [expect.objectContaining({
      flow_id: flow, flow_name: "Loja", account_id: theirs, username: "amiga", person_id: friend, person: "Ana Lima" })] });
    expect(await list(asFriend)).toEqual({ received: [], sent: [expect.objectContaining({ flow_id: flow, account_id: theirs, username: "amiga" })] });
    expect(await rows("select ig_flow_requests_waiting($1) o,ig_flow_requests_waiting($2) f", [owner, friend])).toEqual([{ o: 1, f: 0 }]);

    const answer = (as: typeof asOwner, account_ids = [theirs], person_id = friend) => as.request({ action: "accept_flow_request", id: flow, person_id, account_ids });
    // Who asked cannot answer, and the owner cannot take an account that was not offered.
    expect(await answer(asFriend)).toEqual({ error: "invalid_flow" });
    await rows("delete from ig_flow_join_requests");
    expect(await answer(asOwner)).toEqual({ error: "request_gone" });
    expect(await rows("select * from ig_flow_shared_accounts")).toEqual([]);

    // Either side can end the request; nobody else.
    await accept([theirs]);
    expect(await asOwner.request({ action: "drop_flow_requests", id: flow, account_ids: [theirs] })).toEqual({ ok: true, dropped: 1 });
    await accept([theirs]);
    expect(await rows("select ig_drop_flow_requests($1,$2,$3) n", [id("1", 7), flow, [theirs]])).toEqual([{ n: 0 }]);
    expect(await asFriend.request({ action: "drop_flow_requests", id: flow, account_ids: [theirs] })).toEqual({ ok: true, dropped: 1 });

    await accept([theirs]);
    expect(await answer(asOwner)).toMatchObject({ added: 1, queued: 6, refused: [], state: "active" });
    expect(await list(asOwner)).toEqual({ received: [], sent: [] });
    expect(await rows("select * from ig_flow_join_requests")).toEqual([]);
    expect((await waiting(theirs))[0]).toMatchObject({ video: "1", minutes: 90 });
    expect(await rows("select distinct shared_account_owner,user_id from ig_publication_jobs where account_id=$1", [theirs]))
      .toEqual([{ shared_account_owner: friend, user_id: owner }]);
    expect(await rows("select account_id,account_owner from ig_flow_shared_accounts")).toEqual([{ account_id: theirs, account_owner: friend }]);
    // The guest sees nothing of the flow of the other person.
    expect(await asFriend.request({ action: "flow_entry_options", id: flow })).toEqual({ error: "invalid_flow" });
    await rows("update ig_flow_invites set expires_at=now()");
    expect(await accept([theirs])).toEqual({ error: "invalid_flow_invite" });
  });
  it("answers a request in a paused flow without starting it, and never for a suspended person", async () => {
    await queue([old, 1, 30], [old, 2, 90]);
    const code = (await rows<{ code: string }>("select ig_create_flow_invite($1,$2) code", [owner, flow]))[0].code;
    await asFriend.request({ action: "accept_flow_invite", code, account_ids: [theirs] });
    const accept = () => asOwner.request({ action: "accept_flow_request", id: flow, person_id: friend, account_ids: [theirs] });
    await rows("update avanca_account_approvals set status='suspended' where user_id=$1", [friend]);
    try {
      expect(await asOwner.request({ action: "list_flow_requests" })).toEqual({ received: [], sent: [] });
      expect(await accept()).toEqual({ error: "request_gone" });
    } finally { await rows("update avanca_account_approvals set status='approved' where user_id=$1", [friend]); }
    // The connection broke while waiting: the request stays for when it is fixed.
    await rows("update ig_publisher_connections set reconnect_required=true where account_id=$1", [theirs]);
    expect(await accept()).toMatchObject({ added: 0, refused: [{ id: theirs, state: "reconnect" }] });
    expect(await rows("select 1 x from ig_flow_join_requests")).toEqual([{ x: 1 }]);
    await rows("update ig_publisher_connections set reconnect_required=false where account_id=$1", [theirs]);
    await rows("update ig_flows set state='paused' where id=$1", [flow]);
    expect(await accept()).toMatchObject({ added: 1, state: "paused" });
    expect(await rows("select state,last_error from ig_flows where id=$1", [flow])).toEqual([{ state: "paused", last_error: null }]);
  });
  it("is closed to the browser", async () => {
    for (const name of ["ig_flow_entry(uuid,uuid,uuid)", "ig_enter_flow(uuid,uuid,uuid,uuid[],jsonb)", "ig_flow_invite_target(uuid,text)", "ig_join_flow(uuid,text,uuid[],jsonb)",
      "ig_request_flow_entry(uuid,text,uuid[])", "ig_flow_join_requests_of(uuid)", "ig_flow_requests_waiting(uuid)", "ig_admit_flow(uuid,uuid,uuid,uuid[],jsonb)", "ig_drop_flow_requests(uuid,uuid,uuid[])"])
      expect(await rows(`select has_function_privilege('authenticated','public.${name}','execute') a,has_function_privilege('anon','public.${name}','execute') b,has_function_privilege('service_role','public.${name}','execute') c`))
        .toEqual([{ a: false, b: false, c: true }]);
  });
});
