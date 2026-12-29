-- The flow uses what the videos did: champions go out more often, weak ones stop, and the
-- fixed times can be the hours that perform best. Safe to run again.
begin;

-- When the numbers of the account were last read for a flow. Independent of the metrics screen.
alter table public.ig_publisher_connections add column if not exists results_checked_at timestamptz;

-- What each video of a flow did, in any post of its owner. Only posts measured after a full
-- day count, and only the last 45 days of each video, so a champion that gets tired stops
-- being one. A viral post counts up to ten times the usual of its account.
create or replace function public.ig_flow_results(p_user uuid, p_id uuid)
returns jsonb language sql stable set search_path='' as $$
  with f as materialized (
    select * from public.ig_flows where id=p_id and user_id=p_user
  ), media as materialized (
    select m.id,m.url from f cross join lateral jsonb_array_elements_text(f.settings->'mediaIds') x(id)
    join public.ig_flow_library m on m.id::text=x.id and m.user_id=p_user
  ), posts as materialized (
    select m.id,j.account_id,s.views,s."timestamp" as at,s.updated_at
    from public.ig_publication_jobs j join media m on m.url=j.media_urls[1]
    join public.ig_video_metrics_snapshots s on s.account_id=j.account_id and s.media_id=j.media_id
    where j.user_id=p_user and j.status='published' and s.views is not null
      and s.updated_at>=s."timestamp"+interval '24 hours'
  ), latest as (
    select *,max(at) over(partition by id) as last_at from posts
  ), recent as materialized (
    select * from latest where at>=last_at-interval '45 days'
  ), usual as (
    select account_id,greatest(percentile_cont(0.5) within group (order by views),1) as views
    from recent group by account_id having count(*)>=5
  ), scored as (
    select r.id,sum(least(r.views,u.views*10))/sum(u.views) as score
    from recent r join usual u using(account_id) group by r.id
  ), totals as (
    select id,count(*) as posts,sum(views) as views from recent group by id
  )
  select jsonb_build_object(
    'results',coalesce((select jsonb_agg(jsonb_build_object('id',t.id,'posts',t.posts,'views',t.views,'score',round(s.score::numeric,4)))
      from totals t left join scored s using(id)),'[]'::jsonb),
    'turns',coalesce((select jsonb_object_agg(a.id,(select max(j.flow_cycle) from public.ig_publication_jobs j
      where j.flow_id=f.id and j.account_id=a.id::uuid)) from jsonb_array_elements_text(f.settings->'accountIds') a(id)),'{}'::jsonb),
    'read_at',(select max(updated_at) from posts))
  from f;
$$;

-- Accounts whose numbers a flow needs today. Taking one marks it, so an account that does not
-- answer waits for the next day instead of being asked every minute.
create or replace function public.ig_results_due(p_limit integer)
returns jsonb language sql volatile set search_path='' as $$
  with wanted as (
    select distinct a.id::uuid as account_id from public.ig_flows f
    cross join lateral jsonb_array_elements_text(f.settings->'accountIds') a(id)
    where f.state='active' and f.settings->>'repeat'='loop' and f.settings->>'kind'='posts' and f.settings->>'favor'='true'
  ), due as (
    select c.account_id from public.ig_publisher_connections c join wanted w using(account_id)
    where not c.reconnect_required and (c.results_checked_at is null or c.results_checked_at<now()-interval '20 hours')
    order by c.results_checked_at nulls first,c.account_id limit least(greatest(p_limit,0),20) for update of c skip locked
  ), taken as (
    update public.ig_publisher_connections c set results_checked_at=now() from due where c.account_id=due.account_id
    returning c.account_id,c.user_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('account_id',account_id,'owner_id',user_id)),'[]'::jsonb) from taken;
$$;

-- How each hour of the day does against the usual post of the same account. Of accounts that
-- belong to someone else, only the posts of the person count.
create or replace function public.ig_best_hours(p_user uuid, p_accounts uuid[], p_zone text)
returns jsonb language sql stable set search_path='' as $$
  with posts as materialized (
    select s.account_id,s.media_id,s.views,s."timestamp" as at
    from public.ig_video_metrics_snapshots s join public.instagram_accounts a on a.id=s.account_id and a.user_id=p_user
    where s.account_id=any(p_accounts) and s.views is not null
      and s."timestamp">now()-interval '120 days' and s.updated_at>=s."timestamp"+interval '24 hours'
    union
    select s.account_id,s.media_id,s.views,s."timestamp"
    from public.ig_publication_jobs j join public.ig_video_metrics_snapshots s on s.account_id=j.account_id and s.media_id=j.media_id
    where j.account_id=any(p_accounts) and j.user_id=p_user and j.shared_account_owner is not null and j.status='published'
      and s.views is not null and s."timestamp">now()-interval '120 days' and s.updated_at>=s."timestamp"+interval '24 hours'
  ), usual as (
    select account_id,greatest(percentile_cont(0.5) within group (order by views),1) as views
    from posts group by account_id having count(*)>=5
  ), hours as (
    select extract(hour from p.at at time zone p_zone)::integer as hour,count(*) as posts,
      percentile_cont(0.5) within group (order by p.views/u.views) as score
    from posts p join usual u using(account_id) group by 1
  )
  select coalesce(jsonb_agg(jsonb_build_object('hour',hour,'posts',posts,'score',round(score::numeric,4)) order by hour),'[]'::jsonb) from hours;
