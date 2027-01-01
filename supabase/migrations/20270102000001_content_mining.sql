-- Minerar: the public profiles each person follows, their posts and the followers of
-- each day. Everything is read in the browser of the person and belongs only to them.
-- Safe to run again: every deploy replays the migrations.
begin;

create table if not exists public.mined_profiles (
  user_id uuid not null references auth.users(id) on delete cascade,
  username text not null check (username ~ '^[a-z0-9._]{1,30}$'),
  full_name text not null default '',
  avatar text not null default '',
  verified boolean not null default false,
  followers bigint,
  tags text[] not null default '{}' check (cardinality(tags) <= 10 and length(array_to_string(tags, '')) <= 300),
  -- Removed by the person: keeps no posts and is never suggested again.
  hidden boolean not null default false,
  -- Why the last reading brought nothing: private, missing or changed.
  problem text not null default '' check (problem in ('', 'private', 'missing', 'changed')),
  checked_at timestamptz,
  followers_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (user_id, username)
);

create table if not exists public.mined_posts (
  user_id uuid not null,
  username text not null,
  code text not null check (code ~ '^[A-Za-z0-9_-]{5,40}$'),
  kind text not null check (kind in ('reel', 'carousel', 'photo')),
  taken_at timestamptz not null,
  -- Null: Instagram did not say. The author may hide the likes.
  views bigint,
  likes bigint,
  comments bigint,
  seconds integer,
  slides integer,
  caption text not null default '',
  thumb text not null default '',
  music_id text not null default '',
  music text not null default '',
  artist text not null default '',
  -- Who signs the post together or is mentioned in it: where new profiles come from.
  partners text[] not null default '{}',
  sent_at timestamptz,
  checked_at timestamptz not null default now(),
  primary key (user_id, code),
  foreign key (user_id, username) references public.mined_profiles(user_id, username) on delete cascade
);
create index if not exists mined_posts_recent on public.mined_posts(user_id, taken_at desc);
create index if not exists mined_posts_profile on public.mined_posts(user_id, username, taken_at desc);

create table if not exists public.mined_followers (
  user_id uuid not null,
  username text not null,
  day date not null,
  followers bigint not null,
  primary key (user_id, username, day),
  foreign key (user_id, username) references public.mined_profiles(user_id, username) on delete cascade
);

do $$
declare t text;
begin
  foreach t in array array['mined_profiles', 'mined_posts', 'mined_followers'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists owner_access on public.%I', t);
    execute format('create policy owner_access on public.%I for all to authenticated
      using ((select auth.uid()) = user_id and (select avanca_approval_private.account_is_approved()))
      with check ((select auth.uid()) = user_id and (select avanca_approval_private.account_is_approved()))', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;
-- The rest is written by the functions below.
grant update (tags) on public.mined_profiles to authenticated;
grant update (sent_at) on public.mined_posts to authenticated;

-- Adds profiles, or brings back the ones removed before. At most 100 for each person.
create or replace function public.mine_add(p_usernames text[], p_tags text[])
returns integer language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  added integer;
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  if coalesce(cardinality(p_usernames), 0) not between 1 and 100 then raise exception 'invalid_profiles'; end if;
  perform pg_advisory_xact_lock(hashtextextended('mine_add:' || me::text, 0));
  insert into public.mined_profiles(user_id, username, tags)
    select distinct me, lower(name), coalesce(p_tags, '{}') from unnest(p_usernames) name
    on conflict (user_id, username) do update
      set hidden = false, tags = case when cardinality(excluded.tags) > 0 then excluded.tags else mined_profiles.tags end
      where mined_profiles.hidden;
  get diagnostics added = row_count;
  if (select count(*) from public.mined_profiles where user_id = me and not hidden) > 100 then
    raise exception 'profile_limit';
  end if;
  return added;
end $$;

-- Stops following a profile, or refuses a suggestion: forgets what was read of it.
create or replace function public.mine_hide(p_username text)
returns void language plpgsql security definer set search_path='' as $$
declare me uuid := auth.uid();
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
  insert into public.mined_profiles(user_id, username, hidden) values (me, lower(p_username), true)
    on conflict (user_id, username) do update
      set hidden = true, tags = '{}', full_name = '', avatar = '', followers = null, problem = '', checked_at = null, followers_at = null;
  delete from public.mined_posts where user_id = me and username = lower(p_username);
  delete from public.mined_followers where user_id = me and username = lower(p_username);
end $$;

-- Keeps one reading. It comes from the browser, so every size is cut here. What this
-- reading does not say never erases what an earlier one said.
create or replace function public.mine_save(p_username text, p_result jsonb)
returns integer language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  name text := lower(p_username);
  person jsonb := case when jsonb_typeof(p_result->'profile') = 'object' then p_result->'profile' else '{}'::jsonb end;
  total bigint := (person->>'followers')::bigint;
  saved integer;
begin
  if not avanca_approval_private.account_is_approved() then raise exception 'account_not_approved'; end if;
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

  insert into public.mined_posts as old (user_id, username, code, kind, taken_at, views, likes, comments, seconds, slides,
      caption, thumb, music_id, music, artist, partners)
    select distinct on (p.code) me, name, p.code, p.kind, to_timestamp(p.taken_at), p.views, p.likes, p.comments, p.seconds, p.slides,
      left(coalesce(p.caption, ''), 600),
      case when p.thumb ~ '^https://' and length(p.thumb) <= 2000 then p.thumb else '' end,
      left(coalesce(p.music_id, ''), 40), left(coalesce(p.music, ''), 150), left(coalesce(p.artist, ''), 150),
      coalesce((select array_agg(u) from (select distinct lower(u) as u from unnest(p.partners) u
        where lower(u) ~ '^[a-z0-9._]{1,30}$' and lower(u) <> name limit 10) found), '{}')
    from jsonb_to_recordset(case when jsonb_typeof(p_result->'posts') = 'array' then p_result->'posts' else '[]'::jsonb end) as p(
      code text, kind text, taken_at bigint, views bigint, likes bigint, comments bigint, seconds integer, slides integer,
      caption text, thumb text, music_id text, music text, artist text, partners text[])
    where to_timestamp(p.taken_at) between now() - interval '90 days' and now() + interval '1 day'
    limit 200
    on conflict (user_id, code) do update set
      views = coalesce(excluded.views, old.views),
      likes = coalesce(excluded.likes, old.likes),
      comments = coalesce(excluded.comments, old.comments),
      seconds = coalesce(excluded.seconds, old.seconds),
      slides = coalesce(excluded.slides, old.slides),
      caption = excluded.caption,
      thumb = case when excluded.thumb <> '' then excluded.thumb else old.thumb end,
      music_id = case when excluded.music_id <> '' then excluded.music_id else old.music_id end,
      music = case when excluded.music <> '' then excluded.music else old.music end,
      artist = case when excluded.artist <> '' then excluded.artist else old.artist end,
      partners = excluded.partners,
      checked_at = now()
    where old.username = excluded.username;
  get diagnostics saved = row_count;
  -- The screens look at three months at most.
  delete from public.mined_posts where user_id = me and username = name and taken_at < now() - interval '90 days';
  return saved;
end $$;

revoke all on function public.mine_add(text[], text[]), public.mine_hide(text), public.mine_save(text, jsonb) from public, anon;
grant execute on function public.mine_add(text[], text[]), public.mine_hide(text), public.mine_save(text, jsonb) to authenticated;

commit;
