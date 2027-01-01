-- Minerar by niche: the person gives words or example profiles once and the videos are
-- found from them. Profiles become a means (auto), not a list to take care of.
-- Safe to run again: every deploy replays the migrations.
begin;

create table if not exists public.mined_niches (
  user_id uuid primary key references auth.users(id) on delete cascade,
  -- Search words, or "@profile" as an example of what to look for.
  words text[] not null default '{}',
  explore boolean not null default false,
  -- The person stated that only adults are wanted here.
  confirmed_at timestamptz not null default now(),
  -- Start of the last search: what was found after it is new.
  run_at timestamptz
);
alter table public.mined_niches enable row level security;
drop policy if exists owner_access on public.mined_niches;
create policy owner_access on public.mined_niches for all to authenticated
  using ((select auth.uid()) = user_id and (select avanca_approval_private.account_is_approved()))
  with check ((select auth.uid()) = user_id and (select avanca_approval_private.account_is_approved()));
revoke all on public.mined_niches from public, anon, authenticated;
grant select on public.mined_niches to authenticated;
grant all on public.mined_niches to service_role;

-- Found by a search, not typed by the person.
alter table public.mined_profiles add column if not exists auto boolean not null default false;
alter table public.mined_posts add column if not exists found_at timestamptz not null default now();
alter table public.mined_posts add column if not exists dismissed_at timestamptz;
grant update (dismissed_at) on public.mined_posts to authenticated;

-- Anything that points to minors never gets in, whatever the niche. It is better to lose
-- some harmless posts ("10 anos de loja") than to let one of these through. Notices that
-- keep minors out ("no minors", "proibido para menores") are common and do not count.
create or replace function public.mine_unsafe(p_text text)
returns boolean language sql immutable set search_path='' as $$
  select regexp_replace(translate(lower(coalesce(p_text, '')), 'áàâãäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'),
      '\m(no|not for|sem|proibid[oa]s? (para|pra|a)|nao (e |recomendad[oa] )?(para|pra)) (minors?|menores)\M( de idade)?', ' ', 'g') ~
    ('novinh|ninfet|lolit|preteen|adolescen|menininh|garotinh|infantil|underage|jail ?bait|barely ?legal|school ?girl'
    || '|(\m|_)(loli\M|shota|cp\M|teen|colegia|crianc|minors?\M|kids?\M|child|high ?school|ensino medio|debutante|menor(es)? de idade|de menor\M'
    || '|(1[0-7]|[1-9]) ?(anos?\M|aninhos|y/?o\M|yrs?\M|years? old))');
$$;
delete from public.mined_posts where public.mine_unsafe(caption);

-- Keeps the posts of profiles that are already in the list. Returns how many are new.
create or replace function public.mine_keep_posts(p_user uuid, p_posts jsonb)
returns integer language plpgsql set search_path='' as $$
declare fresh integer;
begin
  with incoming as (
    select distinct on (p.code) p.* from jsonb_to_recordset(case when jsonb_typeof(p_posts) = 'array' then p_posts else '[]'::jsonb end) as p(
      username text, code text, kind text, taken_at bigint, views bigint, likes bigint, comments bigint, seconds integer, slides integer,
      caption text, thumb text, music_id text, music text, artist text, partners text[])
    where to_timestamp(p.taken_at) between now() - interval '90 days' and now() + interval '1 day'
      and not public.mine_unsafe(p.caption)
    limit 400
  ), kept as (
    insert into public.mined_posts as old (user_id, username, code, kind, taken_at, views, likes, comments, seconds, slides,
        caption, thumb, music_id, music, artist, partners)
      select p_user, owner.username, p.code, p.kind, to_timestamp(p.taken_at), p.views, p.likes, p.comments, p.seconds, p.slides,
        left(coalesce(p.caption, ''), 600),
        case when p.thumb ~ '^https://' and length(p.thumb) <= 2000 then p.thumb else '' end,
        left(coalesce(p.music_id, ''), 40), left(coalesce(p.music, ''), 150), left(coalesce(p.artist, ''), 150),
        coalesce((select array_agg(u) from (select distinct lower(u) as u from unnest(p.partners) u
          where lower(u) ~ '^[a-z0-9._]{1,30}$' and lower(u) <> owner.username limit 10) found), '{}')
      from incoming p join public.mined_profiles owner on owner.user_id = p_user and owner.username = lower(p.username) and not owner.hidden
      on conflict (user_id, code) do update set
        views = coalesce(excluded.views, old.views),
        likes = coalesce(excluded.likes, old.likes),
        comments = coalesce(excluded.comments, old.comments),
        seconds = coalesce(excluded.seconds, old.seconds),
        slides = coalesce(excluded.slides, old.slides),
        caption = case when excluded.caption <> '' then excluded.caption else old.caption end,
        thumb = case when excluded.thumb <> '' then excluded.thumb else old.thumb end,
        music_id = case when excluded.music_id <> '' then excluded.music_id else old.music_id end,
        music = case when excluded.music <> '' then excluded.music else old.music end,
        artist = case when excluded.artist <> '' then excluded.artist else old.artist end,
        partners = case when cardinality(excluded.partners) > 0 then excluded.partners else old.partners end,
        checked_at = now()
      where old.username = excluded.username
      returning xmax = 0 as is_new
  )
  select count(*) filter (where is_new) into fresh from kept;
  return fresh;
end $$;

