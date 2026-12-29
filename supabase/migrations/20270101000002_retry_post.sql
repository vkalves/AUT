-- "Tentar de novo" on a post that failed.
begin;

-- A post sent again leaves its flow and goes out on its own, now: waiting for its place in
-- the queue could take weeks. It keeps what the flow gave it: the clean copy of the media
-- and, for a trial Reel, being a trial. {"clean": true, "trialReels": true, "trialGraduation": "MANUAL"}
alter table public.ig_publication_jobs add column if not exists flow_origin jsonb;

create or replace function public.ig_flow_origin(cfg jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select '{"clean":true}'::jsonb||case when cfg->>'trialReels'='true'
    then jsonb_build_object('trialReels',true,'trialGraduation',coalesce(cfg->>'trialGraduation','MANUAL')) else '{}'::jsonb end;
$$;

-- p_container: the preparation Meta was asked about, so nothing that changed since is resent.
create or replace function public.ig_retry_post(p_user uuid, p_id uuid, p_container text)
returns timestamptz language plpgsql set search_path='' as $$
declare post public.ig_publication_jobs; starts timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into post from public.ig_publication_jobs where id=p_id and user_id=p_user for update;
  if not found or post.status not in ('failed','uncertain') or post.container_id is distinct from p_container
    then raise exception 'cannot_retry'; end if;
  if post.shared_account_owner is not null then raise exception 'retry_shared_account'; end if;
  if not exists(select 1 from public.ig_publisher_connections c
    where c.account_id=post.account_id and c.user_id=p_user and not c.reconnect_required)
    then raise exception 'account_not_connected'; end if;
  -- Several posts of the same account do not go out in the same minute.
  select greatest(now(),max(j.scheduled_at)+interval '3 minutes') into starts from public.ig_publication_jobs j
    where j.account_id=post.account_id and j.flow_id is null and j.status in ('scheduled','processing')
      and j.scheduled_at between now()-interval '3 minutes' and now()+interval '3 hours';
  update public.ig_publication_jobs set status='scheduled',scheduled_at=starts,next_attempt_at=starts,
    flow_origin=case when post.flow_id is null
        then coalesce(post.flow_origin,case when post.flow_base_at is not null then '{"clean":true}'::jsonb end)
      else (select public.ig_flow_origin(f.settings) from public.ig_flows f where f.id=post.flow_id) end,
    flow_id=null,flow_base_at=null,flow_dispatch_at=null,publish_started=false,published_at=null,media_id=null,
    container_id=null,container_created_at=null,container_checks=0,attempts=0,
    lock_token=null,locked_at=null,error_code=null,last_error_details=null
    where id=p_id;
  return starts;
end; $$;

-- Same as before, plus: a trial Reel of a deleted flow is still a trial if it is sent again.
create or replace function public.ig_delete_flow(p_user uuid, p_id uuid)
returns void language plpgsql set search_path='' as $$
declare origin jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select public.ig_flow_origin(settings) into origin from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then return; end if;
  update public.ig_publication_jobs set flow_id=null,
    flow_origin=case when status in ('failed','uncertain') then origin else flow_origin end,
    status=case when status in ('scheduled','processing') and not publish_started then 'cancelled' else status end
  where user_id=p_user and flow_id=p_id;
  delete from public.ig_flows where id=p_id and user_id=p_user;
end; $$;

revoke all on function public.ig_flow_origin(jsonb),public.ig_retry_post(uuid,uuid,text),
  public.ig_delete_flow(uuid,uuid) from public,anon,authenticated;
grant execute on function public.ig_flow_origin(jsonb),public.ig_retry_post(uuid,uuid,text),
  public.ig_delete_flow(uuid,uuid) to service_role;

commit;
