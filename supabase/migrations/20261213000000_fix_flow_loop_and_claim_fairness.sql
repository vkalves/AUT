begin;

-- Fair round-robin across Instagram accounts so retries or large backlogs on
-- one account do not starve other accounts during peak hours.
alter table public.ig_publisher_connections
  add column if not exists last_worker_at timestamptz;

-- Loop campaigns must advance to the next cycle as soon as all READY accounts
-- finish their pending jobs, even if another account is temporarily paused or
-- disconnected (its preserved jobs remain intact until it recovers).
create or replace function public.ig_campaign_due()
 returns setof public.ig_flows
 language plpgsql
 set search_path to ''
as $function$
begin
 -- Resume only pauses caused by the old blanket failure rule, never a manual pause.
 update public.ig_flows f set state='active',last_error=null where state='paused' and last_error in ('publication_needs_review','no_available_accounts')
 and (exists(select 1 from public.ig_publication_jobs q where q.flow_id=f.id and q.status='scheduled'
 and public.ig_flow_destination_ready(f.user_id,f.id,q.account_id) and not public.ig_flow_media_skipped(f.id,q.account_id,q.media_urls))
 or (f.settings->>'repeat'='loop' and exists(select 1 from jsonb_array_elements_text(f.settings->'accountIds') ids(id)
 where public.ig_flow_destination_ready(f.user_id,f.id,ids.id::uuid))));
 -- Temporary health, pause or token problems suspend claims without deleting the queue.
 -- Only loss of authorization or a permanently excluded media pair cancels a job.
 update public.ig_publication_jobs q set status='cancelled',error_code=case
 when not public.ig_flow_destination_authorized(q.user_id,q.flow_id,q.account_id) then 'flow_access_revoked' else 'media_skipped_after_error' end
 from public.ig_flows f where q.flow_id=f.id and f.state='active' and q.status='scheduled'
 and (not public.ig_flow_destination_authorized(q.user_id,q.flow_id,q.account_id) or public.ig_flow_media_skipped(f.id,q.account_id,q.media_urls));
 update public.ig_flows f set state='completed',last_error=null where state='active' and coalesce(settings->>'repeat','once')='once'
 and not exists(select 1 from public.ig_publication_jobs j where j.flow_id=f.id and j.status in ('scheduled','processing'));
 update public.ig_flows f set state='paused',last_error='no_available_accounts' where state='active' and settings->>'repeat'='loop'
 and not exists(select 1 from jsonb_array_elements_text(f.settings->'accountIds') ids(id) where public.ig_flow_destination_ready(f.user_id,f.id,ids.id::uuid));
 return query select f.* from public.ig_flows f where state='active' and settings->>'repeat'='loop'
 and not exists(
   select 1 from public.ig_publication_jobs j
   where j.flow_id=f.id and j.status in ('scheduled','processing')
     and public.ig_flow_destination_ready(f.user_id,f.id,j.account_id)
 )
 order by f.created_at limit 10;
end; $function$;

create or replace function public.ig_append_flow_cycle(p_user uuid, p_id uuid, p_cycle integer, p_jobs jsonb)
 returns boolean
 language plpgsql
 set search_path to ''
as $function$
declare f public.ig_flows; first_slots jsonb;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
 if not found or f.state<>'active' or f.cycle<>p_cycle or coalesce(f.settings->>'repeat','once')<>'loop' then return false; end if;
 if exists(
   select 1 from public.ig_publication_jobs j
   where j.flow_id=p_id and j.status in ('scheduled','processing')
     and public.ig_flow_destination_ready(p_user,p_id,j.account_id)
 ) then return false; end if;
 if not exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs)) then raise exception 'invalid_media'; end if;
 if exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j left join public.ig_publisher_connections c on c.account_id=(j->>'account_id')::uuid and public.ig_flow_destination_ready(p_user,p_id,c.account_id) where c.account_id is null or not (f.settings->'accountIds' @> jsonb_build_array(c.account_id::text)) or public.ig_flow_media_skipped(p_id,c.account_id,array(select jsonb_array_elements_text(j->'media_urls')))) then return false; end if;
 if exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j where not exists(select 1 from public.ig_flow_library m where m.user_id=p_user and not m.retired and m.id::text in (select jsonb_array_elements_text(f.settings->'mediaIds')) and m.url=j->'media_urls'->>0)) then raise exception 'invalid_media_owner'; end if;
 select jsonb_object_agg(account_id,first_at) into first_slots from (select j->>'account_id' as account_id,min(coalesce(j->>'flow_base_at',j->>'scheduled_at')::timestamptz) as first_at from public.ig_flow_job_inputs(p_user,p_jobs) j group by j->>'account_id') slots;
 update public.ig_flows set cycle=cycle+1,last_error=null,settings=jsonb_set(settings,'{_entrySkipAccountIds}',
 coalesce((select jsonb_agg(ids.id) from jsonb_array_elements_text(coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)) ids(id)
 where not exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) job where job->>'account_id'=ids.id)),'[]'::jsonb)) where id=p_id;
 insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
 select (j->>'id')::uuid,p_user,(j->>'account_id')::uuid,j->>'caption',j->>'format',array(select jsonb_array_elements_text(j->'media_urls')),(j->>'scheduled_at')::timestamptz,p_id,nullif(j->>'cover_url',''),p_cycle+1, (select nullif(c.user_id,p_user) from public.ig_publisher_connections c where c.account_id=(j->>'account_id')::uuid),
 case when coalesce(f.settings->'_entrySkipAccountIds','[]'::jsonb) @> jsonb_build_array(j->>'account_id')
 and coalesce(j->>'flow_base_at',j->>'scheduled_at')::timestamptz=(first_slots->>(j->>'account_id'))::timestamptz
 then 'cancelled' else 'scheduled' end,
 case when coalesce(f.settings->'_entrySkipAccountIds','[]'::jsonb) @> jsonb_build_array(j->>'account_id')
 and coalesce(j->>'flow_base_at',j->>'scheduled_at')::timestamptz=(first_slots->>(j->>'account_id'))::timestamptz
 then 'flow_entry_skipped' else null end,(j->>'flow_base_at')::timestamptz
 from public.ig_flow_job_inputs(p_user,p_jobs) j;
 return true;
