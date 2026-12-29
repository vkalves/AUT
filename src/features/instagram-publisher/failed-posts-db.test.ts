// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { flowWorkerHarness } from "./flow-worker-harness";

// All the failures of an account at once, and the posts Instagram never confirmed, on the
// same schema as production.
const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, friend] = [id("1", 1), id("1", 2)];
const [ana, bia, theirs] = [id("2", 1), id("2", 2), id("2", 9)];
const flow = id("3", 1);
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
let site: Awaited<ReturnType<typeof flowWorkerHarness>>;
let usual: ReturnType<typeof site.graph.getMockImplementation>;
const failures = async () => (await site.request({ action: "failures" })).accounts;
const retry = (extra: Record<string, unknown> = {}) => site.request({ action: "retry_account", account_id: ana, gap_minutes: 60, ...extra });

/** A post `hours` ago. */
async function post(video: number, values: Record<string, unknown> = {}, hours = 24) {
  const row: Record<string, unknown> = { id: crypto.randomUUID(), user_id: owner, account_id: ana, caption: "Oi", format: "Reel", media_urls: [`storage://${owner}/${video}.mp4`],
    scheduled_at: new Date(Date.now() - hours * 3_600_000).toISOString(), status: "failed", error_code: "meta_25", ...values };
  const names = Object.keys(row);
  await rows(`insert into ig_publication_jobs(${names}) values(${names.map((_, n) => `$${n + 1}`)})`, Object.values(row));
  return row.id as string;
}
const sentAt = (hours: number, extra = {}) => ({ status: "uncertain", error_code: "meta_2", publish_started: true, container_id: "container", lock_token: crypto.randomUUID(),
  flow_dispatch_at: new Date(Date.now() - hours * 3_600_000).toISOString(), next_attempt_at: "2999-01-01T00:00:00Z", ...extra });
const queue = () => rows<{ video: string; minutes: number }>(`select substring(media_urls[1] from '(\\d+)\\.mp4') as video,
  round(extract(epoch from scheduled_at-now())/60)::int as minutes from ig_publication_jobs where status='scheduled' order by scheduled_at`);
const saved = async (job: string) => (await rows("select * from ig_publication_jobs where id=$1", [job]))[0];

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort();
  for (const name of files) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  for (const name of files.filter((file) => file >= "20270101000002")) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  await db.exec("create or replace function ig_worker_key() returns text language sql as $$ select 'test-key' $$");
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user, name] of [[ana, owner, "ana"], [bia, owner, "bia"], [theirs, friend, "amiga"]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, name]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')", [account, user, account.slice(-3)]);
  }
  await rows("insert into ig_flows(id,user_id,name,settings) values($1,$2,'Loja',$3)", [flow, owner, JSON.stringify({
    schedule: "gap", gapMinutes: 60, repeat: "once", accountIds: [ana], mediaIds: [] })]);
  site = await flowWorkerHarness(db, owner);
  usual = site.graph.getMockImplementation();
}, 90_000);
beforeEach(async () => {
  site.graph.mockReset().mockImplementation(usual!);
  site.storage.mockReset().mockImplementation(async () => Response.json({ signedUrl: "https://example.test/clean.mp4" }));
  await db.exec(`delete from ig_publication_jobs; delete from publisher_maintenance_lease;
    update ig_publisher_connections set reconnect_required=false,paused=false,restricted_at=null,publish_retry_at='-infinity',profile_search_at=null;`);
});
afterAll(async () => { vi.unstubAllGlobals(); await db.close(); });

