import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const migrationSql = readFileSync(
  resolve(
    process.cwd(),
    "supabase/migrations/20261214000000_video_metrics_snapshots_and_shared_history.sql",
  ),
  "utf8",
);

describe("video metrics snapshots migration", () => {
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create table public.ig_flows (
        id uuid primary key,
        user_id uuid not null
      );
      create table public.ig_flow_shared_accounts (
        flow_id uuid not null references public.ig_flows(id) on delete cascade,
        account_id uuid not null,
        account_owner uuid not null,
        primary key (flow_id, account_id)
      );
      create table public.ig_publication_jobs (
        id uuid primary key default gen_random_uuid(),
        user_id uuid not null,
        account_id uuid not null,
        shared_account_owner uuid,
        status text not null,
        media_id text
      );
    `);
    await db.exec(migrationSql);
  });

  afterAll(async () => {
    await db.close();
  });

  beforeEach(async () => {
    await db.exec(
      "truncate public.ig_video_metrics_snapshots, public.ig_publication_jobs, public.ig_flow_shared_accounts, public.ig_flows cascade",
    );
  });

  it("persists and updates video metrics snapshots idempotently on (account_id, media_id)", async () => {
    const acc = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    const owner = "33333333-3333-3333-3333-333333333333";

    await db.query(
      `insert into public.ig_video_metrics_snapshots(account_id, media_id, account_owner, caption, views, likes)
       values($1, 'm-1', $2, 'Old Reel', 1000, 50)
       on conflict (account_id, media_id) do update set views = excluded.views, likes = excluded.likes`,
      [acc, owner],
    );
    await db.query(
      `insert into public.ig_video_metrics_snapshots(account_id, media_id, account_owner, caption, views, likes)
       values($1, 'm-1', $2, 'Old Reel', 2500, 120)
       on conflict (account_id, media_id) do update set views = excluded.views, likes = excluded.likes`,
      [acc, owner],
    );

    const res = await db.query<{ media_id: string; views: number; likes: number }>(
      "select media_id, views, likes from public.ig_video_metrics_snapshots where account_id = $1",
      [acc],
    );
    expect(res.rows).toEqual([{ media_id: "m-1", views: 2500, likes: 120 }]);
  });
});
