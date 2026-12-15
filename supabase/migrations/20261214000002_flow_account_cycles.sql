begin;

-- A plan is valid for just one snapshot of a campaign. The public cycle
-- number is the highest account cycle, so it isn't a unique lock token.
alter table public.ig_flows
  add column if not exists plan_token uuid,
  add column if not exists last_plan_at timestamptz;
create index if not exists ig_jobs_pending_flow_account
  on public.ig_publication_jobs(flow_id,account_id) where status in ('scheduled','processing');
create index if not exists ig_jobs_account_cycle
  on public.ig_publication_jobs(flow_id,account_id,flow_cycle desc);

create or replace function public.ig_invalidate_flow_plan()
returns trigger language plpgsql set search_path='' as $$
begin
  if old.state is distinct from new.state or old.settings is distinct from new.settings then
    new.plan_token := null;
  end if;
  return new;
end;
$$;
drop trigger if exists ig_invalidate_flow_plan on public.ig_flows;
create trigger ig_invalidate_flow_plan before update of settings,state on public.ig_flows
  for each row execute function public.ig_invalidate_flow_plan();

create or replace function public.ig_flow_idle_accounts(f public.ig_flows)
returns setof uuid language sql stable set search_path='' as $$
  select ids.id::uuid from jsonb_array_elements_text(f.settings->'accountIds') with ordinality ids(id,pos)
  where (f.settings->>'distribution' is distinct from 'split'
         or ids.pos<=jsonb_array_length(f.settings->'mediaIds'))
    and public.ig_flow_destination_ready(f.user_id,f.id,ids.id::uuid)
    and not exists(select 1 from public.ig_publication_jobs j
      where j.flow_id=f.id and j.account_id=ids.id::uuid and j.status in ('scheduled','processing'));
$$;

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
 -- Rotate the five planning slots even when an older campaign cannot
 -- prepare media. Workers only refill destinations that have drained.
 return query
 with due as (
   select f.id from public.ig_flows f
   where f.state='active' and f.settings->>'repeat'='loop'
     and exists(select 1 from public.ig_flow_idle_accounts(f))
   order by f.last_plan_at nulls first,f.created_at,f.id for update skip locked limit 5
 )
 update public.ig_flows f set last_plan_at=clock_timestamp(),plan_token=gen_random_uuid()
 from due where f.id=due.id returning f.*;
end;
$function$;

create or replace function public.ig_flow_runtime(p_user uuid,p_id uuid)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object(
   'available',coalesce((select jsonb_agg(a.id) from public.ig_flow_idle_accounts(f) a(id)),'[]'::jsonb),
   'excluded',coalesce((select jsonb_agg(x) from (
     select distinct j.account_id,u.url from public.ig_publication_jobs j
     cross join lateral unnest(j.media_urls) u(url)
     where j.flow_id=f.id and j.user_id=p_user and j.status in ('failed','uncertain')
   ) x),'[]'::jsonb))
 from public.ig_flows f where f.id=p_id and f.user_id=p_user and f.state='active';
$$;

-- An exhausted account must not pause other accounts with queued videos.
create or replace function public.ig_flow_plan_failed(p_user uuid,p_id uuid,p_token uuid,p_reason text)
returns void language plpgsql set search_path='' as $$
begin
  perform 1 from public.ig_flows where id=p_id and user_id=p_user and plan_token=p_token
    and state='active' for update;
  if not found or p_reason is null or p_reason not in ('no_available_media','campaign_needs_review') then return; end if;
  if exists(select 1 from public.ig_publication_jobs j
     where j.flow_id=p_id and j.status in ('scheduled','processing'))
     or (p_reason='no_available_media' and exists(
       select 1 from public.ig_publication_jobs j
       where j.flow_id=p_id and j.status='uncertain' and j.publish_started and j.container_id is not null))
     or (p_reason='no_available_media' and exists(
       select 1 from public.ig_flows f cross join lateral jsonb_array_elements_text(f.settings->'accountIds') a(id)
       where f.id=p_id and public.ig_flow_destination_authorized(p_user,p_id,a.id::uuid)
         and not public.ig_flow_destination_ready(p_user,p_id,a.id::uuid))) then
    update public.ig_flows set plan_token=null where id=p_id;
  else
    update public.ig_flows set plan_token=null,state='paused',last_error=p_reason where id=p_id;
  end if;
end;
$$;

