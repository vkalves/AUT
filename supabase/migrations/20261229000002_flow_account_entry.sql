-- Accounts that join an active flow get their own queue, planned by the publisher
-- with the same rules as a new flow, instead of a copy of another account's queue.
--
-- ig_add_flow_accounts and the three-argument ig_accept_flow_invite stay for the
-- publisher version still running while this deploy finishes. ig_sync_flow_accounts
-- remains the one that divides the videos of split flows.

-- What the publisher needs to plan an entry: who can join, the rhythm of the flow and
-- what each account already posted. Media are positions in settings.mediaIds.
create or replace function public.ig_flow_entry(p_user uuid, p_id uuid, p_owner uuid)
returns jsonb language sql stable set search_path='' as $$
  with f as materialized (
    select * from public.ig_flows where id=p_id and user_id=p_user
  ), media as materialized (
    select m.url,(x.pos-1)::integer as pos
    from f cross join lateral jsonb_array_elements_text(f.settings->'mediaIds') with ordinality x(id,pos)
    join public.ig_flow_library m on m.id::text=x.id and m.user_id=p_user and not m.retired
  ), queue as materialized (
    select q.account_id,q.media_urls[1] as url,coalesce(q.flow_base_at,q.scheduled_at) as base_at,
      q.scheduled_at>=now() as upcoming,q.container_id is null as movable
    from public.ig_publication_jobs q join f on q.flow_id=f.id
    where q.user_id=p_user and q.status='scheduled' and not q.publish_started
  ), guide as (
    select account_id from queue where upcoming group by account_id order by count(*) desc,account_id limit 1
  ), longest as (
    -- Late videos count too: they are still owed when an account stops working.
    select account_id from queue group by account_id order by count(distinct url) desc,account_id limit 1
  ), candidates as materialized (
    select a.id,a.username,
      case
        when f.settings->'accountIds' ? a.id::text then 'in_flow'
        when c.account_id is null then 'disconnected'
        when c.paused then 'paused'
        when h.state='permissions' then 'permissions'
        when c.reconnect_required or c.token_expires_at<=now() then 'reconnect'
        when h.state in ('reconnect','unavailable') then h.state
        when f.settings->>'trialReels'='true' and coalesce(l.followers_count,0)<=200 then 'followers'
        else 'ready' end as state
    from f join public.instagram_accounts a on a.user_id=p_owner
    left join public.ig_publisher_connections c on c.account_id=a.id and c.user_id=p_owner
    left join public.ig_account_health h on h.account_id=a.id and h.user_id=p_owner
    left join public.ig_account_followers_latest l on l.account_id=a.id and l.user_id=p_owner
  ), past as materialized (
    select j.account_id,coalesce(j.flow_id=p_id,false) as here,j.flow_cycle,j.status,j.media_urls,
      coalesce(j.flow_base_at,j.scheduled_at) as base_at,
      max(j.flow_cycle) filter(where j.flow_id=p_id) over(partition by j.account_id) as last_cycle
    from public.ig_publication_jobs j join candidates c on c.id=j.account_id and c.state='ready'
    where j.user_id=p_user and (j.flow_id=p_id
      or ((select coalesce((settings->>'avoidReuse')::boolean,false) from f)
        and j.status in ('scheduled','processing','published','uncertain')))
  ), totals as (
    select account_id,max(last_cycle) as cycle,
      count(*) filter(where here and status in ('processing','published','uncertain')) as total,
      max(base_at) filter(where here and status in ('processing','published','uncertain')) as base_at
    from past group by account_id
  ), seen as (
    select p.account_id,
      -- Already posted in the turn of the media this account was on.
      jsonb_agg(distinct m.pos) filter(where p.here
        and p.status in ('processing','published','uncertain') and p.flow_cycle=p.last_cycle) as done,
      -- Never offered: it failed here, or another flow used it and reuse is off.
      jsonb_agg(distinct m.pos) filter(where not p.here or p.status in ('failed','uncertain')) as blocked
    from past p cross join lateral unnest(p.media_urls) u(url) join media m on m.url=u.url
    group by p.account_id
  ), history as (
    select t.account_id,jsonb_build_object('cycle',t.cycle,'total',t.total,'base_at',t.base_at,
      'done',coalesce(s.done,'[]'::jsonb),'blocked',coalesce(s.blocked,'[]'::jsonb)) as item
    from totals t left join seen s using(account_id)
  )
  select jsonb_build_object(
    'state',f.state,'cycle',f.cycle,'settings',f.settings,'revision',md5(f.settings::text),
    'next_base',(select min(q.base_at) from queue q join guide using(account_id) where q.upcoming),
    'remaining',coalesce((select jsonb_agg(distinct m.pos) from queue q join longest using(account_id) join media m using(url)),'[]'::jsonb),
    'movable',(select count(*) from queue where upcoming and movable),
    'accounts',coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'username',c.username,'state',c.state)
      order by c.username,c.id) from candidates c),'[]'::jsonb),
    'history',coalesce((select jsonb_object_agg(h.account_id,h.item) from history h),'{}'::jsonb))
  from f;
$$;

