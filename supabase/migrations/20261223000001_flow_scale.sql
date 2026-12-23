-- Modo Fluxo with many connected accounts.
-- Safe to run again: every AWS deploy replays the migrations.

-- "When did this account last post in this flow?" is asked for every candidate.
-- ig_jobs_account_recent_delivery sorts DESC (nulls first) and has no flow_id, so
-- it could not answer and the whole history of the account was sorted each time.
create index if not exists ig_jobs_account_flow_delivery on public.ig_publication_jobs
  (account_id, flow_id, (coalesce(published_at,flow_dispatch_at,locked_at)) desc nulls last)
  where status in ('published','uncertain');

create or replace function public.ig_claim_job_partition(p_token uuid, p_shard integer, p_shards integer)
returns setof public.ig_publication_jobs language plpgsql set search_path='' as $$
declare
  claimed public.ig_publication_jobs;
  candidate uuid;
  target uuid;
begin
  if p_shards is null or p_shard is null or p_shards not between 1 and 8 or p_shard not between 0 and p_shards-1
    then raise exception 'invalid_worker_partition'; end if;
  perform public.ig_recover_publication_leases();
  -- Candidates are ordered first and checked one at a time, so a claim no longer
  -- evaluates the schedule of every connected account before picking one.
  for candidate in
    select head.id from public.ig_publisher_connections c
    cross join lateral (
      select distinct on (q.flow_id) q.id,q.flow_id,q.container_id,q.scheduled_at
      from public.ig_publication_jobs q
      where q.account_id=c.account_id and q.account_owner=c.user_id and q.status='scheduled'
        and q.scheduled_at<=now() and q.next_attempt_at<=now() and not q.publish_started
        and (q.flow_id is null or not public.ig_flow_media_skipped(q.flow_id,q.account_id,q.media_urls))
      order by q.flow_id,coalesce(q.flow_base_at,q.scheduled_at),q.id
    ) head
    where (hashtext(c.account_id::text)::bigint & 2147483647) % p_shards=p_shard
      and not c.paused and not c.reconnect_required and c.publish_retry_at<=now()
      and not exists(select 1 from public.ig_publication_jobs busy where busy.account_id=c.account_id and busy.status='processing')
    -- A video Meta already received is published before another one is prepared.
    -- Otherwise a busy queue only ever prepares videos and never publishes them.
    order by head.container_id is null,c.last_worker_at nulls first,head.scheduled_at,head.id
  loop
    select q.id into target
    from public.ig_publication_jobs q
    join public.ig_publisher_connections c on c.account_id=q.account_id
    left join public.ig_flows f on f.id=q.flow_id
    where q.id=candidate and q.status='scheduled' and c.user_id=q.account_owner and not c.paused
      and not c.reconnect_required and c.publish_retry_at<=now()
      and (q.flow_id is null or f.state='active') and public.ig_flow_job_due(q,f.settings)
      and not exists(select 1 from public.ig_publication_jobs busy where busy.account_id=q.account_id and busy.status='processing')
    for update of q,c skip locked;
    if target is null then continue; end if;
    begin
      update public.ig_publication_jobs j
        set status='processing',lock_token=p_token,locked_at=now(),attempts=j.attempts+1
        where j.id=target returning j.* into claimed;
    exception when unique_violation then
      -- Another worker took this account in the meantime. Try the next one:
      -- returning nothing here would stop this worker for the rest of the tick.
      continue;
    end;
    update public.ig_publisher_connections set last_worker_at=now() where account_id=claimed.account_id;
    return next claimed;
    return;
  end loop;
end;
$$;

-- Totals of the whole queue. The screen only loads the first rows of each list.
create or replace function public.ig_queue_counts(p_user uuid, p_since timestamptz)
returns jsonb language sql stable set search_path='' as $$
  select jsonb_build_object(
    'scheduled', count(*) filter(where status in ('scheduled','processing')),
    'scheduled_today', count(*) filter(where status in ('scheduled','processing')
      and scheduled_at>=p_since and scheduled_at<p_since+interval '1 day'),
    -- Only the pending rows, so the history of published posts is not sorted.
    'queued_accounts', (select count(*) from (select distinct account_id from public.ig_publication_jobs
      where user_id=p_user and status in ('scheduled','processing')) queued),
    'published', count(*) filter(where status='published'),
    'published_today', count(*) filter(where status='published' and published_at>=p_since),
    'failed', count(*) filter(where status in ('failed','uncertain')),
    'cancelled', count(*) filter(where status='cancelled'))
  from public.ig_publication_jobs where user_id=p_user;
$$;
revoke all on function public.ig_queue_counts(uuid,timestamptz) from public,anon,authenticated;
grant execute on function public.ig_queue_counts(uuid,timestamptz) to service_role;
