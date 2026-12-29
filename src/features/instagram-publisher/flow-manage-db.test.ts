// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// Changing a flow that already exists, from the HTTP request to the queue, on the same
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
let asOwner: Awaited<ReturnType<typeof flowWorkerHarness>>;
const send = (action: string, extra: Record<string, unknown> = {}) => asOwner.request({ action, id: flow, ...extra });

async function config(settings: Record<string, unknown> = {}) {
  await rows("update ig_flows set name='Loja',state='active',last_error=null,cycle=1,settings=$2 where id=$1", [flow, JSON.stringify({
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
  for (const name of ["20261222000001_flow_review_fixes.sql", "20261229000002_flow_account_entry.sql", "20261229000003_flow_entry_two_hours.sql", "20261229000004_manage_flow.sql"])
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
  await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
  asOwner = await flowWorkerHarness(db, owner);
}, 90_000);
beforeEach(async () => {
  await db.exec(`delete from ig_publication_jobs; delete from ig_flow_shared_accounts; delete from ig_account_health; delete from ig_flow_invites;
    update ig_publisher_connections set paused=false,reconnect_required=false,token_expires_at=null;`);
  await config();
});
afterAll(async () => { vi.unstubAllGlobals(); await db.close(); });


const state = async () => (await rows<{ state: string; last_error: string | null }>("select state,last_error from ig_flows where id=$1", [flow]))[0];
const settings = async () => (await rows<{ settings: Record<string, unknown> }>("select settings from ig_flows where id=$1", [flow]))[0].settings;
const minutes = async (account: string) => (await waiting(account)).map((job) => job.minutes);
const status = async (account: string) => (await rows<{ status: string; error_code: string | null }>(
  "select status,error_code from ig_publication_jobs where account_id=$1 order by flow_base_at", [account])).map((job) => job.error_code ?? job.status);
const gap = (gapMinutes: number, extra = {}) => ({ schedule: "gap", gapMinutes, batchSize: 500, restMinutes: 0, ...extra });
/** HH:MM in UTC, some minutes from now. */
const clock = (inMinutes: number) => new Date(Date.now() + inMinutes * 60_000).toISOString().slice(11, 16);
const everyone = () => rows("select id,account_id,media_urls,caption,status,flow_base_at,scheduled_at from ig_publication_jobs order by id");

describe("a flow the robot stopped", () => {
  it("goes on with new media when the old ones ran out", async () => {
    await config({ repeat: "loop", mediaIds: media.slice(0, 2) });
    await queue([old, 1, -120, "failed"], [old, 2, -60, "failed"]);
    await asOwner.tick("maintenance");
    expect(await state()).toEqual({ state: "paused", last_error: "no_available_media" });
    expect(await send("add_flow_media", { media_ids: [media[2]] })).toMatchObject({ added: 1, queued: 1, state: "active" });
    await asOwner.tick("maintenance");
    expect(await state()).toEqual({ state: "active", last_error: null });
    expect(await videos(old)).toEqual([3]);
  });

  it("goes on with a new account when nobody could post", async () => {
    await config({ repeat: "loop" });
    await rows("update ig_publisher_connections set reconnect_required=true where account_id=$1", [old]);
    await asOwner.tick("maintenance");
    expect(await state()).toEqual({ state: "paused", last_error: "no_available_accounts" });
    expect(await send("add_flow_accounts", { account_ids: [bea] })).toMatchObject({ added: 1, queued: 6 });
    await asOwner.tick("maintenance");
    expect(await state()).toEqual({ state: "active", last_error: null });
  });

  it("stays stopped when nothing could join", async () => {
    await config({ repeat: "loop" });
    await rows("update ig_flows set state='paused',last_error='no_available_accounts' where id=$1", [flow]);
    await rows("update ig_publisher_connections set paused=true where account_id=$1", [bea]);
    expect(await send("add_flow_accounts", { account_ids: [bea] })).toMatchObject({ added: 0 });
    expect(await state()).toEqual({ state: "paused", last_error: "no_available_accounts" });
  });
});

describe("a flow someone paused, finished or cancelled", () => {
  it("receives media and accounts while paused, and posts nothing until it is resumed", async () => {
    await config({ mediaIds: media.slice(0, 2) });
    await queue([old, 1, -5], [old, 2, 60]);
    await send("control_flow", { control: "pause" });
    expect(await send("add_flow_media", { media_ids: [media[2]] })).toMatchObject({ added: 1, queued: 1, state: "paused" });
    expect(await send("add_flow_accounts", { account_ids: [bea] })).toMatchObject({ added: 1, queued: 3, state: "paused" });
    expect(await state()).toEqual({ state: "paused", last_error: null });
    await asOwner.tick();
    expect([...await status(old), ...await status(bea)]).toEqual(Array(6).fill("scheduled"));
  });

  it("starts again after it finished", async () => {
    await config({ mediaIds: media.slice(0, 2) });
    await queue([old, 1, -500, "published"], [old, 2, -440, "published"]);
    await asOwner.tick("maintenance");
    expect((await state()).state).toBe("completed");
    expect(await send("add_flow_media", { media_ids: [media[2]] })).toMatchObject({ queued: 1, state: "active" });
    expect((await state()).state).toBe("active");
    expect((await minutes(old))[0]).toBeLessThan(5);
  });

  it("does not come back after it was cancelled", async () => {
    await send("control_flow", { control: "stop" });
    expect(await send("add_flow_media", { media_ids: [media[2]] })).toEqual({ error: "campaign_not_active" });
    expect(await send("add_flow_accounts", { account_ids: [bea] })).toEqual({ error: "campaign_not_active" });
    expect(await send("edit_flow", { changes: { name: "Outro" } })).toEqual({ error: "campaign_stopped" });
    expect(await send("remove_flow_accounts", { account_ids: [old] })).toEqual({ error: "campaign_stopped" });
  });
});

describe("where new media enter the queue", () => {
  beforeEach(async () => {
    await config({ accountIds: [old, second], mediaIds: media.slice(0, 4), random: false });
    await queue(...[old, second].flatMap((account) => [1, 2, 3, 4].map((n) => [account, n, n * 60 - 30] as [string, number, number])));
  });
  const times = async (account: string) => (await rows<{ at: string }>("select scheduled_at::text at from ig_publication_jobs where account_id=$1 order by scheduled_at", [account])).map((row) => row.at);

  it("goes to the end without a choice", async () => {
    await send("add_flow_media", { media_ids: media.slice(4) });
    expect(await videos(old)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("goes first, in the times the queue already had", async () => {
    const before = await times(old);
    expect(await send("add_flow_media", { media_ids: media.slice(4), position: "first" })).toMatchObject({ added: 2, queued: 4 });
    for (const account of [old, second]) {
      expect(await videos(account)).toEqual([5, 6, 1, 2, 3, 4]);
      expect(await minutes(account)).toEqual([30, 90, 150, 210, 270, 330]);
    }
    expect((await times(old)).slice(0, 4)).toEqual(before);
    expect(await times(old)).toHaveLength(6);
  });

  it("spreads among the others without changing their order", async () => {
    await send("add_flow_media", { media_ids: media.slice(4), position: "mixed" });
    const order = await videos(old);
    expect(order.filter((video) => video < 5)).toEqual([1, 2, 3, 4]);
    expect(order[0]).toBeLessThan(5);
    expect(order.slice(-2)).not.toEqual([5, 6]);
    expect(await minutes(old)).toEqual([30, 90, 150, 210, 270, 330]);
  });

  it("leaves the post that is going out and what Meta already received alone", async () => {
    await rows("update ig_publication_jobs set flow_base_at=now()-interval '5 minutes',scheduled_at=now()+interval '2 minutes' where account_id=$1 and media_urls[1]=$2", [old, url(1)]);
    await rows("update ig_publication_jobs set container_id='c',container_created_at=now() where account_id=$1 and media_urls[1]=$2", [old, url(2)]);
    await send("add_flow_media", { media_ids: [media[4]], position: "first" });
    expect(await videos(old)).toEqual([1, 2, 5, 3, 4]);
  });

  it("refuses an unknown place", async () => {
    expect(await send("add_flow_media", { media_ids: [media[4]], position: "agora" })).toEqual({ error: "invalid_flow" });
  });

  it("plans again when the queue changes in the middle", async () => {
    const run = db.query.bind(db);
    let changed = false;
    const spy = vi.spyOn(db, "query").mockImplementation((async (sql: string, args?: unknown[]) => {
      if (!changed && sql.includes("ig_extend_flow")) {
        changed = true;
        await run("update ig_publication_jobs set status='failed' where account_id=$1 and media_urls[1]=$2", [old, url(1)]);
      }
      return run(sql, args);
    }) as typeof db.query);
    const result = await send("add_flow_media", { media_ids: [media[4]] });
    spy.mockRestore();
    expect(changed).toBe(true);
    expect(result).toMatchObject({ added: 1, queued: 2 });
  });
});

describe("changing the rhythm", () => {
  it("moves the waiting videos and keeps their order, text and random delay", async () => {
    await queue([old, 1, -300, "published"], [old, 2, 60], [old, 3, 420], [old, 4, 780]);
    await rows("update ig_publication_jobs set caption='texto '||id::text");
    const before = await everyone();
    const result = await send("edit_flow", { changes: { rhythm: gap(120) } });
    expect(result).toMatchObject({ retimed: 3, rewritten: 0 });
    expect(await videos(old)).toEqual([2, 3, 4]);
    // Two hours after the last post have passed, so the next one goes right away.
    expect(await minutes(old)).toEqual([1, 121, 241]);
    expect((await waiting(old)).every((job) => job.jitter)).toBe(true);
    const after = await everyone();
    expect(after.map((job) => [job.id, job.caption, job.media_urls, job.status])).toEqual(before.map((job) => [job.id, job.caption, job.media_urls, job.status]));
    expect(await settings()).toMatchObject({ schedule: "gap", gapMinutes: 120, caption: "Geral", mediaIds: media });
  });

  it("counts the new interval from the last post", async () => {
    await queue([old, 1, -30, "published"], [old, 2, 30], [old, 3, 90]);
    await send("edit_flow", { changes: { rhythm: gap(240) } });
    expect(await minutes(old)).toEqual([210, 450]);
  });

  it("goes to fixed times and back", async () => {
    await queue([old, 1, 60], [old, 2, 120], [old, 3, 180], [second, 1, 60], [second, 2, 120]);
    await rows("update ig_flows set settings=settings||jsonb_build_object('accountIds',$2::jsonb) where id=$1", [flow, JSON.stringify([old, second])]);
    const slots = [clock(100), clock(700)];
    const result = await send("edit_flow", { changes: { rhythm: { schedule: "slots", slots, timeZone: "UTC", batchSize: 500, restMinutes: 0 } } });
    expect(result.retimed).toBe(5);
    const planned = await minutes(old);
    [100, 700, 1540].forEach((expected, i) => expect(Math.abs(planned[i] - expected)).toBeLessThanOrEqual(1));
    expect(await minutes(second)).toEqual(planned.slice(0, 2));
    expect(await settings()).toMatchObject({ schedule: "slots", slots: [...slots].sort(), timeZone: "UTC", gapMinutes: 3 });
    await send("edit_flow", { changes: { rhythm: gap(60) } });
    expect(await settings()).not.toHaveProperty("slots");
    const back = await minutes(old);
    expect([back[1] - back[0], back[2] - back[1]]).toEqual([60, 60]);
  });

  it("adds the rest between batches where each account is", async () => {
    await queue([old, 1, -60, "published"], [old, 2, 60], [old, 3, 120], [old, 4, 180], [old, 5, 240]);
    await send("edit_flow", { changes: { rhythm: gap(60, { batchSize: 2, restMinutes: 30 }) } });
    expect(await minutes(old)).toEqual([1, 91, 151, 241]);
  });

  it("does not touch the post that is going out, nor one Meta is publishing", async () => {
    await config({ accountIds: [old, second] });
    await queue([old, 1, -4], [old, 2, 56], [second, 1, -4], [second, 2, 56]);
    await rows("update ig_publication_jobs set status='processing',lock_token=gen_random_uuid(),locked_at=now(),publish_started=true where account_id=$1 and media_urls[1]=$2", [second, url(1)]);
    await send("edit_flow", { changes: { rhythm: gap(180) } });
    expect(await minutes(old)).toEqual([-4, 176]);
    expect(await minutes(second)).toEqual([176]);
  });

  it("gives the robot nothing to fix", async () => {
    await config({ accountIds: [old, second] });
    await queue([old, 1, -300, "published"], [old, 2, -4], [old, 3, 56], [second, 1, -200], [second, 2, -140], [second, 3, -80]);
    await rows("update ig_publisher_connections set paused=true where account_id=$1", [second]);
    for (const rhythm of [gap(45), { schedule: "slots", slots: [clock(30), clock(300)], timeZone: "UTC", batchSize: 2, restMinutes: 60 }, gap(500)]) {
      expect((await send("edit_flow", { changes: { rhythm } })).next_at).toBeTruthy();
      const planned = await everyone();
      await asOwner.tick("maintenance");
      expect(await everyone()).toEqual(planned);
    }
  });

  it("keeps the start of a flow that did not start yet", async () => {
    const startAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
    await config({ startAt });
    await queue([old, 1, 2880], [old, 2, 2940]);
    await send("edit_flow", { changes: { rhythm: gap(30) } });
    expect(await minutes(old)).toEqual([2880, 2910]);
  });

  it("prepares a video again only when it would wait more than a day", async () => {
    await queue([old, 1, 60], [old, 2, 120]);
    await rows("update ig_publication_jobs set container_id='c',container_created_at=now(),container_checks=2");
    await send("edit_flow", { changes: { rhythm: gap(1500) } });
    expect(await rows("select container_id,container_checks from ig_publication_jobs order by flow_base_at"))
      .toEqual([{ container_id: "c", container_checks: 2 }, { container_id: null, container_checks: 0 }]);
  });

  it("is what the robot follows afterwards, also in the next turn of a loop", async () => {
    await config({ repeat: "loop", mediaIds: media.slice(0, 2) });
    await queue([old, 1, -90, "published"], [old, 2, -30, "published"]);
    await send("edit_flow", { changes: { rhythm: gap(300) } });
    await asOwner.tick("maintenance");
    expect(await minutes(old)).toEqual([270, 570]);
  });

  it.each([
    [{ rhythm: gap(2) }, "invalid_gap"],
    [{ rhythm: { schedule: "slots", slots: ["09:00", "09:01"], timeZone: "UTC", batchSize: 500, restMinutes: 0 } }, "invalid_slots"],
    [{ rhythm: { schedule: "slots", slots: ["09:00"], timeZone: "Marte/Base", batchSize: 500, restMinutes: 0 } }, "invalid_timezone"],
    [{ rhythm: gap(60, { batchSize: 0 }) }, "invalid_campaign"],
    [{ name: "  " }, "invalid_flow"],
    [{}, "invalid_flow"],
  ])("refuses %j and changes nothing", async (changes, error) => {
    await queue([old, 1, 60]);
    const before = [await everyone(), await settings()];
    expect(await send("edit_flow", { changes })).toEqual({ error });
    expect([await everyone(), await settings()]).toEqual(before);
  });
});

describe("changing the name and the texts", () => {
  it("does not move anything", async () => {
    await queue([old, 1, 60], [old, 2, 120]);
    const before = await everyone();
    expect(await send("edit_flow", { changes: { name: " Loja nova ", repeat: "loop" } })).toMatchObject({ retimed: 0, rewritten: 0 });
    expect(await everyone()).toEqual(before);
    expect(await rows("select name from ig_flows where id=$1", [flow])).toEqual([{ name: "Loja nova" }]);
    expect(await settings()).toMatchObject({ name: "Loja nova", repeat: "loop", gapMinutes: 60 });
  });

  it("changes the text of the flow, never the one of a video or of its folder", async () => {
    await config({ folderCaptions: { Ofertas: ["Da pasta"] } });
    await queue([old, 1, -60, "published"], [old, 2, 60], [old, 3, 120], [old, 4, 180], [old, 5, 240]);
    await rows("update ig_publication_jobs set caption=case media_urls[1] when $1 then 'Do vídeo' when $2 then 'Da pasta' else 'Geral' end", [url(3), url(4)]);
    await rows("update ig_publication_jobs set container_id='c' where media_urls[1]=$1", [url(5)]);
    expect(await send("edit_flow", { changes: { texts: { caption: "Nova", variations: [] } } })).toMatchObject({ retimed: 0, rewritten: 1 });
    expect((await waiting(old)).map((job) => job.caption)).toEqual(["Nova", "Do vídeo", "Da pasta", "Geral"]);
    expect(await rows("select caption from ig_publication_jobs where status='published'")).toEqual([{ caption: "Geral" }]);
  });

  it("keeps the text of a video that happens to be equal to the one of the flow", async () => {
    await queue([old, 1, 60], [old, 2, 120]);
    await rows("update ig_publication_jobs set caption='Geral'");
    await rows("update ig_flow_library set caption='Geral' where id=$1", [media[0]]);
    await send("edit_flow", { changes: { texts: { caption: "Nova", variations: [] } } });
    await rows("update ig_flow_library set caption=''");
    expect((await waiting(old)).map((job) => job.caption)).toEqual(["Geral", "Nova"]);
  });

  it("alternates the variations and goes back to one text", async () => {
    await queue([old, 1, 60], [old, 2, 120], [old, 3, 180]);
    await rows("update ig_publication_jobs set caption='Geral'");
    await send("edit_flow", { changes: { texts: { caption: "Geral", variations: ["A", " ", "B"] } } });
    expect((await waiting(old)).map((job) => job.caption)).toEqual(["A", "B", "A"]);
    await send("edit_flow", { changes: { texts: { caption: "Só esta", variations: [] } } });
    expect((await waiting(old)).map((job) => job.caption)).toEqual(["Só esta", "Só esta", "Só esta"]);
  });
});

describe("an account leaving the flow", () => {
  it("cancels only what it would post there and keeps it on the site", async () => {
    await config({ accountIds: [old, second], _entrySkipAccountIds: [second] });
    await queue([old, 1, 60], [old, 2, 120], [second, 1, -60, "published"], [second, 2, 60], [second, 3, 120]);
    const before = await rows("select * from ig_publication_jobs where account_id=$1 order by id", [old]);
    expect(await send("remove_flow_accounts", { account_ids: [second, bea] })).toEqual({ removed: 1, cancelled: 2, moved: 0 });
    expect(await members()).toEqual([old]);
    expect((await settings())._entrySkipAccountIds).toEqual([]);
    expect(await status(second)).toEqual(["published", "removed_from_flow", "removed_from_flow"]);
    expect(await rows("select * from ig_publication_jobs where account_id=$1 order by id", [old])).toEqual(before);
    expect(await rows("select 1 from ig_publisher_connections where account_id=$1", [second])).toHaveLength(1);
  });

  it("can come back and gets what it did not post", async () => {
    await config({ accountIds: [old, second] });
    await queue([old, 6, 60], [second, 1, -60, "published"], [second, 2, 60]);
    await send("remove_flow_accounts", { account_ids: [second] });
    expect(await send("add_flow_accounts", { account_ids: [second] })).toMatchObject({ added: 1, queued: 5 });
    expect(await videos(second)).toEqual([2, 3, 4, 5, 6]);
  });

  it("lets a post already sent to Meta finish", async () => {
    await config({ accountIds: [old, second] });
    await queue([second, 1, -1], [old, 1, 60]);
    await rows("update ig_publication_jobs set status='processing',publish_started=true,lock_token=gen_random_uuid(),locked_at=now() where account_id=$1", [second]);
    expect(await send("remove_flow_accounts", { account_ids: [second] })).toMatchObject({ removed: 1, cancelled: 0 });
    expect(await status(second)).toEqual(["processing"]);
  });

  it("never empties the flow", async () => {
    expect(await send("remove_flow_accounts", { account_ids: [old] })).toEqual({ error: "last_flow_account" });
    expect(await members()).toEqual([old]);
  });

  it("removes a shared account and its permission", async () => {
    await config({ accountIds: [old, theirs] });
    await rows("insert into ig_flow_shared_accounts(flow_id,account_id,account_owner) values($1,$2,$3)", [flow, theirs, friend]);
    await queue([old, 1, 60]);
    await rows(`insert into ig_publication_jobs(id,user_id,account_id,flow_id,format,caption,media_urls,scheduled_at,flow_base_at,shared_account_owner)
      values(gen_random_uuid(),$1,$2,$3,'Reel','x',array[$4::text],now()+interval '65 minutes',now()+interval '1 hour',$5)`, [owner, theirs, flow, url(1), friend]);
    expect(await send("remove_flow_accounts", { account_ids: [theirs] })).toMatchObject({ removed: 1, cancelled: 1 });
    expect(await rows("select 1 from ig_flow_shared_accounts")).toEqual([]);
    expect(await members()).toEqual([old]);
  });

  it("hands its videos to the others when the flow divides them", async () => {
    await config({ accountIds: [old, second, bea], distribution: "split" });
    await queue([old, 1, 60], [old, 4, 120], [second, 2, 60], [second, 5, 120], [bea, 3, 60], [bea, 6, 120]);
    await send("control_flow", { control: "pause" });
    expect(await send("remove_flow_accounts", { account_ids: [bea] })).toEqual({ removed: 1, cancelled: 0, moved: 2 });
    expect((await state()).state).toBe("paused");
    const [first, other] = [await videos(old), await videos(second)];
    expect([first.slice(0, 2), other.slice(0, 2)]).toEqual([[1, 4], [2, 5]]);
    expect([first[2], other[2]].sort()).toEqual([3, 6]);
    expect([await minutes(old), await minutes(second)]).toEqual([[60, 120, 180], [60, 120, 180]]);
    expect((await waiting(old)).every((job) => job.jitter)).toBe(true);
  });
});

it("changes only flows of the person who asks", async () => {
  await rows("update ig_flows set settings=settings||jsonb_build_object('accountIds',$2::jsonb) where id=$1", [flow, JSON.stringify([old, second])]);
  await queue([old, 1, 60], [second, 2, 60]);
  const before = [await everyone(), await rows("select * from ig_flows where id=$1", [flow])];
  await expect(rows("select ig_edit_flow($1,$2,$3)", [friend, flow, JSON.stringify({ name: "Meu" })])).rejects.toThrow("invalid_flow");
  await expect(rows("select ig_remove_flow_accounts($1,$2,$3::uuid[])", [friend, flow, [old]])).rejects.toThrow("invalid_flow");
  await expect(rows("select ig_extend_flow($1,$2,null,$3)", [friend, flow, JSON.stringify({ media: [], jobs: [] })])).rejects.toThrow();
  expect([await everyone(), await rows("select * from ig_flows where id=$1", [flow])]).toEqual(before);
});

it("keeps every new function away from the browser", async () => {
  const open = await rows(`select p.proname,r.role from pg_proc p cross join (values('anon'),('authenticated')) r(role)
    where p.proname in ('ig_edit_flow','ig_retime_flow','ig_remove_flow_accounts','ig_extend_flow','ig_flow_times','ig_flow_resume_at') and has_function_privilege(r.role,p.oid,'execute')`);
  expect(open).toEqual([]);
});
