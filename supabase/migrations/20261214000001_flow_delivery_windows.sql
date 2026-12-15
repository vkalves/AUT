begin;

-- Keep a durable timestamp even when Meta accepted the request but its response
-- was lost. locked_at is a lease, not the instant the request was sent.
alter table public.ig_publication_jobs add column if not exists flow_dispatch_at timestamptz;
create index if not exists ig_jobs_account_recent_delivery
 on public.ig_publication_jobs(account_id, (coalesce(published_at,flow_dispatch_at,locked_at)) desc)
 where status in ('published','uncertain');

create index if not exists ig_jobs_delivered_slot
 on public.ig_publication_jobs(flow_id,account_id,(coalesce(flow_base_at,scheduled_at)))
 where status in ('published','uncertain');

create or replace function public.ig_flow_window_expired(j public.ig_publication_jobs, cfg jsonb)
returns boolean language sql stable set search_path='' as $$
  -- Old split queues can contain more than one job for one nominal slot.
  -- Once a video has been dispatched, move the rest to unused slots.
  select exists (
    select 1 from public.ig_publication_jobs p
    where p.account_id=j.account_id and p.flow_id=j.flow_id and p.status in ('published','uncertain')
      and coalesce(p.flow_base_at,p.scheduled_at)=coalesce(j.flow_base_at,j.scheduled_at)
  ) or case when cfg->>'schedule'='slots'
    then coalesce(j.flow_base_at,j.scheduled_at)+interval '18 minutes'<=now()
    else j.scheduled_at+make_interval(secs=>60*greatest(18,(cfg->>'gapMinutes')::double precision))<=now()
  end;
$$;

