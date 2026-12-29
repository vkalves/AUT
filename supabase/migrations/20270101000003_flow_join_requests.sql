-- An invitation no longer puts accounts in the flow by itself: it asks, and the owner answers.
-- Who already takes part stays as it is.
begin;

create table if not exists public.ig_flow_join_requests (
  flow_id uuid not null references public.ig_flows(id) on delete cascade,
  account_id uuid not null references public.ig_publisher_connections(account_id) on delete cascade,
  account_owner uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  -- When the owner of the flow was told on the phone.
  noticed_at timestamptz,
  primary key (flow_id,account_id)
);
create index if not exists ig_flow_join_requests_owner on public.ig_flow_join_requests(account_owner);
create index if not exists ig_flow_join_requests_account on public.ig_flow_join_requests(account_id);
alter table public.ig_flow_join_requests enable row level security;
revoke all on public.ig_flow_join_requests from public,anon,authenticated;
grant all on public.ig_flow_join_requests to service_role;

create or replace function public.ig_request_flow_entry(p_user uuid, p_code text, p_accounts uuid[])
returns jsonb language plpgsql set search_path='' as $$
declare target jsonb; offered jsonb;
begin
  target := public.ig_flow_invite_target(p_user,p_code);
  if p_accounts is null or cardinality(p_accounts)<1 or array_position(p_accounts,null) is not null then
    raise exception 'invalid_accounts'; end if;
  -- The same check that decides who can enter, so nobody waits for an answer that cannot be yes.
  select coalesce(jsonb_agg(a),'[]'::jsonb) into offered
    from jsonb_array_elements(public.ig_flow_entry((target->>'user_id')::uuid,(target->>'id')::uuid,p_user)->'accounts') a
    where (a->>'id')::uuid=any(p_accounts);
  -- What is not theirs, or left the site, is answered as any other account that cannot enter.
  offered := offered||coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'username',null,'state','disconnected'))
    from (select distinct id from unnest(p_accounts) id) x
    where not exists(select 1 from jsonb_array_elements(offered) a where (a->>'id')::uuid=x.id)),'[]'::jsonb);
  insert into public.ig_flow_join_requests(flow_id,account_id,account_owner)
    select (target->>'id')::uuid,(a->>'id')::uuid,p_user from jsonb_array_elements(offered) a where a->>'state'='ready'
    on conflict (flow_id,account_id) do update set account_owner=excluded.account_owner,created_at=now(),noticed_at=null
      where ig_flow_join_requests.account_owner<>excluded.account_owner;
  -- "added" and "queued" are for a page still open from before this change.
  return jsonb_build_object('added',0,'queued',0,
    'requested',(select count(*) from jsonb_array_elements(offered) a where a->>'state'='ready'),
    'refused',(select coalesce(jsonb_agg(a),'[]'::jsonb) from jsonb_array_elements(offered) a where a->>'state' not in ('ready','in_flow')));
end; $$;

