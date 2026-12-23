-- A second publishing robot that serves only the logins listed here.
-- Safe to run again: every AWS deploy replays the migrations.

-- The repository is public, so a login is named only by the SHA-256 of its
-- lowercase address, as the administrator grants are.
create table if not exists public.avanca_dedicated_robots (
  email_sha256 text primary key check (email_sha256 ~ '^[0-9a-f]{64}$')
);
alter table public.avanca_dedicated_robots enable row level security;
revoke all on public.avanca_dedicated_robots from public,anon,authenticated;

insert into public.avanca_dedicated_robots(email_sha256)
values('76c5c77332b87879a99ad93095b22263148097207a5bcb0cdd049d9c83b0b319')
on conflict do nothing;

-- The claim of every robot. p_owners null means every account.
create or replace function public.ig_claim_job_scoped(p_token uuid, p_shard integer, p_shards integer, p_owners uuid[])
returns setof public.ig_publication_jobs language plpgsql set search_path='' as $$
declare
  claimed public.ig_publication_jobs;
  candidate uuid;
  target uuid;
begin
  if p_shards is null or p_shard is null or p_shards not between 1 and 8 or p_shard not between 0 and p_shards-1
    then raise exception 'invalid_worker_partition'; end if;
  -- An empty list is nobody, never everybody.
  if p_owners is not null and cardinality(p_owners)=0 then return; end if;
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
        -- Accounts the login connected, or posts its flows send to shared accounts.
        and (p_owners is null or c.user_id=any(p_owners) or q.user_id=any(p_owners))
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

create or replace function public.ig_claim_job_partition(p_token uuid, p_shard integer, p_shards integer)
returns setof public.ig_publication_jobs language sql set search_path='' as $$
  select * from public.ig_claim_job_scoped(p_token,p_shard,p_shards,null);
$$;

-- auth.users is read with the owner's rights; only the ids leave this function.
create or replace function public.ig_dedicated_robot_owners()
returns uuid[] language sql stable security definer set search_path='' as $$
  select coalesce(array_agg(u.id),'{}'::uuid[]) from auth.users u
  join public.avanca_dedicated_robots d
    on d.email_sha256=encode(sha256(convert_to(lower(trim(u.email)),'utf8')),'hex');
$$;

create or replace function public.ig_claim_job_dedicated(p_token uuid)
returns setof public.ig_publication_jobs language sql set search_path='' as $$
  select * from public.ig_claim_job_scoped(p_token,0,1,public.ig_dedicated_robot_owners());
$$;

revoke all on function public.ig_claim_job_scoped(uuid,integer,integer,uuid[]),
  public.ig_dedicated_robot_owners(), public.ig_claim_job_dedicated(uuid) from public,anon,authenticated;
grant execute on function public.ig_claim_job_scoped(uuid,integer,integer,uuid[]),
  public.ig_dedicated_robot_owners(), public.ig_claim_job_dedicated(uuid) to service_role;
