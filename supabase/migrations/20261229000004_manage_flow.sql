-- Changing a flow that already exists: its name, rhythm and captions, the accounts that
-- leave, and additions to flows that are paused or finished.
--
-- Everything here is new. The functions the publisher already uses stay as they are, so the
-- version still running while this deploy finishes keeps working.
begin;

-- The planned times of the next p_count posts, the first one at p_from or on the first slot
-- after it. p_offset is how many the account already posted, for the rest between batches.
-- Same rules as buildFlowJobs in flow.ts.
create or replace function public.ig_flow_times(cfg jsonb, p_from timestamptz, p_count integer, p_offset bigint)
returns timestamptz[] language plpgsql stable set search_path='' as $$
declare
  batch integer := greatest(1,coalesce((cfg->>'batchSize')::integer,500));
  rest interval := make_interval(secs=>60*coalesce((cfg->>'restMinutes')::double precision,0));
  gap interval := make_interval(secs=>60*greatest(3,coalesce((cfg->>'gapMinutes')::double precision,3)));
  cursor_at timestamptz := p_from;
  times timestamptz[] := '{}';
begin
  if cfg->>'schedule' is distinct from 'slots' then
    return array(select p_from+k*gap+((p_offset+k)/batch-p_offset/batch)*rest from generate_series(0,p_count-1) k order by k);
  end if;
  for n in 1..p_count loop
    cursor_at := public.ig_next_flow_slot(cfg,cursor_at);
    if cursor_at is null then raise exception 'invalid_schedule'; end if;
    times := times||cursor_at;
    cursor_at := cursor_at+interval '3 minutes'+case when (p_offset+n)%batch=0 then rest else interval '0' end;
  end loop;
  return times;
end; $$;

-- When an account may post again after its last planned time.
create or replace function public.ig_flow_resume_at(cfg jsonb, p_last timestamptz, p_total bigint)
returns timestamptz language sql stable set search_path='' as $$
  select p_last+make_interval(secs=>60*(
    case when cfg->>'schedule'='slots' then 3 else greatest(3,coalesce((cfg->>'gapMinutes')::double precision,3)) end
    +case when p_total>0 and p_total%greatest(1,coalesce((cfg->>'batchSize')::integer,500))=0
      then coalesce((cfg->>'restMinutes')::double precision,0) else 0 end));
$$;

-- Moves the waiting videos to the rhythm the flow has now. Order, captions and random delays
-- stay. p_before is the rhythm they were planned with: a post whose time came and that is
-- still within its window stays where it is. The caller holds the lock of the flow.
create or replace function public.ig_retime_flow(p_id uuid, p_before jsonb)
returns integer language plpgsql set search_path='' as $$
declare
  cfg jsonb;
  opens timestamptz;
  fixed boolean;
  changed integer;
