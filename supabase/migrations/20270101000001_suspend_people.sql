-- An approved person can be suspended and get the access back.
--
-- Suspending already closes the site and the database to the person, because everything asks
-- avanca_account_status for 'approved'. What still runs on its own is the publisher, so the
-- same step holds it: the flows stop and the loose posts wait. Nothing is deleted.
begin;

alter table public.avanca_account_approvals drop constraint if exists avanca_account_approvals_status_check;
alter table public.avanca_account_approvals add constraint avanca_account_approvals_status_check
  check (status in ('pending','approved','rejected','suspended'));

create or replace function public.avanca_admin_suspend_account(p_actor uuid, p_target uuid, p_suspend boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare flows integer := 0; posts integer := 0;
begin
  if not exists(select 1 from public.avanca_admins where user_id=p_actor) then raise exception 'forbidden'; end if;
  if p_suspend is null then raise exception 'invalid_approval'; end if;
  -- Also keeps the administrator from locking the site for themselves.
  if exists(select 1 from public.avanca_admins where user_id=p_target) then raise exception 'cannot_suspend_admin'; end if;
  if not exists(select 1 from auth.users where id=p_target) then raise exception 'user_not_found'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_target::text,0));
  update public.avanca_account_approvals set status=case when p_suspend then 'suspended' else 'approved' end,
    reviewed_at=now(),reviewed_by=p_actor
  where user_id=p_target and status=case when p_suspend then 'approved' else 'suspended' end;
  if not found then raise exception 'account_not_pending'; end if;

  if p_suspend then
    -- With a reason of its own, so the robot does not start them again and the person knows why.
    -- That includes the flows it had stopped by itself, which it would restart.
    update public.ig_flows set state='paused',last_error='account_suspended'
      where user_id=p_target and (state='active' or state='paused' and last_error is not null);
    get diagnostics flows=row_count;
    update public.ig_publication_jobs set next_attempt_at='2999-01-01T00:00:00Z',error_code='account_suspended'
      where user_id=p_target and flow_id is null and status='scheduled' and not publish_started;
    get diagnostics posts=row_count;
  else
    -- Posts whose time passed meanwhile would all go out at once: they do not go out.
    update public.ig_publication_jobs set status='cancelled'
      where user_id=p_target and flow_id is null and status='scheduled' and error_code='account_suspended'
        and scheduled_at<now();
    update public.ig_publication_jobs set next_attempt_at=scheduled_at,error_code=null
      where user_id=p_target and flow_id is null and status='scheduled' and error_code='account_suspended';
    get diagnostics posts=row_count;
    select count(*) into flows from public.ig_flows where user_id=p_target and state='paused' and last_error='account_suspended';
  end if;
  return jsonb_build_object('flows',flows,'posts',posts);
end; $$;
revoke all on function public.avanca_admin_suspend_account(uuid,uuid,boolean) from public,anon,authenticated;
grant execute on function public.avanca_admin_suspend_account(uuid,uuid,boolean) to service_role;

commit;
