-- Tells people on the phone when an account stops, when Instagram restricts one, and when
-- somebody asks to enter their flow. The site only keeps the address of each device.
begin;

create table if not exists public.avanca_push_devices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  created_at timestamptz not null default now(),
  -- The last attempt, which also spaces one notice from the next.
  tried_at timestamptz
);
create index if not exists avanca_push_devices_user on public.avanca_push_devices(user_id);
-- What was already told, so the same problem does not ring twice.
create table if not exists public.avanca_push_told (
  account_id uuid not null references public.instagram_accounts(id) on delete cascade,
  kind text not null check (kind in ('stopped','restricted')),
  told_at timestamptz not null default now(),
  primary key (account_id,kind)
);
alter table public.avanca_push_devices enable row level security;
alter table public.avanca_push_told enable row level security;
revoke all on public.avanca_push_devices,public.avanca_push_told from public,anon,authenticated;
grant all on public.avanca_push_devices,public.avanca_push_told to service_role;

-- When Instagram began to refuse this account. It ends with the next post that goes out.
alter table public.ig_publisher_connections add column if not exists restricted_at timestamptz;
update public.ig_publisher_connections c set restricted_at=now()
  where c.restricted_at is null and c.publish_retry_at>now() and exists(select 1 from public.ig_publication_jobs j
    where j.account_id=c.account_id and j.status='scheduled' and j.error_code='account_restricted');

create or replace function public.ig_posted_since(p_account uuid, p_at timestamptz)
returns boolean language sql stable set search_path='' as $$
  select exists(select 1 from public.ig_publication_jobs j where j.account_id=p_account and j.status='published' and j.published_at>p_at);
$$;

-- Instagram refused the account, not the video: hold it, and remember when this began.
create or replace function public.ig_account_restricted(p_account uuid, p_retry_at timestamptz)
returns void language sql set search_path='' as $$
  update public.ig_publisher_connections c set publish_retry_at=p_retry_at,
    restricted_at=case when c.restricted_at is null or public.ig_posted_since(c.account_id,c.restricted_at) then now() else c.restricted_at end
  where c.account_id=p_account;
$$;

-- The accounts Instagram is refusing now.
create or replace function public.ig_restricted_accounts(p_user uuid)
returns table(account_id uuid, username text, restricted_at timestamptz) language sql stable set search_path='' as $$
  select c.account_id,a.username,c.restricted_at from public.ig_publisher_connections c
  join public.instagram_accounts a on a.id=c.account_id and a.user_id=c.user_id
  where c.user_id=p_user and not c.paused and c.restricted_at is not null and c.publish_retry_at>now()
    and not public.ig_posted_since(c.account_id,c.restricted_at)
  order by a.username;
$$;

-- The pair of keys that identifies this site to Google, Apple, Mozilla and Microsoft.
-- Created by the server on first use; the first one saved is the one everybody gets.
create or replace function public.avanca_push_key(p_new text default null)
returns text language plpgsql security definer set search_path='' as $$
declare saved text;
begin
  select decrypted_secret into saved from vault.decrypted_secrets where name='avanca_push_key';
  if saved is null and p_new is not null then
    perform pg_advisory_xact_lock(hashtextextended('avanca_push_key',0));
    select decrypted_secret into saved from vault.decrypted_secrets where name='avanca_push_key';
    if saved is null then perform vault.create_secret(p_new,'avanca_push_key'); saved := p_new; end if;
  end if;
  return saved;
end; $$;

