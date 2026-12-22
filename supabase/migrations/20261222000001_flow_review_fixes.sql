begin;

-- 1. A flow keeps the videos of an account that is only temporarily unavailable
-- (reconnection, pause, token or health). Claims already wait for the account to
-- recover, so queuing is safe; before this, one such account made "add media"
-- fail for every account. Posts outside a flow still require a live connection.
create or replace function public.ig_require_live_connection()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.status not in ('scheduled','processing') then return new; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(new.user_id::text,0));
  if new.status='scheduled' and new.flow_id is not null
     and public.ig_flow_destination_authorized(new.user_id,new.flow_id,new.account_id)
     and exists(select 1 from public.ig_publisher_connections c
       where c.account_id=new.account_id and c.user_id=coalesce(new.shared_account_owner,new.user_id)) then
    return new;
  end if;
  if not exists(select 1 from public.ig_publisher_connections c where c.account_id=new.account_id and c.user_id=coalesce(new.shared_account_owner,new.user_id) and not c.reconnect_required) then
    raise exception 'account_not_connected';
  end if;
  if new.shared_account_owner is not null and not public.ig_flow_destination_ready(new.user_id,new.flow_id,new.account_id) then
    raise exception 'account_not_connected';
  end if;
  return new;
end; $$;

-- 2. GAP is measured between planned times. Measuring the full GAP from the last
-- confirmation added Meta's processing time to every post and pinned the random
-- delay at its maximum. A delivery that was really late still holds the next one
-- for the full GAP, so a recovered queue never bursts.
create or replace function public.ig_flow_job_due(j public.ig_publication_jobs, cfg jsonb)
returns boolean language plpgsql stable set search_path='' as $function$
declare
  last_delivery timestamptz;
  last_planned timestamptz;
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

  select coalesce(p.published_at,p.flow_dispatch_at,p.locked_at),coalesce(p.flow_base_at,p.scheduled_at)
    into last_delivery,last_planned
    from public.ig_publication_jobs p where p.account_id=j.account_id and p.flow_id=j.flow_id
    and p.status in ('published','uncertain')
    order by coalesce(p.published_at,p.flow_dispatch_at,p.locked_at) desc nulls last limit 1;
  if last_delivery is null then return true; end if;
  spacing := make_interval(secs=>60 * case when cfg->>'schedule'='slots' then 3
    else greatest(3,(cfg->>'gapMinutes')::double precision) end);
  -- On time means within the 15 minute draw plus 10 minutes of processing. The
  -- planned times then set the cadence, with a floor of two thirds of the GAP
  -- (never more than 15 minutes short of it).
  if last_planned is null or last_delivery <= last_planned + interval '25 minutes' then
    spacing := greatest(interval '3 minutes', spacing - least(interval '15 minutes', spacing / 3));
  end if;
  -- The rest between batches is never shortened.
  rest := coalesce((cfg->>'restMinutes')::double precision,0);
  batch := greatest(1,coalesce((cfg->>'batchSize')::integer,500));
  if rest>0 and (select count(*)%batch=0 from public.ig_publication_jobs p
    where p.flow_id=j.flow_id and p.account_id=j.account_id and p.status in ('published','uncertain'))
    then spacing := spacing + make_interval(secs=>rest*60); end if;
  return last_delivery+spacing<=now();
end;
$function$;

