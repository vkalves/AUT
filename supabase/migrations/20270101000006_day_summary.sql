-- One notice at night with what happened in the day, to whoever turned the phone on.
begin;

-- No row means the usual: on, at 21h in Brazil.
create table if not exists public.avanca_push_summary (
  user_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default true,
  hour smallint not null default 21 check (hour between 0 and 23),
  time_zone text not null default 'America/Sao_Paulo',
  -- The last day told, in the time zone of the person.
  told_on date,
  tried_at timestamptz
);
alter table public.avanca_push_summary enable row level security;
revoke all on public.avanca_push_summary from public,anon,authenticated;
grant all on public.avanca_push_summary to service_role;

-- Changes only what is sent. A new hour later on the same day still waits for tomorrow.
create or replace function public.avanca_summary_set(p_user uuid, p_enabled boolean, p_hour integer, p_zone text)
returns void language sql set search_path='' as $$
  insert into public.avanca_push_summary(user_id,enabled,hour,time_zone)
    select p_user,coalesce(p_enabled,true),coalesce(p_hour,21),coalesce(p_zone,'America/Sao_Paulo')
    -- A zone the database does not know fails here, not at night for everybody.
    where (now() at time zone coalesce(p_zone,'UTC')) is not null
    on conflict (user_id) do update set enabled=coalesce(p_enabled,avanca_push_summary.enabled),
      hour=coalesce(p_hour,avanca_push_summary.hour),time_zone=coalesce(p_zone,avanca_push_summary.time_zone);
$$;

-- Whose night it is. Someone who could not be reached is tried again for three hours.
create or replace function public.avanca_summary_due(p_limit integer default 20)
returns jsonb language plpgsql set search_path='' as $$
declare result jsonb;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('avanca_summary_due',0)) then return '[]'::jsonb; end if;
  with people as (
    select d.user_id,min(d.created_at) as since,coalesce(s.time_zone,'America/Sao_Paulo') as zone,coalesce(s.hour,21) as hour,s.told_on,s.tried_at
    from public.avanca_push_devices d left join public.avanca_push_summary s using(user_id)
    where coalesce(s.enabled,true) group by d.user_id,s.time_zone,s.hour,s.told_on,s.tried_at
  ), nights as (
    select *,(now() at time zone zone)::date as today,
      ((now() at time zone zone)::date+make_interval(hours=>hour)) at time zone zone as moment from people
  ), chosen as materialized (
    select * from nights where now()>=moment and now()<moment+interval '3 hours'
      -- Turned on after the time of today: the first one comes tomorrow.
      and since<moment and told_on is distinct from today
      and coalesce(tried_at,'-infinity')<=now()-interval '10 minutes'
      and public.avanca_account_status(user_id)='approved'
    order by moment,user_id limit p_limit
  ), tried as (
    insert into public.avanca_push_summary(user_id,tried_at) select user_id,now() from chosen
    on conflict (user_id) do update set tried_at=now()
  )
  select coalesce(jsonb_agg(jsonb_build_object('user_id',c.user_id,'day',c.today,
    'published',day.published,'failed',day.failed,'uncertain',day.uncertain,
    'stopped',(select coalesce(jsonb_agg(x.username order by x.username),'[]'::jsonb) from (
      select a.username from public.ig_publisher_connections k join public.instagram_accounts a on a.id=k.account_id and a.user_id=k.user_id
      left join public.ig_account_health h on h.account_id=k.account_id
      where k.user_id=c.user_id and not k.paused and (k.reconnect_required or h.state in ('reconnect','permissions','unavailable'))
      union select r.username from public.ig_restricted_accounts(c.user_id) r) x),
    'devices',(select jsonb_agg(jsonb_build_object('id',d.id,'endpoint',d.endpoint,'p256dh',d.p256dh,'auth',d.auth))
      from public.avanca_push_devices d where d.user_id=c.user_id))),'[]'::jsonb) into result
  from chosen c cross join lateral (
    -- The same day as the Dashboard: a failure belongs to when it should have gone out.
    select count(*) filter(where j.status='published') as published,
      count(*) filter(where j.status='failed') as failed,count(*) filter(where j.status='uncertain') as uncertain
    from public.ig_publication_jobs j
    where j.user_id=c.user_id and ((j.status='published' and j.published_at>=c.today::timestamp at time zone c.zone)
      or (j.status in ('failed','uncertain') and j.scheduled_at>=c.today::timestamp at time zone c.zone and j.scheduled_at<=now()))
  ) day;
  return result;
end; $$;

revoke all on function public.avanca_summary_set(uuid,boolean,integer,text),public.avanca_summary_due(integer) from public,anon,authenticated;
grant execute on function public.avanca_summary_set(uuid,boolean,integer,text),public.avanca_summary_due(integer) to service_role;

commit;
