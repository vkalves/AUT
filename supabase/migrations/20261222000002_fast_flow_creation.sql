begin;

-- Creating a large flow ran these two rules once for every post: 59 accounts x
-- 229 videos repeated the same checks 13511 times, long enough for the API
-- gateway (30 s) to cut the request. They now run once per insert statement and
-- check each distinct case once. What they accept and reject does not change,
-- except that one insert with a cancelled and a live copy of the same media is
-- now accepted whatever the order of its rows (the cancelled one never goes out).
-- These replace the row functions of the same rules; change the rules here.

-- The planner cannot estimate the rows of one insert and would compare every new
-- post with every live one (16 million comparisons here): hash joins keep it
-- linear. JIT compiling the penalised plan cost more than running it.
create or replace function public.ig_guard_campaign_posts()
returns trigger language plpgsql set search_path='' set enable_nestloop=off set jit=off as $$
declare reuse uuid[];
begin
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(u.user_id::text,0))
  from (select distinct user_id from new_posts where flow_id is not null order by user_id) u;

  if exists(
    select 1 from (select distinct flow_id,user_id from new_posts where flow_id is not null) n
    where not exists(select 1 from public.ig_flows f
      where f.id=n.flow_id and f.user_id=n.user_id and f.state='active')
  ) then raise exception 'campaign_not_active'; end if;

  -- A flow that avoids reuse never gives an account the same media twice.
  select array_agg(f.id) into reuse from public.ig_flows f
  where f.id=any(array(select distinct flow_id from new_posts))
    and coalesce((f.settings->>'avoidReuse')::boolean,false);
  if reuse is null then return null; end if;

  -- The new posts are compared with every live post of the account, each other
  -- included. Both lists are built first so they are joined on account and media.
  if exists(
    with a as materialized (
      select n.id,n.user_id,n.account_id,n.flow_id,n.flow_cycle,n.status,m.url
      from new_posts n cross join lateral unnest(n.media_urls) m(url)
      where n.flow_id=any(reuse)
    ), b as materialized (
      select j.id,j.user_id,j.account_id,j.flow_id,j.flow_cycle,m.url
      from public.ig_publication_jobs j cross join lateral unnest(j.media_urls) m(url)
      where j.account_id=any(array(select distinct account_id from new_posts where flow_id=any(reuse)))
        and j.status in ('scheduled','processing','published','uncertain')
    )
    select 1 from a
    join b on b.user_id=a.user_id and b.account_id=a.account_id and b.url=a.url
    where b.id<>a.id
      and (b.flow_id is distinct from a.flow_id or b.flow_cycle=a.flow_cycle)
      and (a.status in ('scheduled','processing','published','uncertain')
        or b.id not in (select id from new_posts))
  ) then raise exception 'media_already_used'; end if;

  return null;
end; $$;

create or replace function public.ig_require_live_connections()
returns trigger language plpgsql set search_path='' as $$
declare post record;
begin
  for post in
    select distinct user_id,flow_id,account_id,shared_account_owner,status from new_posts
    where status in ('scheduled','processing') order by user_id
  loop
    perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(post.user_id::text,0));
    -- A flow keeps the videos of an account that is only temporarily unavailable.
    if post.status='scheduled' and post.flow_id is not null
       and public.ig_flow_destination_authorized(post.user_id,post.flow_id,post.account_id)
       and exists(select 1 from public.ig_publisher_connections c
         where c.account_id=post.account_id and c.user_id=coalesce(post.shared_account_owner,post.user_id)) then
      continue;
    end if;
    if not exists(select 1 from public.ig_publisher_connections c
         where c.account_id=post.account_id and c.user_id=coalesce(post.shared_account_owner,post.user_id)
           and not c.reconnect_required) then
      raise exception 'account_not_connected';
    end if;
    if post.shared_account_owner is not null
       and not public.ig_flow_destination_ready(post.user_id,post.flow_id,post.account_id) then
      raise exception 'account_not_connected';
    end if;
  end loop;
  return null;
end; $$;

drop trigger if exists ig_guard_campaign_jobs on public.ig_publication_jobs;
create trigger ig_guard_campaign_jobs after insert on public.ig_publication_jobs
  referencing new table as new_posts
  for each statement execute function public.ig_guard_campaign_posts();

drop trigger if exists ig_require_live_connection on public.ig_publication_jobs;
create trigger ig_require_live_connection after insert on public.ig_publication_jobs
  referencing new table as new_posts
  for each statement execute function public.ig_require_live_connections();

drop function if exists public.ig_guard_campaign_jobs();
drop function if exists public.ig_require_live_connection();

revoke all on function public.ig_guard_campaign_posts(),
  public.ig_require_live_connections() from public,anon,authenticated;
grant execute on function public.ig_guard_campaign_posts(),
  public.ig_require_live_connections() to service_role;

commit;
