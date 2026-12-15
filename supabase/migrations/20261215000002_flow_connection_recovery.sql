begin;

-- Account rotation is entered only after the backend has verified the Meta
-- identity. Keep the existing account, Vault reference, user pause and quota.
-- The old expiry belongs to the old credential. OAuth callers write the
-- provider's new expiry in the same transaction after ig_connect_account.
create or replace function public.ig_rotate_verified_credential(
  p_account uuid, p_token text, p_manual boolean
) returns void language plpgsql security invoker set search_path = '' as $$
declare
  owner_id uuid;
  graph text;
  connection public.ig_publisher_connections%rowtype;
  unchanged boolean;
begin
  if coalesce(length(btrim(p_token)),0)=0 or length(p_token)>4096 then
    raise exception 'invalid_connection';
  end if;
  select c.user_id,c.graph_id into strict owner_id,graph
    from public.ig_publisher_connections c where c.account_id=p_account;
  perform pg_advisory_xact_lock(hashtextextended(graph,0));
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text,0));

  -- Monitor writes lock health before the connection through the alert trigger.
  perform 1 from public.ig_account_health
    where account_id=p_account and user_id=owner_id for update;
  select * into strict connection from public.ig_publisher_connections
    where account_id=p_account and user_id=owner_id and graph_id=graph for update;
  if p_manual and connection.provider='instagram' then
    raise exception 'use_instagram_login';
  end if;
  select v.decrypted_secret=p_token into strict unchanged
    from vault.decrypted_secrets v where v.id=connection.secret_id;
  if not unchanged then
    perform vault.update_secret(connection.secret_id,p_token);
  end if;
  update public.ig_publisher_connections
     set reconnect_required=false,
         token_expires_at=case when unchanged then token_expires_at else null end
   where account_id=p_account and user_id=owner_id;

  -- Vault rotations keep secret_id stable, so ig_connection_health_sync may
  -- have skipped the refresh. Invalidate probes still using the prior token.
  update public.ig_account_health
     set state='healthy',candidate='healthy',failures=0,error_code=null,
         checked_at=now(),last_healthy_at=now(),next_check_at=now()+interval '1 minute',lease=null
   where account_id=p_account and user_id=owner_id;
end;
$$;
revoke all on function public.ig_rotate_verified_credential(uuid,text,boolean)
  from public, anon, authenticated, service_role;

create or replace function public.ig_replace_token(p_account uuid,p_token text)
returns void language plpgsql security definer set search_path='' as $$
begin
  perform public.ig_rotate_verified_credential(p_account,p_token,true);
end;
$$;

create or replace function public.ig_connect_account(p_user uuid,p_graph text,p_username text,p_token text)
returns uuid language plpgsql security definer set search_path='' as $$
declare
  existing public.ig_publisher_connections%rowtype;
  account uuid;
  secret uuid;
begin
  if p_user is null or p_graph is null or p_graph !~ '^[0-9]{5,30}$'
    or coalesce(length(p_username),0)=0 or coalesce(length(btrim(p_token)),0)=0
    or length(p_token)>4096 then raise exception 'invalid_connection'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_graph,0));
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into existing from public.ig_publisher_connections where graph_id=p_graph;
  if found then
    if existing.user_id<>p_user then raise exception 'account_already_connected'; end if;
    perform public.ig_rotate_verified_credential(existing.account_id,p_token,false);
    update public.instagram_accounts set username=p_username where id=existing.account_id and user_id=p_user;
    return existing.account_id;
  end if;
  select account_id into account from public.ig_disconnected_accounts where graph_id=p_graph and user_id=p_user for update;
  if found then
    update public.instagram_accounts set username=p_username,avatar_url=null where id=account and user_id=p_user;
    delete from public.ig_disconnected_accounts where account_id=account and user_id=p_user;
  else
    insert into public.instagram_accounts(user_id,username,name,status) values(p_user,p_username,p_username,'active') returning id into account;
  end if;
  secret:=vault.create_secret(p_token);
  insert into public.ig_publisher_connections(account_id,user_id,graph_id,secret_id) values(account,p_user,p_graph,secret);
  return account;
end;
$$;

revoke all on function public.ig_replace_token(uuid,text), public.ig_connect_account(uuid,text,text,text)
  from public, anon, authenticated;
grant execute on function public.ig_replace_token(uuid,text), public.ig_connect_account(uuid,text,text,text)
  to service_role;
commit;