begin
  select settings,nullif(settings->>'startAt','')::timestamptz,coalesce(settings->>'schedule'='slots',false)
    into cfg,opens,fixed from public.ig_flows where id=p_id;
  perform 1 from public.ig_publication_jobs
    where flow_id=p_id and status='scheduled' and not publish_started order by id for update;
  with pending as materialized (
    select q.id,q.account_id,q.scheduled_at,q.container_id,coalesce(q.flow_base_at,q.scheduled_at) as base_at,
      coalesce(q.container_created_at,q.locked_at,q.scheduled_at) as prepared_at,
      coalesce(q.flow_base_at,q.scheduled_at)<=now() and not public.ig_flow_window_expired(q,p_before)
        and not public.ig_flow_window_expired(q,cfg) as going_out
    from public.ig_publication_jobs q where q.flow_id=p_id and q.status='scheduled' and not q.publish_started
  ), past as (
    select account_id,count(*) as total,max(base_at) as last_at from (
      select account_id,coalesce(flow_base_at,scheduled_at) as base_at from public.ig_publication_jobs
        where flow_id=p_id and status in ('processing','published','uncertain')
      union all select account_id,base_at from pending where going_out
    ) done group by account_id
  ), plans as materialized (
    select w.account_id,w.amount,
      case when coalesce((cfg->>'restMinutes')::double precision,0)>0
        then coalesce(p.total,0)%greatest(1,coalesce((cfg->>'batchSize')::integer,500)) else 0 end as position,
      -- An account that never posted keeps the start it was waiting for.
      case when fixed then public.ig_next_flow_slot(cfg,greatest(now()+interval '1 second',opens,public.ig_flow_resume_at(cfg,p.last_at,p.total)))
        else greatest(now()+interval '1 minute',opens,coalesce(public.ig_flow_resume_at(cfg,p.last_at,p.total),w.first_at)) end as from_at
    from (select account_id,count(*)::integer as amount,min(base_at) as first_at from pending where not going_out group by account_id) w
    left join past p using(account_id)
  ), calendars as materialized (
    select from_at,position,public.ig_flow_times(cfg,from_at,max(amount),position) as times from plans group by from_at,position
  ), numbered as (
    select *,(row_number() over(partition by account_id order by base_at,id))::integer as n from pending where not going_out
  ), placed as (
    select w.*,c.times[w.n] as next_base,
      case when w.scheduled_at-w.base_at between interval '1 minute' and interval '15 minutes' then w.scheduled_at-w.base_at
        else interval '1 minute'+floor(random()*840001)*interval '1 millisecond' end as delay
    from numbered w join plans p using(account_id) join calendars c using(from_at,position)
  ), targets as (
    select *,max(next_base+delay-n*interval '3 minutes') over(partition by account_id order by n)+n*interval '3 minutes' as next_target from placed
  )
  update public.ig_publication_jobs j set flow_base_at=t.next_base,scheduled_at=t.next_target,
    -- Meta drops a prepared video after a day.
    container_id=case when t.next_target>=t.prepared_at+interval '24 hours' then null else j.container_id end,
    container_created_at=case when t.next_target>=t.prepared_at+interval '24 hours' then null else j.container_created_at end,
    container_checks=case when t.next_target>=t.prepared_at+interval '24 hours' then 0 else j.container_checks end
  from targets t where j.id=t.id and (j.flow_base_at,j.scheduled_at) is distinct from (t.next_base,t.next_target);
  get diagnostics changed=row_count;
  return changed;
end; $$;

