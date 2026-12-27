-- Connects one of the profiles of an open account choice and keeps the choice
-- open, so a single Meta authorization can connect several accounts. Choosing
-- only one account still goes through ig_complete_login, unchanged.
-- Safe to run again: every AWS deploy replays the migrations.

create or replace function public.ig_connect_chosen_account(p_state text,p_proof text,p_graph text,p_username text,
 p_token text,p_business text,p_expires timestamptz,p_app_client_id text,p_config_id text)
returns uuid language plpgsql security invoker set search_path='' as $$
declare operation public.ig_login_states%rowtype;
begin
 -- Shared: accounts of the same choice connect side by side, but the choice cannot be closed meanwhile.
 select * into operation from public.ig_login_states where state_hash=p_state and verifier_hash=p_proof and expires_at>now() for share;
 if not found or operation.operation_status<>'selection_required' or operation.pending_grant is null then raise exception 'invalid_selection'; end if;
 if p_username is null or p_graph is null or p_graph !~ '^[0-9]{5,30}$' or
   not coalesce(operation.operation_result->'accounts' @> jsonb_build_array(jsonb_build_object('id',p_graph)),false) or
   (operation.expected_username is not null and lower(p_username)<>operation.expected_username) or
   (operation.expected_graph_id is not null and p_graph<>operation.expected_graph_id)
 then raise exception 'account_mismatch'; end if;
 if public.avanca_account_status(operation.user_id) is distinct from 'approved' then raise exception 'account_not_approved'; end if;
 if operation.meta_app_id is not null then
  return public.ig_connect_meta_app(operation.user_id,operation.meta_app_id,p_graph,p_username,p_token,p_business,p_expires,p_app_client_id,p_config_id);
 end if;
 return public.ig_connect_unified(operation.user_id,p_graph,p_username,p_token,p_business,p_expires);
end; $$;
revoke all on function public.ig_connect_chosen_account(text,text,text,text,text,text,timestamptz,text,text) from public,anon,authenticated;
grant execute on function public.ig_connect_chosen_account(text,text,text,text,text,text,timestamptz,text,text) to service_role;
