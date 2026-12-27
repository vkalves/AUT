-- "Is my flow all right?", answered for each account of the open flows.
-- Read only. Safe to run again: every AWS deploy replays the migrations.
--
-- "state" follows ig_flow_destination_ready, the rule the robot uses before it
-- posts, and says which part of it is failing. An account of another person
-- (shared flow) only shows whether it can post, never the reason.
create or replace function public.ig_flow_health(p_user uuid)
returns jsonb language sql stable set search_path='' as $$
  with open_flows as (
    select id, settings from public.ig_flows where user_id=p_user and state in ('active','paused')
  ), members as (
    select f.id as flow_id, a.id::uuid as account_id
    from open_flows f cross join lateral jsonb_array_elements_text(
      case when jsonb_typeof(f.settings->'accountIds')='array' then f.settings->'accountIds' else '[]'::jsonb end) a(id)
  ), jobs as (
    select j.flow_id, j.account_id,
      count(*) filter(where j.status in ('scheduled','processing')) as pending,
      min(coalesce(j.flow_base_at,j.scheduled_at)) filter(where j.status in ('scheduled','processing')) as next_base,
      count(*) filter(where j.status='published' and j.published_at>now()-interval '24 hours') as posted_day,
      count(*) filter(where j.status in ('failed','uncertain') and j.scheduled_at>now()-interval '24 hours') as failed_day,
      max(j.published_at) filter(where j.status='published') as last_at,
      (array_agg(coalesce(j.flow_base_at,j.scheduled_at) order by j.published_at desc)
        filter(where j.status='published' and j.published_at is not null))[1] as last_base,
      coalesce(bool_or(j.status='scheduled' and j.error_code='account_restricted'),false) as restricted
    from public.ig_publication_jobs j join open_flows f on f.id=j.flow_id
    group by j.flow_id, j.account_id
  ), rows as (
    select m.flow_id, jsonb_build_object(
      'account_id', m.account_id,
      'shared', s.account_id is not null,
      'username', case when s.account_id is not null then a.username end,
      'state', case
        when s.account_id is not null and not public.ig_flow_destination_ready(p_user,m.flow_id,m.account_id) then 'shared_blocked'
        when s.account_id is null and (c.account_id is null or c.user_id<>p_user) then 'disconnected'
        when s.account_id is null and c.paused then 'paused'
        -- A refused permission also marks the account to reconnect: say the exact reason.
        when s.account_id is null and h.state='permissions' then 'permissions'
        when s.account_id is null and (c.reconnect_required or c.token_expires_at<=now()) then 'reconnect'
        when s.account_id is null and h.state in ('reconnect','unavailable') then h.state
        when c.publish_retry_at>now() and j.restricted then 'restricted'
        when c.publish_retry_at>now() then 'waiting'
        else 'ready' end,
      'until', case when c.publish_retry_at>now() then c.publish_retry_at end,
      'pending', coalesce(j.pending,0), 'posted_day', coalesce(j.posted_day,0), 'failed_day', coalesce(j.failed_day,0),
      'last_at', j.last_at, 'last_base', j.last_base, 'next_base', j.next_base) as item
    from members m
    left join public.ig_publisher_connections c on c.account_id=m.account_id
    left join public.ig_flow_shared_accounts s on s.flow_id=m.flow_id and s.account_id=m.account_id and s.account_owner<>p_user
    left join public.instagram_accounts a on a.id=m.account_id
    left join public.ig_account_health h on h.account_id=m.account_id and h.user_id=c.user_id
    left join jobs j on j.flow_id=m.flow_id and j.account_id=m.account_id
  )
  select jsonb_build_object('checked_at', now(), 'flows', coalesce(
    (select jsonb_object_agg(x.flow_id::text, x.items) from (
      select flow_id, jsonb_agg(item) as items from rows group by flow_id) x), '{}'::jsonb));
$$;
revoke all on function public.ig_flow_health(uuid) from public,anon,authenticated;
grant execute on function public.ig_flow_health(uuid) to service_role;
