// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

// The rules that protect the publication queue, on the same schema as production:
// the AWS bootstrap followed by every migration.
const root = new URL("../../../", import.meta.url);
const owner = "10000000-0000-4000-8000-000000000001";
const accounts = ["a1", "a2", "a3"].map((end) => `20000000-0000-4000-8000-0000000000${end}`);
const [flow, otherFlow] = ["f1", "f2"].map((end) => `30000000-0000-4000-8000-0000000000${end}`);
const media = (name: string) => `storage://${owner}/${name}.mp4`;
const db = new PGlite();

type Post = { account?: string; url?: string; flow?: string | null; status?: string; cycle?: number };
// One insert statement with every post, as the database functions do it.
const insert = (posts: Post[]) => {
  const rows = posts.map((post) => ({
    account_id: post.account ?? accounts[0],
    url: post.url ?? media("v1"),
    flow_id: post.flow === undefined ? flow : post.flow,
    status: post.status ?? "scheduled",
    flow_cycle: post.cycle ?? 1,
  }));
  return db.query(
    `insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_id,status,flow_cycle)
     select gen_random_uuid(),$1,r.account_id,'','Reel',array[r.url],now()+interval '1 day',r.flow_id,r.status,r.flow_cycle
     from jsonb_to_recordset($2::jsonb) r(account_id uuid,url text,flow_id uuid,status text,flow_cycle integer)`,
    [owner, JSON.stringify(rows)],
  );
};
const saved = async () =>
  Number((await db.query<{ total: string }>("select count(*) as total from ig_publication_jobs")).rows[0].total);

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
  await db.query(
    `insert into avanca_user_limits(user_id,connection_allowed,max_accounts,updated_at) values($1,true,50,now())
     on conflict (user_id) do update set connection_allowed=true,max_accounts=50`, [owner]);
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
  await db.exec("update ig_publisher_connections set reconnect_required=false, paused=false");
  await db.query(
    `insert into ig_flows(id,user_id,name,settings) values($1,$3,'one','{"avoidReuse":true}'),($2,$3,'two','{"avoidReuse":true}')`,
    [flow, otherFlow, owner]);
});
afterAll(() => db.close());

describe("publication queue rules", () => {
  it("checks once per insert, not once per post", async () => {
    // tgtype bit 1 marks a row trigger: at 13511 posts the row versions outlasted the gateway.
    const { rows } = await db.query<{ tgname: string; per_row: boolean }>(
      `select tgname, (tgtype & 1)=1 as per_row from pg_trigger
       where tgrelid='ig_publication_jobs'::regclass and tgname in ('ig_guard_campaign_jobs','ig_require_live_connection')
       order by tgname`);
    expect(rows).toEqual([
      { tgname: "ig_guard_campaign_jobs", per_row: false },
      { tgname: "ig_require_live_connection", per_row: false },
    ]);
  });

  it("saves every account and media of a large insert", async () => {
    await insert(accounts.flatMap((account) => Array.from({ length: 60 }, (_, n) => ({ account, url: media(`v${n}`) }))));
    expect(await saved()).toBe(180);
  });

  it("never gives an account the same media twice, not even inside one insert", async () => {
    await expect(insert([{}, {}])).rejects.toThrow("media_already_used");
    await insert([{}]);
    await expect(insert([{ url: media("new") }, {}])).rejects.toThrow("media_already_used");
    await expect(insert([{ flow: otherFlow }])).rejects.toThrow("media_already_used");
    expect(await saved()).toBe(1);
  });

  it("allows another account, the next loop cycle and media that never went out", async () => {
    await insert([{}, { account: accounts[1] }, { url: media("v2"), status: "failed" }]);
    await insert([{ cycle: 2 }, { flow: otherFlow, url: media("v2") }]);
    expect(await saved()).toBe(5);
  });

  it("lets a flow that allows reuse repeat media", async () => {
    await db.query(`update ig_flows set settings='{"avoidReuse":false}' where id=$1`, [flow]);
    await insert([{}, {}]);
    expect(await saved()).toBe(2);
  });

  it("refuses posts for a flow that is not active", async () => {
    await db.query("update ig_flows set state='stopped' where id=$1", [flow]);
    await expect(insert([{ account: accounts[1], flow: otherFlow }, {}])).rejects.toThrow("campaign_not_active");
    expect(await saved()).toBe(0);
  });

  it("keeps a flow queue for an account to reconnect but refuses a single post", async () => {
    await db.query("update ig_publisher_connections set reconnect_required=true where account_id=$1", [accounts[0]]);
    await expect(insert([{ account: accounts[1], flow: null }, { flow: null }])).rejects.toThrow("account_not_connected");
    await insert([{}, { account: accounts[1] }]);
    expect(await saved()).toBe(2);
  });

  it("refuses an account without a connection", async () => {
    const stranger = "20000000-0000-4000-8000-0000000000a9";
    await db.query(
      "insert into instagram_accounts(id,user_id,username,name) values($1,$2,'solto','solto') on conflict do nothing",
      [stranger, owner]);
    await expect(insert([{}, { account: stranger, url: media("v3") }])).rejects.toThrow("account_not_connected");
    expect(await saved()).toBe(0);
  });
});