create or replace function public.mine_niche(p_words text[], p_explore boolean, p_adults boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  clean text[];
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  if p_adults is not true then raise exception 'adults_only'; end if;
  select coalesce(array_agg(word order by place), '{}') into clean from (
    select lower(regexp_replace(trim(w), '\s+', ' ', 'g')) as word, min(n) as place from unnest(p_words) with ordinality as t(w, n) group by 1) words;
  if cardinality(clean) not between 1 and 12 then raise exception 'invalid_words'; end if;
  if exists (select 1 from unnest(clean) word where word !~ '^@[a-z0-9._]{1,30}$' and (length(word) not between 2 and 40 or word ~ '[@/<>"\\]')) then
    raise exception 'invalid_words';
  end if;
  if exists (select 1 from unnest(clean) word where public.mine_unsafe(word)) then raise exception 'word_not_allowed'; end if;
  insert into public.mined_niches(user_id, words, explore) values (me, clean, coalesce(p_explore, false))
    on conflict (user_id) do update set words = excluded.words, explore = excluded.explore, confirmed_at = now();
end $$;

create or replace function public.mine_start()
returns void language plpgsql security definer set search_path='' as $$
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  update public.mined_niches set run_at = now() where user_id = auth.uid();
  if not found then raise exception 'invalid_words'; end if;
end $$;

-- What a search brought: who posts about the subject, and the recent posts that came along.
create or replace function public.mine_found(p_people jsonb, p_posts jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  fresh integer;
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mine_add:' || me::text, 0));
  insert into public.mined_profiles(user_id, username, full_name, avatar, verified, auto)
    select distinct on (lower(p.username)) me, lower(p.username), left(coalesce(p.full_name, ''), 120),
      case when p.avatar ~ '^https://' and length(p.avatar) <= 2000 then p.avatar else '' end, coalesce(p.verified, false), true
    from jsonb_to_recordset(case when jsonb_typeof(p_people) = 'array' then p_people else '[]'::jsonb end)
      as p(username text, full_name text, avatar text, verified boolean)
    where lower(p.username) ~ '^[a-z0-9._]{1,30}$' and not public.mine_unsafe(p.username) and not public.mine_unsafe(p.full_name)
    limit 200
    on conflict (user_id, username) do nothing;
  fresh := public.mine_keep_posts(me, p_posts);
  -- Room for 800 found profiles: first the ones the person used, then the ones read lately, whose
  -- posts are on the screen, then the newest finds.
  delete from public.mined_profiles gone using (
    select p.username from public.mined_profiles p
      where p.user_id = me and p.auto and not p.hidden
      order by exists (select 1 from public.mined_posts s where s.user_id = me and s.username = p.username and s.sent_at is not null) desc,
        coalesce(p.checked_at > now() - interval '14 days', false) desc, coalesce(p.checked_at, p.created_at) desc, p.username offset 800) extra
    where gone.user_id = me and gone.username = extra.username;
  return fresh;
end $$;

-- Same as before, now with the rule about minors. Returns how many posts are new.
create or replace function public.mine_save(p_username text, p_result jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  name text := lower(p_username);
  person jsonb := case when jsonb_typeof(p_result->'profile') = 'object' then p_result->'profile' else '{}'::jsonb end;
  total bigint := (person->>'followers')::bigint;
  fresh integer;
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  if public.mine_unsafe(person->>'full_name') or public.mine_unsafe(person->>'bio') then
    perform public.mine_hide(name);
    return 0;
  end if;
  update public.mined_profiles set
      checked_at = now(),
      problem = coalesce(p_result->>'problem', ''),
      full_name = coalesce(left(person->>'full_name', 120), full_name),
      avatar = case when person->>'avatar' ~ '^https://' and length(person->>'avatar') <= 2000 then person->>'avatar' else avatar end,
      verified = coalesce((person->>'verified')::boolean, verified),
      followers = case when total >= 0 then total else followers end,
      followers_at = case when total >= 0 then now() else followers_at end
    where user_id = me and username = name and not hidden;
  if not found then raise exception 'profile_not_followed'; end if;

  if p_result->>'problem' = 'private' then
    -- It was public before: what was read of it goes away too.
    delete from public.mined_posts where user_id = me and username = name;
    return 0;
  end if;

  if total >= 0 then
    insert into public.mined_followers(user_id, username, day, followers)
      values (me, name, (now() at time zone 'America/Sao_Paulo')::date, total)
      on conflict (user_id, username, day) do update set followers = excluded.followers;
    delete from public.mined_followers where user_id = me and username = name and day < current_date - 180;
  end if;

  -- The posts are of this profile, whatever the reading says.
  fresh := public.mine_keep_posts(me, (select jsonb_agg(post || jsonb_build_object('username', name))
    from jsonb_array_elements(case when jsonb_typeof(p_result->'posts') = 'array' then p_result->'posts' else '[]'::jsonb end) post));
  -- The screens look at three months at most.
  delete from public.mined_posts where user_id = me and username = name and taken_at < now() - interval '90 days';
  return fresh;
end $$;

-- There is no list of profiles to fill in by hand any more.
drop function if exists public.mine_add(text[], text[]);

revoke all on function public.mine_unsafe(text), public.mine_keep_posts(uuid, jsonb), public.mine_niche(text[], boolean, boolean), public.mine_start(),
  public.mine_found(jsonb, jsonb), public.mine_save(text, jsonb) from public, anon, authenticated;
grant execute on function public.mine_niche(text[], boolean, boolean), public.mine_start(), public.mine_found(jsonb, jsonb), public.mine_save(text, jsonb) to authenticated;

commit;
