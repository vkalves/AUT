// Requires local Docker. Runs only against an isolated disposable PostgreSQL.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
const name = `organizafy-queue-test-${randomUUID()}`;
function run(args, input = "") {
  return new Promise((resolve, reject) => {
    const process = spawn("docker", args, { stdio: ["pipe", "pipe", "pipe"] });
    let output = "", error = "";
    process.stdout.on("data", (chunk) => output += chunk);
    process.stderr.on("data", (chunk) => error += chunk);
    process.on("error", reject);
    process.on(
      "close",
      (code) => code === 0 ? resolve(output) : reject(new Error(error)),
    );
    process.stdin.end(input);
  });
}
const sql = (query) =>
  run([
    "exec",
    "-i",
    name,
    "psql",
    "-v", "ON_ERROR_STOP=1",
    "-U",
    "postgres",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
  ], query);
const read = (path) =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
try {
  await run([
    "run",
    "-d",
    "--rm",
    "--network",
    "none",
    "--name",
    name,
    "-e",
    "POSTGRES_HOST_AUTH_METHOD=trust",
    "postgres:17-alpine",
  ]);
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      await run(["exec", name, "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]);
      ready = true;
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  assert(ready, "PostgreSQL did not become ready");
  await sql(
    read("supabase/tests/fixtures/instagram-publisher-queue.sql") +
      read("supabase/migrations/20261113123501_gap_account_delay.sql") +
      read("supabase/migrations/20261113134117_scalable_instagram_flows.sql") +
      `
    alter table ig_flows add column created_at timestamptz default now();
    alter table ig_publication_jobs add column container_id text,add column created_at timestamptz default now(),add column media_id text;
    alter table ig_publisher_connections add column publish_retry_at timestamptz default '-infinity',add column provider text default 'facebook',add column meta_app_id uuid;
    create table ig_flow_shared_accounts(flow_id uuid,account_id uuid,account_owner uuid);
    create table ig_meta_apps(id uuid,user_id uuid,app_id text);
    create function avanca_account_status(uuid) returns text language sql as $$ select 'approved'::text $$;` +
      read("supabase/migrations/20261116191940_flow_queue_recovery.sql") +
      read("supabase/migrations/20261213000000_fix_flow_loop_and_claim_fairness.sql") +
      read("supabase/migrations/20261214000001_flow_delivery_windows.sql") +
      read("supabase/migrations/20261214000002_flow_account_cycles.sql") +
      read("supabase/migrations/20261215000001_flow_worker_reliability.sql") +
      read("supabase/migrations/20261216000001_flow_append_media.sql") +
      `
    insert into ig_flows(id,user_id,settings)
    select md5('flow-'||f)::uuid,md5('owner-'||f)::uuid,jsonb_build_object('gapMinutes',3,'accountIds','[]'::jsonb) from generate_series(1,10) f;
    insert into ig_publisher_connections(account_id,user_id)
    select md5('account-'||a)::uuid,md5('owner-'||((a-1)/20+1))::uuid from generate_series(1,200) a;
    insert into ig_publication_jobs(user_id,account_id,flow_id,format,media_urls,scheduled_at,flow_base_at)
    select c.user_id,c.account_id,f.id,'Reel',array['load-'||n||'.mp4'],now()-interval '10 minutes'+n*interval '3 minutes',now()-interval '10 minutes'+n*interval '3 minutes'
    from ig_publisher_connections c join ig_flows f on f.user_id=c.user_id cross join generate_series(1,100) n;`,
  );
  const start = Date.now();
  const claims = [];
  let calls = 0;
  await Promise.all(Array.from({ length: 32 }, async () => {
    for (let batch = 0; batch < 2; batch++) {
      const result = await sql(
        "begin; select id||','||account_id from ig_claim_job_partition(gen_random_uuid(),0,1); select pg_sleep(0.15); commit;",
      );
      calls++;
      claims.push(...result.split("\n").filter((line) => line.includes(",")));
    }
  }));
  const accounts = claims.map((claim) => claim.split(",")[1]);
  assert.equal(
    accounts.length,
    new Set(accounts).size,
    "Two clients claimed the same account",
  );
  assert(accounts.length > 1, "Concurrent clients did not claim work");
  assert.equal(
    (await sql(
      "select count(*) from (select account_id from ig_publication_jobs where status='processing' group by account_id having count(*)>1) d;",
    )).trim(),
    "0",
  );
  // Competing workers with a copy of the same lease must get exactly
  // one positive authorization for the external call.
  const [job] = claims[0].split(",");
  const lease = (await sql(`select lock_token from ig_publication_jobs where id='${job}'`)).trim();
  const starts = await Promise.all(Array.from({ length: 8 }, () =>
    sql(`select ig_begin_flow_publication('${job}','${lease}')`)));
  const authorizations = starts.filter(result => result.trim() === "t").length;
  assert.equal(authorizations, 1, "The same publication was authorized more than once or blocked");
  // Same-account competing campaigns must still wait after the lease is released.
  await sql(`
    update ig_publication_jobs set status='published',published_at=now() where status='processing';
    insert into ig_flows(id,user_id,settings)
    select gen_random_uuid(),user_id,'{"gapMinutes":3,"second":true}' from ig_flows;
    insert into ig_publication_jobs(user_id,account_id,flow_id,format,media_urls,scheduled_at,flow_base_at)
    select c.user_id,c.account_id,f.id,'Reel',array['other.mp4'],now(),now()
    from ig_publisher_connections c join ig_flows f on f.user_id=c.user_id and f.settings ? 'second'
    where c.last_worker_at is not null;
    update ig_publisher_connections set paused=true where last_worker_at is null;`);
  assert.equal((await sql("select count(*) from ig_claim_job_partition(gen_random_uuid(),0,1)")).trim(), "0");
  // Multiple browsers prepared the same selection from a single snapshot.
  // Exactly one transaction can extend this queue.
  const ownerId = randomUUID(), accountId = randomUUID(), flowId = randomUUID();
  const mediaId = randomUUID(), planId = randomUUID();
  await sql(`
    alter table ig_flow_library add column kind text default 'posts';
    insert into ig_flows(id,user_id,settings) values('${flowId}','${ownerId}',
      '{"kind":"posts","mediaIds":[],"accountIds":["${accountId}"]}');
    insert into ig_publisher_connections(account_id,user_id) values('${accountId}','${ownerId}');
    insert into ig_flow_library(id,user_id,url) values('${mediaId}','${ownerId}','new.mp4');
    insert into ig_flow_job_batches(plan_id,user_id,batch_index,jobs) values('${planId}','${ownerId}',0,
      jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'account_id','${accountId}',
        'media_urls',jsonb_build_array('new.mp4'),'caption','','format','Reel',
        'scheduled_at',now()+interval '65 minutes','flow_base_at',now()+interval '60 minutes')));
  `);
  const revision = (await sql(`select ig_flow_append_snapshot('${ownerId}','${flowId}')->>'revision'`)).trim();
  const append = `select ig_append_flow_media('${ownerId}','${flowId}',
    '{"revision":"${revision}","mediaIds":["${mediaId}"],"plan_id":"${planId}","batches":1}');`;
  const requests = await Promise.allSettled(Array.from({ length: 8 }, () => sql(append)));
  const accepted = requests.filter(r => r.status === "fulfilled").length;
  for (const result of requests) if (result.status === "rejected") assert.match(result.reason.message, /flow_changed/);
  assert.equal(accepted, 1);
  assert.equal((await sql(`select count(*) from ig_publication_jobs where flow_id='${flowId}'`)).trim(), "1");
  assert.equal((await sql(`select jsonb_array_length(settings->'mediaIds') from ig_flows where id='${flowId}'`)).trim(), "1");
  console.log(
    JSON.stringify({
      queuedJobs: 20000,
      accounts: 200,
      concurrentClients: 32,
      claimCalls: calls,
      claimedAccounts: accounts.length,
      duplicateLeases: 0,
      concurrentDispatchAttempts: starts.length,
      authorizations,
      concurrentAppends: requests.length,
      acceptedAppends: accepted,
      elapsedSeconds: (Date.now() - start) / 1000,
    }),
  );
} finally {
  await run(["rm", "-f", name]).catch(() => {});
}
