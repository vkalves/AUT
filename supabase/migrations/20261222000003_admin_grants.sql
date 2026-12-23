begin;

-- Administrators named from the repository. It is public, so a grant holds only
-- the SHA-256 of the lowercase address. A grant applies once, to the account
-- that has that address now or at its first sign-in: removing that
-- administrator later is not undone by the next deploy.
create table if not exists public.avanca_admin_grants (
  email_sha256 text primary key check (email_sha256 ~ '^[0-9a-f]{64}$'),
  granted_user uuid,
  granted_at timestamptz
);
alter table public.avanca_admin_grants enable row level security;
revoke all on public.avanca_admin_grants from public,anon,authenticated;

-- auth.users gets an address only from a sign-in that verified it.
create or replace function public.avanca_claim_admin_grant()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  update public.avanca_admin_grants set granted_user=new.id, granted_at=now()
  where granted_at is null
    and email_sha256=encode(sha256(convert_to(lower(trim(new.email)),'utf8')),'hex');
  if found then
    insert into public.avanca_admins(user_id) values(new.id) on conflict do nothing;
  end if;
  return new;
end; $$;
revoke all on function public.avanca_claim_admin_grant() from public,anon,authenticated;

create or replace trigger avanca_claim_admin_grant after insert or update of email on auth.users
  for each row execute function public.avanca_claim_admin_grant();

-- Withdrawn before it was used: that address has no account. Removing the line
-- that declares a grant is not enough, because its row is already stored.
delete from public.avanca_admin_grants
where granted_at is null
  and email_sha256='e59f19f74137c1912ce70726d36bbe3f8e22dae2d76ff5177db4a70300044dc8';

insert into public.avanca_admin_grants(email_sha256)
values('0bbff4f6710353ec48565c651441b3d910c961acd46618395ec26f065f488db5')
on conflict do nothing;

-- Accounts that already exist: rewriting the address runs the rule above.
update auth.users u set email=u.email
from public.avanca_admin_grants g
where g.granted_at is null
  and g.email_sha256=encode(sha256(convert_to(lower(trim(u.email)),'utf8')),'hex');

commit;
