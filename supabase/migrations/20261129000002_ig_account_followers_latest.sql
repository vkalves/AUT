begin;

-- Latest follower count per account, used by the flow builder to offer only
-- accounts above the Reels Teste threshold. `security_invoker` keeps the base
-- table RLS in force, so each user only sees their own accounts.
create or replace view public.ig_account_followers_latest
with (security_invoker = true) as
select distinct on (account_id)
  account_id,
  user_id,
  followers_count,
  day
from public.ig_account_metrics_daily
order by account_id, day desc;

revoke all on public.ig_account_followers_latest from public, anon, authenticated;
grant select on public.ig_account_followers_latest to authenticated;
grant select on public.ig_account_followers_latest to service_role;

commit;
