-- Name, photo and settings of the person, and the name given to each account:
-- they only existed in the browser where they were typed. Safe to run again.
begin;

-- Null means "never saved here": the browser may still have a value to send.
-- An empty text is a choice (photo removed, name removed).
create table if not exists public.avanca_user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text check (length(display_name) <= 80),
  avatar text check (avatar = '' or (length(avatar) <= 400000 and avatar ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$')),
  settings jsonb check (jsonb_typeof(settings) = 'object' and length(settings::text) <= 20000),
  updated_at timestamptz not null default now()
);
alter table public.avanca_user_preferences enable row level security;
drop policy if exists owner_access on public.avanca_user_preferences;
create policy owner_access on public.avanca_user_preferences
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
revoke all on public.avanca_user_preferences from public, anon;
grant select, insert, update, delete on public.avanca_user_preferences to authenticated;
grant all on public.avanca_user_preferences to service_role;
drop trigger if exists updated_at on public.avanca_user_preferences;
create trigger updated_at
  before update on public.avanca_user_preferences
  for each row execute function public.update_updated_at_column();

alter table public.instagram_accounts add column if not exists custom_name text;
do $$
begin
  if not exists (select 1 from pg_constraint
    where conname = 'instagram_accounts_custom_name_len' and conrelid = 'public.instagram_accounts'::regclass) then
    alter table public.instagram_accounts
      add constraint instagram_accounts_custom_name_len check (length(custom_name) <= 80);
  end if;
end $$;

commit;