$$;

-- Same as before, plus the choices about the videos that perform.
create or replace function public.ig_edit_flow(p_user uuid, p_id uuid, p_changes jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  patch jsonb;
  cfg jsonb;
  old_texts text[];
  new_texts text[];
  retimed integer := 0;
  rewritten integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state not in ('active','paused') then raise exception 'campaign_stopped'; end if;
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into patch from jsonb_each(coalesce(p_changes->'settings','{}'::jsonb))
    where key in ('schedule','slots','timeZone','gapMinutes','batchSize','restMinutes','repeat','caption','variations','favor','favorRules');
  cfg := case when patch ? 'schedule' then f.settings-'slots'-'timeZone' else f.settings end||patch;
  if patch ? 'favorRules' and not exists(select 1 from jsonb_array_elements_text(cfg->'mediaIds') m(id)
    where cfg->'favorRules'->>m.id is distinct from 'stop') then raise exception 'no_video_left'; end if;
  if p_changes ? 'name' then cfg := cfg||jsonb_build_object('name',p_changes->'name'); end if;
  if cfg->>'schedule'='slots' and public.ig_next_flow_slot(cfg,now()) is null then raise exception 'invalid_schedule'; end if;
  update public.ig_flows set name=coalesce(p_changes->>'name',name),settings=cfg where id=p_id and (name,settings) is distinct from (coalesce(p_changes->>'name',name),cfg);

  if (select row(coalesce(cfg->>'schedule','gap'),(cfg->>'gapMinutes')::double precision,cfg->'slots',cfg->>'timeZone',
        coalesce((cfg->>'batchSize')::integer,500),coalesce((cfg->>'restMinutes')::double precision,0)))
     is distinct from (select row(coalesce(f.settings->>'schedule','gap'),(f.settings->>'gapMinutes')::double precision,f.settings->'slots',f.settings->>'timeZone',
        coalesce((f.settings->>'batchSize')::integer,500),coalesce((f.settings->>'restMinutes')::double precision,0)))
    then retimed := public.ig_retime_flow(p_id,f.settings); end if;

  -- Posts that were going out with the text of the flow get the new one. The text of a video
  -- or of its folder always wins, and a video already at Meta keeps what it was sent with.
  select coalesce(nullif(array(select v from jsonb_array_elements_text(coalesce(f.settings->'variations','[]'::jsonb)) with ordinality x(v,i) where v~'\S' order by i),'{}'),
      array[coalesce(f.settings->>'caption','')]),
    coalesce(nullif(array(select v from jsonb_array_elements_text(coalesce(cfg->'variations','[]'::jsonb)) with ordinality x(v,i) where v~'\S' order by i),'{}'),
      array[coalesce(cfg->>'caption','')]) into old_texts,new_texts;
  if old_texts is distinct from new_texts then
    with past as materialized (
      select account_id,count(*) as total from public.ig_publication_jobs
      where flow_id=p_id and status in ('processing','published','uncertain') group by account_id
    ), waiting as materialized (
      select q.id,q.caption,q.media_urls[1] as url,q.container_id is null and q.format<>'Story' as open,
        row_number() over(partition by q.account_id order by coalesce(q.flow_base_at,q.scheduled_at),q.id)-1+coalesce(p.total,0) as n
      from public.ig_publication_jobs q left join past p using(account_id)
      where q.flow_id=p_id and q.status='scheduled' and not q.publish_started
    ), own as materialized (
      select url,caption,coalesce(f.settings->'folderCaptions'->folder,'[]'::jsonb) as texts from public.ig_flow_library where user_id=p_user
    )
    update public.ig_publication_jobs j set caption=new_texts[1+w.n%cardinality(new_texts)] from waiting w left join own m using(url)
    where j.id=w.id and w.open and coalesce(w.caption,'')=any(old_texts)
      and not coalesce((m.caption~'\S' and m.caption=w.caption) or m.texts ? w.caption,false);
    get diagnostics rewritten=row_count;
  end if;
  return jsonb_build_object('retimed',retimed,'rewritten',rewritten,'next_at',(
    select min(coalesce(flow_base_at,scheduled_at)) from public.ig_publication_jobs
    where flow_id=p_id and status='scheduled' and coalesce(flow_base_at,scheduled_at)>now()));
end; $$;

revoke all on function public.ig_flow_results(uuid,uuid),public.ig_results_due(integer),
  public.ig_best_hours(uuid,uuid[],text),public.ig_edit_flow(uuid,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ig_flow_results(uuid,uuid),public.ig_results_due(integer),
  public.ig_best_hours(uuid,uuid[],text),public.ig_edit_flow(uuid,uuid,jsonb) to service_role;

commit;