-- Test the same constraints at claim and at the irreversible Meta boundary.
create or replace function public.ig_flow_job_due(j public.ig_publication_jobs, cfg jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare
  last_delivery timestamptz;
  spacing interval;
  batch integer;
  rest double precision;
begin
  if j.publish_started or j.scheduled_at > now() or j.next_attempt_at > now() then return false; end if;
  if j.flow_id is null then return j.shared_account_owner is null; end if;
  if cfg is null or not public.ig_flow_destination_ready(j.user_id,j.flow_id,j.account_id)
     or public.ig_flow_media_skipped(j.flow_id,j.account_id,j.media_urls) then return false; end if;

  -- A delayed retry or video being processed by Meta still owns its position.
  if exists(select 1 from public.ig_publication_jobs p
    where p.account_id=j.account_id and p.flow_id=j.flow_id and p.status='scheduled'
      and (coalesce(p.flow_base_at,p.scheduled_at),p.id)<(coalesce(j.flow_base_at,j.scheduled_at),j.id)
      and not public.ig_flow_media_skipped(p.flow_id,p.account_id,p.media_urls)) then return false; end if;

  -- A fixed slot has a 15 minute draw plus three minutes for polling/processing.
  -- Maintenance moves expired windows forward without dropping their media.
  if public.ig_flow_window_expired(j,cfg) then return false; end if;
  if exists(select 1 from public.ig_publication_jobs p
    where p.account_id=j.account_id and p.status in ('published','uncertain')
      and coalesce(p.published_at,p.flow_dispatch_at,p.locked_at)>now()-interval '3 minutes')
    then return false; end if;

  select max(coalesce(p.published_at,p.flow_dispatch_at,p.locked_at)) into last_delivery
    from public.ig_publication_jobs p where p.account_id=j.account_id and p.flow_id=j.flow_id
    and p.status in ('published','uncertain');
  if last_delivery is null then return true; end if;
  spacing := make_interval(secs=>60 * case when cfg->>'schedule'='slots' then 3
    else greatest(3,(cfg->>'gapMinutes')::double precision) end);
  rest := coalesce((cfg->>'restMinutes')::double precision,0);
  batch := greatest(1,coalesce((cfg->>'batchSize')::integer,500));
  if rest>0 and (select count(*)%batch=0 from public.ig_publication_jobs p
    where p.flow_id=j.flow_id and p.account_id=j.account_id and p.status in ('published','uncertain'))
    then spacing := spacing + make_interval(secs=>rest*60); end if;
  return last_delivery+spacing<=now();
end;
$$;

create or replace function public.ig_claim_job_partition(p_token uuid,p_shard integer,p_shards integer)
returns setof public.ig_publication_jobs language plpgsql set search_path='' as $$
declare claimed public.ig_publication_jobs;
begin
  if p_shards is null or p_shard is null or p_shards not between 1 and 8 or p_shard not between 0 and p_shards-1
    then raise exception 'invalid_worker_partition'; end if;
  perform public.ig_recover_publication_leases();
  with candidates as materialized (
    select head.id from public.ig_publisher_connections c
    cross join lateral (
      select distinct on (q.flow_id) q.id,q.flow_id
      from public.ig_publication_jobs q
      where q.account_id=c.account_id and q.account_owner=c.user_id and q.status='scheduled'
        and q.scheduled_at<=now() and q.next_attempt_at<=now() and not q.publish_started
        and (q.flow_id is null or not public.ig_flow_media_skipped(q.flow_id,q.account_id,q.media_urls))
      order by q.flow_id,coalesce(q.flow_base_at,q.scheduled_at),q.id
    ) head
    where (hashtext(c.account_id::text)::bigint & 2147483647) % p_shards=p_shard
      and not c.paused and not c.reconnect_required and c.publish_retry_at<=now()
      and not exists(select 1 from public.ig_publication_jobs busy where busy.account_id=c.account_id and busy.status='processing')
  )
  update public.ig_publication_jobs j
    set status='processing',lock_token=p_token,locked_at=now(),attempts=j.attempts+1
    where j.id=(
      select q.id from candidates candidate join public.ig_publication_jobs q on q.id=candidate.id
      join public.ig_publisher_connections c on c.account_id=q.account_id
      left join public.ig_flows f on f.id=q.flow_id
      where q.status='scheduled' and c.user_id=q.account_owner and not c.paused
        and not c.reconnect_required and c.publish_retry_at<=now()
        and (q.flow_id is null or f.state='active') and public.ig_flow_job_due(q,f.settings)
      order by c.last_worker_at nulls first,q.scheduled_at,q.id for update of q,c skip locked limit 1
    ) returning j.* into claimed;
  if found then
    update public.ig_publisher_connections set last_worker_at=now() where account_id=claimed.account_id;
    return next claimed;
  end if;
exception when unique_violation then
  -- Another worker won the partial unique index on processing accounts.
  return;
end;
$$;

create or replace function public.ig_begin_flow_publication(p_job uuid,p_lock uuid)
returns boolean language plpgsql set search_path='' as $$
declare j public.ig_publication_jobs; f public.ig_flows; allowed boolean := true;
  revoked boolean := false;
begin
  -- Follow the same lock order as flow control and queue repair. Recheck
  -- the lease after waiting, including cancellation during preparation.
  select * into j from public.ig_publication_jobs where id=p_job and lock_token=p_lock
    and status='processing' and not publish_started;
  if not found then return false; end if;
  if j.flow_id is not null then
    select * into f from public.ig_flows where id=j.flow_id and user_id=j.user_id for share;
    allowed := found and f.state='active';
    if j.shared_account_owner is not null then
      perform 1 from public.ig_flow_shared_accounts where flow_id=j.flow_id and account_id=j.account_id
        and account_owner=j.shared_account_owner for share;
      revoked := not found or not public.ig_flow_destination_authorized(j.user_id,j.flow_id,j.account_id);
    end if;
  end if;
  perform 1 from public.ig_publisher_connections c where c.account_id=j.account_id and c.user_id=j.account_owner
    and not c.paused and not c.reconnect_required and c.publish_retry_at<=now() for update;
  allowed := allowed and found;
  select q.* into j from public.ig_publication_jobs q where q.id=p_job and q.lock_token=p_lock
    and q.status='processing' and not q.publish_started and q.flow_id is not distinct from j.flow_id
    and q.account_id=j.account_id and q.account_owner=j.account_owner for update;
  if not found then return false; end if;
  if revoked then
    update public.ig_publication_jobs set status='cancelled',error_code='flow_access_revoked' where id=j.id;
    return false;
  end if;
  if allowed is not true or not public.ig_flow_job_due(j,f.settings) then
    update public.ig_publication_jobs set status=case when f.state='stopped' then 'cancelled' else 'scheduled' end,
      lock_token=null,locked_at=null,next_attempt_at=greatest(next_attempt_at,now()+interval '1 minute') where id=j.id;
    return false;
  end if;
  update public.ig_publication_jobs set publish_started=true,flow_dispatch_at=clock_timestamp() where id=j.id;
  return true;
end;
$$;

-- Use local calendar days, not 24-hour increments, across offset changes.
create or replace function public.ig_next_flow_slot(cfg jsonb, earliest timestamptz)
returns timestamptz language sql stable set search_path='' as $$
  with local_slots as (
    select ((earliest at time zone (cfg->>'timeZone'))::date + d) + s::time as wall
    from generate_series(0,2) days(d), jsonb_array_elements_text(cfg->'slots') slots(s)
  ), instants as (
    -- On a clock rollback the same wall time can have two UTC offsets.
    -- Test both sides of the transition and discard nonexistent times.
    select wall, (wall at time zone 'UTC') +
      (probe - ((probe at time zone (cfg->>'timeZone')) at time zone 'UTC')) as instant
    from local_slots
    cross join lateral (values ((wall at time zone (cfg->>'timeZone')) - interval '12 hours'),
                               ((wall at time zone (cfg->>'timeZone')) + interval '12 hours')) offsets(probe)
  )
  select min(instant) from instants
  where instant >= earliest and (instant at time zone (cfg->>'timeZone'))=wall;
$$;

-- Repair one ordered queue at a time. Never copy jobs, retry an ambiguous
-- publication, reset backoff, or move an unaffected account's schedule.
create or replace function public.ig_realign_flow_queue()
returns integer language plpgsql set search_path='' as $$
declare
  target record;
  j public.ig_publication_jobs;
  cfg jsonb;
  anchor timestamptz;
  prev_base timestamptz;
  prev_target timestamptz;
  old_base timestamptz;
  jitter interval;
  spacing interval;
  pause interval;
  required_spacing interval;
  fixed boolean;
  n bigint;
  changed integer := 0;
begin
  for target in
    select q.flow_id,q.account_id,min(q.scheduled_at) as oldest
    from public.ig_publication_jobs q join public.ig_flows f on f.id=q.flow_id
    join public.ig_publisher_connections c on c.account_id=q.account_id
    where q.status='scheduled' and not q.publish_started and f.state='active'
      and q.scheduled_at<=now() and q.next_attempt_at<=now() and c.publish_retry_at<=now()
      and public.ig_flow_window_expired(q,f.settings)
      and public.ig_flow_destination_ready(q.user_id,q.flow_id,q.account_id)
      and not exists(select 1 from public.ig_publication_jobs prior
        where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='scheduled'
        and (coalesce(prior.flow_base_at,prior.scheduled_at),prior.id)<(coalesce(q.flow_base_at,q.scheduled_at),q.id))
    group by q.flow_id,q.account_id order by oldest,q.flow_id,q.account_id limit 100
  loop
    begin
      select settings into cfg from public.ig_flows where id=target.flow_id and state='active' for share skip locked;
      if not found then continue; end if;
      perform 1 from public.ig_publisher_connections where account_id=target.account_id for update skip locked;
      if not found or exists(select 1 from public.ig_publication_jobs p
          where p.account_id=target.account_id and p.status='processing') then continue; end if;
      fixed := coalesce(cfg->>'schedule'='slots',false);
      spacing := make_interval(secs=>60 * case when fixed then 3 else greatest(3,(cfg->>'gapMinutes')::double precision) end);
      pause := make_interval(secs=>60*coalesce((cfg->>'restMinutes')::double precision,0));
      select count(*),max(coalesce(published_at,flow_dispatch_at,locked_at)) into n,prev_target
        from public.ig_publication_jobs where flow_id=target.flow_id and account_id=target.account_id
          and status in ('published','uncertain');
      prev_base := null;
      for j in select * from public.ig_publication_jobs
        where flow_id=target.flow_id and account_id=target.account_id and status='scheduled' and not publish_started
        order by coalesce(flow_base_at,scheduled_at),id for update nowait
      loop
        old_base := coalesce(j.flow_base_at,j.scheduled_at);
        jitter := j.scheduled_at-old_base;
        if jitter not between interval '1 minute' and interval '15 minutes' then
          jitter := interval '1 minute'+floor(random()*840001)*interval '1 millisecond';
        end if;
        if prev_base is null then
          exit when not public.ig_flow_window_expired(j,cfg) or j.next_attempt_at>now();
          anchor := greatest(now()-jitter,old_base+spacing);
          if not fixed then
            anchor := date_bin(spacing,now(),old_base)+spacing;
          end if;
        else
          anchor := greatest(old_base,prev_base+spacing);
        end if;
        required_spacing := spacing;
        if n>0 and n%greatest(1,coalesce((cfg->>'batchSize')::integer,500))=0 then
          required_spacing := spacing + pause;
        end if;
        anchor := greatest(anchor,prev_base+required_spacing,prev_target+required_spacing-interval '15 minutes');
        if fixed then
          anchor := public.ig_next_flow_slot(cfg,anchor);
          if anchor is null then raise exception 'invalid_schedule'; end if;
        end if;
        -- Preserve the draw unless it would put this video ahead of its predecessor.
        jitter := least(interval '15 minutes',greatest(jitter,prev_target+required_spacing-anchor));
        update public.ig_publication_jobs set flow_base_at=anchor,scheduled_at=anchor+jitter,
          container_id=case when anchor<>old_base then null else container_id end,
          container_checks=case when anchor<>old_base then 0 else container_checks end
          where id=j.id and status='scheduled' and not publish_started
            and (flow_base_at,scheduled_at) is distinct from (anchor,anchor+jitter);
        if found then changed := changed+1; end if;
        prev_base := anchor;
        prev_target := anchor+jitter;
        n := n+1;
      end loop;
    exception when lock_not_available then continue;
      when data_exception or raise_exception then
        raise warning 'Invalid schedule for flow %',target.flow_id;
    end;
  end loop;
  return changed;
end;
$$;

-- Use a single reference account even in split mode. Taking the union of
-- different accounts created multiple videos for the same nominal slot.
create or replace function public.ig_sync_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[], p_account_owner uuid)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare f public.ig_flows; combined jsonb; additions uuid[]; queued integer; first_at timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
 if not found then raise exception 'invalid_flow'; end if;
 if f.state<>'active' then raise exception 'campaign_not_active'; end if;
 if p_accounts is null or cardinality(p_accounts) < 1 or array_position(p_accounts,null) is not null then raise exception 'invalid_accounts'; end if;
 select coalesce(array_agg(id),'{}'::uuid[]) into additions from (select distinct id from unnest(p_accounts) ids(id) where not(f.settings->'accountIds' @> jsonb_build_array(id::text))) x;
 if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0); end if;
 if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then raise exception 'account_not_connected'; end if;
 combined:=(f.settings->'accountIds')||to_jsonb(additions);
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and coalesce(flow_base_at,scheduled_at)>=now();
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;
 with source_account as (
 select account_id from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and coalesce(flow_base_at,scheduled_at)>=now()
 group by account_id order by count(*) desc,account_id limit 1
 ), media_templates as (
 select distinct on (format,media_urls) caption,format,media_urls,coalesce(flow_base_at,scheduled_at) as base_at,cover_url
 from public.ig_publication_jobs where flow_id=p_id and user_id=p_user and status='scheduled' and coalesce(flow_base_at,scheduled_at)>=now()
 and account_id=(select account_id from source_account)
 order by format,media_urls,coalesce(flow_base_at,scheduled_at),id
 ), slotted as (
 select *, case when coalesce(f.settings->>'schedule','gap')='slots'
   then date_trunc('minute',base_at)
   else base_at
 end as slot_at from media_templates
 ), templates as (
 select distinct on (slot_at)
 caption,format,media_urls,slot_at as base_at,cover_url
 from slotted order by slot_at,base_at,format,media_urls
 ), candidates as materialized (
 select account.id as account_id,j.*,
 row_number() over(partition by account.id order by j.base_at) as position_index,
 60000 + floor(random()*840001)::integer as delay_ms
 from unnest(additions) account(id) cross join templates j
 where not public.ig_flow_media_skipped(p_id,account.id,j.media_urls)
 and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
 select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
 and prior.media_urls && j.media_urls and prior.status in ('scheduled','processing','published','uncertain')
 and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle)))
 )
 insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
 select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,max(j.base_at+j.delay_ms*interval '1 millisecond'-j.position_index*interval '3 minutes')
   over(partition by j.account_id order by j.base_at)+j.position_index*interval '3 minutes',now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),
 case when j.base_at=min(j.base_at) over (partition by j.account_id) then 'cancelled' else 'scheduled' end,
 case when j.base_at=min(j.base_at) over (partition by j.account_id) then 'flow_entry_skipped' else null end,
 j.base_at
 from candidates j;
 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

