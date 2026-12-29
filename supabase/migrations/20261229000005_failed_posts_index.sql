-- Publicações > Falharam reads only the failures. They are few among tens of
-- thousands of cancelled posts of the same owner.
-- Safe to run again: every AWS deploy replays the migrations.
create index if not exists ig_jobs_owner_failed on public.ig_publication_jobs
  (user_id, created_at desc) where status in ('failed','uncertain');