create or replace function public.ig_append_flow_cycle(p_user uuid,p_id uuid,p_cycle integer,p_jobs jsonb)
returns boolean language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  destinations uuid[];
  new_cycle integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found or f.state<>'active' or f.cycle<>p_cycle or f.settings->>'repeat' is distinct from 'loop'
     or f.plan_token is null or f.plan_token::text is distinct from p_jobs->>'plan_token' then return false; end if;

  select array_agg(distinct (j->>'account_id')::uuid) into destinations
    from public.ig_flow_job_inputs(p_user,p_jobs) j;
  if destinations is null then raise exception 'invalid_media'; end if;
  if exists(select unnest(destinations) except select * from public.ig_flow_idle_accounts(f)) then return false; end if;
  if exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j
    where public.ig_flow_media_skipped(p_id,(j->>'account_id')::uuid,array(select jsonb_array_elements_text(j->'media_urls'))))
    then return false; end if;
  if exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j where
    not exists(select 1 from public.ig_flow_library m
      where m.user_id=p_user and not m.retired and f.settings->'mediaIds' ? m.id::text and m.url=j->'media_urls'->>0)
    or (nullif(j->>'cover_url','') is not null and not exists(select 1 from public.ig_flow_library m
      where m.user_id=p_user and not m.retired and m.id::text=f.settings->>'coverId' and m.url=j->>'cover_url')))
    then raise exception 'invalid_media_owner'; end if;

  with cycles as materialized (
    select d.account_id,coalesce((select max(q.flow_cycle) from public.ig_publication_jobs q
      where q.flow_id=p_id and q.account_id=d.account_id),0)+1 as next_cycle,
      nullif(c.user_id,p_user) as shared_owner
    from unnest(destinations) d(account_id) join public.ig_publisher_connections c using(account_id)
  ), planned as (
    select j, (j->>'account_id')::uuid as account_id,
      coalesce(j->>'flow_base_at',j->>'scheduled_at')::timestamptz as base_at
    from public.ig_flow_job_inputs(p_user,p_jobs) j
  ), ordered as (
    select *,coalesce(f.settings->'_entrySkipAccountIds','[]'::jsonb) ? account_id::text
      and base_at=min(base_at) over(partition by account_id) as skip_entry from planned
  ), inserted as (
    insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,
      flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
    select (j->>'id')::uuid,p_user,account_id,j->>'caption',j->>'format',
      array(select jsonb_array_elements_text(j->'media_urls')),(j->>'scheduled_at')::timestamptz,
      p_id,nullif(j->>'cover_url',''),next_cycle,shared_owner,
      case when skip_entry then 'cancelled' else 'scheduled' end,
      case when skip_entry then 'flow_entry_skipped' end,base_at
    from ordered join cycles using(account_id)
    returning flow_cycle
  ) select max(flow_cycle) into new_cycle from inserted;
  update public.ig_flows set cycle=greatest(cycle,new_cycle),last_error=null,plan_token=null,
    settings=jsonb_set(settings,'{_entrySkipAccountIds}',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)-destinations::text[])
    where id=p_id;
  return true;
end;
$$;

create or replace function public.ig_control_flow(p_user uuid,p_id uuid,p_action text)
returns void language plpgsql set search_path='' as $$
declare current_state text;
begin
  if p_action is null or p_action not in ('pause','resume','stop') then raise exception 'invalid_campaign'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select state into current_state from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if p_action<>'stop' and current_state in ('stopped','completed') then raise exception 'campaign_stopped'; end if;
  update public.ig_flows set state=case p_action when 'pause' then 'paused' when 'resume' then 'active' else 'stopped' end,
    last_error=null where id=p_id;
  if p_action='stop' then
    update public.ig_publication_jobs set status='cancelled',lock_token=null,locked_at=null
      where user_id=p_user and flow_id=p_id and status in ('scheduled','processing') and not publish_started;
  end if;
end;
$$;

-- A skipped or explicitly cancelled slot advances the calendar without
-- counting as a publication. An ambiguous dispatch also consumes quota.
create or replace function public.ig_campaign_progress(p_user uuid,p_id uuid)
returns table(account_id uuid,total bigint,last_at timestamptz)
language sql set search_path='' as $$
  select j.account_id,count(*) filter(where j.status in ('published','uncertain')),
    max(coalesce(j.flow_base_at,j.published_at,j.flow_dispatch_at,j.scheduled_at))
  from public.ig_publication_jobs j where j.user_id=p_user and j.flow_id=p_id
    and (j.status in ('published','uncertain')
      or (j.status='cancelled' and j.error_code in ('flow_entry_skipped','user_cancelled')))
  group by j.account_id;
$$;

-- Enforce the same eligibility for direct creation, sync and invites.
-- A later change in follower count does not invalidate existing members.
create or replace function public.ig_check_trial_accounts()
returns trigger language plpgsql set search_path='' as $$
declare previous jsonb := '[]'::jsonb;
begin
  if new.settings->>'trialReels' is distinct from 'true' then return new; end if;
  if tg_op='UPDATE' and old.settings->>'trialReels'='true' then
    previous := old.settings->'accountIds';
  end if;
  if exists(select 1 from jsonb_array_elements_text(new.settings->'accountIds') a(id)
    where not (previous ? a.id) and not exists(
      select 1 from public.ig_publisher_connections c join public.ig_account_followers_latest fl
        on fl.account_id=c.account_id and fl.user_id=c.user_id
      where c.account_id=a.id::uuid and fl.followers_count>200))
  then raise exception 'trial_followers_required'; end if;
  return new;
end;
$$;
drop trigger if exists ig_check_trial_accounts on public.ig_flows;
create trigger ig_check_trial_accounts before insert or update of settings on public.ig_flows
  for each row execute function public.ig_check_trial_accounts();

revoke all on function public.ig_check_trial_accounts(),public.ig_control_flow(uuid,uuid,text),
  public.ig_campaign_progress(uuid,uuid),public.ig_invalidate_flow_plan(),public.ig_flow_idle_accounts(public.ig_flows),
  public.ig_flow_plan_failed(uuid,uuid,uuid,text),public.ig_campaign_due(),
  public.ig_flow_runtime(uuid,uuid),public.ig_append_flow_cycle(uuid,uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.ig_check_trial_accounts(),public.ig_control_flow(uuid,uuid,text),
  public.ig_campaign_progress(uuid,uuid),public.ig_invalidate_flow_plan(),public.ig_flow_idle_accounts(public.ig_flows),
  public.ig_flow_plan_failed(uuid,uuid,uuid,text),public.ig_campaign_due(),
  public.ig_flow_runtime(uuid,uuid),public.ig_append_flow_cycle(uuid,uuid,integer,jsonb) to service_role;
commit;
