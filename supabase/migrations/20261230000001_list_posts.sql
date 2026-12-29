-- One page of the posts of a person, already filtered. The screens used to filter
-- the few hundred rows they had loaded, so an account whose posts were further
-- down the queue looked empty. Safe to run again.
create or replace function public.ig_list_posts(
  p_user uuid, p_statuses text[], p_accounts uuid[], p_except uuid[], p_format text,
  p_search text, p_upcoming boolean, p_limit integer, p_offset integer)
returns jsonb language sql stable set search_path='' as $$
  with hits as materialized (
    select j.id, j.scheduled_at,
      case when p_upcoming then j.scheduled_at else coalesce(j.published_at,j.created_at) end as at
    from public.ig_publication_jobs j
    where j.user_id=p_user and j.status=any(p_statuses)
      and (p_accounts is null or j.account_id=any(p_accounts))
      and (p_except is null or not j.account_id=any(p_except))
      and (p_format is null or j.format=p_format)
      and (p_search is null
        or position(lower(p_search) in lower(j.caption))>0
        or position(lower(p_search) in lower(coalesce(j.error_code,'')))>0
        -- Only the person's own accounts: the name of a shared one is not theirs to search.
        or j.account_id in (select a.id from public.instagram_accounts a
          where a.user_id=p_user and position(lower(p_search) in lower(a.username))>0)
        or j.flow_id in (select f.id from public.ig_flows f
          where f.user_id=p_user and position(lower(p_search) in lower(f.name))>0))
  ), page as (
    select id, row_number() over(order by
      case when p_upcoming then at end, case when not p_upcoming then at end desc, scheduled_at desc, id) as place
    from hits order by place
    limit least(greatest(p_limit,1),100) offset greatest(p_offset,0)
  )
  select jsonb_build_object('total', (select count(*) from hits), 'posts', coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', j.id, 'user_id', j.user_id, 'account_id', j.account_id, 'caption', j.caption, 'format', j.format,
      'media_urls', j.media_urls, 'scheduled_at', j.scheduled_at, 'status', j.status, 'created_at', j.created_at,
      'published_at', j.published_at, 'error_code', j.error_code, 'media_id', j.media_id, 'flow_id', j.flow_id,
      'cover_url', j.cover_url, 'next_attempt_at', j.next_attempt_at) order by p.place)
    from page p join public.ig_publication_jobs j on j.id=p.id), '[]'::jsonb));
$$;
revoke all on function public.ig_list_posts(uuid,text[],uuid[],uuid[],text,text,boolean,integer,integer) from public,anon,authenticated;
grant execute on function public.ig_list_posts(uuid,text[],uuid[],uuid[],text,text,boolean,integer,integer) to service_role;
