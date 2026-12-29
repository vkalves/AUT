// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// Suspending an approved person, on the same schema as production.
const root = new URL("../../../", import.meta.url);
const id = (group: number, n: number) => `${group}0000000-0000-4000-8000-00000000000${n}`;
const [admin, person, other] = [1, 2, 3].map((n) => id(1, n));
const [mine, theirs] = [id(2, 1), id(2, 2)];
const [running, byRobot, byHand, foreign] = [1, 2, 3, 4].map((n) => id(3, n));
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
const suspend = async (target: string, on = true, actor = admin) =>
  (await rows<{ x: { flows: number; posts: number } }>("select avanca_admin_suspend_account($1,$2,$3) x", [actor, target, on]))[0].x;
const flows = async () => Object.fromEntries((await rows<{ id: string; state: string; last_error: string | null }>(
  "select id,state,last_error from ig_flows")).map((flow) => [flow.id, [flow.state, flow.last_error]]));
const post = (user: string, account: string, minutes: number, flow: string | null = null, status = "scheduled") => rows(
  `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,status)
   values(gen_random_uuid(),$1,$2,'','Reel',array['storage://v.mp4'],now()+make_interval(mins=>$3),now()+make_interval(mins=>$3),$4,$5)`,
  [user, account, minutes, flow, status]);
const posts = (user: string) => rows<{ status: string; error_code: string | null; held: boolean }>(
  "select status,error_code,next_attempt_at>now()+interval '1 year' as held from ig_publication_jobs where user_id=$1 and flow_id is null order by scheduled_at", [user]);
const claim = () => rows("select id from ig_claim_job_partition(gen_random_uuid(),0,1)");

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  await db.exec(readFileSync(new URL("20270101000001_suspend_people.sql", folder), "utf8"));
  for (const user of [admin, person, other]) await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
  await rows("insert into avanca_admins(user_id) values($1)", [admin]);
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => {
  await db.exec("delete from ig_publication_jobs; delete from ig_flows; delete from ig_publisher_connections; delete from instagram_accounts; delete from vault.secrets");
  await rows("update avanca_account_approvals set status='approved'");
  for (const [account, user] of [[mine, person], [theirs, other]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, `conta${account.slice(-1)}`]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'instagram')", [account, user, account.slice(-1)]);
  }
  for (const [flow, user, account, state, error] of [
    [running, person, mine, "active", null], [byRobot, person, mine, "paused", "no_available_accounts"],
    [byHand, person, mine, "paused", null], [foreign, other, theirs, "active", null],
  ]) await rows("insert into ig_flows(id,user_id,name,state,last_error,settings) values($1,$2,'x',$3,$4,$5)",
    [flow, user, state, error, JSON.stringify({ accountIds: [account], repeat: "loop", gapMinutes: 60, schedule: "gap" })]);
});

describe("suspending an approved person", () => {
  it("closes the access, stops the flows and holds the loose posts, only for that person", async () => {
    await post(person, mine, -1);
    await post(person, mine, 60);
    await post(other, theirs, 60);
    expect(await suspend(person)).toEqual({ flows: 2, posts: 2 });

    expect(await rows("select avanca_account_status($1) a,avanca_account_status($2) b", [person, other])).toEqual([{ a: "suspended", b: "approved" }]);
    expect(await flows()).toEqual({
      [running]: ["paused", "account_suspended"], [byRobot]: ["paused", "account_suspended"],
      [byHand]: ["paused", null], [foreign]: ["active", null],
    });
    expect(await posts(person)).toEqual([1, 2].map(() => ({ status: "scheduled", error_code: "account_suspended", held: true })));
    expect(await posts(other)).toEqual([{ status: "scheduled", error_code: null, held: false }]);
  });

  it("keeps the robot from publishing or restarting anything of theirs", async () => {
    await post(person, mine, -1);
    await post(person, mine, -10, running);
    await suspend(person);
    await rows("select id from ig_campaign_due()");
    expect((await flows())[running]).toEqual(["paused", "account_suspended"]);
    expect((await flows())[byRobot]).toEqual(["paused", "account_suspended"]);
    expect(await claim()).toEqual([]);
  });

  it("gives the access back: future posts go out at their time, late ones do not, and flows wait for the person", async () => {
    await post(person, mine, 5);
    await post(person, mine, 60);
    await suspend(person);
    // The first one came due while the person was suspended.
    await rows("update ig_publication_jobs set scheduled_at=now()-interval '1 minute' where user_id=$1 and scheduled_at<now()+interval '30 minutes'", [person]);
    expect(await suspend(person, false)).toEqual({ flows: 2, posts: 1 });

    expect(await rows("select avanca_account_status($1) a", [person])).toEqual([{ a: "approved" }]);
    expect(await posts(person)).toEqual([
      { status: "cancelled", error_code: "account_suspended", held: true },
      { status: "scheduled", error_code: null, held: false },
    ]);
    expect(await rows("select next_attempt_at=scheduled_at as same from ig_publication_jobs where user_id=$1 and status='scheduled'", [person])).toEqual([{ same: true }]);
    expect((await flows())[running]).toEqual(["paused", "account_suspended"]);
    await rows("select ig_control_flow($1,$2,'resume')", [person, running]);
    expect((await flows())[running]).toEqual(["active", null]);
  });

  it("is only for administrators, never against one, and says when nothing changes", async () => {
    await expect(suspend(person, true, other)).rejects.toThrow("forbidden");
    await expect(suspend(admin)).rejects.toThrow("cannot_suspend_admin");
    await expect(suspend(id(9, 9))).rejects.toThrow("user_not_found");
    await expect(suspend(person, false)).rejects.toThrow("account_not_pending");
    await suspend(person);
    await expect(suspend(person)).rejects.toThrow("account_not_pending");
    // The review of new people cannot undo it either.
    await expect(rows("select avanca_admin_review_account($1,$2,'approved')", [admin, person])).rejects.toThrow("account_not_pending");
    await rows("update avanca_account_approvals set status='pending' where user_id=$1", [other]);
    await expect(suspend(other)).rejects.toThrow("account_not_pending");
    await db.exec("set role authenticated");
    try { await expect(suspend(person, false)).rejects.toThrow(/permission denied/); } finally { await db.exec("reset role"); }
  });
});
