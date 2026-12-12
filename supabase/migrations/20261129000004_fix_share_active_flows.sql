begin;

-- Fix and complete active flow sharing:
-- 1. Enforce Reels Teste (>200 followers) on invite preview and acceptance.
-- 2. Enforce and expose remaining flow account capacity (max 50 accounts).
-- 3. Allow flow owners to inspect participating shared accounts and remove them.
-- 4. Clean up _entrySkipAccountIds when a shared account is removed.

create or replace function public.ig_remove_shared_flow_account()
returns trigger language plpgsql set search_path = '' as $$
begin
  update public.ig_flows
  set settings = jsonb_set(
    case
      when settings ? '_entrySkipAccountIds'
      then jsonb_set(settings, '{_entrySkipAccountIds}', coalesce(settings->'_entrySkipAccountIds', '[]'::jsonb) - old.account_id::text)
      else settings
    end,
    '{accountIds}',
    coalesce(settings->'accountIds', '[]'::jsonb) - old.account_id::text
  )
  where id = old.flow_id;

  update public.ig_publication_jobs
  set status = 'cancelled', error_code = 'flow_access_revoked'
  where flow_id = old.flow_id
    and account_id = old.account_id
    and shared_account_owner = old.account_owner
    and (status = 'scheduled' or (status = 'processing' and not publish_started));
  return old;
end;
$$;

create or replace function public.ig_preview_flow_invite(p_user uuid, p_code text)
returns jsonb language plpgsql stable set search_path = '' as $$
declare result jsonb;
begin
  select jsonb_build_object(
    'name', f.name,
    'trial_reels', coalesce((f.settings->>'trialReels')::boolean, false),
    'remaining_slots', greatest(0, 50 - jsonb_array_length(coalesce(f.settings->'accountIds', '[]'::jsonb))),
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
  new_count integer;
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

  if p_accounts is null or cardinality(p_accounts) not between 1 and 50 or array_position(p_accounts, null) is not null then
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

  select count(*) into new_count
  from (
    select distinct id from unnest(p_accounts) a(id)
    where not (coalesce(f.settings->'accountIds', '[]'::jsonb) @> jsonb_build_array(id::text))
  ) pending;
  if jsonb_array_length(coalesce(f.settings->'accountIds', '[]'::jsonb)) + new_count > 50 then
    raise exception 'flow_account_limit_reached';
  end if;

  insert into public.ig_flow_shared_accounts(flow_id, account_id, account_owner)
  select f.id, a.id, p_user from unnest(p_accounts) a(id) on conflict do nothing;

  return public.ig_sync_flow_accounts(f.user_id, f.id, p_accounts, p_user);
end;
$$;

create or replace function public.ig_list_flow_participants(p_user uuid, p_flow uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare result jsonb;
begin
  perform 1 from public.ig_flows where id = p_flow and user_id = p_user;
  if not found then raise exception 'invalid_flow'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'account_id', a.id,
    'username', a.username
  ) order by a.username, a.id), '[]'::jsonb)
  into result
  from public.ig_flow_shared_accounts s
  join public.instagram_accounts a on a.id = s.account_id and a.user_id = s.account_owner
  where s.flow_id = p_flow;
  return result;
end;
$$;

create or replace function public.ig_revoke_shared_flow_account(p_user uuid, p_flow uuid, p_account uuid)
returns void language plpgsql set search_path = '' as $$
begin
  perform 1 from public.ig_flows f
  where f.id = p_flow
    and exists(
      select 1 from public.ig_flow_shared_accounts s
      where s.flow_id = f.id
        and s.account_id = p_account
        and (s.account_owner = p_user or f.user_id = p_user)
    )
  for update;
  if not found then return; end if;

  delete from public.ig_flow_shared_accounts s
  using public.ig_flows f
  where s.flow_id = p_flow
    and s.account_id = p_account
    and f.id = s.flow_id
    and (s.account_owner = p_user or f.user_id = p_user);
end;
$$;

revoke all on function
  public.ig_remove_shared_flow_account(),
  public.ig_preview_flow_invite(uuid, text),
  public.ig_accept_flow_invite(uuid, text, uuid[]),
  public.ig_list_flow_participants(uuid, uuid),
  public.ig_revoke_shared_flow_account(uuid, uuid, uuid)
from public, anon, authenticated;

grant execute on function
  public.ig_remove_shared_flow_account(),
  public.ig_preview_flow_invite(uuid, text),
  public.ig_accept_flow_invite(uuid, text, uuid[]),
  public.ig_list_flow_participants(uuid, uuid),
  public.ig_revoke_shared_flow_account(uuid, uuid, uuid)
to service_role;

commit;
