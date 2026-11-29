begin;

-- Apply 1 to 15 minute (60,000 ms .. 900,000 ms) independent random anti-spam
-- delay per post and per Instagram account across both GAP and fixed-slots modes.

CREATE OR REPLACE FUNCTION public.ig_sync_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[], p_account_owner uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare f public.ig_flows; combined jsonb; additions uuid[]; queued integer; first_at timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
 if not found then raise exception 'invalid_flow'; end if;
 if f.state<>'active' then raise exception 'campaign_not_active'; end if;
 if p_accounts is null or cardinality(p_accounts) not between 1 and 50 or array_position(p_accounts,null) is not null then raise exception 'invalid_accounts'; end if;
 select coalesce(array_agg(id),'{}'::uuid[]) into additions from (select distinct id from unnest(p_accounts) ids(id) where not(f.settings->'accountIds' @> jsonb_build_array(id::text))) x;
 if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0); end if;
 if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then raise exception 'account_not_connected'; end if;
 combined:=(f.settings->'accountIds')||to_jsonb(additions);
 if jsonb_array_length(combined)>50 then raise exception 'invalid_accounts'; end if;
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled';
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;
 if coalesce(f.settings->>'schedule','gap')='slots' then
   first_at:=date_trunc('minute',first_at);
 end if;
 with source_account as (
 select account_id from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled'
 group by account_id order by count(*) desc,account_id limit 1
 ), media_templates as (
 select distinct on (format,media_urls) caption,format,media_urls,coalesce(flow_base_at,scheduled_at) as base_at,cover_url
 from public.ig_publication_jobs where flow_id=p_id and user_id=p_user and status='scheduled'
 and (f.settings->>'distribution'='split' or account_id=(select account_id from source_account))
 order by format,media_urls,coalesce(flow_base_at,scheduled_at),id
 ), slotted as (
 select *, case when coalesce(f.settings->>'schedule','gap')='slots'
   then date_trunc('minute',base_at)
   else date_bin(make_interval(secs=>greatest(3,(f.settings->>'gapMinutes')::double precision)*60),base_at,first_at)
 end as slot_at from media_templates
 ), templates as (
 select distinct on (slot_at,case when f.settings->>'distribution'='split' then media_urls else '{}'::text[] end)
 caption,format,media_urls,slot_at as base_at,cover_url
 from slotted order by slot_at,case when f.settings->>'distribution'='split' then media_urls else '{}'::text[] end,base_at,format,media_urls
 ), candidates as materialized (
 select account.id as account_id,j.*,
 case when coalesce((f.settings->>'gapPostDelay')::boolean,true)
 then 60000 + floor(random()*840001)::integer else 0 end as delay_ms
 from unnest(additions) account(id) cross join templates j
 where not public.ig_flow_media_skipped(p_id,account.id,j.media_urls)
 and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
 select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
 and prior.media_urls && j.media_urls and prior.status in ('scheduled','processing','published','uncertain')
 and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle)))
 )
 insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
 select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,j.base_at+j.delay_ms*interval '1 millisecond',now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),
 case when j.base_at=first_at then 'cancelled' else 'scheduled' end,
 case when j.base_at=first_at then 'flow_entry_skipped' else null end,
 case when j.delay_ms>0 then j.base_at else null end
 from candidates j;
 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

CREATE OR REPLACE FUNCTION public.ig_claim_job_partition(p_token uuid, p_shard integer, p_shards integer)
 RETURNS SETOF ig_publication_jobs
 LANGUAGE plpgsql
 SECURITY INVOKER
 SET search_path TO ''
AS $function$
begin
 if p_shards is null or p_shard is null or p_shards not between 1 and 8 or p_shard not between 0 and p_shards-1 then raise exception 'invalid_worker_partition'; end if;
 perform public.ig_recover_publication_leases();
 return query
 with candidates as materialized (
  select head.id from public.ig_publisher_connections c
  cross join lateral (
   select distinct on (q.flow_id) q.id,q.flow_id,q.shared_account_owner
   from public.ig_publication_jobs q
   where q.account_id=c.account_id and q.account_owner=c.user_id and q.status='scheduled'
   and q.scheduled_at<=now() and q.next_attempt_at<=now()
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
 and not exists(select 1 from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='scheduled' and not public.ig_flow_media_skipped(q.flow_id,q.account_id,prior.media_urls) and (coalesce(prior.flow_base_at,prior.scheduled_at),prior.id)<(coalesce(q.flow_base_at,q.scheduled_at),q.id))
 and coalesce((select max(prior.published_at) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published'),'-infinity'::timestamptz)
 + make_interval(secs => (case when f.settings->>'schedule'='slots' or coalesce((f.settings->>'gapPostDelay')::boolean,true) then 3 else (f.settings->>'gapMinutes')::double precision end)*60 + case when coalesce((f.settings->>'restMinutes')::double precision,0)>0 and (select count(*) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published')>0
 and (select count(*) from public.ig_publication_jobs prior where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='published') % coalesce((f.settings->>'batchSize')::integer,500)=0 then coalesce((f.settings->>'restMinutes')::double precision,0)*60 else 0 end)<=now()))
 order by q.scheduled_at,q.id for update of q,c skip locked limit 1) returning j.*;
exception when unique_violation then
 return;
end; $function$;

revoke all on function public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid), public.ig_claim_job_partition(uuid,integer,integer) from public,anon,authenticated;
grant execute on function public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid), public.ig_claim_job_partition(uuid,integer,integer) to service_role;

-- Idempotent one-time upgrade of existing active/paused flows and their pending
-- scheduled jobs so already-running campaigns immediately gain 1-15m random delays.
do $$
begin
  with target_flows as (
    select id, settings
      from public.ig_flows
     where state in ('active', 'paused')
       and coalesce((settings->>'_delay1to15Migrated')::boolean, false) = false
     for update
  ), rejitter as (
    select j.id,
           coalesce(
             j.flow_base_at,
             case when coalesce(tf.settings->>'schedule', 'gap') = 'slots'
                  then date_trunc('minute', j.scheduled_at)
                  else j.scheduled_at
             end
           ) as base_at,
           (60000 + floor(random() * 840001)::integer) as delay_ms
      from public.ig_publication_jobs j
      join target_flows tf on tf.id = j.flow_id
     where j.status = 'scheduled'
       and not j.publish_started
       and j.attempts = 0
       and coalesce(j.flow_base_at, j.scheduled_at) >= now() - interval '1 minute'
  )
  update public.ig_publication_jobs j
     set flow_base_at = r.base_at,
         scheduled_at = greatest(now() + interval '1 minute', r.base_at + r.delay_ms * interval '1 millisecond'),
         next_attempt_at = least(j.next_attempt_at, greatest(now() + interval '1 minute', r.base_at + r.delay_ms * interval '1 millisecond'))
    from rejitter r
   where j.id = r.id
     and j.status = 'scheduled'
     and not j.publish_started;

  update public.ig_flows
     set settings = coalesce(settings, '{}'::jsonb) || '{"gapPostDelay": true, "_delay1to15Migrated": true}'::jsonb
   where state in ('active', 'paused')
     and coalesce((settings->>'_delay1to15Migrated')::boolean, false) = false;
end;
$$;

commit;
