begin;

-- Remove the 50-account limit on Instagram flows (both own additions and shared flow invites).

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
 select coalesce(array_agg(id),'{}'::uuid[]) into additions from (select distinct id from unnest(p_accounts) ids(id) where not(f.settings->'accountIds' @> jsonb_build_array(id::text))) x;
 if cardinality(additions)=0 then return jsonb_build_object('added',0,'queued',0); end if;
 if exists(select 1 from unnest(additions) ids(id) where not public.ig_flow_destination_ready(p_user,p_id,ids.id)) then raise exception 'account_not_connected'; end if;
 combined:=(f.settings->'accountIds')||to_jsonb(additions);
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled';
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;
 if coalesce(f.settings->>'schedule','gap')='slots' then
   first_at:=date_trunc('minute',first_at);
 end if;
 with source_account as (
 select account_id from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled'
 group by account_id order by count(*) desc,account_id limit 1
 ), media_templates as (
 select distinct on (format,media_urls) caption,format,media_urls,coalesce(flow_base_at,scheduled_at) as base_at,cover_url
 from public.ig_publication_jobs where flow_id=p_id and user_id=p_user and status='scheduled'
 and (f.settings->>'distribution'='split' or account_id=(select account_id from source_account))
 order by format,media_urls,coalesce(flow_base_at,scheduled_at),id
 ), slotted as (
 select *, case when coalesce(f.settings->>'schedule','gap')='slots'
   then date_trunc('minute',base_at)
   else date_bin(make_interval(secs=>greatest(3,(f.settings->>'gapMinutes')::double precision)*60),base_at,first_at)
 end as slot_at from media_templates
 ), templates as (
 select distinct on (slot_at,case when f.settings->>'distribution'='split' then media_urls else '{}'::text[] end)
 caption,format,media_urls,slot_at as base_at,cover_url
 from slotted order by slot_at,case when f.settings->>'distribution'='split' then media_urls else '{}'::text[] end,base_at,format,media_urls
 ), candidates as materialized (
 select account.id as account_id,j.*,
 case when coalesce((f.settings->>'gapPostDelay')::boolean,true)
 then 60000 + floor(random()*840001)::integer else 0 end as delay_ms
 from unnest(additions) account(id) cross join templates j
 where not public.ig_flow_media_skipped(p_id,account.id,j.media_urls)
 and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
 select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
 and prior.media_urls && j.media_urls and prior.status in ('scheduled','processing','published','uncertain')
 and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle)))
 )
 insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,error_code,flow_base_at)
 select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,j.base_at+j.delay_ms*interval '1 millisecond',now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),
 case when j.base_at=first_at then 'cancelled' else 'scheduled' end,
 case when j.base_at=first_at then 'flow_entry_skipped' else null end,
 case when j.delay_ms>0 then j.base_at else null end
 from candidates j;
 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

create or replace function public.ig_preview_flow_invite(p_user uuid, p_code text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object(
    'name', f.name,
    'trial_reels', coalesce((f.settings->>'trialReels')::boolean, false),
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'username', a.username) order by a.username, a.id)
      from public.instagram_accounts a
      where a.user_id = p_user
        and public.ig_flow_account_ready(p_user, a.id)
        and not (coalesce(f.settings->'accountIds', '[]'::jsonb) ? a.id::text)
        and (
          not coalesce((f.settings->>'trialReels')::boolean, false)
          or coalesce((
            select fl.followers_count
            from public.ig_account_followers_latest fl
            where fl.account_id = a.id and fl.user_id = p_user
          ), 0) > 200
        )
    ), '[]'::jsonb)
  ) into result
  from public.ig_flow_invites i
  join public.ig_flows f on f.id = i.flow_id
  where i.code_hash = sha256(convert_to(p_code, 'UTF8'))
    and i.expires_at > now()
    and f.state = 'active'
    and f.user_id <> p_user;
  if result is null then raise exception 'invalid_flow_invite'; end if;
  return result;
end;
$$;

create or replace function public.ig_accept_flow_invite(p_user uuid, p_code text, p_accounts uuid[])
returns jsonb language plpgsql set search_path = '' as $$
declare
  f public.ig_flows;
  invite_hash bytea := sha256(convert_to(p_code, 'UTF8'));
begin
  select f0.* into f
  from public.ig_flow_invites i
  join public.ig_flows f0 on f0.id = i.flow_id
  where i.code_hash = invite_hash and i.expires_at > now() and f0.user_id <> p_user;
  if not found then raise exception 'invalid_flow_invite'; end if;

  perform pg_advisory_xact_lock(hashtextextended(f.user_id::text, 0));
  select * into f from public.ig_flows where id = f.id and user_id = f.user_id and state = 'active' for update;
  if not found or not exists(
    select 1 from public.ig_flow_invites
    where flow_id = f.id and code_hash = invite_hash and expires_at > now()
  ) then
    raise exception 'invalid_flow_invite';
  end if;

  if p_accounts is null or cardinality(p_accounts) < 1 or array_position(p_accounts, null) is not null then
    raise exception 'invalid_accounts';
  end if;
  if exists(select 1 from unnest(p_accounts) a(id) where not public.ig_flow_account_ready(p_user, a.id)) then
    raise exception 'account_not_connected';
  end if;
  if coalesce((f.settings->>'trialReels')::boolean, false) and exists(
    select 1 from unnest(p_accounts) a(id)
    where coalesce((
      select fl.followers_count
      from public.ig_account_followers_latest fl
      where fl.account_id = a.id and fl.user_id = p_user
    ), 0) <= 200
  ) then
    raise exception 'trial_followers_required';
  end if;

  insert into public.ig_flow_shared_accounts(flow_id, account_id, account_owner)
  select f.id, a.id, p_user from unnest(p_accounts) a(id) on conflict do nothing;

  return public.ig_sync_flow_accounts(f.user_id, f.id, p_accounts, p_user);
end;
$$;

revoke all on function
  public.ig_sync_flow_accounts(uuid, uuid, uuid[], uuid),
  public.ig_preview_flow_invite(uuid, text),
  public.ig_accept_flow_invite(uuid, text, uuid[])
from public, anon, authenticated;

grant execute on function
  public.ig_sync_flow_accounts(uuid, uuid, uuid[], uuid),
  public.ig_preview_flow_invite(uuid, text),
  public.ig_accept_flow_invite(uuid, text, uuid[])
to service_role;

commit;
