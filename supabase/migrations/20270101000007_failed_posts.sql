-- Sends all the failed posts of an account again, spaced, and finds on the profile the posts
-- Instagram never confirmed.
begin;

-- When the profile was searched for this post. Filled only once: the answer does not change.
alter table public.ig_publication_jobs add column if not exists profile_checked_at timestamptz;
alter table public.ig_publisher_connections add column if not exists profile_search_at timestamptz;
create index if not exists ig_jobs_profile_search on public.ig_publication_jobs(account_id)
  where status='uncertain' and publish_started and profile_checked_at is null;

-- Why a post that did not go out can, or cannot, be sent again with the others.
-- doubt: nobody knows whether it went out, or whether it was a trial Reel (its flow was deleted
-- before 2027). missing: its file is gone. later: the same video went out there afterwards.
create or replace function public.ig_failure_kind(j public.ig_publication_jobs)
returns text language sql stable set search_path='' as $$
  select case
    when j.status='uncertain' or j.publish_started
      or (j.format='Reel' and j.flow_id is null and j.flow_base_at is not null and j.flow_origin is null) then 'doubt'
    when j.error_code='media_unavailable' then 'missing'
    when exists(select 1 from public.ig_publication_jobs p where p.account_id=j.account_id and p.status='published'
      and p.media_urls=j.media_urls and p.published_at>j.scheduled_at) then 'later'
    else 'ready' end;
$$;

-- What failed in each of the person's own accounts. The same video counts once.
create or replace function public.ig_failures(p_user uuid)
returns jsonb language sql stable set search_path='' as $$
  with posts as materialized (
    select j.account_id,j.media_urls,public.ig_failure_kind(j) as kind from public.ig_publication_jobs j
    where j.user_id=p_user and j.status in ('failed','uncertain') and j.shared_account_owner is null
  ), failed as (
    select account_id,count(distinct media_urls) filter(where kind='ready') as ready,count(*) filter(where kind='ready') as posts,
      count(*) filter(where kind='doubt') as doubtful,count(*) filter(where kind='missing') as missing,
      count(*) filter(where kind='later') as later from posts group by account_id
  )
  select coalesce(jsonb_agg(jsonb_build_object('account_id',a.id,'username',a.username,'ready',f.ready,'posts',f.posts,
    'doubtful',f.doubtful,'missing',f.missing,'later',f.later,'restricted',r.account_id is not null,
    'connected',c.account_id is not null and not c.reconnect_required,'paused',coalesce(c.paused,false)) order by f.posts desc,a.username),'[]'::jsonb)
  from failed f join public.instagram_accounts a on a.id=f.account_id and a.user_id=p_user
  left join public.ig_publisher_connections c on c.account_id=a.id and c.user_id=p_user
  left join public.ig_restricted_accounts(p_user) r on r.account_id=a.id;
$$;

-- The next failed videos of an account, the oldest first, each one only once.
create or replace function public.ig_failed_posts(p_user uuid, p_account uuid, p_limit integer)
returns jsonb language sql stable set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'media_urls',media_urls,'cover_url',cover_url) order by scheduled_at,id),'[]'::jsonb) from (
    select * from (
      select distinct on (j.media_urls) j.id,j.media_urls,j.cover_url,j.scheduled_at from public.ig_publication_jobs j
      where j.user_id=p_user and j.account_id=p_account and j.status='failed' and j.shared_account_owner is null
        and public.ig_failure_kind(j)='ready'
      order by j.media_urls,j.scheduled_at desc,j.id) latest
    order by scheduled_at,id limit least(greatest(p_limit,0),200)) x;
$$;

-- Puts these posts back, one every p_gap minutes. Older failures of the same video leave the
-- list with it, so it does not go out twice. Each one leaves its flow, as in ig_retry_post.
create or replace function public.ig_retry_posts(p_user uuid, p_account uuid, p_ids uuid[], p_from timestamptz, p_gap integer)
returns jsonb language plpgsql set search_path='' as $$
declare sent integer; last_at timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  if not exists(select 1 from public.ig_publisher_connections c where c.account_id=p_account and c.user_id=p_user and not c.reconnect_required)
    then raise exception 'account_not_connected'; end if;
  if exists(select 1 from public.ig_restricted_accounts(p_user) r where r.account_id=p_account) then raise exception 'account_restricted'; end if;
  with chosen as materialized (
    select j.id,j.flow_id,j.flow_base_at,j.flow_origin,j.media_urls,
      greatest(p_from,now())+(row_number() over(order by j.scheduled_at,j.id)-1)*make_interval(mins=>greatest(p_gap,3)) as starts
    from public.ig_publication_jobs j where j.id=any(p_ids) and j.user_id=p_user and j.account_id=p_account
      and j.status='failed' and not j.publish_started and j.shared_account_owner is null
  ), copies as (
    update public.ig_publication_jobs j set status='cancelled',error_code='sent_again' from chosen c
    where j.user_id=p_user and j.account_id=p_account and j.status='failed' and not j.publish_started
      and j.media_urls=c.media_urls and j.id<>all(p_ids)
  ), back as (
    update public.ig_publication_jobs j set status='scheduled',scheduled_at=c.starts,next_attempt_at=c.starts,
      flow_origin=case when c.flow_id is null
          then coalesce(c.flow_origin,case when c.flow_base_at is not null then '{"clean":true}'::jsonb end)
        else (select public.ig_flow_origin(f.settings) from public.ig_flows f where f.id=c.flow_id) end,
      flow_id=null,flow_base_at=null,flow_dispatch_at=null,published_at=null,media_id=null,
      container_id=null,container_created_at=null,container_checks=0,attempts=0,
      lock_token=null,locked_at=null,error_code=null,last_error_details=null,profile_checked_at=null
    from chosen c where j.id=c.id returning c.starts
  ) select count(*),max(starts) into sent,last_at from back;
  return jsonb_build_object('sent',sent,'last_at',last_at);
