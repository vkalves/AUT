-- What the dashboard shows about the queue: how much went out, what is left
-- today and the next rounds. The screen only loads the first rows of each list,
-- so it cannot count this by itself.
-- Read only. Safe to run again: every AWS deploy replays the migrations.

create or replace function public.ig_dashboard_activity(p_user uuid,p_timezone text)
returns jsonb language sql stable set search_path='' as $$
  with bounds as (
    select d.today,
      (d.today-13)::timestamp at time zone p_timezone as since,
      (d.today-1)::timestamp at time zone p_timezone as yesterday,
      (d.today+1)::timestamp at time zone p_timezone as tomorrow
    from (select (now() at time zone p_timezone)::date as today) d
  ), done as (
    select 'published' as kind, j.format, j.published_at as at
    from bounds b join public.ig_publication_jobs j
      on j.user_id=p_user and j.status='published' and j.published_at>=b.since
    union all
    -- A failure keeps no time of its own: it belongs to when it should have gone out.
    select 'failed', j.format, j.scheduled_at
    from bounds b join public.ig_publication_jobs j
      on j.user_id=p_user and j.status in ('failed','uncertain') and j.scheduled_at>=b.since and j.scheduled_at<=now()
  ), upcoming as (
    -- Only what can really go out: not a paused flow nor an account that cannot post.
    select j.id, j.flow_id, j.account_id, j.scheduled_at, coalesce(j.flow_base_at,j.scheduled_at) as base
    from public.ig_publication_jobs j
    left join public.ig_flows f on f.id=j.flow_id
    left join public.ig_publisher_connections c on c.account_id=j.account_id
    where j.user_id=p_user and j.status in ('scheduled','processing')
      -- A round stays open for 18 minutes; older rows wait for the maintenance.
      and j.scheduled_at>now()-interval '20 minutes'
      and (j.flow_id is null or f.state='active')
      and c.account_id is not null and not c.paused and not c.reconnect_required
    order by j.scheduled_at limit 3000
  ), today_left as (
    select greatest(u.scheduled_at,now()) as at from upcoming u, bounds b where u.scheduled_at<b.tomorrow
  ), events as (
    select kind, format, at at time zone p_timezone as local, at from done
    union all select 'scheduled', null, at at time zone p_timezone, at from today_left
  )
  select jsonb_build_object(
    'checked_at', now(),
    'today', (select today from bounds),
    'days', coalesce((select jsonb_agg(x order by x.day) from (
      select local::date as day,
        count(*) filter(where kind='published') as published,
        count(*) filter(where kind='published' and format='Story') as stories,
        count(*) filter(where kind='failed') as failed,
        count(*) filter(where kind='scheduled') as scheduled
      from events group by 1) x), '[]'::jsonb),
    'hours', coalesce((select jsonb_agg(x order by x.day, x.hour) from (
      select local::date as day, extract(hour from local)::int as hour,
        count(*) filter(where kind='published') as published,
        count(*) filter(where kind='failed') as failed,
        count(*) filter(where kind='scheduled') as scheduled
      from events, bounds where at>=bounds.yesterday group by 1,2) x), '[]'::jsonb),
    -- The same stretch of the period before, up to this very minute.
    'before', (select jsonb_build_object(
      'today', count(*) filter(where at>=b.yesterday and at<=now()-interval '1 day'),
      'yesterday', count(*) filter(where local::date=b.today-2),
      '7d', count(*) filter(where at<=now()-interval '7 days'))
      from bounds b left join events e on e.kind='published' group by b.today),
    'next', coalesce((select jsonb_agg(x order by x.at, x.posts desc) from (
      select base as at, min(scheduled_at) as starts, flow_id, count(*) as posts, count(distinct account_id) as accounts,
        (array_agg(id order by scheduled_at,id))[1] as first_id
      from upcoming group by base, flow_id order by base, count(*) desc limit 5) x), '[]'::jsonb));
$$;
revoke all on function public.ig_dashboard_activity(uuid,text) from public,anon,authenticated;
grant execute on function public.ig_dashboard_activity(uuid,text) to service_role;