describe("sending all the failures of an account again", () => {
  it("puts each video back once, spaced, the oldest first, and clears its old failures", async () => {
    await post(1, {}, 72); await post(2, {}, 60); await post(3, {}, 48);
    const newest = await post(1, {}, 24);
    await post(4, { account_id: bia });
    await post(5, { status: "published", error_code: null, published_at: new Date().toISOString() });
    expect(await failures()).toMatchObject([{ username: "ana", ready: 3, posts: 4, doubtful: 0, missing: 0, restricted: false, connected: true }, { username: "bia", ready: 1 }]);
    expect(await retry()).toMatchObject({ sent: 3, missing: 0, more: false });
    expect(await queue()).toEqual([{ video: "2", minutes: 0 }, { video: "3", minutes: 60 }, { video: "1", minutes: 120 }]);
    expect(await saved(newest)).toMatchObject({ status: "scheduled", error_code: null, attempts: 0 });
    expect(await rows("select status,error_code from ig_publication_jobs where status='cancelled'")).toEqual([{ status: "cancelled", error_code: "sent_again" }]);
    expect(await failures()).toMatchObject([{ username: "bia", ready: 1 }]);
    // The second click finds nothing.
    expect(await retry()).toMatchObject({ sent: 0, more: false });
  });

  it("takes them out of the flow, which can use the videos again, and they go out", async () => {
    const job = await post(1, { status: "scheduled", error_code: null, flow_id: flow, flow_base_at: new Date().toISOString() });
    await rows("update ig_publication_jobs set status='failed',error_code='container_ERROR'");
    expect(await rows("select ig_flow_media_skipped($1,$2,media_urls) s from ig_publication_jobs", [flow, ana])).toEqual([{ s: true }]);
    await retry();
    expect(await saved(job)).toMatchObject({ status: "scheduled", flow_id: null, flow_origin: { clean: true } });
    await site.tick(); await site.tick();
    expect((await saved(job)).status).toBe("published");
  });

  it("works in batches that follow one another", async () => {
    for (let n = 1; n <= 65; n++) await post(n, {}, 200 - n);
    const first = await retry({ gap_minutes: 30 });
    expect(first).toMatchObject({ sent: 60, more: true });
    expect(await retry({ gap_minutes: 30, from: first.next_at })).toMatchObject({ sent: 5, more: false });
    const waiting = await queue();
    expect(waiting.map((row) => Number(row.video))).toEqual(Array.from({ length: 65 }, (_, i) => i + 1));
    expect(waiting.every((row, i) => row.minutes === i * 30)).toBe(true);
  });

  it("leaves out what needs the person, what lost its file and what belongs to someone else", async () => {
    const lost = await post(1);
    await post(2);
    const doubt = await post(3, sentAt(5));
    const deleted = await post(4, { flow_base_at: new Date().toISOString() });
    await post(5, { account_id: theirs, shared_account_owner: friend });
    site.storage.mockImplementationOnce(async () => Response.json({ error: "not_found" }, { status: 404 }));
    expect(await failures()).toMatchObject([{ username: "ana", ready: 2, doubtful: 2 }]);
    expect(await retry()).toMatchObject({ sent: 1, missing: 1, more: false });
    expect((await saved(lost)).error_code).toBe("media_unavailable");
    expect((await saved(doubt)).status).toBe("uncertain");
    expect((await saved(deleted)).status).toBe("failed");
    expect(await failures()).toMatchObject([{ username: "ana", ready: 0, doubtful: 2, missing: 1 }]);
    expect(await site.request({ action: "retry_account", account_id: theirs, gap_minutes: 60 })).toMatchObject({ sent: 0 });
  });

  it("does not repeat a video that went out in the account after it failed", async () => {
    const out = (video: number, hours: number, account = ana) => post(video, { account_id: account, status: "published", error_code: null, published_at: new Date(Date.now() - hours * 3_600_000).toISOString() }, hours);
    await post(1, {}, 48); await out(1, 10);
    // Went out before it failed, or in another account: still missing here.
    await post(2, {}, 48); await out(2, 72);
    await post(3, {}, 48); await out(3, 10, bia);
    expect(await failures()).toMatchObject([{ username: "ana", ready: 2, later: 1 }]);
    expect(await retry()).toMatchObject({ sent: 2 });
    expect((await queue()).map((row) => row.video).sort()).toEqual(["2", "3"]);
  });

  it("does not insist with an account Instagram refuses or that lost its access", async () => {
    await post(1);
    await rows("update ig_publisher_connections set restricted_at=now(),publish_retry_at=now()+interval '1 hour' where account_id=$1", [ana]);
    expect(await failures()).toMatchObject([{ restricted: true }]);
    expect(await retry()).toEqual({ error: "account_restricted" });
    await rows("update ig_publisher_connections set restricted_at=null,publish_retry_at='-infinity',reconnect_required=true where account_id=$1", [ana]);
    expect(await failures()).toMatchObject([{ connected: false }]);
    expect(await retry()).toEqual({ error: "account_not_connected" });
    expect(await queue()).toEqual([]);
    expect(await retry({ gap_minutes: 1 })).toEqual({ error: "invalid_gap" });
    expect(await retry({ account_id: "x" })).toEqual({ error: "invalid_accounts" });
  });

  it("is closed to the browser", async () => {
    for (const call of ["ig_failure_kind(ig_publication_jobs)", "ig_failures(uuid)", "ig_failed_posts(uuid,uuid,integer)", "ig_retry_posts(uuid,uuid,uuid[],timestamptz,integer)", "ig_unconfirmed_posts()", "ig_confirm_posts(uuid,jsonb)"])
      expect(await rows("select has_function_privilege('authenticated',$1,'execute') as user,has_function_privilege('anon',$1,'execute') as anon", [`public.${call}`])).toEqual([{ user: false, anon: false }]);
  });
});

