begin;

alter table public.ig_publication_jobs add column if not exists container_created_at timestamptz;
create index if not exists ig_jobs_unusable_media
  on public.ig_publication_jobs(flow_id,account_id) where status in ('failed','uncertain');

create or replace function public.ig_realign_flow_queue()
returns integer language plpgsql set search_path='' as $$
declare
  target record;
  j public.ig_publication_jobs;
  cfg jsonb;
  anchor timestamptz;
  prev_base timestamptz;
  prev_target timestamptz;
  old_base timestamptz;
  jitter interval;
  spacing interval;
  pause interval;
  required_spacing interval;
  fixed boolean;
  n bigint;
  changed integer := 0;
  refresh_container boolean;
begin
  for target in
    select q.flow_id,q.account_id,min(q.scheduled_at) as oldest
    from public.ig_publication_jobs q join public.ig_flows f on f.id=q.flow_id
    join public.ig_publisher_connections c on c.account_id=q.account_id
    where q.status='scheduled' and not q.publish_started and f.state='active'
      and q.scheduled_at<=now() and q.next_attempt_at<=now() and c.publish_retry_at<=now()
      and public.ig_flow_window_expired(q,f.settings)
      and public.ig_flow_destination_ready(q.user_id,q.flow_id,q.account_id)
      and not exists(select 1 from public.ig_publication_jobs prior
        where prior.flow_id=q.flow_id and prior.account_id=q.account_id and prior.status='scheduled'
        and (coalesce(prior.flow_base_at,prior.scheduled_at),prior.id)<(coalesce(q.flow_base_at,q.scheduled_at),q.id))
    group by q.flow_id,q.account_id order by oldest,q.flow_id,q.account_id limit 100
  loop
    begin
      select settings into cfg from public.ig_flows where id=target.flow_id and state='active' for share skip locked;
      if not found then continue; end if;
      perform 1 from public.ig_publisher_connections where account_id=target.account_id for update skip locked;
      if not found or exists(select 1 from public.ig_publication_jobs p
          where p.account_id=target.account_id and p.status='processing') then continue; end if;
      fixed := coalesce(cfg->>'schedule'='slots',false);
      spacing := make_interval(secs=>60 * case when fixed then 3 else greatest(3,(cfg->>'gapMinutes')::double precision) end);
      pause := make_interval(secs=>60*coalesce((cfg->>'restMinutes')::double precision,0));
      select count(*),max(coalesce(published_at,flow_dispatch_at,locked_at)) into n,prev_target
        from public.ig_publication_jobs where flow_id=target.flow_id and account_id=target.account_id
          and status in ('published','uncertain');
      prev_base := null;
      for j in select * from public.ig_publication_jobs
        where flow_id=target.flow_id and account_id=target.account_id and status='scheduled' and not publish_started
        order by coalesce(flow_base_at,scheduled_at),id for update nowait
      loop
        old_base := coalesce(j.flow_base_at,j.scheduled_at);
        jitter := j.scheduled_at-old_base;
        if jitter not between interval '1 minute' and interval '15 minutes' then
          jitter := interval '1 minute'+floor(random()*840001)*interval '1 millisecond';
        end if;
        if prev_base is null then
          exit when not public.ig_flow_window_expired(j,cfg) or j.next_attempt_at>now();
          anchor := greatest(now()-jitter,old_base+spacing);
          if not fixed then
            anchor := date_bin(spacing,now(),old_base)+spacing;
          end if;
        else
          anchor := greatest(old_base,prev_base+spacing);
        end if;
        required_spacing := spacing;
        if n>0 and n%greatest(1,coalesce((cfg->>'batchSize')::integer,500))=0 then
          required_spacing := spacing + pause;
        end if;
        anchor := greatest(anchor,prev_base+required_spacing,prev_target+required_spacing-interval '15 minutes');
        if fixed then
          anchor := public.ig_next_flow_slot(cfg,anchor);
          if anchor is null then raise exception 'invalid_schedule'; end if;
        end if;
        -- Preserve the draw unless it would put this video ahead of its predecessor.
        jitter := least(interval '15 minutes',greatest(jitter,prev_target+required_spacing-anchor));
        -- A slow Reel may outlive the posting window. Reuse unstarted
        -- preparations while they are valid, even across multiple slots.
        -- For legacy preparations the claim time is the best available hint.
        refresh_container := j.container_id is not null and
          anchor+jitter >= coalesce(j.container_created_at,j.locked_at,j.scheduled_at) + interval '24 hours';
        update public.ig_publication_jobs set flow_base_at=anchor,scheduled_at=anchor+jitter,
          container_id=case when refresh_container then null else container_id end,
          container_created_at=case when refresh_container then null else container_created_at end,
          container_checks=case when refresh_container then 0 else container_checks end
          where id=j.id and status='scheduled' and not publish_started
            and (flow_base_at,scheduled_at) is distinct from (anchor,anchor+jitter);
        if found then changed := changed+1; end if;
        prev_base := anchor;
        prev_target := anchor+jitter;
        n := n+1;
      end loop;
    exception when lock_not_available then continue;
      when data_exception or raise_exception then
        raise warning 'Invalid schedule for flow %',target.flow_id;
    end;
  end loop;
  return changed;
