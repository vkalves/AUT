-- Persists per-video Instagram analytics snapshots so older videos ("métricas antigas")
-- remain visible across loads and even if an account later leaves a shared flow or disconnects.
create table if not exists public.ig_video_metrics_snapshots (
  account_id uuid not null,
  media_id text not null,
  account_owner uuid not null,
  caption text not null default '',
  timestamp timestamptz,
  permalink text,
  thumbnail_url text,
  media_product_type text,
  views integer,
  likes integer,
  comments integer,
  shares integer,
  saves integer,
  reach integer,
  interactions integer,
  updated_at timestamptz not null default now(),
  primary key (account_id, media_id)
);

create index if not exists ig_video_metrics_snapshots_account_ts
  on public.ig_video_metrics_snapshots(account_id, timestamp desc);

create index if not exists ig_video_metrics_snapshots_owner
  on public.ig_video_metrics_snapshots(account_owner, account_id);

alter table public.ig_video_metrics_snapshots enable row level security;
revoke all on public.ig_video_metrics_snapshots from public, anon, authenticated;
grant select, insert, update, delete on public.ig_video_metrics_snapshots to service_role;

-- Fast index for finding accounts that previously published in an owner's shared flows.
create index if not exists ig_jobs_owner_shared_published
  on public.ig_publication_jobs(user_id, account_id, shared_account_owner)
  where shared_account_owner is not null and status = 'published';

-- Returns all shared Instagram accounts associated with a flow owner:
--   active = true  -> currently linked in ig_flow_shared_accounts
--   active = false -> previously published in the owner's flows (ig_publication_jobs)
create or replace function public.ig_list_owner_shared_accounts(p_user uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  with combined as (
    select
      s.account_id,
      s.account_owner,
      true as active
    from public.ig_flow_shared_accounts s
    join public.ig_flows f on f.id = s.flow_id
    where f.user_id = p_user
    union all
    select distinct
      j.account_id,
      j.shared_account_owner as account_owner,
      false as active
    from public.ig_publication_jobs j
    where j.user_id = p_user
      and j.shared_account_owner is not null
      and j.status = 'published'
  ),
  dedup as (
    select
      account_id,
      (array_agg(account_owner order by active desc))[1] as account_owner,
      bool_or(active) as active
    from combined
    group by account_id
  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object(
        'account_id', account_id,
        'account_owner', account_owner,
        'active', active
      )
    ),
    '[]'::jsonb
  )
  from dedup;
$$;

revoke execute on function public.ig_list_owner_shared_accounts(uuid) from public, anon, authenticated;
grant execute on function public.ig_list_owner_shared_accounts(uuid) to service_role;