create or replace function public.avanca_push_register(p_user uuid, p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql set search_path='' as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  -- One browser, one person: whoever turned it on last.
  insert into public.avanca_push_devices(user_id,endpoint,p256dh,auth) values(p_user,p_endpoint,p_p256dh,p_auth)
    on conflict (endpoint) do update set user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,
      created_at=case when avanca_push_devices.user_id=excluded.user_id then avanca_push_devices.created_at else now() end;
  delete from public.avanca_push_devices where id in (
    select id from public.avanca_push_devices where user_id=p_user order by created_at desc,id offset 10);
end; $$;

-- Who has something new to know. Problems from before the phone was turned on stay on the site.
create or replace function public.avanca_push_due(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('avanca_push_due',0)) then return '[]'::jsonb; end if;
  with people as (
    select d.user_id,min(d.created_at) as since,max(d.tried_at) as tried from public.avanca_push_devices d
    group by d.user_id having coalesce(max(d.tried_at),'-infinity')<=now()-interval '10 minutes'
  ), news as (
    select p.user_id,a.created_at as at,jsonb_build_object('kind','stopped','state',a.state,'account_id',a.account_id,'username',i.username) as item
    from people p join public.ig_account_alerts a on a.user_id=p.user_id
    join public.instagram_accounts i on i.id=a.account_id and i.user_id=p.user_id
    join public.ig_publisher_connections c on c.account_id=a.account_id and c.user_id=p.user_id and not c.paused
    left join public.avanca_push_told t on t.account_id=a.account_id and t.kind='stopped'
    where a.state in ('reconnect','permissions','unavailable') and a.resolved_at is null and a.read_at is null and a.created_at>p.since
      -- An account that comes and goes rings again only after a while.
      and (t.told_at is null or (t.told_at<a.created_at and t.told_at<now()-interval '3 hours'))
    union all
    select p.user_id,r.restricted_at,jsonb_build_object('kind','restricted','account_id',r.account_id,'username',r.username)
    from people p cross join lateral public.ig_restricted_accounts(p.user_id) r
    left join public.avanca_push_told t on t.account_id=r.account_id and t.kind='restricted'
    where r.restricted_at>p.since and (t.told_at is null or t.told_at<r.restricted_at)
    union all
    select p.user_id,r.created_at,jsonb_build_object('kind','request','account_id',r.account_id,'username',i.username,
      'flow_id',f.id,'flow_name',f.name,'person',coalesce(nullif(trim(who.display_name),''),u.email))
    from people p join public.ig_flows f on f.user_id=p.user_id and f.state<>'stopped'
    join public.ig_flow_join_requests r on r.flow_id=f.id and r.noticed_at is null
    join public.instagram_accounts i on i.id=r.account_id and i.user_id=r.account_owner
    join auth.users u on u.id=r.account_owner left join public.profiles who on who.user_id=r.account_owner
    where public.avanca_account_status(r.account_owner)='approved'
  ), chosen as (
    select n.user_id,jsonb_agg(n.item order by n.at,n.item->>'username') as events
    from news n where public.avanca_account_status(n.user_id)='approved'
    group by n.user_id order by min(n.at) limit p_limit
  ), tried as (
    update public.avanca_push_devices d set tried_at=now() from chosen c where d.user_id=c.user_id
    returning d.user_id,d.id,d.endpoint,d.p256dh,d.auth
  )
  select coalesce(jsonb_agg(jsonb_build_object('user_id',c.user_id,'events',c.events,'devices',
    (select jsonb_agg(jsonb_build_object('id',t.id,'endpoint',t.endpoint,'p256dh',t.p256dh,'auth',t.auth)) from tried t where t.user_id=c.user_id))),'[]'::jsonb)
    into result from chosen c;
  return result;
end; $$;

-- A phone got it: these events do not ring again.
create or replace function public.avanca_push_done(p_user uuid, p_events jsonb)
returns void language plpgsql set search_path='' as $$
begin
  insert into public.avanca_push_told(account_id,kind)
    select distinct i.id,e->>'kind' from jsonb_array_elements(p_events) e
    join public.instagram_accounts i on i.id=(e->>'account_id')::uuid and i.user_id=p_user
    where e->>'kind' in ('stopped','restricted')
    on conflict (account_id,kind) do update set told_at=now();
  update public.ig_flow_join_requests r set noticed_at=now() from jsonb_array_elements(p_events) e,public.ig_flows f
    where e->>'kind'='request' and r.flow_id=(e->>'flow_id')::uuid and r.account_id=(e->>'account_id')::uuid
      and f.id=r.flow_id and f.user_id=p_user;
end; $$;

revoke all on function public.ig_posted_since(uuid,timestamptz),public.ig_account_restricted(uuid,timestamptz),public.ig_restricted_accounts(uuid),
  public.avanca_push_key(text),public.avanca_push_register(uuid,text,text,text),public.avanca_push_due(integer),
  public.avanca_push_done(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ig_posted_since(uuid,timestamptz),public.ig_account_restricted(uuid,timestamptz),public.ig_restricted_accounts(uuid),
  public.avanca_push_key(text),public.avanca_push_register(uuid,text,text,text),public.avanca_push_due(integer),
  public.avanca_push_done(uuid,jsonb) to service_role;

commit;