-- p_changes: {"name": …, "settings": {…}}, only with what changed. The publisher validates it.
create or replace function public.ig_edit_flow(p_user uuid, p_id uuid, p_changes jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  patch jsonb;
  cfg jsonb;
  old_texts text[];
  new_texts text[];
  retimed integer := 0;
  rewritten integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state not in ('active','paused') then raise exception 'campaign_stopped'; end if;
  select coalesce(jsonb_object_agg(key,value),'{}'::jsonb) into patch from jsonb_each(coalesce(p_changes->'settings','{}'::jsonb))
    where key in ('schedule','slots','timeZone','gapMinutes','batchSize','restMinutes','repeat','caption','variations');
  cfg := case when patch ? 'schedule' then f.settings-'slots'-'timeZone' else f.settings end||patch;
  if p_changes ? 'name' then cfg := cfg||jsonb_build_object('name',p_changes->'name'); end if;
  if cfg->>'schedule'='slots' and public.ig_next_flow_slot(cfg,now()) is null then raise exception 'invalid_schedule'; end if;
  update public.ig_flows set name=coalesce(p_changes->>'name',name),settings=cfg where id=p_id and (name,settings) is distinct from (coalesce(p_changes->>'name',name),cfg);

  if (select row(coalesce(cfg->>'schedule','gap'),(cfg->>'gapMinutes')::double precision,cfg->'slots',cfg->>'timeZone',
        coalesce((cfg->>'batchSize')::integer,500),coalesce((cfg->>'restMinutes')::double precision,0)))
     is distinct from (select row(coalesce(f.settings->>'schedule','gap'),(f.settings->>'gapMinutes')::double precision,f.settings->'slots',f.settings->>'timeZone',
        coalesce((f.settings->>'batchSize')::integer,500),coalesce((f.settings->>'restMinutes')::double precision,0)))
    then retimed := public.ig_retime_flow(p_id,f.settings); end if;

  -- Posts that were going out with the text of the flow get the new one. The text of a video
  -- or of its folder always wins, and a video already at Meta keeps what it was sent with.
  select coalesce(nullif(array(select v from jsonb_array_elements_text(coalesce(f.settings->'variations','[]'::jsonb)) with ordinality x(v,i) where v~'\S' order by i),'{}'),
      array[coalesce(f.settings->>'caption','')]),
    coalesce(nullif(array(select v from jsonb_array_elements_text(coalesce(cfg->'variations','[]'::jsonb)) with ordinality x(v,i) where v~'\S' order by i),'{}'),
      array[coalesce(cfg->>'caption','')]) into old_texts,new_texts;
  if old_texts is distinct from new_texts then
    with past as materialized (
      select account_id,count(*) as total from public.ig_publication_jobs
      where flow_id=p_id and status in ('processing','published','uncertain') group by account_id
    ), waiting as materialized (
      select q.id,q.caption,q.media_urls[1] as url,q.container_id is null and q.format<>'Story' as open,
        row_number() over(partition by q.account_id order by coalesce(q.flow_base_at,q.scheduled_at),q.id)-1+coalesce(p.total,0) as n
      from public.ig_publication_jobs q left join past p using(account_id)
      where q.flow_id=p_id and q.status='scheduled' and not q.publish_started
    ), own as materialized (
      select url,caption,coalesce(f.settings->'folderCaptions'->folder,'[]'::jsonb) as texts from public.ig_flow_library where user_id=p_user
    )
    update public.ig_publication_jobs j set caption=new_texts[1+w.n%cardinality(new_texts)] from waiting w left join own m using(url)
    where j.id=w.id and w.open and coalesce(w.caption,'')=any(old_texts)
      and not coalesce((m.caption~'\S' and m.caption=w.caption) or m.texts ? w.caption,false);
    get diagnostics rewritten=row_count;
  end if;
  return jsonb_build_object('retimed',retimed,'rewritten',rewritten,'next_at',(
    select min(coalesce(flow_base_at,scheduled_at)) from public.ig_publication_jobs
    where flow_id=p_id and status='scheduled' and coalesce(flow_base_at,scheduled_at)>now()));
end; $$;

-- Accounts leave the flow, own or shared, and stay connected to the site. What they would
-- still post is cancelled; in a split flow those videos belong to nobody else, so they go to
-- the end of the queue of the accounts that stay.
create or replace function public.ig_remove_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[])
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  leaving uuid[];
  staying uuid[];
  opens timestamptz;
  cancelled integer := 0;
  moved integer := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state not in ('active','paused') then raise exception 'campaign_stopped'; end if;
  if p_accounts is null or cardinality(p_accounts)<1 or array_position(p_accounts,null) is not null then raise exception 'invalid_accounts'; end if;
  select coalesce(array_agg(id::uuid) filter(where id::uuid=any(p_accounts)),'{}'),coalesce(array_agg(id::uuid order by pos) filter(where id::uuid<>all(p_accounts)),'{}')
    into leaving,staying from jsonb_array_elements_text(f.settings->'accountIds') with ordinality a(id,pos);
  if cardinality(leaving)=0 then return jsonb_build_object('removed',0,'cancelled',0,'moved',0); end if;
  if cardinality(staying)=0 then raise exception 'last_flow_account'; end if;

  perform 1 from public.ig_publication_jobs where flow_id=p_id and account_id=any(leaving)
    and status in ('scheduled','processing') and not publish_started order by id for update;
  if f.settings->>'distribution'='split' then
    -- The queue only takes posts of an active flow; a paused one goes back below.
    if f.state<>'active' then update public.ig_flows set state='active' where id=p_id; end if;
    opens := nullif(f.settings->>'startAt','')::timestamptz;
    with gone as (
      select q.*,row_number() over(order by coalesce(q.flow_base_at,q.scheduled_at),q.id) as r from public.ig_publication_jobs q
      where q.flow_id=p_id and q.account_id=any(leaving) and q.status in ('scheduled','processing') and not q.publish_started
    ), heirs as materialized (
      select a.id as account_id,nullif(c.user_id,p_user) as shared_owner,row_number() over(order by coalesce(t.waiting,0),a.id) as r,count(*) over() as total_heirs,
        coalesce(t.total,0) as total,t.base_at,t.target_at,coalesce(t.cycle,f.cycle) as cycle
      from unnest(staying) a(id) join public.ig_publisher_connections c on c.account_id=a.id
      left join lateral (select count(*) filter(where status in ('scheduled','processing')) as waiting,count(*) as total,max(flow_cycle) as cycle,
          max(coalesce(flow_base_at,scheduled_at)) as base_at,max(greatest(scheduled_at,published_at,flow_dispatch_at)) as target_at
        from public.ig_publication_jobs where flow_id=p_id and account_id=a.id and status in ('scheduled','processing','published','uncertain')) t on true
      where public.ig_flow_destination_authorized(p_user,p_id,a.id)
    ), given as (
      select g.*,h.account_id as heir,row_number() over(partition by h.account_id order by g.r)::integer as n from gone g
      cross join lateral (select o.account_id from heirs o where not public.ig_flow_media_skipped(p_id,o.account_id,g.media_urls)
          and (not coalesce((f.settings->>'avoidReuse')::boolean,false) or not exists(
            select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=o.account_id
              and prior.media_urls && g.media_urls and prior.status in ('scheduled','processing','published','uncertain')
              and (prior.flow_id is distinct from p_id or prior.flow_cycle=o.cycle)))
        order by ((o.r-g.r)%o.total_heirs+o.total_heirs)%o.total_heirs limit 1) h
    ), calendars as materialized (
      select h.account_id,public.ig_flow_times(f.settings,greatest(now()+interval '1 minute',opens,public.ig_flow_resume_at(f.settings,h.base_at,h.total)),
        (select max(n) from given where heir=h.account_id),h.total) as times
      from heirs h where exists(select 1 from given where heir=h.account_id)
    )
    insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,flow_base_at)
    select gen_random_uuid(),p_user,g.heir,g.caption,g.format,g.media_urls,
      max(greatest(c.times[g.n]+interval '1 minute'+floor(random()*840001)*interval '1 millisecond',h.target_at+interval '3 minutes')-g.n*interval '3 minutes')
        over(partition by g.heir order by g.n)+g.n*interval '3 minutes',
      now(),p_id,g.cover_url,h.cycle,h.shared_owner,'scheduled',c.times[g.n]
    from given g join heirs h on h.account_id=g.heir join calendars c on c.account_id=g.heir;
    get diagnostics moved=row_count;
  end if;
  update public.ig_publication_jobs set status='cancelled',error_code='removed_from_flow',lock_token=null,locked_at=null
    where flow_id=p_id and account_id=any(leaving) and status in ('scheduled','processing') and not publish_started;
  get diagnostics cancelled=row_count;
  delete from public.ig_flow_shared_accounts where flow_id=p_id and account_id=any(leaving);
  update public.ig_flows set state=f.state,last_error=f.last_error,settings=jsonb_set(
      case when settings ? '_entrySkipAccountIds' then jsonb_set(settings,'{_entrySkipAccountIds}',(settings->'_entrySkipAccountIds')-leaving::text[]) else settings end,
      '{accountIds}',(settings->'accountIds')-leaving::text[]) where id=p_id;
  return jsonb_build_object('removed',cardinality(leaving),'cancelled',cancelled-moved,'moved',moved);
