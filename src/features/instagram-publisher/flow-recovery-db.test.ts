// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { flowWorkerHarness } from "./flow-worker-harness";
import { vi, beforeAll, beforeEach, afterAll, describe, it, expect } from "vitest";
const u="00000000-0000-4000-8000-000000000001", a="00000000-0000-4000-8000-000000000002", f="00000000-0000-4000-8000-000000000003", other="00000000-0000-4000-8000-000000000004";
let db:PGlite;
const file=(name:string)=>readFileSync(new URL(`../../../supabase/${name}`,import.meta.url),"utf8");
const rows=async<T=Record<string,unknown>>(sql:string,args:unknown[]=[]) => (await db.query<T>(sql,args)).rows;
function definition(sql:string,name:string) {
 const start=sql.search(new RegExp(`create (or replace )?function public\\.${name}\\(`,"i"));
 const delimiter=sql.slice(start).match(/\$function\$|\$\$/)![0];
 const opening=sql.indexOf(delimiter,start),end=sql.indexOf(delimiter+';',opening+delimiter.length);
 return sql.slice(start,end+delimiter.length+1).replace(/create function/i,"create or replace function");
}
beforeAll(async()=>{
 db=new PGlite();
 await db.exec(file("tests/fixtures/instagram-publisher-queue.sql"));
 await db.exec(`alter table ig_flows add column created_at timestamptz default now();
 alter table ig_publication_jobs add column container_id text,add column created_at timestamptz default now(),add column media_id text;
 alter table ig_publisher_connections add column publish_retry_at timestamptz default '-infinity',add column token_expires_at timestamptz,add column provider text default 'facebook',add column meta_app_id uuid;
 create table ig_account_followers_latest(account_id uuid,user_id uuid,followers_count integer);
 create table ig_account_health(account_id uuid,user_id uuid,state text);
 create table ig_flow_shared_accounts(flow_id uuid,account_id uuid,account_owner uuid);
 create table ig_meta_apps(id uuid,user_id uuid,app_id text);
 create function avanca_account_status(p_user uuid) returns text language sql as $$ select 'approved'::text $$;
`);
 await db.exec(file("migrations/20261113123501_gap_account_delay.sql"));
 await db.exec(file("migrations/20261113134117_scalable_instagram_flows.sql"));
 const old=file("migrations/20261112020647_isolate_flow_account_and_media_failures.sql");
 for(const name of ['ig_flow_account_ready','ig_flow_media_skipped','ig_control_flow']) await db.exec(definition(old,name));
 await db.exec(definition(file("migrations/20261113085700_share_active_instagram_flows.sql"),'ig_flow_destination_ready'));
 await db.exec(definition(file("migrations/20261113085700_share_active_instagram_flows.sql"),'ig_flow_runtime'));
 await db.exec(file("migrations/20261116191940_flow_queue_recovery.sql"));
 await db.exec(file("migrations/20261128000000_flow_random_delay_1_15_all_modes.sql"));
 await db.exec(file("migrations/20261213000000_fix_flow_loop_and_claim_fairness.sql"));
 await db.exec(file("migrations/20261214000001_flow_delivery_windows.sql"));
 await db.exec(file("migrations/20261214000002_flow_account_cycles.sql"));
 await db.exec(file("migrations/20261215000001_flow_worker_reliability.sql"));
 await db.exec(file("migrations/20261216000001_flow_append_media.sql"));
 await db.exec(file("migrations/20261222000001_flow_review_fixes.sql"));
 await db.exec(file("migrations/20261223000001_flow_scale.sql"));
},30000);
beforeEach(async()=>{
 await db.exec('truncate ig_account_followers_latest,ig_flow_job_batches,ig_publication_jobs,ig_flows,ig_publisher_connections,ig_account_health,ig_flow_shared_accounts,ig_meta_apps,ig_flow_library');
 await db.query('insert into ig_publisher_connections(account_id,user_id) values($1,$2)',[a,u]);
 await db.query('insert into ig_flows(id,user_id,settings) values($1,$2,$3)',[f,u,JSON.stringify({accountIds:[a],repeat:'once',gapMinutes:60})]);
});
afterAll(async()=>{await db?.close();});
const job=async(status='scheduled',extra='')=>rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at ${extra?',locked_at':''}) values($1,$2,$3,array['video.mp4'],$4,now()-interval '5 minutes',now()-interval '5 minutes' ${extra?','+extra:''}) returning id`,[u,a,f,status]);
describe('flow queue recovery in Postgres',()=>{
 it.each(['paused','reconnect','expired','health'])('preserves queued media across %s and resumes after recovery',async reason=>{
  await job();
  if(reason==='paused') await db.exec('update ig_publisher_connections set paused=true');
  if(reason==='reconnect') await db.exec('update ig_publisher_connections set reconnect_required=true');
  if(reason==='expired') await db.exec("update ig_publisher_connections set token_expires_at=now()-interval '1 day'");
  if(reason==='health') await db.query("insert into ig_account_health values($1,$2,'unavailable')",[a,u]);
  await rows('select id from ig_campaign_due()');
  expect((await rows('select state from ig_flows'))[0].state).toBe('active');
  expect((await rows('select status from ig_publication_jobs'))[0].status).toBe('scheduled');
  expect(await rows('select id from ig_claim_job_partition(gen_random_uuid(),0,1)')).toHaveLength(0);
  await db.exec("update ig_publisher_connections set paused=false,reconnect_required=false,token_expires_at=null;update ig_account_health set state='healthy'");
  await rows('select id from ig_campaign_due()');
  expect(await rows('select id from ig_claim_job_partition(gen_random_uuid(),0,1)')).toHaveLength(1);
 });
 it('keeps a manual campaign pause until explicitly resumed',async()=>{
  await job();await db.exec("update ig_flows set state='paused',last_error=null");await rows('select id from ig_campaign_due()');
  expect((await rows('select state from ig_flows'))[0].state).toBe('paused');
  expect((await rows('select status from ig_publication_jobs'))[0].status).toBe('scheduled');
 });
 it('retains loop work while every account is temporarily unavailable',async()=>{
  await job();await db.exec("update ig_flows set settings=settings||'{\"repeat\":\"loop\"}';update ig_publisher_connections set paused=true");
  await rows('select id from ig_campaign_due()');expect((await rows('select state from ig_flows'))[0].state).toBe('paused');
  await db.exec('update ig_publisher_connections set paused=false');await rows('select id from ig_campaign_due()');
  expect((await rows('select state from ig_flows'))[0].state).toBe('active');expect((await rows('select status from ig_publication_jobs'))[0].status).toBe('scheduled');
 });
 it('still cancels work after a shared destination loses authorization',async()=>{
  await db.query('update ig_publisher_connections set user_id=$1',[other]);
  await db.query('insert into ig_flow_shared_accounts values($1,$2,$3)',[f,a,other]);
  await job();await db.query('update ig_publication_jobs set shared_account_owner=$1',[other]);
  await db.exec('delete from ig_flow_shared_accounts');await rows('select id from ig_campaign_due()');
  expect((await rows('select status,error_code from ig_publication_jobs'))[0]).toEqual({status:'cancelled',error_code:'flow_access_revoked'});
 });
 it('recovers an expired lease without waiting for scheduled work to start a worker',async()=>{
  await job('processing',"now()-interval '11 minutes'");expect(await rows("select id from ig_publication_jobs where status='scheduled'")).toHaveLength(0);
  expect((await rows('select ig_recover_publication_leases() recovered'))[0].recovered).toBe(1);
  expect((await rows('select status from ig_publication_jobs'))[0].status).toBe('scheduled');
 });
 it('keeps an expired lease uncertain when media_publish may have started',async()=>{
  await job('processing',"now()-interval '11 minutes'");await db.exec('update ig_publication_jobs set publish_started=true');
  await rows('select ig_recover_publication_leases()');
  expect((await rows('select status,error_code from ig_publication_jobs'))[0]).toEqual({status:'uncertain',error_code:'worker_interrupted'});
  expect(await rows('select id from ig_claim_job_partition(gen_random_uuid(),0,1)')).toHaveLength(0);
 });
 it('never resumes an interrupted job of a stopped campaign',async()=>{
  await job('processing',"now()-interval '11 minutes'");await db.exec("update ig_flows set state='stopped'");await rows('select ig_recover_publication_leases()');
  expect((await rows('select status from ig_publication_jobs'))[0].status).toBe('cancelled');
 });
 it('ignores an unrelated GAP setting when a fixed slot is due',async()=>{
  await db.exec(`update ig_flows set settings=settings||'{"schedule":"slots"}';`);await job();
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,published_at) values($1,$2,$3,array['done.mp4'],'published',now()-interval '10 minutes',now()-interval '10 minutes')",[u,a,f]);
  expect(await rows('select id from ig_claim_job_partition(gen_random_uuid(),0,1)')).toHaveLength(1);
 });
 it('coordinates backoff across owners sharing one app without pausing a different app',async()=>{
  const b=crypto.randomUUID(),c=crypto.randomUUID(),appA=crypto.randomUUID(),appB=crypto.randomUUID(),appC=crypto.randomUUID();
  await db.query("insert into ig_meta_apps values($1,$4,'12345'),($2,$5,'12345'),($3,$5,'67890')",[appA,appB,appC,u,other]);
  await db.query('update ig_publisher_connections set meta_app_id=$1',[appA]);
  await db.query('insert into ig_publisher_connections(account_id,user_id,meta_app_id) values($1,$3,$4),($2,$3,$5)',[b,c,other,appB,appC]);
  expect((await rows("select ig_defer_publication_app($1,now()+interval '10 minutes') affected",[a]))[0].affected).toBe(2);
  expect((await rows('select account_id from ig_publisher_connections where publish_retry_at>now()')).map(x=>x.account_id).sort()).toEqual([a,b].sort());
 });
 it('does not expose administrative recovery or app gates to site users',async()=>{
  for(const signature of ['ig_flow_destination_authorized(uuid,uuid,uuid)','ig_recover_publication_leases()','ig_defer_publication_app(uuid,timestamptz)','ig_restore_flow_jobs(uuid,uuid,uuid[],text,boolean,integer)']) {
   expect((await rows('select has_function_privilege(\'authenticated\',$1,\'execute\') allowed',[signature]))[0].allowed).toBe(false);
   expect((await rows('select has_function_privilege(\'anon\',$1,\'execute\') allowed',[signature]))[0].allowed).toBe(false);
  }
 });
 it('previews recovery without modifying jobs and resumes only safe rows at their original spacing',async()=>{
  await db.query("insert into ig_flow_library(id,user_id,url) values(gen_random_uuid(),$1,'video.mp4'),(gen_random_uuid(),$1,'second.mp4')",[u]);
  await job('cancelled');await db.exec("update ig_publication_jobs set error_code='account_unavailable'");
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,error_code,scheduled_at) values($1,$2,$3,array['second.mp4'],'cancelled','account_unavailable',now()+interval '55 minutes')",[u,a,f]);
  const call=(dry:boolean,expected:number|null=null)=>rows<{result:{eligible:number;restored:number}}>('select ig_restore_flow_jobs($1,$2,$3::uuid[],\'account_unavailable\',$4,$5) result',[u,f,[a],dry,expected]);
  expect((await call(true))[0].result.eligible).toBe(2);
  expect((await rows("select count(*)::int count from ig_publication_jobs where status='cancelled'"))[0].count).toBe(2);
  await expect(call(false,3)).rejects.toThrow('recovery_count_changed');
  expect((await call(false,2))[0].result.restored).toBe(2);
  const times=await rows<{scheduled_at:Date;next_attempt_at:Date;flow_base_at:Date}>('select scheduled_at,next_attempt_at,flow_base_at from ig_publication_jobs order by scheduled_at');
  expect(times[0].scheduled_at.getTime()).toBeGreaterThan(Date.now()+4*60000);
  expect(times[1].scheduled_at.getTime()-times[0].scheduled_at.getTime()).toBeGreaterThanOrEqual(59*60000);
  expect(times.every(t=>t.next_attempt_at.getTime()===t.scheduled_at.getTime())).toBe(true);
  expect((await call(true))[0].result.eligible).toBe(0);
 });
 it.each(['uncertain','published','processing','scheduled'])('refuses recovery when another %s publication already references the media',async status=>{
  await db.query("insert into ig_flow_library(id,user_id,url) values(gen_random_uuid(),$1,'video.mp4')",[u]);
  await job('cancelled');await db.exec("update ig_publication_jobs set error_code='account_unavailable'");
  await job(status);
  expect((await rows<{result:{eligible:number}}>('select ig_restore_flow_jobs($1,$2,$3::uuid[]) result',[u,f,[a]]))[0].result.eligible).toBe(0);
 });
 it('never restores cancelled jobs with a previous attempt, missing media or an unavailable destination',async()=>{
  await job('cancelled');await db.exec("update ig_publication_jobs set error_code='account_unavailable'");
  const count=async()=> (await rows<{result:{eligible:number}}>('select ig_restore_flow_jobs($1,$2,$3::uuid[]) result',[u,f,[a]]))[0].result.eligible;
  expect(await count()).toBe(0);
  await db.query("insert into ig_flow_library(id,user_id,url) values(gen_random_uuid(),$1,'video.mp4')",[u]);
  await db.exec('update ig_publication_jobs set attempts=1');expect(await count()).toBe(0);
  await db.exec('update ig_publication_jobs set attempts=0;update ig_publisher_connections set paused=true');expect(await count()).toBe(0);
 });
 it('can explicitly restore an exhausted transient failure only before publication and without a container',async()=>{
  await db.query("insert into ig_flow_library(id,user_id,url) values(gen_random_uuid(),$1,'video.mp4')",[u]);
  await job('failed');await db.exec("update ig_publication_jobs set error_code='meta_4',attempts=30");
  const count=async()=> (await rows<{result:{eligible:number}}>("select ig_restore_flow_jobs($1,$2,$3::uuid[],'transient_before_publish') result",[u,f,[a]]))[0].result.eligible;
  expect(await count()).toBe(1);
  await db.exec("update ig_publication_jobs set container_id='existing'");expect(await count()).toBe(0);
  await db.exec("update ig_publication_jobs set container_id=null,publish_started=true");expect(await count()).toBe(0);
 });
 it('applies independent 1–15 minute delays in ig_sync_flow_accounts and upgrades existing fixed-slots queues',async()=>{
  const accB='00000000-0000-4000-8000-000000000010', accC='00000000-0000-4000-8000-000000000011';
  await db.query('insert into ig_publisher_connections(account_id,user_id) values($1,$3),($2,$3)',[accB,accC,u]);
  await db.query("update ig_flows set settings=$2::jsonb where id=$1",[f,JSON.stringify({accountIds:[a],schedule:'slots',slots:['09:11','18:00'],timeZone:'UTC',gapPostDelay:false})]);
  const slot1='2027-06-01T09:11:00.000Z', slot2='2027-06-01T18:00:00.000Z';
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,format,caption,media_urls,scheduled_at,status) values($1,$2,$3,'Reel','',array['v1.mp4'],$4,'scheduled'),($1,$2,$3,'Reel','',array['v2.mp4'],$5,'scheduled')",[u,a,f,slot1,slot2]);

  await db.exec(file("migrations/20261128000000_flow_random_delay_1_15_all_modes.sql"));
  const upgraded=await rows<{scheduled_at:Date;flow_base_at:Date}>('select scheduled_at,flow_base_at from ig_publication_jobs where account_id=$1 order by flow_base_at',[a]);
  expect(upgraded[0].flow_base_at.toISOString()).toBe(slot1);
  expect(upgraded[1].flow_base_at.toISOString()).toBe(slot2);
  for (const item of upgraded) {
   const delay=item.scheduled_at.getTime()-item.flow_base_at.getTime();
   expect(delay).toBeGreaterThanOrEqual(60_000);
   expect(delay).toBeLessThanOrEqual(900_000);
  }

  await db.exec('select setseed(0.37)');
  const synced=(await rows<{result:{added:number;queued:number}}>('select ig_sync_flow_accounts($1,$2,$3::uuid[],$1) result',[u,f,[accB,accC]]))[0].result;
  expect(synced).toEqual({added:2,queued:2});
  const bJob=(await rows<{scheduled_at:Date;flow_base_at:Date}>("select scheduled_at,flow_base_at from ig_publication_jobs where account_id=$1 and status='scheduled'",[accB]))[0];
  const cJob=(await rows<{scheduled_at:Date;flow_base_at:Date}>("select scheduled_at,flow_base_at from ig_publication_jobs where account_id=$1 and status='scheduled'",[accC]))[0];
  expect(bJob.flow_base_at.toISOString()).toBe(slot2);
  expect(cJob.flow_base_at.toISOString()).toBe(slot2);
  const bDelay=bJob.scheduled_at.getTime()-bJob.flow_base_at.getTime();
  const cDelay=cJob.scheduled_at.getTime()-cJob.flow_base_at.getTime();
  expect(bDelay).toBeGreaterThanOrEqual(60_000);
  expect(bDelay).toBeLessThanOrEqual(900_000);
  expect(cDelay).toBeGreaterThanOrEqual(60_000);
  expect(cDelay).toBeLessThanOrEqual(900_000);
  expect(bDelay).not.toBe(cDelay);
  await db.exec(file("migrations/20261213000000_fix_flow_loop_and_claim_fairness.sql"));
 await db.exec(file("migrations/20261214000001_flow_delivery_windows.sql"));
 await db.exec(file("migrations/20261214000002_flow_account_cycles.sql"));
 await db.exec(file("migrations/20261215000001_flow_worker_reliability.sql"));
 await db.exec(file("migrations/20261222000001_flow_review_fixes.sql"));
 await db.exec(file("migrations/20261223000001_flow_scale.sql"));
 });
 it('advances a loop flow for healthy accounts even while another account is paused with pending jobs',async()=>{
  const pausedAcc='00000000-0000-4000-8000-000000000020';
  await db.query('insert into ig_publisher_connections(account_id,user_id,paused) values($1,$2,true)',[pausedAcc,u]);
  await db.query("update ig_flows set settings=$2::jsonb where id=$1",[f,JSON.stringify({accountIds:[a,pausedAcc],repeat:'loop',gapMinutes:60})]);
  // Healthy account `a` already published its cycle; paused account still has a preserved scheduled job.
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,published_at) values($1,$2,$3,array['v1.mp4'],'published',now()-interval '2 hours',now()-interval '2 hours')",[u,a,f]);
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['v1.mp4'],'scheduled',now()-interval '1 hour',now()-interval '1 hour')",[u,pausedAcc,f]);

  const due=await rows<{id:string}>('select id from ig_campaign_due()');
  expect(due.map(r=>r.id)).toEqual([f]);
  // The paused account's pending job is preserved untouched.
  expect((await rows("select status from ig_publication_jobs where account_id=$1",[pausedAcc]))[0].status).toBe('scheduled');
 });
 it('does not let a previously failed media block subsequent scheduled slots in ig_claim_job_partition',async()=>{
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['bad.mp4'],'failed',now()-interval '30 minutes',now()-interval '30 minutes')",[u,a,f]);
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['bad.mp4'],'scheduled',now()-interval '20 minutes',now()-interval '20 minutes')",[u,a,f]);
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['good.mp4'],'scheduled',now()-interval '10 minutes',now()-interval '10 minutes')",[u,a,f]);

  const claimed=await rows<{media_urls:string[]}>('select media_urls from ig_claim_job_partition(gen_random_uuid(),0,1)');
  expect(claimed).toHaveLength(1);
  expect(claimed[0].media_urls).toEqual(['good.mp4']);
 });
 it('serves accounts fairly via last_worker_at instead of starving newer accounts behind retries',async()=>{
  const accB='00000000-0000-4000-8000-000000000021';
  await db.query('insert into ig_publisher_connections(account_id,user_id) values($1,$2)',[accB,u]);
  await db.query('update ig_publisher_connections set last_worker_at=now() where account_id=$1',[a]);
  // Account `a` has an older scheduled_at, but `accB` has never been served yet (last_worker_at IS NULL).
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['v1.mp4'],'scheduled',now()-interval '20 minutes',now()-interval '20 minutes')",[u,a,f]);
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,next_attempt_at) values($1,$2,$3,array['v2.mp4'],'scheduled',now()-interval '5 minutes',now()-interval '5 minutes')",[u,accB,f]);

  const claimed=await rows<{account_id:string}>('select account_id from ig_claim_job_partition(gen_random_uuid(),0,1)');
  expect(claimed).toHaveLength(1);
  expect(claimed[0].account_id).toBe(accB);
 });
 it('preserves the queue order during a temporary retry backoff',async()=>{
  // Earlier slot errored and is waiting in backoff (next_attempt_at in the future).
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,error_code,scheduled_at,flow_base_at,next_attempt_at) values($1,$2,$3,array['stuck.mp4'],'scheduled','meta_500',now()-interval '20 minutes',now()-interval '20 minutes',now()+interval '10 minutes')",[u,a,f]);
  // Later slot is due now and ready.
  await db.query("insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,flow_base_at,next_attempt_at) values($1,$2,$3,array['on-time.mp4'],'scheduled',now()-interval '1 minute',now()-interval '1 minute',now()-interval '1 minute')",[u,a,f]);

  const claimed=await rows<{media_urls:string[]}>('select media_urls from ig_claim_job_partition(gen_random_uuid(),0,1)');
  expect(claimed).toHaveLength(0);
  await db.exec("update ig_publication_jobs set next_attempt_at=now() where error_code='meta_500'");
  const retry=await rows("select media_urls from ig_claim_job_partition(gen_random_uuid(),0,1)");
  expect(retry).toEqual([{media_urls:['stuck.mp4']}]);
 });
});

describe("flow timing across workers", () => {
  const claim = () => rows("select id from ig_claim_job_partition(gen_random_uuid(),0,1)");
  const published = async (minutes: number, flow = f) =>
    rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,published_at)
          values($1,$2,$3,array['done.mp4'],'published',now()-interval '2 hours',now()-make_interval(mins=>$4))`,
      [u,a,flow,minutes]);
  it("keeps the configured GAP after a delayed confirmation, including the batch rest", async () => {
    await db.exec(`update ig_flows set settings=settings||'{"gapPostDelay":true,"batchSize":1,"restMinutes":10}'`);
    await published(65);
    await job();
    expect(await claim()).toHaveLength(0);
    await db.exec("update ig_publication_jobs set published_at=now()-interval '71 minutes' where status='published'");
    expect(await claim()).toHaveLength(1);
  });
  it("does not claim a second flow immediately after the same account posted", async () => {
    await rows("insert into ig_flows(id,user_id,settings) values($1,$2,'{}')",[other,u]);
    await published(1,other);
    await job();
    expect(await claim()).toHaveLength(0);
    await db.exec("update ig_publication_jobs set published_at=now()-interval '4 minutes' where status='published'");
    expect(await claim()).toHaveLength(1);
  });
  it.each([
    // [GAP, minutes since the last post, planned minutes before that post, due]
    [60, 44, 10, false], [60, 46, 10, true],
    [15, 9, 5, false], [15, 11, 5, true],
    [3, 2, 1, false],
  ])("keeps the cadence of a GAP %i flow after an on-time post (%i min ago)", async (gap, since, lateness, due) => {
    await db.query("update ig_flows set settings=$1::jsonb",[JSON.stringify({accountIds:[a],repeat:"once",gapMinutes:gap})]);
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,flow_base_at,published_at)
      values($1,$2,$3,array['done.mp4'],'published',now()-make_interval(mins=>$4::int+$5::int),now()-make_interval(mins=>$4::int+$5::int),now()-make_interval(mins=>$4::int))`,
      [u,a,f,since,lateness]);
    await job();
    expect(await claim()).toHaveLength(due ? 1 : 0);
  });
  it("does not drain missed fixed slots outside the selected hours", async () => {
    await db.exec(`update ig_flows set settings=settings||'{"schedule":"slots","slots":["09:00","18:00"],"timeZone":"America/Fortaleza"}'`);
    await job();
    await db.exec(`update ig_publication_jobs set scheduled_at='2025-01-01 12:05Z',flow_base_at='2025-01-01 12:00Z'`);
    expect(await claim()).toHaveLength(0);
  });
  it("reschedules missed slots in local time without duplicating media or resetting backoff", async () => {
    await db.exec(`update ig_flows set settings=settings||'{"schedule":"slots","slots":["09:00","18:00"],"timeZone":"America/Fortaleza"}'`);
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,flow_base_at,scheduled_at,next_attempt_at)
      values ($1,$2,$3,array['first.mp4'],'2025-01-01 12:00Z','2025-01-01 12:05Z',now()),
             ($1,$2,$3,array['second.mp4'],'2025-01-01 21:00Z','2025-01-01 21:10Z',now()+interval '10 minutes')`,[u,a,f]);
    expect(await rows("select ig_realign_flow_queue() n")).toEqual([{n:2}]);
    expect(await rows("select ig_realign_flow_queue() n")).toEqual([{n:0}]);
    const jobs=await rows(`select media_urls[1] as video,scheduled_at>=now() as future,
      to_char(flow_base_at at time zone 'America/Fortaleza','HH24:MI') as slot,
      extract(epoch from scheduled_at-flow_base_at)::int as delay,next_attempt_at>now() as retry
      from ig_publication_jobs order by scheduled_at`);
    expect(jobs.map(x=>x.video)).toEqual(["first.mp4","second.mp4"]);
    expect(jobs.every(x=>x.future)).toBe(true);
    expect(jobs.map(x=>x.slot).sort()).toEqual(["09:00","18:00"]);
    expect(jobs.map(x=>x.delay)).toEqual([300,600]);
    expect(jobs.map(x=>x.retry)).toEqual([false,true]);
    expect(await claim()).toHaveLength(0);
  });
  it("finds the earliest valid local time during both daylight saving transitions", async () => {
    const next = async (slot: string, start: string) => {
      const [row] = await rows<{target:Date}>("select ig_next_flow_slot($1,$2) target",[
        JSON.stringify({slots:[slot],timeZone:"America/New_York"}),start]);
      return row.target.toISOString();
    };
    expect(await next("01:30","2026-11-01T04:30Z")).toBe("2026-11-01T05:30:00.000Z");
    expect(await next("01:30","2026-11-01T06:00Z")).toBe("2026-11-01T06:30:00.000Z");
    expect(await next("02:30","2026-03-08T06:15Z")).toBe("2026-03-09T06:30:00.000Z");
  });
  it("uses the next GAP anchor and preserves the batch rest on recovery", async () => {
    await db.exec(`update ig_flows set settings=settings||'{"batchSize":1,"restMinutes":20}'`);
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,flow_base_at,scheduled_at)
      select $1,$2,$3,array[n||'.mp4'],now()-make_interval(mins=>n),now()-make_interval(mins=>n-5)
      from unnest(array[250,170]) n`,[u,a,f]);
    expect(await claim()).toHaveLength(0);
    expect(await rows("select ig_realign_flow_queue() n")).toEqual([{n:2}]);
    expect(await rows(`select media_urls[1] video,round(extract(epoch from flow_base_at-now())/60)::int mins
      from ig_publication_jobs order by scheduled_at`)).toEqual([{video:"250.mp4",mins:50},{video:"170.mp4",mins:130}]);
  });
  it("rechecks a pause before publishing and accepts only one begin per lease", async () => {
    await job();
    await claim();
    const begin = () => rows("select ig_begin_flow_publication(id,lock_token) ok from ig_publication_jobs");
    await db.exec("update ig_flows set state='paused'");
    expect(await begin()).toEqual([{ok:false}]);
    expect(await rows("select status,publish_started from ig_publication_jobs")).toEqual([{status:"scheduled",publish_started:false}]);
    await db.exec("update ig_flows set state='active';update ig_publication_jobs set next_attempt_at=now()");
    await claim();
    expect(await begin()).toEqual([{ok:true}]);
    expect(await begin()).toEqual([{ok:false}]);
    await db.exec("update ig_publication_jobs set status='uncertain'");
    await rows("insert into ig_flows(id,user_id,settings) values($1,$2,'{}')",[other,u]);
    await rows("update ig_publication_jobs set flow_id=$1",[other]);
    await job();
    expect(await claim()).toHaveLength(0);
  });
  it("preserves a slow Reel through the next window, without authorizing the missed time", async () => {
    await job();
    await db.exec(`update ig_flows set settings=settings||jsonb_build_object('schedule','slots','timeZone','UTC',
      'slots',jsonb_build_array(to_char(now() at time zone 'UTC'+interval '25 minutes','HH24:MI')));
      update ig_publication_jobs set container_id='slow',container_checks=2,
      flow_base_at=now()-interval '19 minutes',scheduled_at=now()-interval '4 minutes'`);
    expect(await claim()).toHaveLength(0);
    expect(await rows("select ig_realign_flow_queue() n")).toEqual([{n:1}]);
    expect(await rows("select container_id,container_checks,scheduled_at>now() as future from ig_publication_jobs"))
      .toEqual([{container_id:"slow",container_checks:2,future:true}]);
  });
  it.each([true,false])("skips exactly one upcoming post even when the nominal time passed or the first media was used (%s)", async (avoidReuse) => {
    const guest=crypto.randomUUID();
    await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$2)",[guest,u]);
    await rows("update ig_flows set settings=settings||jsonb_build_object('avoidReuse',$1::boolean)",[avoidReuse]);
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,format,media_urls,flow_base_at,scheduled_at)
      select $1,$2,$3,'Reel',array[n||'.mp4'],now()+make_interval(mins=>n),now()+make_interval(mins=>n+5)
      from unnest(array[-3,27]) n`,[u,a,f]);
    if (avoidReuse) await rows(`insert into ig_publication_jobs(user_id,account_id,media_urls,status,scheduled_at,published_at)
      values($1,$2,array['-3.mp4'],'published',now(),now())`,[u,guest]);
    expect(await rows("select ig_sync_flow_accounts($1,$2,$3::uuid[],$1) result",[u,f,[guest]]))
      .toEqual([{result:{added:1,queued:1}}]);
    expect(await rows("select media_urls[1] video from ig_publication_jobs where account_id=$1 and status='scheduled'",[guest]))
      .toEqual([{video:"27.mp4"}]);
  });
  it("moves unstarted videos of a split flow to a new account without repeating any", async () => {
    const b=crypto.randomUUID(), guest=crypto.randomUUID();
    await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$3),($2,$3)",[b,guest,u]);
    await rows("update ig_flows set settings=$1",[JSON.stringify({accountIds:[a,b],distribution:"split",gapMinutes:60})]);
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,scheduled_at,flow_base_at)
      select $1,c.account_id,$2,array[c.account_id::text||n||'.mp4'],now()+make_interval(hours=>n)+interval '2 minutes',
      now()+make_interval(hours=>n) from ig_publisher_connections c cross join unnest(array[-1,1,2,3]) n
      where c.account_id<>$3`,[u,f,guest]);
    const videos=()=>rows<{video:string}>("select media_urls[1] as video from ig_publication_jobs order by 1");
    const before=await videos();
    expect(await rows("select ig_sync_flow_accounts($1,$2,$3::uuid[],$1) result",[u,f,[guest]]))
      .toEqual([{result:{added:1,queued:2}}]);
    // Same videos, same count: nothing was copied or lost.
    expect(await videos()).toEqual(before);
    expect(await rows(`select status,
      round(extract(epoch from flow_base_at-now())/3600)::int as hours,
      scheduled_at-flow_base_at between interval '1 minute' and interval '15 minutes' as jitter
      from ig_publication_jobs where account_id=$1 order by flow_base_at`,[guest]))
      .toEqual([{status:"scheduled",hours:2,jitter:true},{status:"scheduled",hours:3,jitter:true}]);
    expect(await rows("select account_id,count(*)::int as jobs from ig_publication_jobs where account_id<>$1 group by 1",[guest]))
      .toEqual([{account_id:expect.any(String),jobs:3},{account_id:expect.any(String),jobs:3}]);
  });

  it("deletes only the owner's flow and never turns a claimed video into a standalone post", async () => {
    await job();
    await claim();
    await rows("select ig_delete_flow($1,$2)",[other,f]);
    expect(await rows("select state from ig_flows")).toEqual([{state:"active"}]);
    await rows("select ig_delete_flow($1,$2)",[u,f]);
    expect(await rows("select state from ig_flows")).toEqual([]);
    expect(await rows("select flow_id,status,ig_begin_flow_publication(id,lock_token) ok from ig_publication_jobs"))
      .toEqual([{flow_id:null,status:"cancelled",ok:false}]);
    expect(await claim()).toHaveLength(0);
  });
  it("keeps maintenance and deletion private to the worker",async()=>{
    for (const fn of ["ig_realign_flow_queue()","ig_delete_flow(uuid,uuid)","ig_begin_flow_publication(uuid,uuid)"]) {
      expect(await rows("select has_function_privilege('authenticated',$1,'execute') allowed",[fn])).toEqual([{allowed:false}]);
    }
  });

  it("moves a legacy second video from an already used slot to the next day", async () => {
    await db.exec(`update ig_flows set settings=settings||jsonb_build_object('schedule','slots','timeZone','UTC',
      'slots',jsonb_build_array(to_char(now() at time zone 'UTC'-interval '10 minutes','HH24:MI')))`);
    await published(7);
    await job();
    await db.exec(`update ig_publication_jobs set flow_base_at=date_trunc('minute',now())-interval '10 minutes'`);
    expect(await claim()).toHaveLength(0);
    expect(await rows("select ig_realign_flow_queue() n")).toEqual([{n:1}]);
    expect(await rows("select scheduled_at>now()+interval '23 hours' as moved from ig_publication_jobs where status='scheduled'"))
      .toEqual([{moved:true}]);
  });
  it("keeps an unstarted shared video from publishing after access was revoked", async () => {
    await rows("update ig_publisher_connections set user_id=$1",[other]);
    await rows("insert into ig_flow_shared_accounts values($1,$2,$3)",[f,a,other]);
    await job();
    await rows("update ig_publication_jobs set shared_account_owner=$1",[other]);
    expect(await claim()).toHaveLength(1);
    await db.exec("delete from ig_flow_shared_accounts");
    expect(await rows("select ig_begin_flow_publication(id,lock_token) ok from ig_publication_jobs")).toEqual([{ok:false}]);
    expect(await rows("select status,error_code from ig_publication_jobs")).toEqual([{status:"cancelled",error_code:"flow_access_revoked"}]);
  });
});

describe("independent flow cycles", () => {
  const b = "00000000-0000-4000-8000-000000000022";
  const media = "00000000-0000-4000-8000-000000000023";
  beforeEach(async () => {
    await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$2)",[b,u]);
    await rows("insert into ig_flow_library(id,user_id,url) values($1,$2,'video.mp4')",[media,u]);
    await rows("update ig_flows set settings=$1",[JSON.stringify({
      accountIds:[a,b],mediaIds:[media],repeat:"loop",gapMinutes:30,distribution:"all",
    })]);
  });
  const due = () => rows<{cycle:number;plan_token:string}>("select * from ig_campaign_due()");
  const append = async (account:string, cycle:number, token:string) => {
    const plan = crypto.randomUUID();
    const draft = { id:crypto.randomUUID(),account_id:account,format:"Reel",media_urls:["video.mp4"],
      caption:"",scheduled_at:"2030-01-01T10:06:00Z",flow_base_at:"2030-01-01T10:00:00Z" };
    await rows("insert into ig_flow_job_batches(plan_id,user_id,batch_index,jobs) values($1,$2,0,$3)",[plan,u,JSON.stringify([draft])]);
    return (await rows("select ig_append_flow_cycle($1,$2,$3,$4) ok",[u,f,cycle,
      JSON.stringify({plan_id:plan,batches:1,plan_token:token})]))[0].ok;
  };
  it("refills the finished account without touching another account's pending video",async()=>{
    await job();
    await rows(`insert into ig_publication_jobs(user_id,account_id,flow_id,media_urls,status,scheduled_at,published_at)
      values($1,$2,$3,array['video.mp4'],'published',now(),now())`,[u,b,f]);
    const plans=await due();
    expect(plans).toHaveLength(1);
    expect(await rows("select ig_flow_runtime($1,$2)->'available' as available",[u,f])).toEqual([{available:[b]}]);
    expect(await append(a,1,plans[0].plan_token)).toBe(false);
    expect(await append(b,1,plans[0].plan_token)).toBe(true);
    expect(await append(b,1,plans[0].plan_token)).toBe(false);
    expect(await rows("select account_id,flow_cycle from ig_publication_jobs where status='scheduled' order by account_id"))
      .toEqual([{account_id:a,flow_cycle:1},{account_id:b,flow_cycle:2}]);
    expect(await due()).toHaveLength(0);
  });
  it("refuses a superseded plan even when the cycle counter did not change",async()=>{
    const [old]=await due();
    const [fresh]=await due();
    expect(await append(a,old.cycle,old.plan_token)).toBe(false);
    expect(await append(a,fresh.cycle,fresh.plan_token)).toBe(true);
  });
  it("invalidates old work after a pause and resume", async () => {
    const [old] = await due();
    await rows("select ig_control_flow($1,$2,'pause')",[u,f]);
    await rows("select ig_control_flow($1,$2,'resume')",[u,f]);
    expect(await append(a,old.cycle,old.plan_token)).toBe(false);
  });
  it("rotates the five planning slots so a sixth campaign is not starved", async () => {
    await db.exec("insert into ig_flows(id,user_id,settings) select gen_random_uuid(),user_id,settings from ig_flows cross join generate_series(1,5)");
    const first = await rows("select id from ig_campaign_due()");
    const second = await rows("select id from ig_campaign_due()");
    expect(first).toHaveLength(5);
    expect(new Set([...first,...second].map(r => r.id)).size).toBe(6);
  });
  it("does not pause another destination when one exhausts its media", async () => {
    await job();
    const [plan] = await due();
    await rows("select ig_flow_plan_failed($1,$2,$3,'no_available_media')",[u,f,plan.plan_token]);
    expect(await rows("select state,plan_token from ig_flows")).toEqual([{state:"active",plan_token:null}]);
  });
  it("keeps a loop eligible for confirmation without repeating the uncertain video", async () => {
    await job("uncertain");
    await db.exec("update ig_publication_jobs set publish_started=true, container_id='pending', flow_dispatch_at=now()");
    const [plan] = await due();
    expect(await append(a,1,plan.plan_token)).toBe(false);
    await rows("select ig_flow_plan_failed($1,$2,$3,'no_available_media')",[u,f,plan.plan_token]);
    expect(await rows("select state from ig_flows")).toEqual([{state:"active"}]);
    await db.exec("update ig_publication_jobs set status='published',published_at=now()");
    const [fresh] = await due();
    expect(await append(a,1,fresh.plan_token)).toBe(true);
  });
  it("uses a cancelled future slot as an anchor without counting a publication", async () => {
    await job("cancelled");
    await db.exec("update ig_publication_jobs set error_code='user_cancelled',flow_base_at=now()+interval '1 hour'");
    expect(await rows("select total::int,last_at>now() as future from ig_campaign_progress($1,$2)",[u,f]))
      .toEqual([{total:0,future:true}]);
  });
  it("rejects a null action and cancels a lease before dispatch on stop", async () => {
    await job();
    await expect(rows("select ig_control_flow($1,$2,null)",[u,f])).rejects.toThrow("invalid_campaign");
    expect(await rows("select id from ig_claim_job_partition(gen_random_uuid(),0,1)")).toHaveLength(1);
    await rows("select ig_control_flow($1,$2,'stop')",[u,f]);
    expect(await rows("select status,ig_begin_flow_publication(id,lock_token) ok from ig_publication_jobs"))
      .toEqual([{status:"cancelled",ok:false}]);
  });
  it("keeps an in-flight dispatch for confirmation when stopped", async () => {
    await job();
    await rows("select id from ig_claim_job_partition(gen_random_uuid(),0,1)");
    const begin = () => rows("select ig_begin_flow_publication(id,lock_token) ok from ig_publication_jobs");
    expect(await begin()).toEqual([{ok:true}]);
    expect(await begin()).toEqual([{ok:false}]);
    await rows("select ig_control_flow($1,$2,'stop')",[u,f]);
    expect(await rows("select status,publish_started from ig_publication_jobs"))
      .toEqual([{status:"processing",publish_started:true}]);
  });
  it("checks Reels Teste followers on creation and sync only for new accounts", async () => {
    const create = () => rows("insert into ig_flows(id,user_id,settings) values($1,$2,$3)",[other,u,
      JSON.stringify({accountIds:[a],trialReels:true})]);
    await rows("insert into ig_account_followers_latest values($1,$2,200)",[a,u]);
    await expect(create()).rejects.toThrow("trial_followers_required");
    await db.exec("update ig_account_followers_latest set followers_count=201");
    await create();
    const add = () => rows("select ig_sync_flow_accounts($1,$2,$3::uuid[],$1)",[u,other,[b]]);
    await expect(add()).rejects.toThrow("trial_followers_required");
    await rows("update ig_account_followers_latest set account_id=$1",[b]);
    await add();
  });
});

describe("Fluxo HTTP worker through the AWS adapter and PostgreSQL", () => {
  let worker: Awaited<ReturnType<typeof flowWorkerHarness>>;
  beforeAll(async () => {
    await db.exec(`
      alter table ig_flow_library add column kind text default 'posts',add column caption text default '',add column folder text default '';
      alter table ig_publisher_connections add column graph_id text default 'profile', add column secret_id uuid default gen_random_uuid();
      create function ig_vault_read(p_id uuid) returns text language sql as $$ select 'test-credential' $$;
      create function ig_worker_key() returns text language sql as $$ select 'test-key' $$;
      create function publisher_claim_maintenance(p_token uuid) returns boolean language sql as $$ select true $$;
      create function publisher_release_maintenance(p_token uuid) returns void language sql as $$ select $$;
      create function ig_retire_flow_media() returns void language sql as $$ select $$;
      alter table ig_account_health add primary key(account_id), add column candidate text, add column failures integer,
        add column checked_at timestamptz, add column last_healthy_at timestamptz, add column error_code text,
        add column next_check_at timestamptz, add column lease uuid;
      -- Original grant in 20261104114149_instagram_flows.sql, omitted in the small fixture.
      grant execute on function public.ig_create_flow(uuid,uuid,text,jsonb,jsonb) to service_role;
      -- Match the role defined by infra/aws/rds-bootstrap.sql.
      alter role service_role bypassrls;
      grant select,insert,update,delete on ig_publisher_connections,ig_account_health,ig_publication_jobs,
        ig_flow_library,ig_flows,ig_flow_shared_accounts to service_role;
      grant select on ig_meta_apps,ig_account_followers_latest to service_role;
    `);
    await db.exec(definition(file("migrations/20261106000000_instagram_campaigns.sql"),"ig_flow_used"));
    await db.exec(file("migrations/20261229000004_manage_flow.sql"));
    await db.exec(definition(file("migrations/20261113085700_share_active_instagram_flows.sql"),"ig_guard_campaign_jobs"));
    await db.exec("create trigger ig_guard_campaign_jobs before insert on ig_publication_jobs for each row execute function ig_guard_campaign_jobs()");
    worker = await flowWorkerHarness(db,u);
  });
  afterAll(() => vi.unstubAllGlobals());
  beforeEach(async () => {
    worker.storage.mockReset();
    worker.graph.mockReset();
    await job();
    await rows("update ig_publication_jobs set format='Reel',media_urls=array[$1::text]",[`storage://${u}/video.mp4`]);
  });
  const queue = () => rows("select status,container_id,publish_started,error_code from ig_publication_jobs");
  describe("adding media to an active flow", () => {
    const ids = Array.from({length:5}, () => crypto.randomUUID());
    const url = (i:number) => `storage://${u}/${i}.mp4`;
    const append = (...media_ids:string[]) => worker.request({action:"add_flow_media",id:f,media_ids});
    const config = async (settings:Record<string,unknown>={}) => {
      await rows("update ig_flows set settings=$1", [JSON.stringify({
        id:f,name:"Teste",accountIds:[a],mediaIds:[ids[0]],gapMinutes:30,distribution:"all",random:false,
        format:"auto",kind:"posts",caption:"Legenda",variations:[],startAt:null,coverId:null,repeat:"once",...settings,
      })]);
    };
    beforeAll(async () => {
      await db.exec("create trigger ig_require_live_connection before insert on ig_publication_jobs for each row execute function ig_require_live_connection()");
    });
    beforeEach(async () => {
      for (const [i,id] of ids.entries()) await rows("insert into ig_flow_library(id,user_id,url) values($1,$2,$3)",[id,u,url(i)]);
      await rows("update ig_publication_jobs set media_urls=array[$1::text],flow_base_at=now()+interval '1 hour',scheduled_at=now()+interval '75 minutes'",[url(0)]);
      await config();
    });
    it("appends once after an in-flight job and respects batch rest",async()=>{
      await config({batchSize:1,restMinutes:10});
      await db.exec("update ig_publication_jobs set status='processing',container_id='running',lock_token=gen_random_uuid()");
      const initial=await rows("select * from ig_publication_jobs");
      expect(await append(ids[1],ids[2],ids[1])).toMatchObject({added:2,queued:2});
      expect(await append(ids[1],ids[2])).toMatchObject({added:0,queued:0});
      expect(await rows("select * from ig_publication_jobs where status='processing'")).toEqual(initial);
      expect(await rows(`select media_urls[1] as url, scheduled_at-flow_base_at between interval '1 minute' and interval '15 minutes' as jitter,
        flow_base_at-lag(flow_base_at) over(order by flow_base_at) as gap
        from ig_publication_jobs order by flow_base_at`)).toMatchObject([
          {url:url(0)}, {url:url(1),jitter:true,gap:"00:40:00"},{url:url(2),jitter:true,gap:"00:40:00"}]);
      expect(await rows("select plan_id from ig_flow_job_batches")).toHaveLength(0);
    });
    it("respects the next local slot, invalidates a planned cycle and keeps new files in the loop",async()=>{
      await config({repeat:"loop",schedule:"slots",slots:["09:00","10:00"],timeZone:"America/Sao_Paulo"});
      await db.exec("update ig_flows set plan_token=gen_random_uuid();update ig_publication_jobs set flow_base_at=current_date+interval '2 days 13 hours',scheduled_at=current_date+interval '2 days 13 hours 2 minutes'");
      expect(await append(ids[1])).toMatchObject({added:1,queued:1});
      expect(await rows("select flow_base_at=current_date+interval '3 days 12 hours' as ok from ig_publication_jobs order by flow_base_at desc limit 1")).toEqual([{ok:true}]);
      expect(await rows("select plan_token from ig_flows")).toEqual([{plan_token:null}]);
      await db.exec("update ig_publication_jobs set status='published',published_at=now()");
      await worker.tick("maintenance");
      expect(await rows("select media_urls[1] as url from ig_publication_jobs where flow_cycle=2 order by flow_base_at")).toEqual([{url:url(0)},{url:url(1)}]);
    });
    it("keeps split ownership across shuffled loop cycles",async()=>{
      await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$2)",[other,u]);
      await config({accountIds:[a,other],distribution:"split",random:true,repeat:"loop"});
      expect(await append(ids[1],ids[2],ids[3])).toMatchObject({queued:3});
      expect(await append(ids[4])).toMatchObject({queued:1});
      const original=await rows("select account_id,media_urls from ig_publication_jobs order by media_urls");
      expect(original).toHaveLength(5);
      await db.exec("update ig_publication_jobs set status='published',published_at=now()");
      await worker.tick("maintenance");
      expect(await rows("select account_id,media_urls from ig_publication_jobs where flow_cycle=2 order by media_urls")).toEqual(original);
    });
    it("protects the existing queue on incompatible, missing or foreign media and stale state",async()=>{
      const initial=await rows("select * from ig_publication_jobs");
      await config({format:"Reel"});
      await rows("update ig_flow_library set url=$1 where id=$2",[`storage://${u}/image.jpg`,ids[2]]);
      await rows("update ig_flow_library set user_id=$1 where id=$2",[other,ids[3]]);
      for (const bad of [ids[2],ids[3],crypto.randomUUID()]) expect(await append(ids[1],bad)).toHaveProperty("error");
      await db.exec("update ig_flows set state='completed'");
      expect(await rows("select state from ig_flows")).toEqual([{state:"active"}]);
      await db.exec("update ig_flows set state='stopped'");
      expect(await append(ids[1])).toHaveProperty("error");
      expect(await rows("select * from ig_publication_jobs")).toEqual(initial);
      expect(await rows("select settings->'mediaIds' as ids from ig_flows")).toEqual([{ids:[ids[0]]}]);
    });
    it.each([
      ["needs to reconnect","reconnect_required=true",u],
      ["is paused","paused=true",u],
      ["is shared and needs to reconnect","reconnect_required=true",other],
    ])("still queues new media when one account %s",async(_,change,owner)=>{
      const second=crypto.randomUUID();
      await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$2)",[second,owner]);
      if (owner!==u) await rows("insert into ig_flow_shared_accounts values($1,$2,$3)",[f,second,owner]);
      await config({accountIds:[a,second]});
      await rows(`update ig_publisher_connections set ${change} where account_id=$1`,[second]);
      expect(await append(ids[1])).toMatchObject({added:1,queued:2});
      expect(await rows("select status from ig_publication_jobs where account_id=$1",[second])).toEqual([{status:"scheduled"}]);
      // Its video waits for the account instead of being sent now.
      await db.exec("update ig_publication_jobs set scheduled_at=now()-interval '1 minute',flow_base_at=now()-interval '3 minutes'");
      expect(await rows("select account_id from ig_claim_job_partition(gen_random_uuid(),0,1)")).toEqual([{account_id:a}]);
    });
    it("keeps refusing a post outside a flow for an account that needs to reconnect",async()=>{
      await db.exec("update ig_publisher_connections set reconnect_required=true");
      await expect(rows("insert into ig_publication_jobs(user_id,account_id,media_urls,scheduled_at) values($1,$2,array['solo.mp4'],now())",[u,a]))
        .rejects.toThrow("account_not_connected");
    });
    it("retains the shared owner and rolls back a revoked destination",async()=>{
      await rows("update ig_publisher_connections set user_id=$1",[other]);
      await rows("insert into ig_flow_shared_accounts values($1,$2,$3)",[f,a,other]);
      await rows("update ig_publication_jobs set shared_account_owner=$1,flow_cycle=4",[other]);
      expect(await append(ids[1])).toMatchObject({queued:1});
      expect(await rows("select shared_account_owner,flow_cycle from ig_publication_jobs where media_urls[1]=$1",[url(1)]))
        .toEqual([{shared_account_owner:other,flow_cycle:4}]);
      await db.exec("delete from ig_flow_shared_accounts");
      expect(await append(ids[2])).toEqual({error:"account_not_connected"});
      expect(await rows("select settings->'mediaIds' as ids from ig_flows")).toEqual([{ids:ids.slice(0,2)}]);
      expect(await rows("select plan_id from ig_flow_job_batches")).toHaveLength(0);
    });
    it("preserves Reels Teste format and rejects photos in automatic mode",async()=>{
      await rows("insert into ig_account_followers_latest values($1,$2,300)",[a,u]);
      await config({trialReels:true,trialGraduation:"MANUAL"});
      await rows("update ig_flow_library set url=$1 where id=$2",[`storage://${u}/photo.jpg`,ids[2]]);
      expect(await append(ids[2])).toEqual({error:"invalid_media_format"});
      expect(await append(ids[1])).toMatchObject({queued:1});
      expect(await rows("select format from ig_publication_jobs where media_urls[1]=$1",[url(1)])).toEqual([{format:"Reel"}]);
    });
    it("adds stories without carrying over the post caption and respects first-entry skip",async()=>{
      await config({kind:"stories",_entrySkipAccountIds:[a]});
      await db.exec("update ig_flow_library set kind='stories';truncate ig_publication_jobs");
      expect(await append(ids[1],ids[2])).toEqual({added:2,queued:1,skipped:1,state:"active"});
      expect(await append(ids[3])).toEqual({added:1,queued:1,skipped:0,state:"active"});
      expect(await rows("select status,format,caption from ig_publication_jobs order by flow_base_at")).toEqual([
        {status:"cancelled",format:"Story",caption:""},
        {status:"scheduled",format:"Story",caption:""},
        {status:"scheduled",format:"Story",caption:""},
      ]);
    });
    it("filters used videos independently for each account",async()=>{
      await rows("insert into ig_publisher_connections(account_id,user_id) values($1,$2)",[other,u]);
      await config({accountIds:[a,other],avoidReuse:true});
      await rows("insert into ig_publication_jobs(user_id,account_id,media_urls,status,scheduled_at) values($1,$2,array[$3::text],'published',now())",[u,a,url(1)]);
      expect(await append(ids[1])).toMatchObject({queued:1});
      expect(await rows("select account_id from ig_publication_jobs where flow_id=$1 and media_urls[1]=$2",[f,url(1)])).toEqual([{account_id:other}]);
    });
  });
  it("creates a loop once across retries, publishes and schedules exactly one next cycle", async () => {
    await db.exec("truncate ig_publication_jobs,ig_flows");
    const mediaId = crypto.randomUUID();
    await rows("insert into ig_flow_library(id,user_id,url) values($1,$2,$3)",[mediaId,u,`storage://${u}/first.mp4`]);
    const flow = {id:f,name:"Loop",accountIds:[a],mediaIds:[mediaId],gapMinutes:30,distribution:"all",random:false,
      format:"auto",kind:"posts",caption:"Legenda",variations:[],startAt:null,coverId:null,repeat:"loop"};
    for(let i=0;i<2;i++) expect(await worker.request({action:"create_flow",flow})).toEqual({ok:true});
    expect(await queue()).toMatchObject([{status:"scheduled",publish_started:false}]);
    await db.exec("update ig_publication_jobs set scheduled_at=now()-interval '1 minute',flow_base_at=now()-interval '3 minutes'");
    expect(await worker.tick()).toMatchObject({processed:1,errors:0});
    for(let i=0;i<2;i++) expect(await worker.tick("maintenance")).toEqual({ok:true});
    expect(await rows("select flow_cycle,status,format from ig_publication_jobs order by flow_cycle"))
      .toEqual([{flow_cycle:1,status:"published",format:"Reel"},{flow_cycle:2,status:"scheduled",format:"Reel"}]);
    expect(await rows("select plan_id from ig_flow_job_batches")).toEqual([]);
    expect(await worker.request({action:"cancel_flow",id:f})).toEqual({ok:true});
    await worker.tick("maintenance");
    expect(await rows("select status from ig_publication_jobs order by flow_cycle")).toEqual([{status:"published"},{status:"cancelled"}]);
  });
  it("clears an expired preparation without starting another publish or waiting the full backoff", async () => {
    await db.exec("update ig_publication_jobs set attempts=15,container_checks=3,container_id='container'");
    worker.graph.mockResolvedValueOnce(Response.json({status_code:"EXPIRED"}));
    await worker.tick();
    expect(await rows("select container_id,container_checks,status,next_attempt_at<now()+interval '1 minute' as soon from ig_publication_jobs"))
      .toEqual([{container_id:null,container_checks:0,status:"scheduled",soon:true}]);
    expect(worker.graph).toHaveBeenCalledTimes(1);
  });
  it("uses the same container through preparation, publication and duplicate ticks", async () => {
    worker.graph.mockResolvedValueOnce(Response.json({data:[]}))
      .mockResolvedValueOnce(Response.json({id:"container"}))
      .mockResolvedValueOnce(Response.json({status_code:"IN_PROGRESS"}));
    expect(await worker.tick()).toMatchObject({processed:1,errors:0});
    expect(await queue()).toMatchObject([{status:"scheduled",container_id:"container",publish_started:false}]);
    expect(await worker.tick()).toMatchObject({processed:0,errors:0});
    await db.exec("update ig_publication_jobs set next_attempt_at=now()");
    expect(await worker.tick()).toMatchObject({processed:1,errors:0});
    expect(await worker.tick()).toMatchObject({processed:0,errors:0});
    expect(await queue()).toMatchObject([{status:"published",publish_started:true}]);
    expect(worker.graph.mock.calls.filter(([url]) => url.pathname.endsWith("/media_publish"))).toHaveLength(1);
    expect(worker.storage).toHaveBeenCalledTimes(1);
  });
  it("never resends an ambiguous dispatch and reconciles it using the original container", async () => {
    await db.exec("update ig_publication_jobs set container_id='container'");
    worker.graph.mockResolvedValueOnce(Response.json({status_code:"FINISHED"}))
      .mockResolvedValueOnce(Response.json({data:[]}))
      .mockRejectedValueOnce(new Error("network_error"))
      .mockResolvedValueOnce(Response.json({status_code:"IN_PROGRESS"}));
    await worker.tick();
    expect(await queue()).toMatchObject([{status:"uncertain",publish_started:true}]);
    await worker.tick();
    worker.graph.mockResolvedValueOnce(Response.json({status_code:"PUBLISHED"}));
    expect(await worker.tick("maintenance")).toEqual({ok:true});
    expect(await queue()).toMatchObject([{status:"published",error_code:null}]);
    expect(worker.graph.mock.calls.filter(([url]) => url.pathname.endsWith("/media_publish"))).toHaveLength(1);
  });
  it("records a late confirmation at the time the post was sent", async () => {
    await db.exec("update ig_publication_jobs set status='uncertain',publish_started=true,lock_token=gen_random_uuid(),container_id='container',flow_dispatch_at=now()-interval '40 minutes',next_attempt_at=now()");
    worker.graph.mockResolvedValueOnce(Response.json({status_code:"PUBLISHED"}));
    await worker.tick("maintenance");
    expect(await rows("select status,published_at=flow_dispatch_at as sent_time from ig_publication_jobs"))
      .toEqual([{status:"published",sent_time:true}]);
  });
  it.each([["EXPIRED","40 minutes"],["IN_PROGRESS","8 days"]])(
    "stops rechecking a dispatch that can no longer be confirmed (%s after %s)", async (status_code, age) => {
      await db.exec(`update ig_publication_jobs set status='uncertain',publish_started=true,lock_token=gen_random_uuid(),container_id='container',flow_dispatch_at=now()-interval '${age}',next_attempt_at=now()`);
      worker.graph.mockResolvedValueOnce(Response.json({status_code}));
      await worker.tick("maintenance");
      expect(await rows("select status,next_attempt_at>now()+interval '100 years' as retired from ig_publication_jobs"))
        .toEqual([{status:"uncertain",retired:true}]);
    });
  it.each([[404,"media_unavailable"],[422,"invalid_media"],[503,"storage_error"]] as const)(
    "distinguishes permanent storage failures from transient outages (%s)", async (status, error) => {
      worker.storage.mockResolvedValueOnce(Response.json({error},{status}));
      await worker.tick();
      expect(await queue()).toMatchObject([{status:status===503?"scheduled":"failed",error_code:error,publish_started:false}]);
    });
  it.each([[503,190],[429,10],[400,200]])("does not invalidate the account on temporary Meta %s/%s", async (status, code) => {
    worker.graph.mockResolvedValueOnce(Response.json({data:[]}))
      .mockResolvedValueOnce(Response.json({error:{code,is_transient:status===400}},{status}));
    await worker.tick();
    expect(await rows("select reconnect_required from ig_publisher_connections")).toEqual([{reconnect_required:false}]);
    expect(await rows("select state from ig_account_health")).toEqual([]);
    expect(await queue()).toMatchObject([{status:"scheduled",error_code:`meta_${code}`}]);
  });
  it("retries an incomplete container response without excluding the video", async () => {
    await db.exec("update ig_publication_jobs set container_id='container'");
    worker.graph.mockResolvedValueOnce(Response.json({id:"container"}));
    await worker.tick();
    expect(await queue()).toMatchObject([{status:"scheduled",container_id:"container",publish_started:false}]);
  });
  it("does not begin work as a Lambda invocation expires", async () => {
    await worker.tick("worker",Date.now()+500);
    expect(worker.graph).not.toHaveBeenCalled();
    expect(await rows("select attempts,status from ig_publication_jobs")).toEqual([{attempts:0,status:"scheduled"}]);
  });
});
