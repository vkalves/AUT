begin;

-- A Reels Teste flow must publish only trial reels. The flow builder already
-- forces the Reel format, but the guarantee also has to hold for legacy rows,
-- shared flows and any direct database write, so it is enforced here too.
create or replace function public.ig_guard_trial_jobs()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
declare
  trial boolean;
begin
  if new.flow_id is null then
    return new;
  end if;

  select coalesce((f.settings->>'trialReels')::boolean, false)
    into trial
    from public.ig_flows f
   where f.id = new.flow_id;

  if coalesce(trial, false) and new.format <> 'Reel' then
    raise exception 'invalid_trial_media';
  end if;

  return new;
end;
$$;

revoke all on function public.ig_guard_trial_jobs() from public, anon, authenticated;
grant execute on function public.ig_guard_trial_jobs() to service_role;

drop trigger if exists ig_guard_trial_jobs on public.ig_publication_jobs;
create trigger ig_guard_trial_jobs
before insert or update of format, media_urls, flow_id on public.ig_publication_jobs
for each row
execute function public.ig_guard_trial_jobs();

-- Repair any queued job that would break the guarantee. Jobs already sent to
-- Meta (publish_started) are left alone so a publication is never duplicated.
update public.ig_publication_jobs j
   set status = 'cancelled',
       error_code = 'invalid_trial_media',
       lock_token = null,
       locked_at = null
  from public.ig_flows f
 where f.id = j.flow_id
   and coalesce((f.settings->>'trialReels')::boolean, false)
   and j.status in ('scheduled', 'processing')
   and not j.publish_started
   and j.format <> 'Reel';

commit;
