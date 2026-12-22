// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const owner = "10000000-0000-4000-8000-000000000001";
const graphId = "1784140000001";
const sql = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const migration = (name: string) => sql(`supabase/migrations/${name}.sql`);
const db = new PGlite();
const query = async (statement: string, values: unknown[] = []) =>
  (await db.query<Record<string, unknown>>(statement, values)).rows;
let account: string;

beforeAll(async () => {
  await db.exec(sql("infra/aws/rds-bootstrap.sql"));
  for (const name of [
    "20260228024700_d19e6b2d-1067-48a3-a330-cddd980f1c26",
    "20260920000000_instagram",
    "20261103051144_instagram_publisher_live",
    "20261103051355_instagram_token_rotation",
    "20261103082854_instagram_self_service_connection",
    "20261103090600_instagram_oauth",
    "20261103135203_instagram_unified_login",
    "20261104062523_instagram_account_monitor",
    "20261104114149_instagram_flows",
    "20261106000000_instagram_campaigns",
    "20261109151648_instagram_account_profiles_and_disconnect",
    "20261111211726_meta_apps_instagram_login",
    "20261112020647_isolate_flow_account_and_media_failures",
    "20261124000000_instagram_account_alerts_real_sync",
    "20261125000000_instagram_account_metrics_daily",
    "20261125000000_instagram_alerts_realtime_all_accounts",
    "20261129000001_ig_followers_milestone_alerts",
  ]) {
    await db.exec(migration(name));
  }
  await db.exec("alter table ig_publisher_connections add column publish_retry_at timestamptz not null default '-infinity'");
  await query("select auth.sync_cognito_user($1,'example@example.test','Example','example')", [owner]);
  // The RDS workflow replays recent migrations for each release.
  await db.exec(migration("20261215000002_flow_connection_recovery"));
  await db.exec(migration("20261215000002_flow_connection_recovery"));
}, 30000);
afterAll(() => db.close());

beforeEach(async () => {
  await db.exec("reset role; truncate instagram_accounts,ig_meta_apps cascade; set role service_role");
  const [created] = await query(
    "select ig_connect_unified($1,$2,'test_account','previous','123',now()-interval '1 day') id",
    [owner, graphId],
  );
  account = created.id as string;
});

const replace = (value: string | null) => query("select ig_replace_token($1,$2)", [account, value]);
const status = async () => (await query(`
  select ig_flow_account_ready(c.user_id,c.account_id) ready, c.token_expires_at expiry,
         ig_vault_read(c.secret_id) credential, c.provider, c.reconnect_required, c.paused,
         c.publish_retry_at>now() deferred, h.state, h.lease
  from ig_publisher_connections c join ig_account_health h using(account_id)
  where c.account_id=$1`, [account]))[0];

describe("flow account recovery after credential rotation", () => {
  it.each(["connect","reconnect"])("discards the previous expiry on %s and preserves pending posts", async (action) => {
    const job = crypto.randomUUID();
    await query(`insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at)
      values ($1,$2,$3,'','Reel',array['queued.mp4'],now())`, [job,owner,account]);
    await query("update ig_publisher_connections set reconnect_required=true where account_id=$1", [account]);
    expect(await status()).toMatchObject({ready:false, state:"reconnect"});
    if (action === "connect") {
      expect(await query("select ig_connect_account($1,$2,'renamed','verified') id", [owner,graphId]))
        .toEqual([{id:account}]);
    } else await replace("verified");
    expect(await status()).toMatchObject({
      ready:true, state:"healthy", expiry:null, credential:"verified", provider:"facebook",
    });
    expect(await query("select id,status from ig_publication_jobs")).toEqual([{id:job,status:"scheduled"}]);
  });

  it("discards stale monitor results, without overriding pauses, quota or milestone alerts", async () => {
    const lease = crypto.randomUUID();
    await query("update ig_publisher_connections set paused=true,publish_retry_at=now()+interval '10 minutes' where account_id=$1", [account]);
    await query("update ig_account_health set lease=$1,state='unavailable' where account_id=$2", [lease,account]);
    await query("insert into ig_account_metrics_daily(account_id,user_id,day,followers_count) values ($1,$2,current_date,210)", [account,owner]);
    await replace("verified");
    expect(await query("update ig_account_health set state='reconnect' where account_id=$1 and lease=$2 returning account_id", [account,lease])).toEqual([]);
    expect(await status()).toMatchObject({state:"healthy",ready:false,paused:true,deferred:true,lease:null});
    expect(await query("select state from ig_account_alerts where resolved_at is null")).toEqual([{state:"followers"}]);
  });

  it("keeps the OAuth expiry on a replay and applies the new one on the next login", async () => {
    const login = (token: string, date: string) => query(
      "select ig_connect_unified($1,$2,'test_account',$3,'123',$4) id", [owner,graphId,token,date]);
    await login("next","2098-01-01T10:00:00Z");
    await replace("next");
    expect(await status()).toMatchObject({ready:true,expiry:new Date("2098-01-01T10:00:00Z")});
    await login("rotated","2099-01-01T10:00:00Z");
    expect(await status()).toMatchObject({ready:true,expiry:new Date("2099-01-01T10:00:00Z")});
  });

  it("keeps Instagram OAuth credentials separate from manual replacements", async () => {
    const igId = "1784140000002";
    const login = (token: string) => query(
      "select ig_connect_oauth($1,$2,'second_account',$3,'2099-02-02T00:00Z') id", [owner,igId,token]);
    account = (await login("initial"))[0].id as string;
    await login("renewed");
    await expect(replace("wrong_provider")).rejects.toThrow("use_instagram_login");
    expect(await status()).toMatchObject({provider:"instagram", credential:"renewed",ready:true,expiry:new Date("2099-02-02T00:00Z")});
  });

  it("rolls back failed replacements and enforces ownership and service-only grants", async () => {
    for (const value of [null, "", " ", "x".repeat(4097)]) {
      await expect(replace(value)).rejects.toThrow("invalid_connection");
    }
    await expect(query("select ig_connect_account($1,$2,'test_account','other')", [crypto.randomUUID(),graphId]))
      .rejects.toThrow("account_already_connected");
    await expect(query("select ig_connect_account($1,$2,'!invalid!','rollback')", [owner,graphId]))
      .rejects.toThrow();
    expect(await status()).toMatchObject({credential:"previous",ready:false});
    for (const fn of ["ig_replace_token(uuid,text)", "ig_connect_account(uuid,text,text,text)"]) {
      expect(await query(`select has_function_privilege('authenticated',$1,'execute') member,
        has_function_privilege('anon',$1,'execute') guest`, [fn]))
        .toEqual([{member:false,guest:false}]);
    }
  });
});