end;
$$;

-- Use a single reference account even in split mode. Taking the union of
-- different accounts created multiple videos for the same nominal slot.
create or replace function public.ig_sync_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[], p_account_owner uuid)
 returns jsonb
 language plpgsql
 set search_path to ''
as $function$
declare f public.ig_flows; combined jsonb; additions uuid[]; queued integer; first_at timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
 select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
 if not found then raise exception 'invalid_flow'; end if;
 if f.state<>'active' then raise exception 'campaign_not_active'; end if;
 if p_accounts is null or cardinality(p_accounts) < 1 or array_position(p_accounts,null) is not null then raise exception 'invalid_accounts'; end if;
 select coalesce(array_agg(id order by first_pos),'{}'::uuid[]) into additions from (
   select id,min(pos) as first_pos from unnest(p_accounts) with ordinality ids(id,pos)
   where not(f.settings->'accountIds' @> jsonb_build_array(id::text)) group by id
 ) x;
 if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0); end if;
 if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then raise exception 'account_not_connected'; end if;
 combined:=(f.settings->'accountIds')||to_jsonb(additions);
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now();
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;
 with source_account as (
 select account_id from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now()
 group by account_id order by count(*) desc,account_id limit 1
 ), media_templates as (
 select distinct on (format,media_urls) caption,format,media_urls,coalesce(flow_base_at,scheduled_at) as base_at,cover_url
 from public.ig_publication_jobs where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now()
 and account_id=(select account_id from source_account)
 order by format,media_urls,coalesce(flow_base_at,scheduled_at),id
 ), slotted as (
 select *, case when coalesce(f.settings->>'schedule','gap')='slots'
   then date_trunc('minute',base_at)
   else base_at
 end as slot_at from media_templates
 ), templates as (
 select distinct on (slot_at)
 caption,format,media_urls,slot_at as base_at,cover_url
 from slotted order by slot_at,base_at,format,media_urls
 ), upcoming as (
 -- Identify the entry slot before filtering out previously used media.
 select *,min(base_at) over() as entry_at from templates
 ), candidates as materialized (
 select account.id as account_id,j.*,
 row_number() over(partition by account.id order by j.base_at) as position_index,
 60000 + floor(random()*840001)::integer as delay_ms
 from unnest(additions) account(id) cross join upcoming j
 where not public.ig_flow_media_skipped(p_id,account.id,j.media_urls)
 and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
 select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
 and prior.media_urls && j.media_urls and prior.status in ('scheduled','processing','published','uncertain')
 and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle)))
 )
 insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
 select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,max(j.base_at+j.delay_ms*interval '1 millisecond'-j.position_index*interval '3 minutes')
   over(partition by j.account_id order by j.base_at)+j.position_index*interval '3 minutes',now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),
 case when j.base_at=j.entry_at then 'cancelled' else 'scheduled' end,
 case when j.base_at=j.entry_at then 'flow_entry_skipped' else null end,
 j.base_at
 from candidates j;
 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

revoke all on function public.ig_realign_flow_queue(),public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid)
  from public,anon,authenticated;
grant execute on function public.ig_realign_flow_queue(),public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid)
  to service_role;

commit;
