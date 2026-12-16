begin;

-- Read the tail of each account, including reserved slots. This snapshot is
-- checked again under the flow lock after the server stages the new jobs.
create or replace function public.ig_flow_append_snapshot(p_user uuid,p_id uuid)
returns jsonb language sql stable set search_path='' as $$
  with tails as (
    select account_id, max(flow_cycle) as cycle,
      count(*) filter (where status in ('scheduled','processing','published','uncertain')) as total,
      max(coalesce(flow_base_at,scheduled_at)) as base_at,
      max(greatest(scheduled_at,published_at,flow_dispatch_at)) as target_at
    from public.ig_publication_jobs
    where user_id=p_user and flow_id=p_id
    group by account_id
  ), progress as (
    select coalesce(jsonb_object_agg(account_id, to_jsonb(tails)), '{}'::jsonb) as accounts from tails
  )
  select jsonb_build_object('settings',f.settings,'state',f.state,'accounts',accounts,
    'revision',md5(jsonb_build_array(f.settings,f.cycle,accounts)::text))
  from public.ig_flows f cross join progress
  where f.user_id=p_user and f.id=p_id;
$$;

create or replace function public.ig_append_flow_media(p_user uuid,p_id uuid,p_jobs jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  snapshot jsonb;
  ids jsonb := p_jobs->'mediaIds';
  next_settings jsonb;
  queued integer;
  skipped integer;
  entered text[];
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where user_id=p_user and id=p_id for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state<>'active' then raise exception 'campaign_not_active'; end if;
  snapshot := public.ig_flow_append_snapshot(p_user,p_id);
  if snapshot->>'revision' is distinct from p_jobs->>'revision' then raise exception 'flow_changed'; end if;

  if jsonb_typeof(ids) is distinct from 'array' or jsonb_array_length(ids)=0
     or exists(select 1 from jsonb_array_elements_text(ids) i(id) where f.settings->'mediaIds' ? i.id)
     then raise exception 'invalid_media'; end if;
  perform 1 from public.ig_flow_library m
    where m.user_id=p_user and not m.retired and m.kind=f.settings->>'kind'
      and m.id in (select value::uuid from jsonb_array_elements_text(ids)) for share;
  get diagnostics queued = row_count;
  if queued<>jsonb_array_length(ids) then raise exception 'invalid_media_owner'; end if;
  if exists(
    select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j
    where not (f.settings->'accountIds' ? (j->>'account_id'))
      or not public.ig_flow_destination_authorized(p_user,p_id,(j->>'account_id')::uuid)
  ) then raise exception 'account_not_connected'; end if;
  if exists(
    select 1 from public.ig_flow_job_inputs(p_user,p_jobs) j
    where jsonb_array_length(j->'media_urls')<>1
      or not exists(select 1 from public.ig_flow_library m where m.user_id=p_user and not m.retired
        and ids ? m.id::text and m.url=j->'media_urls'->>0)
      or (j->>'cover_url' is not null and not exists(select 1 from public.ig_flow_library m
        where m.user_id=p_user and not m.retired and m.id::text=f.settings->>'coverId' and m.url=j->>'cover_url'))
      or public.ig_flow_media_skipped(p_id,(j->>'account_id')::uuid,array[j->'media_urls'->>0])
  ) then raise exception 'invalid_media_owner'; end if;

  with planned as (
    select j, (j->>'account_id')::uuid as destination,(j->>'flow_base_at')::timestamptz as base_at
    from public.ig_flow_job_inputs(p_user,p_jobs) j
  ), ordered as (
    select *,coalesce(f.settings->'_entrySkipAccountIds','[]'::jsonb) ? destination::text
      and row_number() over(partition by destination order by base_at)=1 as skip_entry from planned
  ), inserted as (
    insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,
      flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
    select (j->>'id')::uuid,p_user,destination,j->>'caption',j->>'format',array[j->'media_urls'->>0],
      (j->>'scheduled_at')::timestamptz,p_id,j->>'cover_url',
      coalesce((snapshot->'accounts'->destination::text->>'cycle')::integer,1),nullif(c.user_id,p_user),
      case when skip_entry then 'cancelled' else 'scheduled' end,
      case when skip_entry then 'flow_entry_skipped' end,base_at
    from ordered left join public.ig_publisher_connections c on c.account_id=destination
    returning account_id,status
  )
  select count(*) filter(where status='scheduled'),count(*) filter(where status='cancelled'),
    array_agg(account_id::text) filter(where status='cancelled')
    into queued,skipped,entered from inserted;
  if queued+skipped=0 then raise exception 'no_unused_media'; end if;
  next_settings := jsonb_set(f.settings,'{mediaIds}',(f.settings->'mediaIds')||ids);
  if entered is not null then
    next_settings := jsonb_set(next_settings,'{_entrySkipAccountIds}',(f.settings->'_entrySkipAccountIds')-entered);
  end if;
  if p_jobs ? 'splitOrder' then
    next_settings := jsonb_set(next_settings,'{_splitOrder}',p_jobs->'splitOrder');
  end if;
  update public.ig_flows set settings=next_settings,plan_token=null where id=p_id;
  return jsonb_build_object('added',jsonb_array_length(ids),'queued',queued,'skipped',skipped);
end;
$$;

-- Maintenance may have observed an empty queue just before waiting for
-- the append transaction. Recheck with a fresh snapshot after locking.
create or replace function public.ig_guard_flow_completion()
returns trigger language plpgsql set search_path='' as $$
begin
  if exists(select 1 from public.ig_publication_jobs where flow_id=old.id
       and status in ('scheduled','processing')) then return null; end if;
  return new;
end;
$$;
drop trigger if exists ig_guard_flow_completion on public.ig_flows;
create trigger ig_guard_flow_completion before update of state on public.ig_flows
  for each row when (new.state='completed' and old.state='active')
  execute function public.ig_guard_flow_completion();

revoke all on function public.ig_flow_append_snapshot(uuid,uuid),public.ig_append_flow_media(uuid,uuid,jsonb),
  public.ig_guard_flow_completion() from public,anon,authenticated;
grant execute on function public.ig_flow_append_snapshot(uuid,uuid),public.ig_append_flow_media(uuid,uuid,jsonb)
  to service_role;
commit;