end; $$;

-- New media (p_accounts null) or new accounts, also in a flow that is paused or finished.
-- A flow the robot stopped for lack of media or accounts, or that ended, goes on with what
-- arrives. A flow someone paused receives everything and stays paused.
-- p_jobs is the plan of ig_append_flow_media or ig_enter_flow, plus "position" for media:
-- "first" and "mixed" exchange the times of the waiting videos of each account; no time is
-- created or lost.
create or replace function public.ig_extend_flow(p_user uuid, p_id uuid, p_accounts uuid[], p_jobs jsonb)
returns jsonb language plpgsql set search_path='' as $$
declare
  f public.ig_flows;
  result jsonb;
  fresh_urls text[];
  back boolean;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select * into f from public.ig_flows where id=p_id and user_id=p_user for update;
  if not found then raise exception 'invalid_flow'; end if;
  if f.state not in ('active','paused','completed') then raise exception 'campaign_not_active'; end if;
  -- The queue only takes posts of an active flow. Nobody sees this state before the end.
  if f.state<>'active' then update public.ig_flows set state='active' where id=p_id; end if;

  if p_accounts is not null then result := public.ig_enter_flow(p_user,p_id,p_user,p_accounts,p_jobs);
  else
    result := public.ig_append_flow_media(p_user,p_id,p_jobs);
    if p_jobs->>'position' in ('first','mixed') then
      select array_agg(url) into fresh_urls from public.ig_flow_library where user_id=p_user and p_jobs->'mediaIds' ? id::text;
      with waiting as materialized (
        select q.id,q.account_id,q.scheduled_at,coalesce(q.flow_base_at,q.scheduled_at) as base_at,q.media_urls[1]=any(fresh_urls) as fresh,random() as draw
        from public.ig_publication_jobs q where q.flow_id=p_id and q.status='scheduled' and not q.publish_started and q.container_id is null
          -- A time that already came belongs to the post that is going out.
          and (f.state='paused' or coalesce(q.flow_base_at,q.scheduled_at)>now())
      ), ranked as (
        select *,case when p_jobs->>'position'='first' then case when fresh then 0 else 1 end
          when fresh and coalesce((f.settings->>'random')::boolean,false) then draw
          else (row_number() over(partition by account_id,fresh order by base_at,id)-0.5)/count(*) over(partition by account_id,fresh) end as place
        from waiting
      ), wished as (
        select id,account_id,row_number() over(partition by account_id order by place,base_at,id) as n from ranked
      ), times as (
        select account_id,base_at,scheduled_at,row_number() over(partition by account_id order by base_at,id) as n from waiting
      )
      update public.ig_publication_jobs j set flow_base_at=t.base_at,scheduled_at=t.scheduled_at
      from wished w join times t using(account_id,n) where j.id=w.id and (j.flow_base_at,j.scheduled_at) is distinct from (t.base_at,t.scheduled_at);
    end if;
  end if;

  back := f.state='paused' and f.last_error is null or (result->>'added')::integer=0;
  update public.ig_flows set state=case when back then f.state else 'active' end,last_error=case when back then f.last_error end where id=p_id;
  return result||jsonb_build_object('state',case when back then f.state else 'active' end);
end; $$;

revoke all on function public.ig_flow_times(jsonb,timestamptz,integer,bigint),
  public.ig_flow_resume_at(jsonb,timestamptz,bigint),
  public.ig_retime_flow(uuid,jsonb),
  public.ig_edit_flow(uuid,uuid,jsonb),
  public.ig_remove_flow_accounts(uuid,uuid,uuid[]),
  public.ig_extend_flow(uuid,uuid,uuid[],jsonb) from public,anon,authenticated;
grant execute on function public.ig_flow_times(jsonb,timestamptz,integer,bigint),
  public.ig_flow_resume_at(jsonb,timestamptz,bigint),
  public.ig_retime_flow(uuid,jsonb),
  public.ig_edit_flow(uuid,uuid,jsonb),
  public.ig_remove_flow_accounts(uuid,uuid,uuid[]),
  public.ig_extend_flow(uuid,uuid,uuid[],jsonb) to service_role;
commit;