describe("posts Instagram never confirmed", () => {
  const profile = (items: [string, string, number][], extra = {}) => site.graph.mockImplementation(async (target: URL) => target.pathname.endsWith("/media") && target.searchParams.get("fields")?.includes("caption")
    ? Response.json({ data: items.map(([media, caption, hours]) => ({ id: media, caption, media_product_type: "REELS", timestamp: new Date(Date.now() - hours * 3_600_000).toISOString() })), ...extra })
    : target.pathname.endsWith("/container") ? Response.json({ status_code: "EXPIRED" }) : usual!(target));
  const asked = () => site.graph.mock.calls.filter(([url]) => url.searchParams.get("fields")?.includes("caption")).length;

  it("marks as published the one that is on the profile, and as a failure the one that is not", async () => {
    const [out, never] = [await post(1, sentAt(30)), await post(2, sentAt(20))];
    profile([["m2", "Outro", 2], ["m1", "Oi", 29.95], ["m0", "Velho", 90]]);
    const quiet = vi.spyOn(console, "info").mockImplementation(() => {});
    await site.tick("maintenance");
    expect(quiet).toHaveBeenCalledWith(JSON.stringify({ event: "instagram_profile_search", found: 1, absent: 1, unclear: 0 }));
    quiet.mockRestore();
    expect(await saved(out)).toMatchObject({ status: "published", media_id: "m1", error_code: null });
    expect(Math.abs(Date.now() - 29.95 * 3_600_000 - Date.parse(String((await saved(out)).published_at)))).toBeLessThan(5_000);
    expect(await saved(never)).toMatchObject({ status: "failed", error_code: "not_on_profile", publish_started: false });
    // It is an ordinary failure now: goes back without asking anything.
    expect(await failures()).toMatchObject([{ ready: 1, doubtful: 0 }]);
    expect(await site.request({ action: "retry_post", id: never, accepted: [] })).toMatchObject({ ok: true, status: "scheduled" });
  });

  it("asks each profile once, and leaves what is unclear for the person", async () => {
    const job = await post(1, sentAt(30));
    profile([["m1", "Texto mudado no app", 29.95], ["m0", "Velho", 90]]);
    await site.tick("maintenance");
    expect(await saved(job)).toMatchObject({ status: "uncertain", error_code: "meta_2", profile_checked_at: expect.anything() });
    await rows("update ig_publisher_connections set profile_search_at=null");
    await site.tick("maintenance");
    expect(asked()).toBe(1);
  });

  it("waits an hour, skips Stories, and tries again later when the profile does not answer", async () => {
    await post(1, sentAt(0.5)); await post(2, sentAt(30, { format: "Story" }));
    profile([]);
    await site.tick("maintenance");
    expect(asked()).toBe(0);
    const job = await post(3, sentAt(30));
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    site.graph.mockImplementation(async (target: URL) => { if (target.searchParams.get("fields")?.includes("caption")) throw new Error("offline"); return usual!(target); });
    expect(await site.tick("maintenance")).toEqual({ ok: true });
    await site.tick("maintenance");
    expect(asked()).toBe(1);
    expect((await saved(job)).status).not.toBe("failed");
    quiet.mockRestore();
    await rows("update ig_publisher_connections set profile_search_at=now()-interval '4 hours'");
    await rows("update ig_publication_jobs set status='uncertain',publish_started=true where id=$1", [job]);
    profile([["m0", "Velho", 90]]);
    await site.tick("maintenance");
    expect((await saved(job)).status).toBe("failed");
  });
});