end; $$;

-- The next account with posts Instagram never confirmed, sent over an hour ago. Taking it
-- spaces the next try, so an account that does not answer is not asked every minute.
create or replace function public.ig_unconfirmed_posts()
returns jsonb language sql volatile set search_path='' as $$
  with waiting as materialized (
    select j.id,j.account_id,j.caption,j.format,j.lock_token,coalesce(j.flow_dispatch_at,j.locked_at) as sent_at,
      coalesce(j.flow_origin->>'trialReels',f.settings->>'trialReels','false')='true' as trial
    from public.ig_publication_jobs j left join public.ig_flows f on f.id=j.flow_id
    where j.status='uncertain' and j.publish_started and j.profile_checked_at is null
      -- A Story leaves the profile after a day, and never shows in its list of posts.
      and j.format<>'Story' and coalesce(j.flow_dispatch_at,j.locked_at)<now()-interval '1 hour'
  ), picked as (
    select c.account_id from public.ig_publisher_connections c
    where not c.reconnect_required and exists(select 1 from waiting w where w.account_id=c.account_id)
      and (c.profile_search_at is null or c.profile_search_at<now()-interval '3 hours')
    order by c.profile_search_at nulls first,c.account_id limit 1 for update skip locked
  ), taken as (
    update public.ig_publisher_connections c set profile_search_at=now() from picked p where c.account_id=p.account_id returning c.account_id
  )
  select jsonb_build_object('account_id',t.account_id,
    'posts',(select jsonb_agg(jsonb_build_object('id',w.id,'caption',w.caption,'format',w.format,'sent_at',w.sent_at,'trial',w.trial) order by w.sent_at,w.id) from waiting w where w.account_id=t.account_id),
    'known',(select coalesce(jsonb_agg(j.media_id),'[]'::jsonb) from public.ig_publication_jobs j where j.account_id=t.account_id and j.media_id is not null
      and j.published_at>=(select min(w.sent_at) from waiting w where w.account_id=t.account_id)-interval '1 day'),
    -- Confirmed by the container, which does not say which post it became.
    'confirmed',(select coalesce(jsonb_agg(j.published_at),'[]'::jsonb) from public.ig_publication_jobs j where j.account_id=t.account_id and j.media_id is null
      and j.status='published' and j.format<>'Story' and j.published_at>=(select min(w.sent_at) from waiting w where w.account_id=t.account_id)-interval '1 day'))
  from taken t;
$$;

-- What the profile said about each post. Found: it went out, at that time. Absent: it did not,
-- so it is an ordinary failure and can be sent again without asking anybody.
create or replace function public.ig_confirm_posts(p_account uuid, p_answers jsonb)
returns void language sql set search_path='' as $$
  update public.ig_publication_jobs j set profile_checked_at=now(),
    status=case a.result when 'found' then 'published' when 'absent' then 'failed' else j.status end,
    media_id=coalesce(a.media_id,j.media_id),
    published_at=case when a.result='found' then a.at else j.published_at end,
    publish_started=case when a.result='absent' then false else j.publish_started end,
    error_code=case a.result when 'found' then null when 'absent' then 'not_on_profile' else j.error_code end,
    last_error_details=case when a.result='unclear' then j.last_error_details end
  from jsonb_to_recordset(p_answers) a(id uuid,result text,media_id text,at timestamptz)
  where j.id=a.id and j.account_id=p_account and j.status='uncertain' and j.publish_started;
$$;

revoke all on function public.ig_failure_kind(public.ig_publication_jobs),public.ig_failures(uuid),public.ig_failed_posts(uuid,uuid,integer),
  public.ig_retry_posts(uuid,uuid,uuid[],timestamptz,integer),public.ig_unconfirmed_posts(),public.ig_confirm_posts(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.ig_failure_kind(public.ig_publication_jobs),public.ig_failures(uuid),public.ig_failed_posts(uuid,uuid,integer),
  public.ig_retry_posts(uuid,uuid,uuid[],timestamptz,integer),public.ig_unconfirmed_posts(),public.ig_confirm_posts(uuid,jsonb) to service_role;

commit;
