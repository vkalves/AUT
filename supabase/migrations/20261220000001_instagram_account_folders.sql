-- Account folders persistence for Instagram accounts across browsers and devices.
-- Additive migration: existing accounts default to '' (Sem pasta).
begin;

alter table public.instagram_accounts
  add column if not exists folder text not null default '';

do $$
begin
  if not exists (
    select 1
    from pg_constraint
    where conname = 'instagram_accounts_folder_len'
      and conrelid = 'public.instagram_accounts'::regclass
  ) then
    alter table public.instagram_accounts
      add constraint instagram_accounts_folder_len check (length(folder) <= 60);
  end if;
end $$;

create table if not exists public.ig_account_folders (
  user_id uuid primary key references auth.users(id) on delete cascade,
  folders text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.ig_account_folders enable row level security;

drop policy if exists owner_access on public.ig_account_folders;
create policy owner_access on public.ig_account_folders
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update, delete on public.ig_account_folders to authenticated;

drop trigger if exists updated_at on public.ig_account_folders;
create trigger updated_at
  before update on public.ig_account_folders
  for each row execute function public.update_updated_at_column();

commit;
