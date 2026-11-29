begin;

-- Account-level insight snapshots (views/likes) captured whenever analytics
-- succeeds, so the last values remain readable after the API becomes unavailable.
alter table public.ig_account_metrics_daily
  add column if not exists views bigint check (views >= 0),
  add column if not exists likes bigint check (likes >= 0),
  add column if not exists reach bigint check (reach >= 0),
  add column if not exists insights_updated_at timestamptz;

commit;
