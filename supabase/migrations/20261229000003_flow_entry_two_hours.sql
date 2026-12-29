-- Split flows: an account that joins takes the next post when it is more than two hours
-- away. Only the "placed" step changes; the rest is the function of
-- 20261222000001_flow_review_fixes.sql. Other flows are planned by the publisher.
begin;
create or replace function public.ig_sync_flow_accounts(p_user uuid, p_id uuid, p_accounts uuid[], p_account_owner uuid)
returns jsonb language plpgsql set search_path='' as $function$
declare f public.ig_flows; combined jsonb; additions uuid[]; queued integer; first_at timestamptz; split boolean;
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
 split:=coalesce(f.settings->>'distribution'='split',false);
 select min(coalesce(flow_base_at,scheduled_at)) into first_at from public.ig_publication_jobs
 where flow_id=p_id and user_id=p_user and status='scheduled' and not publish_started and scheduled_at>=now();
 -- A split flow never records an entry skip: skipping would drop that video for every account.
 update public.ig_flows set settings=settings||jsonb_build_object('accountIds',combined,
 '_entrySkipAccountIds',coalesce(settings->'_entrySkipAccountIds','[]'::jsonb)||case when first_at is null and not split then to_jsonb(additions) else '[]'::jsonb end) where id=p_id;

 if split then
   with movable as (
     -- Unstarted videos only: a prepared container belongs to the old account.
     select q.id,q.account_id,coalesce(q.flow_base_at,q.scheduled_at) as base_at,
       row_number() over(partition by q.account_id order by coalesce(q.flow_base_at,q.scheduled_at),q.id) as position
     from public.ig_publication_jobs q
     where q.flow_id=p_id and q.user_id=p_user and q.status='scheduled' and not q.publish_started
       and q.container_id is null and q.scheduled_at>=now()
       and f.settings->'accountIds' ? q.account_id::text
       and not exists(select 1 from unnest(additions) account(id) where
         public.ig_flow_media_skipped(p_id,account.id,q.media_urls)
         or (coalesce((f.settings->>'avoidReuse')::boolean,false) and exists(
           select 1 from public.ig_publication_jobs prior where prior.user_id=p_user and prior.account_id=account.id
           and prior.media_urls && q.media_urls and prior.status in ('scheduled','processing','published','uncertain')
           and (prior.flow_id is distinct from p_id or prior.flow_cycle=f.cycle))))
   ), slots as (
     select base_at,row_number() over(order by base_at) as n from (select distinct base_at from movable) s
   ), share as (
     -- A fair share per new account, taken from the end of the longest queues.
     select id,row_number() over(order by base_at,account_id,id)-1 as r from (
       select id,account_id,base_at from movable order by position desc,base_at desc,id
       limit (select count(*)/(jsonb_array_length(f.settings->'accountIds')+cardinality(additions))*cardinality(additions) from movable)
     ) taken
   ), removed as (
     delete from public.ig_publication_jobs q using share s
     where q.id=s.id and q.status='scheduled' and not q.publish_started and q.container_id is null
     returning q.caption,q.format,q.media_urls,q.cover_url,
       additions[(s.r % cardinality(additions))+1] as account_id, s.r / cardinality(additions) + 1 as k
   ), placed as (
     -- The new account enters on the next slot, or on the following one when the next is
     -- two hours away or less (the same rule as defaultStart in flow-entry.ts).
     select r.*,coalesce(s.base_at,(select max(base_at) from slots)) as base_at,
       60000 + floor(random()*840001)::integer as delay_ms
     from removed r left join slots s on s.n=r.k
       +case when (select min(base_at) from slots)>now()+interval '2 hours' then 0 else 1 end
   )
   insert into public.ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,next_attempt_at,flow_id,cover_url,flow_cycle,shared_account_owner,status,flow_base_at)
   select gen_random_uuid(),p_user,j.account_id,j.caption,j.format,j.media_urls,
     max(j.base_at+j.delay_ms*interval '1 millisecond'-j.k*interval '3 minutes')
       over(partition by j.account_id order by j.k)+j.k*interval '3 minutes',
     now(),p_id,j.cover_url,f.cycle,nullif(p_account_owner,p_user),'scheduled',j.base_at
   from placed j;
 else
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
 end if;

 select count(*) into queued from public.ig_publication_jobs where flow_id=p_id and account_id=any(additions) and status='scheduled';
 return jsonb_build_object('added',cardinality(additions),'queued',queued);
end; $function$;

revoke all on function public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) from public,anon,authenticated;
grant execute on function public.ig_sync_flow_accounts(uuid,uuid,uuid[],uuid) to service_role;
commit;