end; $function$;

-- Exclude skipped media inside the candidates CTE so a previously failed media
-- never shadows later scheduled slots for the same account+flow, and order
-- claims fairly by last_worker_at across accounts.
create or replace function public.ig_claim_job_partition(p_token uuid, p_shard integer, p_shards integer)
 returns setof public.ig_publication_jobs
 language plpgsql
 security invoker
 set search_path to ''
as $function$
declare claimed public.ig_publication_jobs;
begin
 if p_shards is null or p_shard is null or p_shards not between 1 and 8 or p_shard not between 0 and p_shards-1 then raise exception 'invalid_worker_partition'; end if;
 perform public.ig_recover_publication_leases();
 with candidates as materialized (
  select head.id from public.ig_publisher_connections c
  cross join lateral (
   select distinct on (q.flow_id) q.id,q.flow_id,q.shared_account_owner
   from public.ig_publication_jobs q
   where q.account_id=c.account_id and q.account_owner=c.user_id and q.status='scheduled'
   and q.scheduled_at<=now() and q.next_attempt_at<=now()
   and (q.flow_id is null or not public.ig_flow_media_skipped(q.flow_id,q.account_id,q.media_urls))
   order by q.flow_id,coalesce(q.flow_base_at,q.scheduled_at),q.id
  ) head
  left join public.ig_flows f on f.id=head.flow_id
  where (hashtext(c.account_id::text)::bigint & 2147483647) % p_shards=p_shard
  and not c.paused and not c.reconnect_required and c.publish_retry_at<=now()
  and ((head.flow_id is null and head.shared_account_owner is null) or f.state='active')
  and not exists(select 1 from public.ig_publication_jobs busy where busy.account_id=c.account_id and busy.status='processing')
 )
 update public.ig_publication_jobs j set status='processing',lock_token=p_token,locked_at=now(),attempts=j.attempts+1
 where j.id=(select q.id from candidates candidate join public.ig_publication_jobs q on q.id=candidate.id join public.ig_publisher_connections c on c.account_id=q.account_id
 left join public.ig_flows f on f.id=q.flow_id
 where (hashtext(q.account_id::text)::bigint & 2147483647) % p_shards = p_shard and c.publish_retry_at<=now() and q.status='scheduled' and q.scheduled_at<=now() and q.next_attempt_at<=now() and c.user_id=q.account_owner and not c.paused and not c.reconnect_required and (q.flow_id is null or public.ig_flow_destination_ready(q.user_id,q.flow_id,q.account_id))
 and ((q.flow_id is null and q.shared_account_owner is null) or f.state='active')
 and not exists(select 1 from public.ig_publication_jobs prior where prior.account_id=q.account_id and prior.id<>q.id and prior.status='processing')
 and (q.flow_id is null or (
 not exists(select 1 from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status in ('failed','uncertain') and prior.media_urls && q.media_urls)
 and not exists(select 1 from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='scheduled' and not public.ig_flow_media_skipped(q.flow_id,q.account_id,prior.media_urls) and not (prior.error_code is not null and prior.next_attempt_at>now()) and (coalesce(prior.flow_base_at,prior.scheduled_at),prior.id)<(coalesce(q.flow_base_at,q.scheduled_at),q.id))
 and coalesce((select max(prior.published_at) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published'),'-infinity'::timestamptz)
 + make_interval(secs => (case when f.settings->>'schedule'='slots' or coalesce((f.settings->>'gapPostDelay')::boolean,true) then 3 else (f.settings->>'gapMinutes')::double precision end)*60 + case when coalesce((f.settings->>'restMinutes')::double precision,0)>0 and (select count(*) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published')>0
 and (select count(*) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published') % coalesce((f.settings->>'batchSize')::integer,500)=0 then coalesce((f.settings->>'restMinutes')::double precision,0)*60 else 0 end)<=now()))
 order by c.last_worker_at nulls first,q.scheduled_at,q.id for update of q,c skip locked limit 1) returning j.* into claimed;
 if found then
  update public.ig_publisher_connections set last_worker_at=now() where account_id=claimed.account_id;
  return next claimed;
 end if;
 return;
exception when unique_violation then
 return;
end; $function$;

revoke all on function
  public.ig_campaign_due(),
  public.ig_append_flow_cycle(uuid,uuid,integer,jsonb),
  public.ig_claim_job_partition(uuid,integer,integer)
from public,anon,authenticated;

grant execute on function
  public.ig_campaign_due(),
  public.ig_append_flow_cycle(uuid,uuid,integer,jsonb),
  public.ig_claim_job_partition(uuid,integer,integer)
to service_role;

commit;
