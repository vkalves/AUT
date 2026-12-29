-- Renames or removes a media folder in one step: the videos, the folder list,
-- the captions drawn per folder and the flows that already use those captions.
-- An empty p_to removes the folder; its videos stay in the library without one.
-- Safe to run again: every AWS deploy replays the migrations.

create or replace function public.ig_replace_media_folder(p_user uuid,p_from text,p_to text)
returns jsonb language plpgsql set search_path='' as $$
declare
  target text := btrim(coalesce(p_to,''));
  names text[];
  pools jsonb;
  moved integer;
begin
  if coalesce(p_from,'')='' or length(target)>80 or target in ('*','__deleted_flows__') then
    raise exception 'invalid_folder';
  end if;
  -- Same lock as creating, extending and planning a flow, which read folders and captions.
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  insert into public.ig_flow_preferences(user_id) values(p_user) on conflict(user_id) do nothing;
  select folders,folder_captions into names,pools
    from public.ig_flow_preferences where user_id=p_user for update;

  if target<>p_from then
    if target<>'' and (
      exists(select 1 from unnest(names) f(name) where f.name<>p_from and lower(f.name)=lower(target))
      or exists(select 1 from public.ig_flow_library m
        where m.user_id=p_user and not m.retired and m.folder<>p_from and lower(m.folder)=lower(target)))
    then raise exception 'folder_exists'; end if;

    update public.ig_flow_library set folder=target where user_id=p_user and folder=p_from;
    get diagnostics moved = row_count;

    if target='' then
      names := array_remove(names,p_from);
      pools := pools-p_from;
    else
      -- A folder that came with an imported video may not be in the list yet.
      names := case when p_from=any(names) then array_replace(names,p_from,target)
        when target=any(names) then names else names||target end;
      if pools ? p_from then
        pools := (pools-p_from)||jsonb_build_object(target,pools->p_from);
      end if;
      -- Flows keep the captions by folder name. Without this, the next videos of
      -- a renamed folder would go out without the caption chosen for them.
      update public.ig_flows set settings=jsonb_set(settings,'{folderCaptions}',
          ((settings->'folderCaptions')-p_from)||jsonb_build_object(target,settings->'folderCaptions'->p_from))
        where user_id=p_user and jsonb_typeof(settings->'folderCaptions')='object'
          and settings->'folderCaptions' ? p_from;
    end if;
    update public.ig_flow_preferences set folders=names,folder_captions=pools where user_id=p_user;
  end if;
  return jsonb_build_object('folders',to_jsonb(names),'folder_captions',pools,'moved',coalesce(moved,0));
end;
$$;
revoke all on function public.ig_replace_media_folder(uuid,text,text) from public,anon,authenticated;
grant execute on function public.ig_replace_media_folder(uuid,text,text) to service_role;