-- What waits for an answer: sent to this person's flows, and sent by this person.
create or replace function public.ig_flow_join_requests_of(p_user uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with waiting as (
    select r.*,f.name as flow_name,f.user_id as flow_owner,f.state as flow_state,a.username
    from public.ig_flow_join_requests r join public.ig_flows f on f.id=r.flow_id
    join public.instagram_accounts a on a.id=r.account_id and a.user_id=r.account_owner
    where (f.user_id=p_user or r.account_owner=p_user) and f.state<>'stopped'
      and not (coalesce(f.settings->'accountIds','[]'::jsonb) ? r.account_id::text)
  )
  select jsonb_build_object(
    'received',coalesce((select jsonb_agg(jsonb_build_object('flow_id',w.flow_id,'flow_name',w.flow_name,
        'account_id',w.account_id,'username',w.username,'person_id',w.account_owner,
        'person',coalesce(nullif(trim(p.display_name),''),u.email),'followers',l.followers_count,'created_at',w.created_at)
        order by w.created_at,w.username)
      from waiting w join auth.users u on u.id=w.account_owner
      left join public.profiles p on p.user_id=w.account_owner
      left join public.ig_account_followers_latest l on l.account_id=w.account_id and l.user_id=w.account_owner
      where w.flow_owner=p_user and public.avanca_account_status(w.account_owner)='approved'),'[]'::jsonb),
    'sent',coalesce((select jsonb_agg(jsonb_build_object('flow_id',w.flow_id,'flow_name',w.flow_name,
        'account_id',w.account_id,'username',w.username,'created_at',w.created_at) order by w.flow_name,w.username)
      from waiting w where w.account_owner=p_user),'[]'::jsonb));
$$;

-- The number on the menu, read with the alerts.
create or replace function public.ig_flow_requests_waiting(p_user uuid)
returns integer language sql stable set search_path='' as $$
  select count(*)::integer from public.ig_flows f join public.ig_flow_join_requests r on r.flow_id=f.id
  where f.user_id=p_user and f.state<>'stopped' and public.avanca_account_status(r.account_owner)='approved'
    and not (coalesce(f.settings->'accountIds','[]'::jsonb) ? r.account_id::text);
$$;

-- The owner says yes: the accounts enter with the plan made now, as in any other entry.
create or replace function public.ig_admit_flow(p_user uuid, p_id uuid, p_owner uuid, p_accounts uuid[], p_jobs jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare f public.ig_flows; result jsonb; back boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state not in ('active','paused','completed') then raise exception 'campaign_not_active'; end if;
  if p_accounts is null or cardinality(p_accounts)<1 or array_position(p_accounts,null) is not null then
    raise exception 'invalid_accounts'; end if;
  -- Only what that person asked for, and still offers.
  if public.avanca_account_status(p_owner)<>'approved' or exists(select 1 from unnest(p_accounts) a(id)
    where not exists(select 1 from public.ig_flow_join_requests r
      where r.flow_id=p_id and r.account_id=a.id and r.account_owner=p_owner)) then raise exception 'request_gone'; end if;
  if exists(select 1 from unnest(p_accounts) a(id) where not public.ig_flow_account_ready(p_owner,a.id)) then
    raise exception 'account_not_connected'; end if;
  insert into public.ig_flow_shared_accounts(flow_id,account_id,account_owner)
    select p_id,a.id,p_owner from unnest(p_accounts) a(id)
    on conflict (flow_id,account_id) do update set account_owner=excluded.account_owner;
  -- The queue only takes posts of an active flow. Nobody sees this state before the end.
  if f.state<>'active' then update public.ig_flows set state='active' where id=p_id; end if;
  result := public.ig_enter_flow(p_user,p_id,p_owner,p_accounts,p_jobs);
  back := f.state='paused' and f.last_error is null or (result->>'added')::integer=0;
  update public.ig_flows set state=case when back then f.state else 'active' end,
    last_error=case when back then f.last_error end where id=p_id;
  delete from public.ig_flow_join_requests where flow_id=p_id and account_id=any(p_accounts);
  return result||jsonb_build_object('state',case when back then f.state else 'active' end);
end; $$;

-- The owner says no, or the person gives up.
create or replace function public.ig_drop_flow_requests(p_user uuid, p_id uuid, p_accounts uuid[])
returns integer language plpgsql set search_path='' as $$
declare dropped integer;
begin
  delete from public.ig_flow_join_requests r using public.ig_flows f
    where f.id=r.flow_id and r.flow_id=p_id and r.account_id=any(p_accounts) and (r.account_owner=p_user or f.user_id=p_user);
  get diagnostics dropped=row_count;
  return dropped;
end; $$;

revoke all on function public.ig_request_flow_entry(uuid,text,uuid[]),public.ig_flow_join_requests_of(uuid),public.ig_flow_requests_waiting(uuid),
  public.ig_admit_flow(uuid,uuid,uuid,uuid[],jsonb),public.ig_drop_flow_requests(uuid,uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.ig_request_flow_entry(uuid,text,uuid[]),public.ig_flow_join_requests_of(uuid),public.ig_flow_requests_waiting(uuid),
  public.ig_admit_flow(uuid,uuid,uuid,uuid[],jsonb),public.ig_drop_flow_requests(uuid,uuid,uuid[]) to service_role;

commit;
