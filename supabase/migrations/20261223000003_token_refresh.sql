-- Instagram Login tokens are renewed before their 60 days end.
-- Safe to run again: every AWS deploy replays the migrations.

-- When the next renewal may be tried, so a refused one is not repeated every minute.
alter table public.ig_publisher_connections
  add column if not exists token_refresh_at timestamptz not null default '-infinity';

-- Save the renewed token only if the account still holds the one that was renewed:
-- a reconnection made in the meantime wins.
create or replace function public.ig_save_refreshed_token(p_account uuid, p_old text, p_token text, p_expires timestamptz)
returns boolean language plpgsql security definer set search_path='' as $$
declare credential uuid;
begin
  if coalesce(length(btrim(p_token)),0)=0 or length(p_token)>4096 or p_expires is null or p_expires<=now()
    then raise exception 'invalid_connection'; end if;
  select c.secret_id into credential from public.ig_publisher_connections c
    where c.account_id=p_account and c.provider='instagram' and not c.reconnect_required for update;
  if credential is null or not exists(select 1 from vault.decrypted_secrets v where v.id=credential and v.decrypted_secret=p_old)
    then return false; end if;
  perform vault.update_secret(credential,p_token);
  update public.ig_publisher_connections set token_expires_at=p_expires where account_id=p_account;
  return true;
end;
$$;
revoke all on function public.ig_save_refreshed_token(uuid,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.ig_save_refreshed_token(uuid,text,text,timestamptz) to service_role;
