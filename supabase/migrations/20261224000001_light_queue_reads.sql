-- What an open screen asks for every few seconds, without sending the whole queue.
-- Safe to run again: every AWS deploy replays the migrations.

-- Totals of the whole queue, plus the same numbers for each account: the screen
-- only loads the first rows of each list and cannot count an account by itself.
create or replace function public.ig_queue_counts(p_user uuid, p_since timestamptz)
returns jsonb language sql stable set search_path='' as $$
  with by_account as (
    select account_id,
      count(*) filter(where status in ('scheduled','processing')) as scheduled,
      count(*) filter(where status in ('scheduled','processing')
        and scheduled_at>=p_since and scheduled_at<p_since+interval '1 day') as scheduled_today,
      count(*) filter(where status='published') as published,
      count(*) filter(where status='published' and published_at>=p_since) as published_today,
      count(*) filter(where status='published' and published_at>=now()-interval '30 days') as published_month,
      count(*) filter(where status in ('failed','uncertain')) as failed,
      count(*) filter(where status='cancelled') as cancelled,
      max(published_at) filter(where status='published') as last_published_at
    from public.ig_publication_jobs where user_id=p_user group by account_id
  )
  select jsonb_build_object(
    'scheduled', coalesce(sum(scheduled),0),
    'scheduled_today', coalesce(sum(scheduled_today),0),
    'queued_accounts', count(*) filter(where scheduled>0),
    'published', coalesce(sum(published),0),
    'published_today', coalesce(sum(published_today),0),
    'failed', coalesce(sum(failed),0),
    'cancelled', coalesce(sum(cancelled),0),
    'accounts', coalesce(jsonb_object_agg(account_id::text, jsonb_build_object(
      'scheduled', scheduled, 'published_today', published_today, 'published_month', published_month,
      'failed', failed, 'last_published_at', last_published_at)) filter(where account_id is not null), '{}'::jsonb))
  from by_account;
$$;
revoke all on function public.ig_queue_counts(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.ig_queue_counts(uuid,timestamptz) to service_role;

-- The "flows" half of ig_campaign_report. The other half has one row for each
-- video in each account and is only read when that table is open.
create or replace function public.ig_campaign_totals(p_user uuid)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object('flows', coalesce((select jsonb_agg(x) from (
    select f.id,
      count(j.id) filter(where j.status='published') as published,
      count(j.id) filter(where j.status in ('scheduled','processing')) as pending,
      count(j.id) filter(where j.status in ('failed','uncertain')) as review
    from public.ig_flows f left join public.ig_publication_jobs j on j.flow_id=f.id
    where f.user_id=p_user group by f.id) x), '[]'::jsonb));
$$;
revoke all on function public.ig_campaign_totals(uuid) from public,anon,authenticated;
grant execute on function public.ig_campaign_totals(uuid) to service_role;
