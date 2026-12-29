begin;

-- Accounts of other people in the person's dashboard and metrics: only the ones that are in
-- one of their open flows now and can be read. Before, whoever had published once through a
-- flow stayed there forever, even after leaving it.
create or replace function public.ig_list_owner_shared_accounts(p_user uuid)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'account_id', shared.account_id, 'account_owner', shared.account_owner, 'active', true)), '[]'::jsonb)
  from (
    select distinct s.account_id, s.account_owner
    from public.ig_flow_shared_accounts s
    join public.ig_flows f on f.id = s.flow_id
    join public.ig_publisher_connections c on c.account_id = s.account_id and c.user_id = s.account_owner
    where f.user_id = p_user and s.account_owner <> p_user
      and f.state in ('active', 'paused') and not c.reconnect_required
  ) shared;
$$;

revoke execute on function public.ig_list_owner_shared_accounts(uuid) from public, anon, authenticated;
grant execute on function public.ig_list_owner_shared_accounts(uuid) to service_role;

commit;