-- Adds the accounts and their planned queues in one step. p_jobs is a staged plan plus
-- "revision" (the settings it was planned for) and "cycles" (the turn of each account).
create or replace function public.ig_enter_flow(p_user uuid, p_id uuid, p_owner uuid, p_accounts uuid[], p_jobs jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  additions uuid[];
  queued integer;
  first_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state<>'active' then raise exception 'campaign_not_active'; end if;
  if p_accounts is null or cardinality(p_accounts)<1 or array_position(p_accounts,null) is not null then
    raise exception 'invalid_accounts'; end if;
  select coalesce(array_agg(id order by first_pos),'{}'::uuid[]) into additions from (
    select id,min(pos) as first_pos from unnest(p_accounts) with ordinality ids(id,pos)
    where not (f.settings->'accountIds' ? id::text) group by id
  ) fresh;
  if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0,'first_at',null); end if;
  if md5(f.settings::text) is distinct from p_jobs->>'revision' then raise exception 'flow_changed'; end if;

  if f.settings->>'distribution'='split' then
    perform public.ig_sync_flow_accounts(p_user,p_id,additions,p_owner);
  else
    if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then
      raise exception 'account_not_connected'; end if;
    -- Every account that joins has something to post, and nobody else is touched.
    if exists(select unnest(additions) except select (j->>'account_id')::uuid from public.ig_flow_job_inputs(p_user,p_jobs) j)
      or exists(select (j->>'account_id')::uuid from public.ig_flow_job_inputs(p_user,p_jobs) j except select unnest(additions)) then
      raise exception 'flow_changed'; end if;
    if exists(select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j where jsonb_array_length(j->'media_urls')<>1
      or not exists(select 1 from public.ig_flow_library m
        where m.user_id=p_user and not m.retired and f.settings->'mediaIds' ? m.id::text and m.url=j->'media_urls'->>0)
      or (nullif(j->>'cover_url','') is not null and not exists(select 1 from public.ig_flow_library m
        where m.user_id=p_user and not m.retired and m.id::text=f.settings->>'coverId' and m.url=j->>'cover_url')))
      then raise exception 'invalid_media_owner'; end if;
    -- The plan already starts at the chosen time: a skip left from an earlier stay is over.
    update public.ig_flows set settings=jsonb_set(settings,'{accountIds}',(settings->'accountIds')||to_jsonb(additions))
        || case when settings ? '_entrySkipAccountIds' then jsonb_build_object('_entrySkipAccountIds',
          (settings->'_entrySkipAccountIds')-additions::text[]) else '{}'::jsonb end,
      cycle=greatest(cycle,coalesce((select max(value::integer) from jsonb_each_text(p_jobs->'cycles')),1)) where id=p_id;
    insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,
      flow_id,cover_url,flow_cycle,shared_account_owner,flow_base_at)
    select (j->>'id')::uuid,p_user,(j->>'account_id')::uuid,j->>'caption',j->>'format',array[j->'media_urls'->>0],
      (j->>'scheduled_at')::timestamptz,p_id,nullif(j->>'cover_url',''),
      coalesce((p_jobs->'cycles'->>(j->>'account_id'))::integer,f.cycle),nullif(p_owner,p_user),(j->>'flow_base_at')::timestamptz
    from public.ig_flow_job_inputs(p_user,p_jobs) j;
  end if;

  select count(*),min(coalesce(flow_base_at,scheduled_at)) into queued,first_at from public.ig_publication_jobs
    where flow_id=p_id and user_id=p_user and account_id=any(additions) and status='scheduled';
  return jsonb_build_object('added',cardinality(additions),'queued',queued,'first_at',first_at);
end; $$;

-- The flow behind an invitation, to plan the entry of the person who received it.
create or replace function public.ig_flow_invite_target(p_user uuid, p_code text)
returns jsonb language plpgsql stable set search_path='' as $$
declare target jsonb;
begin
  select jsonb_build_object('id',f.id,'user_id',f.user_id) into target
  from public.ig_flow_invites i join public.ig_flows f on f.id=i.flow_id
  where i.code_hash=sha256(convert_to(p_code,'UTF8')) and i.expires_at>now()
    and f.state='active' and f.user_id<>p_user;
  if target is null then raise exception 'invalid_flow_invite'; end if;
  return target;
end; $$;

create or replace function public.ig_join_flow(p_user uuid, p_code text, p_accounts uuid[], p_jobs jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare f public.ig_flows; target jsonb;
begin
  target := public.ig_flow_invite_target(p_user,p_code);
  -- Same lock order as every other change to the flow; then check the invitation again.
  perform pg_advisory_xact_lock(hashtextextended(target->>'user_id',0));
  select * into f from public.ig_flows where id=(target->>'id')::uuid for update;
  if not found or f.state<>'active' or not exists(select 1 from public.ig_flow_invites
    where flow_id=f.id and code_hash=sha256(convert_to(p_code,'UTF8')) and expires_at>now())
    then raise exception 'invalid_flow_invite'; end if;
  if p_accounts is null or cardinality(p_accounts)<1 or array_position(p_accounts,null) is not null then
    raise exception 'invalid_accounts'; end if;
  -- Only accounts of the person who accepts.
  if exists(select 1 from unnest(p_accounts) a(id) where not public.ig_flow_account_ready(p_user,a.id)) then
    raise exception 'account_not_connected'; end if;
  insert into public.ig_flow_shared_accounts(flow_id,account_id,account_owner)
    select f.id,a.id,p_user from unnest(p_accounts) a(id) on conflict do nothing;
  return public.ig_enter_flow(f.user_id,f.id,p_user,p_accounts,p_jobs);
end; $$;

revoke all on function public.ig_flow_entry(uuid,uuid,uuid),
  public.ig_enter_flow(uuid,uuid,uuid,uuid[],jsonb),
  public.ig_flow_invite_target(uuid,text),
  public.ig_join_flow(uuid,text,uuid[],jsonb) from public,anon,authenticated;
grant execute on function public.ig_flow_entry(uuid,uuid,uuid),
  public.ig_enter_flow(uuid,uuid,uuid,uuid[],jsonb),
  public.ig_flow_invite_target(uuid,text),
  public.ig_join_flow(uuid,text,uuid[],jsonb) to service_role;