-- 3. In a split flow every video belongs to one account. An account that joins
-- later takes over part of the videos that have not started yet, instead of
-- receiving a copy of another account's queue.
create or replace function public.ig_sync_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[], p_account_owner uuid)
returns jsonb language plpgsql set search_path='' as $function$
declare f public.ig_flows; combined jsonb; additions uuid[]; queued integer; first_at timestamptz; split boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
 if not found then raise exception 'invalid_flow'; end if;
 if f.state<>'active' then raise exception 'campaign_not_active'; end if;
 if p_accounts is null or cardinality(p_accounts) < 1 or array_position(p_accounts,null) is not null then raise exception 'invalid_accounts'; end if;
 select coalesce(array_agg(id order by first_pos),'{}'::uuid[]) into additions from (
   select id,min(pos) as first_pos from unnest(p_accounts) with ordinality ids(id,pos)
   where not(f.settings->'accountIds' @> jsonb_build_array(id::text)) group by id
 ) x;
 if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0); end if;
 if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then raise exception 'account_not_connected'; end if;
 combined:=(f.settings->'accountIds')||to_jsonb(additions);
 split:=coalesce(f.settings->>'distribution'='split',false);
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now();
 -- A split flow never records an entry skip: skipping would drop that video for every account.
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null and not split then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;

 if split then
   with movable as (
     -- Unstarted videos only: a prepared container belongs to the old account.
     select q.id,q.account_id,coalesce(q.flow_base_at,q.scheduled_at) as base_at,
       row_number() over(partition by q.account_id order by coalesce(q.flow_base_at,q.scheduled_at),q.id) as position
     from public.ig_publication_jobs q
     where q.flow_id=p_id and q.user_id=p_user and q.status='scheduled' and not q.publish_started
       and q.container_id is null and q.scheduled_at>=now()
       and f.settings->'accountIds' ? q.account_id::text
       and not exists(select 1 from unnest(additions) account(id) where
         public.ig_flow_media_skipped(p_id,account.id,q.media_urls)
         or (coalesce((f.settings->>'avoidReuse')::boolean,false) and exists(
           select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
           and prior.media_urls && q.media_urls and prior.status in ('scheduled','processing','published','uncertain')
           and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle))))
   ), slots as (
     select base_at,row_number() over(order by base_at) as n from (select distinct base_at from movable) s
   ), share as (
     -- A fair share per new account, taken from the end of the longest queues.
     select id,row_number() over(order by base_at,account_id,id)-1 as r from (
       select id,account_id,base_at from movable order by position desc,base_at desc,id
       limit (select count(*)/(jsonb_array_length(f.settings->'accountIds')+cardinality(additions))*cardinality(additions) from movable)
     ) taken
   ), removed as (
     delete from public.ig_publication_jobs q using share s
     where q.id=s.id and q.status='scheduled' and not q.publish_started and q.container_id is null
     returning q.caption,q.format,q.media_urls,q.cover_url,
       additions[(s.r % cardinality(additions))+1] as account_id, s.r / cardinality(additions) + 1 as k
   ), placed as (
     -- The new account enters on the second upcoming slot.
     select r.*,coalesce(s.base_at,(select max(base_at) from slots)) as base_at,
       60000 + floor(random()*840001)::integer as delay_ms
     from removed r left join slots s on s.n=r.k+1
   )
   insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,flow_base_at)
   select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,
     max(j.base_at+j.delay_ms*interval '1 millisecond'-j.k*interval '3 minutes')
       over(partition by j.account_id order by j.k)+j.k*interval '3 minutes',
     now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),'scheduled',j.base_at
   from placed j;
 else
   with source_account as (
   select account_id from public.ig_publication_jobs
   where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now()
   group by account_id order by count(*) desc,account_id limit 1
   ), media_templates as (
   select distinct on (format,media_urls) caption,format,media_urls,coalesce(flow_base_at,scheduled_at) as base_at,cover_url
   from public.ig_publication_jobs where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now()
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
   ), upcoming as (
   -- Identify the entry slot before filtering out previously used media.
   select *,min(base_at) over() as entry_at from templates
   ), candidates as materialized (
   select account.id as account_id,j.*,
   row_number() over(partition by account.id order by j.base_at) as position_index,
   60000 + floor(random()*840001)::integer as delay_ms
   from unnest(additions) account(id) cross join upcoming j
   where not public.ig_flow_media_skipped(p_id,account.id,j.media_urls)
   and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
   select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
   and prior.media_urls && j.media_urls and prior.status in ('scheduled','processing','published','uncertain')
   and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle)))
   )
   insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
   select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,max(j.base_at+j.delay_ms*interval '1 millisecond'-j.position_index*interval '3 minutes')
     over(partition by j.account_id order by j.base_at)+j.position_index*interval '3 minutes',now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),
   case when j.base_at=j.entry_at then 'cancelled' else 'scheduled' end,
   case when j.base_at=j.entry_at then 'flow_entry_skipped' else null end,
   j.base_at
   from candidates j;
 end if;

 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

revoke all on function public.ig_require_live_connection(),
  public.ig_flow_job_due(public.ig_publication_jobs,jsonb),
  public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.ig_require_live_connection(),
  public.ig_flow_job_due(public.ig_publication_jobs,jsonb),
  public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) to service_role;
commit;