-- Stop and detach in one transaction. An unstarted lease must not become
-- a standalone post when the flow disappears.
create or replace function public.ig_delete_flow(p_user uuid,p_id uuid)
returns void language plpgsql set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  perform 1 from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then return; end if;
  update public.ig_publication_jobs set flow_id=null,
    status=case when status in ('scheduled','processing') and not publish_started then 'cancelled' else status end
  where user_id=p_user and flow_id=p_id;
  delete from public.ig_flows where id=p_id and user_id=p_user;
end;
$$;

revoke all on function public.ig_flow_window_expired(public.ig_publication_jobs,jsonb),
  public.ig_flow_job_due(public.ig_publication_jobs,jsonb),
  public.ig_claim_job_partition(uuid,integer,integer),
  public.ig_begin_flow_publication(uuid,uuid),
  public.ig_next_flow_slot(jsonb,timestamptz),
  public.ig_realign_flow_queue(),
  public.ig_delete_flow(uuid,uuid),
  public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.ig_flow_window_expired(public.ig_publication_jobs,jsonb),
  public.ig_flow_job_due(public.ig_publication_jobs,jsonb),
  public.ig_claim_job_partition(uuid,integer,integer),
  public.ig_begin_flow_publication(uuid,uuid),
  public.ig_next_flow_slot(jsonb,timestamptz),
  public.ig_realign_flow_queue(),
  public.ig_delete_flow(uuid,uuid),
  public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) to service_role;
commit;
