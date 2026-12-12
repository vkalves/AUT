// @vitest-environment node
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const owner = "00000000-0000-4000-8000-000000000001";
const guest = "00000000-0000-4000-8000-000000000002";
const stranger = "00000000-0000-4000-8000-000000000003";
const ownerAcc = "00000000-0000-4000-8000-000000000010";
const guestEligible = "00000000-0000-4000-8000-000000000011";
const guestLowFollowers = "00000000-0000-4000-8000-000000000012";
const flowId = "00000000-0000-4000-8000-000000000020";
const m1 = "00000000-0000-4000-8000-000000000030";
const m2 = "00000000-0000-4000-8000-000000000031";

let db: PGlite;
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) =>
  (await db.query<T>(sql, args)).rows;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema if not exists auth;
    create schema if not exists vault;
    create table auth.users (id uuid primary key);
    create table vault.secrets (id uuid primary key);
    create table public.instagram_accounts (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade,
      username text not null,
      unique (id, user_id)
    );
    create table public.ig_publisher_connections (
      account_id uuid primary key references public.instagram_accounts(id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade,
      graph_id text not null default 'ig_1',
      secret_id uuid,
      paused boolean not null default false,
      reconnect_required boolean not null default false,
      token_expires_at timestamptz,
      publish_retry_at timestamptz not null default now()
    );
    create table public.ig_account_health (
      account_id uuid primary key,
      user_id uuid not null,
      state text not null default 'healthy'
    );
    create table public.ig_disconnected_accounts (
      account_id uuid primary key,
      user_id uuid not null,
      graph_id text not null,
      removed_at timestamptz not null default now()
    );
    create table public.ig_flows (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade,
      name text not null,
      settings jsonb not null,
      state text not null default 'active',
      cycle integer not null default 1,
      last_error text,
      created_at timestamptz not null default now()
    );
    create table public.ig_flow_library (
      id uuid primary key,
      user_id uuid not null,
      url text not null,
      retired boolean not null default false
    );
    create table public.ig_publication_jobs (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null,
      account_id uuid not null,
      caption text not null default '',
      format text not null default 'Reel',
      media_urls text[] not null,
      scheduled_at timestamptz not null,
      next_attempt_at timestamptz not null default now(),
      flow_id uuid references public.ig_flows(id) on delete set null,
      cover_url text,
      flow_cycle integer not null default 1,
      status text not null default 'scheduled',
      error_code text,
      published_at timestamptz,
      locked_at timestamptz,
      lock_token uuid,
      attempts integer not null default 0,
      publish_started boolean not null default false,
      flow_base_at timestamptz,
      constraint ig_publication_jobs_account_id_user_id_fkey
        foreign key (account_id, user_id) references public.instagram_accounts(id, user_id) on delete restrict
    );
    create table public.ig_account_metrics_daily (
      account_id uuid not null references public.ig_publisher_connections(account_id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade,
      day date not null,
      followers_count integer not null check (followers_count >= 0),
      primary key (account_id, day)
    );
    create function public.avanca_account_status(p_user uuid)
    returns text language sql stable set search_path = '' as $$ select 'approved'::text $$;
    create function public.ig_flow_account_ready(p_user uuid, p_account uuid)
    returns boolean language sql stable set search_path = '' as $$
      select exists(
        select 1 from public.ig_publisher_connections c
        where c.account_id = p_account and c.user_id = p_user
          and not c.paused and not c.reconnect_required
          and (c.token_expires_at is null or c.token_expires_at > now())
          and not exists(
            select 1 from public.ig_account_health h
            where h.account_id = c.account_id and h.user_id = p_user
              and h.state in ('reconnect', 'permissions', 'unavailable')
          )
      );
    $$;
    create function public.ig_flow_media_skipped(p_flow uuid, p_account uuid, p_urls text[])
    returns boolean language sql stable set search_path = '' as $$
      select exists(
        select 1 from public.ig_publication_jobs j
        where j.flow_id = p_flow and j.account_id = p_account
          and j.status in ('failed', 'uncertain') and j.media_urls && p_urls
      );
    $$;
    create function public.ig_recover_publication_leases() returns integer language sql as $$ select 0 $$;
  `);

  const load = (path: string) =>
    readFileSync(new URL(`../../../supabase/migrations/${path}`, import.meta.url), "utf8");

  await db.exec(load("20261113085700_share_active_instagram_flows.sql"));
  await db.exec(load("20261128000000_flow_random_delay_1_15_all_modes.sql"));
  await db.exec(load("20261129000002_ig_account_followers_latest.sql"));
  await db.exec(load("20261129000003_guard_trial_reels.sql"));
  await db.exec(load("20261129000004_fix_share_active_flows.sql"));
  await db.exec(load("20261129000005_remove_flow_account_limit.sql"));
}, 30000);

beforeEach(async () => {
  await db.exec(`
    truncate
      public.ig_flow_invites,
      public.ig_flow_shared_accounts,
      public.ig_publication_jobs,
      public.ig_flows,
      public.ig_flow_library,
      public.ig_account_metrics_daily,
      public.ig_account_health,
      public.ig_publisher_connections,
      public.instagram_accounts,
      auth.users
    cascade;
  `);

  await rows("insert into auth.users(id) values($1),($2),($3)", [owner, guest, stranger]);
  await rows(
    "insert into public.instagram_accounts(id, user_id, username) values($1,$4,'owner_acc'),($2,$5,'guest_big'),($3,$5,'guest_small')",
    [ownerAcc, guestEligible, guestLowFollowers, owner, guest],
  );
  await rows(
    "insert into public.ig_publisher_connections(account_id, user_id, graph_id) values($1,$4,'g1'),($2,$5,'g2'),($3,$5,'g3')",
    [ownerAcc, guestEligible, guestLowFollowers, owner, guest],
  );
  await rows(
    "insert into public.ig_account_metrics_daily(account_id, user_id, day, followers_count) values($1,$3,'2026-11-28',350),($2,$3,'2026-11-28',120)",
    [guestEligible, guestLowFollowers, guest],
  );
  await rows(
    "insert into public.ig_flow_library(id, user_id, url) values($1,$3,'one.mp4'),($2,$3,'two.mp4')",
    [m1, m2, owner],
  );
  await rows(
    "insert into public.ig_flows(id, user_id, name, settings) values($1,$2,'Campanha Ativa',$3::jsonb)",
    [flowId, owner, JSON.stringify({ accountIds: [ownerAcc], mediaIds: [m1, m2], distribution: "all", repeat: "loop", gapMinutes: 60, gapPostDelay: true })],
  );
  await rows(
    "insert into public.ig_publication_jobs(user_id, account_id, flow_id, format, caption, media_urls, scheduled_at, flow_base_at) values($1,$2,$3,'Reel','Cap 1',array['one.mp4'],now()+interval '20 minutes',now()+interval '15 minutes'),($1,$2,$3,'Reel','Cap 2',array['two.mp4'],now()+interval '80 minutes',now()+interval '75 minutes')",
    [owner, ownerAcc, flowId],
  );
});

afterAll(async () => {
  await db?.close();
});

describe("share active flow database lifecycle", () => {
  it("creates, replaces, previews, accepts, lists and revokes shared flow accounts (guest and owner)", async () => {
    const code1 = (await rows<{ code: string }>("select public.ig_create_flow_invite($1,$2) as code", [owner, flowId]))[0].code;
    expect(code1).toMatch(/^[0-9a-f]{32}$/);

    // Generating a second code invalidates the first one.
    const code2 = (await rows<{ code: string }>("select public.ig_create_flow_invite($1,$2) as code", [owner, flowId]))[0].code;
    expect(code2).not.toBe(code1);
    await expect(rows("select public.ig_preview_flow_invite($1,$2)", [guest, code1])).rejects.toThrow("invalid_flow_invite");

    // Owner cannot join their own flow.
    await expect(rows("select public.ig_preview_flow_invite($1,$2)", [owner, code2])).rejects.toThrow("invalid_flow_invite");

    // Guest previews and sees both connected accounts.
    const preview = (await rows<{ p: { name: string; trial_reels: boolean; accounts: { id: string; username: string }[] } }>(
      "select public.ig_preview_flow_invite($1,$2) as p",
      [guest, code2],
    ))[0].p;
    expect(preview.name).toBe("Campanha Ativa");
    expect(preview.trial_reels).toBe(false);
    expect(preview.accounts.map((a) => a.username)).toEqual(["guest_big", "guest_small"]);

    // Guest accepts with one account -> skips first slot, queues second slot.
    const accepted = (await rows<{ r: { added: number; queued: number } }>(
      "select public.ig_accept_flow_invite($1,$2,$3::uuid[]) as r",
      [guest, code2, [guestEligible]],
    ))[0].r;
    expect(accepted).toEqual({ added: 1, queued: 1 });

    // Owner sees participating shared account; stranger cannot list participants.
    const participants = (await rows<{ p: { account_id: string; username: string }[] }>(
      "select public.ig_list_flow_participants($1,$2) as p",
      [owner, flowId],
    ))[0].p;
    expect(participants).toEqual([{ account_id: guestEligible, username: "guest_big" }]);
    await expect(rows("select public.ig_list_flow_participants($1,$2)", [stranger, flowId])).rejects.toThrow("invalid_flow");

    // Guest sees shared account in their own list.
    const shares = (await rows<{ s: { flow_id: string; account_id: string; username: string }[] }>(
      "select public.ig_list_shared_flow_accounts($1) as s",
      [guest],
    ))[0].s;
    expect(shares).toHaveLength(1);
    expect(shares[0].account_id).toBe(guestEligible);

    // Owner revokes guest's shared account -> cancels scheduled jobs and removes from accountIds.
    await rows("select public.ig_revoke_shared_flow_account($1,$2,$3)", [owner, flowId, guestEligible]);
    expect((await rows<{ p: unknown[] }>("select public.ig_list_flow_participants($1,$2) as p", [owner, flowId]))[0].p).toEqual([]);
    const flowSettings = (await rows<{ settings: { accountIds: string[] } }>("select settings from public.ig_flows where id=$1", [flowId]))[0].settings;
    expect(flowSettings.accountIds).toEqual([ownerAcc]);
    const guestJobs = await rows<{ status: string; error_code: string }>(
      "select status, error_code from public.ig_publication_jobs where account_id=$1 order by scheduled_at",
      [guestEligible],
    );
    expect(guestJobs.every((j) => j.status === "cancelled")).toBe(true);
    expect(guestJobs.some((j) => j.error_code === "flow_access_revoked")).toBe(true);

    // Guest can re-join later with the same active code.
    const rejoined = (await rows<{ r: { added: number; queued: number } }>(
      "select public.ig_accept_flow_invite($1,$2,$3::uuid[]) as r",
      [guest, code2, [guestEligible]],
    ))[0].r;
    expect(rejoined).toEqual({ added: 1, queued: 1 });

    // Guest revokes their own access.
    await rows("select public.ig_revoke_shared_flow_account($1,$2,$3)", [guest, flowId, guestEligible]);
    expect((await rows<{ s: unknown[] }>("select public.ig_list_shared_flow_accounts($1) as s", [guest]))[0].s).toEqual([]);
  });

  it("enforces Reels Teste (>200 followers) during invite preview and acceptance", async () => {
    await rows(
      "update public.ig_flows set settings = settings || '{\"trialReels\": true}'::jsonb where id = $1",
      [flowId],
    );
    const code = (await rows<{ code: string }>("select public.ig_create_flow_invite($1,$2) as code", [owner, flowId]))[0].code;

    const preview = (await rows<{ p: { trial_reels: boolean; accounts: { id: string; username: string }[] } }>(
      "select public.ig_preview_flow_invite($1,$2) as p",
      [guest, code],
    ))[0].p;
    expect(preview.trial_reels).toBe(true);
    expect(preview.accounts).toEqual([{ id: guestEligible, username: "guest_big" }]);

    // Submitting an account with <= 200 followers is rejected by the database.
    await expect(
      rows("select public.ig_accept_flow_invite($1,$2,$3::uuid[])", [guest, code, [guestLowFollowers]]),
    ).rejects.toThrow("trial_followers_required");

    // Submitting an eligible (>200 followers) account succeeds.
    const accepted = (await rows<{ r: { added: number; queued: number } }>(
      "select public.ig_accept_flow_invite($1,$2,$3::uuid[]) as r",
      [guest, code, [guestEligible]],
    ))[0].r;
    expect(accepted).toEqual({ added: 1, queued: 1 });
  });

  it("allows adding shared accounts beyond 50 without any flow account limit", async () => {
    const fiftyAccounts = Array.from({ length: 50 }, (_, idx) =>
      `00000000-0000-4000-8000-${String(idx + 100).padStart(12, "0")}`,
    );
    await rows(
      "update public.ig_flows set settings = jsonb_set(settings, '{accountIds}', $2::jsonb) where id = $1",
      [flowId, JSON.stringify(fiftyAccounts)],
    );
    const code = (await rows<{ code: string }>("select public.ig_create_flow_invite($1,$2) as code", [owner, flowId]))[0].code;

    const accepted = (await rows<{ r: { added: number; queued: number } }>(
      "select public.ig_accept_flow_invite($1,$2,$3::uuid[]) as r",
      [guest, code, [guestEligible, guestLowFollowers]],
    ))[0].r;
    expect(accepted).toEqual({ added: 2, queued: 2 });

    const flowSettings = (await rows<{ settings: { accountIds: string[] } }>("select settings from public.ig_flows where id=$1", [flowId]))[0].settings;
    expect(flowSettings.accountIds).toHaveLength(52);
  });

  it("keeps service-role-only execute permissions on all sharing RPCs", async () => {
    for (const sig of [
      "public.ig_preview_flow_invite(uuid,text)",
      "public.ig_accept_flow_invite(uuid,text,uuid[])",
      "public.ig_list_flow_participants(uuid,uuid)",
      "public.ig_revoke_shared_flow_account(uuid,uuid,uuid)",
    ]) {
      const allowed = (await rows<{ allowed: boolean }>(
        "select has_function_privilege('authenticated', $1, 'execute') as allowed",
        [sig],
      ))[0].allowed;
      expect(allowed).toBe(false);
    }
  });
});
