begin;

-- Milestone alerts ("this account reached 200 followers") live in the same
-- alert table as health problems, but they follow different rules:
--   * they never resolve automatically when the account recovers;
--   * they only close when the user marks them as read;
--   * they are recorded once per account, so reading one does not make it
--     reappear on the next monitor tick while the account is still above 200.

-- The old index allowed only one active alert per account, which would hide a
-- health problem behind the milestone (or block the milestone). Scoping it by
-- state lets both coexist while still preventing duplicates of the same kind.
drop index if exists public.ig_alert_active;
create unique index ig_alert_active
  on public.ig_account_alerts (account_id, state)
  where resolved_at is null;

-- One-time ledger of milestones already reached. Keeping it separate from the
-- alert row is what prevents a read milestone from being recreated.
create table if not exists public.ig_account_alert_milestones (
  account_id uuid not null references public.ig_publisher_connections(account_id) on delete cascade,
  milestone text not null,
  reached_at timestamptz not null default now(),
  primary key (account_id, milestone)
);

alter table public.ig_account_alert_milestones enable row level security;
revoke all on public.ig_account_alert_milestones from public, anon, authenticated;
grant all on public.ig_account_alert_milestones to service_role;

-- Health transitions must only touch health alerts. Otherwise a healthy check
-- would silently resolve a pending follower milestone.
create or replace function public.ig_health_alert_transition()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.state in ('healthy', 'unknown') then
    update public.ig_account_alerts
       set resolved_at = now()
     where account_id = new.account_id
       and resolved_at is null
       and state in ('reconnect', 'permissions', 'unavailable', 'temporary');

    if new.state = 'healthy' then
      update public.ig_publisher_connections
         set reconnect_required = false
       where account_id = new.account_id
         and user_id = new.user_id
         and reconnect_required;
    end if;
  else
    update public.ig_account_alerts
       set resolved_at = now()
     where account_id = new.account_id
       and resolved_at is null
       and state in ('reconnect', 'permissions', 'unavailable', 'temporary')
       and state is distinct from new.state;

    insert into public.ig_account_alerts (account_id, user_id, state)
    select new.account_id, new.user_id, new.state
     where not exists (
       select 1
         from public.ig_account_alerts a
        where a.account_id = new.account_id
          and a.resolved_at is null
          and a.state in ('reconnect', 'permissions', 'unavailable', 'temporary')
     );

    if new.state in ('reconnect', 'permissions') then
      update public.ig_publisher_connections
         set reconnect_required = true
       where account_id = new.account_id
         and user_id = new.user_id
         and not reconnect_required;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.ig_health_alert_transition() from public, anon, authenticated;
grant execute on function public.ig_health_alert_transition() to service_role;

-- Creates the milestone alert exactly once per account when the stored follower
-- count crosses 200. Works for snapshots written by the monitor worker and by
-- the analytics screen, since both upsert into ig_account_metrics_daily.
create or replace function public.ig_followers_milestone_alert()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.followers_count >= 200 then
    insert into public.ig_account_alert_milestones (account_id, milestone)
    values (new.account_id, 'followers_200')
    on conflict (account_id, milestone) do nothing;

    -- FOUND is true only when the ledger row was actually inserted, so a
    -- milestone that was already read is never recreated.
    if found then
      insert into public.ig_account_alerts (account_id, user_id, state)
      values (new.account_id, new.user_id, 'followers')
      on conflict (account_id, state) where resolved_at is null do nothing;
    end if;
  end if;

  return new;
end;
$$;

revoke all on function public.ig_followers_milestone_alert() from public, anon, authenticated;
grant execute on function public.ig_followers_milestone_alert() to service_role;

drop trigger if exists ig_followers_milestone on public.ig_account_metrics_daily;
create trigger ig_followers_milestone
after insert or update of followers_count on public.ig_account_metrics_daily
for each row
execute function public.ig_followers_milestone_alert();

-- Backfill: accounts already at or above 200 followers in their latest stored
-- snapshot get one pending milestone alert. Accounts already alerted (even if
-- read) are left alone.
insert into public.ig_account_alert_milestones (account_id, milestone)
select m.account_id, 'followers_200'
  from public.ig_account_metrics_daily m
  join (
    select account_id, max(day) as day
      from public.ig_account_metrics_daily
     group by account_id
  ) latest
    on latest.account_id = m.account_id
   and latest.day = m.day
 where m.followers_count >= 200
on conflict (account_id, milestone) do nothing;

insert into public.ig_account_alerts (account_id, user_id, state)
select l.account_id, c.user_id, 'followers'
  from public.ig_account_alert_milestones l
  join public.ig_publisher_connections c on c.account_id = l.account_id
 where l.milestone = 'followers_200'
   and not exists (
     select 1
       from public.ig_account_alerts a
      where a.account_id = l.account_id
        and a.state = 'followers'
   )
on conflict (account_id, state) where resolved_at is null do nothing;

-- Milestones are closed by reading them. Rows read before this rule existed
-- would otherwise stay active forever, so resolve them on every deploy.
update public.ig_account_alerts
   set resolved_at = coalesce(read_at, now())
 where state = 'followers'
   and resolved_at is null
   and read_at is not null;

commit;
