-- The last answer of Instagram for each account, so that opening a screen shows
-- numbers at once and does not spend the calls that publishing also needs.
-- The videos stay in ig_video_metrics_snapshots. Safe to run again.
begin;

create table if not exists public.ig_account_readings (
  account_id uuid not null,
  -- The owner, or who published in an account that has since left their flow: that
  -- person only sees their own videos of it.
  viewer_id uuid not null references auth.users(id) on delete cascade,
  entry jsonb not null,
  checked_at timestamptz not null default now(),
  primary key (account_id, viewer_id)
);
alter table public.ig_account_readings enable row level security;
revoke all on public.ig_account_readings from public, anon, authenticated;
grant select, insert, update, delete on public.ig_account_readings to service_role;

create table if not exists public.ig_published_today_readings (
  account_id uuid not null,
  -- Midnight of the day in the time zone of who asked.
  start_at timestamptz not null,
  count integer not null check (count >= 0),
  complete boolean not null,
  checked_at timestamptz not null default now(),
  primary key (account_id, start_at)
);
alter table public.ig_published_today_readings enable row level security;
revoke all on public.ig_published_today_readings from public, anon, authenticated;
grant select, insert, update, delete on public.ig_published_today_readings to service_role;

-- What Instagram last said plus what this site published after that.
create or replace function public.ig_published_today_saved(p_accounts uuid[], p_start timestamptz)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_object_agg(r.account_id, jsonb_build_object(
    'count', r.count+own.posts, 'complete', r.complete, 'checked_at', r.checked_at)), '{}'::jsonb)
  from public.ig_published_today_readings r
  cross join lateral (
    select count(*) as posts from public.ig_publication_jobs j
    where j.account_id=r.account_id and j.status='published' and j.format='Reel'
      and coalesce(j.published_at,j.flow_dispatch_at,j.locked_at)>r.checked_at
  ) own
  where r.account_id=any(p_accounts) and r.start_at=p_start;
$$;

create or replace function public.ig_save_published_today(p_account uuid, p_start timestamptz, p_count integer, p_complete boolean, p_checked_at timestamptz)
returns void language sql set search_path='' as $$
  delete from public.ig_published_today_readings where account_id=p_account and start_at<p_start-interval '2 days';
  insert into public.ig_published_today_readings(account_id,start_at,count,complete,checked_at)
    values(p_account,p_start,p_count,p_complete,p_checked_at)
    on conflict (account_id,start_at) do update set count=excluded.count,complete=excluded.complete,checked_at=excluded.checked_at;
$$;
revoke all on function public.ig_published_today_saved(uuid[],timestamptz),
  public.ig_save_published_today(uuid,timestamptz,integer,boolean,timestamptz) from public,anon,authenticated;
grant execute on function public.ig_published_today_saved(uuid[],timestamptz),
  public.ig_save_published_today(uuid,timestamptz,integer,boolean,timestamptz) to service_role;

commit;
