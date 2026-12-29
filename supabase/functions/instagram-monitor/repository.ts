import type { SupabaseClient } from "npm:@supabase/supabase-js@2.98.0";
import { checkAccount, type CheckRepository, type HealthRow } from "./check.ts";
import type { MonitorRepository } from "./handler.ts";

export function createMonitorRepository(
  db: SupabaseClient,
  graph: typeof fetch = fetch,
): MonitorRepository {
  function checked<T>({ data, error }: { data: T; error: unknown }): T {
    if (error) throw new Error("database_error");
    return data;
  }
  const checker: CheckRepository = {
    async connection(accountId, userId) {
      return checked(
        await db.from("ig_publisher_connections").select(
          "graph_id,secret_id,provider",
        ).eq("account_id", accountId).eq("user_id", userId).maybeSingle(),
      );
    },
    async token(secretId) {
      return checked(await db.rpc("ig_vault_read", { p_id: secretId }));
    },
    async save(row, update) {
      const confirmingFailure =
        typeof update.candidate === "string" &&
        typeof update.state === "string" &&
        update.candidate !== update.state;
      // Keep healthy checks at 3 min (20 calls/hr/account) so Meta's 200/hr BUC
      // quota stays available for publishing and analytics; confirm failures fast.
      const nextDelayMs = confirmingFailure ? 30_000 : 180_000;
      checked(
        await db.from("ig_account_health").update({
          ...update,
          lease: null,
          next_check_at: new Date(Date.now() + nextDelayMs).toISOString(),
        }).eq(
          "account_id",
          row.account_id,
        ).eq("user_id", row.user_id).eq("lease", row.lease),
      );
    },
    async syncAccount(accountId, userId, profile) {
      await db.from("instagram_accounts").update({
        username: profile.username,
      }).eq("id", accountId).eq("user_id", userId);
    },
    async recordFollowers(accountId, userId, followers) {
      checked(
        await db.from("ig_account_metrics_daily").upsert({
          account_id: accountId,
          user_id: userId,
          day: new Date().toISOString().slice(0, 10),
          followers_count: followers,
          updated_at: new Date().toISOString(),
        }, { onConflict: "account_id,day" }),
      );
    },
  };
  async function pages<T>(
    read: (
      from: number,
      to: number,
    ) => PromiseLike<{ data: T[] | null; error: unknown }>,
  ): Promise<T[]> {
    const result: T[] = [];
    for (let from = 0;; from += 500) {
      const batch = checked(await read(from, from + 499)) || [];
      result.push(...batch);
      if (batch.length < 500) return result;
    }
  }
  const repository: MonitorRepository = {
    async authenticate(jwt) {
      const { data, error } = await db.auth.getUser(jwt);
      return error ? null : data.user?.id || null;
    },
    async workerKey() {
      return checked(await db.rpc("ig_worker_key"));
    },
    async worker(deadlineMs = Date.now() + 120_000) {
      // The publisher shares this invocation. Leave time for the last two
      // 8-second Graph calls and the database writes before Lambda stops.
      const canStart = () => Date.now() + 26_000 < deadlineMs;
      let totalChecked = 0;
      let totalFailures = 0;
      for (let round = 0; round < 5 && canStart(); round++) {
        const rows: HealthRow[] =
          checked(await db.rpc("ig_claim_health_checks")) || [];
        if (!rows.length) break;
        for (let i = 0; i < rows.length; i += 10) {
          if (!canStart()) {
            // Each claim has a fresh UUID. Return only untouched leases so
            // another tick can check these accounts without a five-minute wait.
            const leases = rows.slice(i).flatMap(row => row.lease ? [row.lease] : []);
            for (let k = 0; k < leases.length; k += 100) {
              checked(await db.from("ig_account_health").update({
                lease: null, next_check_at: new Date(Date.now()).toISOString(),
              }).in("lease", leases.slice(k, k + 100)));
            }
            return { checked: totalChecked, failures: totalFailures, deferred: rows.length - i };
          }
          const results = await Promise.allSettled(
            rows.slice(i, i + 10).map((row) => checkAccount(checker, row, graph)),
          );
          const failures = results.filter((r) => r.status === "rejected").length;
          totalChecked += results.length - failures;
          totalFailures += failures;
        }
        if (rows.length < 200) break;
      }
      return { checked: totalChecked, failures: totalFailures };
    },
    async status(userId) {
      // Active problems must not disappear behind a newer resolved-history limit.
      const [health, active, resolved, accountNames, requests, restricted] = await Promise.all([
        pages<Record<string, unknown>>((from, to) =>
          db.from("ig_account_health").select(
            "account_id,state,candidate,failures,checked_at,last_healthy_at,error_code",
          ).eq("user_id", userId).order("account_id").range(from, to)
        ),
        pages<Record<string, unknown>>((from, to) =>
          db.from("ig_account_alerts").select(
            "id,account_id,state,created_at,read_at,resolved_at",
          ).eq("user_id", userId).is("resolved_at", null).order("created_at", {
            ascending: false,
          }).order("id").range(from, to)
        ),
        db.from("ig_account_alerts").select(
          "id,account_id,state,created_at,read_at,resolved_at",
        ).eq("user_id", userId).not("resolved_at", "is", null).order(
          "created_at",
          { ascending: false },
        ).order("id").limit(100),
        pages<{ id: string; username: string }>((from, to) =>
          db.from("instagram_accounts").select("id,username").eq(
            "user_id",
            userId,
          ).order("id").range(from, to)
        ).catch(() => [] as { id: string; username: string }[]),
        // Only a number on the menu: it never holds the alerts back.
        Promise.resolve(db.rpc("ig_flow_requests_waiting", { p_user: userId })).then(({ data }) => Number(data) || 0, () => 0),
        Promise.resolve(db.rpc("ig_restricted_accounts", { p_user: userId })).then(({ data }) => Array.isArray(data) ? data : [], () => []),
      ]);
      const usernameById = new Map(
        accountNames
          .filter((a) => typeof a.id === "string" && typeof a.username === "string")
          .map((a) => [a.id, a.username.replace(/^@/, "")]),
      );
      const withUsername = <T extends Record<string, unknown>>(item: T): T => {
        const accountId = typeof item.account_id === "string" ? item.account_id : "";
        const username = usernameById.get(accountId);
        return username ? { ...item, username } : item;
      };
      return {
        health: health.map(withUsername),
        alerts: [...active, ...((checked(resolved) || []) as Record<string, unknown>[])].map(
          withUsername,
        ),
        history_limit: 100,
        requests,
        restricted,
      };
    },
    async read(userId, id) {
      const now = new Date().toISOString();
      // Milestone alerts only disappear when read, so marking one as read also
      // resolves it. Health alerts stay pending until the diagnosis changes.
      const milestone = db.from("ig_account_alerts").update({
        read_at: now,
        resolved_at: now,
      }, { count: "exact" }).eq("user_id", userId).is("read_at", null).is(
        "resolved_at",
        null,
      ).eq("state", "followers");
      const health = db.from("ig_account_alerts").update({
        read_at: now,
      }, { count: "exact" }).eq("user_id", userId).is("read_at", null).is(
        "resolved_at",
        null,
      ).neq("state", "followers");
      const [milestoneResult, healthResult] = await Promise.all([
        id ? milestone.eq("id", id) : milestone,
        id ? health.eq("id", id) : health,
      ]);
      checked(milestoneResult);
      checked(healthResult);
      return (milestoneResult.count || 0) + (healthResult.count || 0);
    },
    async refresh(userId, accountId) {
      const connection = await checker.connection(accountId, userId);
      if (!connection) return "not_found";
      // Initialise new connections without waiting for the next cron tick.
      checked(
        await db.from("ig_account_health").upsert({
          account_id: accountId,
          user_id: userId,
        }, { onConflict: "account_id", ignoreDuplicates: true }),
      );
      const row: HealthRow | null = checked(
        await db.from("ig_account_health").select("*").eq(
          "account_id",
          accountId,
        ).eq("user_id", userId).maybeSingle(),
      );
      if (!row) return "not_found";
      const now = Date.now();
      if (row.checked_at && now - Date.parse(row.checked_at) < 15_000) {
        return "recent";
      }
      // A claim whose check has not finished belongs to a running worker.
      const claimTime = Date.parse(row.next_check_at) - 300_000;
      if (
        row.lease && Date.parse(row.next_check_at) > now &&
        (!row.checked_at || Date.parse(row.checked_at) < claimTime)
      ) return "busy";
      let query = db.from("ig_account_health").update({
        lease: crypto.randomUUID(),
        next_check_at: new Date(now + 300_000).toISOString(),
      }).eq("account_id", accountId).eq("user_id", userId).eq(
        "next_check_at",
        row.next_check_at,
      );
      query = row.lease
        ? query.eq("lease", row.lease)
        : query.is("lease", null);
      const claimed = checked(await query.select("*").maybeSingle()) as
        | HealthRow
        | null;
      if (!claimed) return "busy";
      await checkAccount(checker, claimed, graph);
      return "checked";
    },
    async refreshAll(userId) {
      const connections = await pages<{ account_id: string }>((from, to) =>
        db.from("ig_publisher_connections").select("account_id").eq(
          "user_id",
          userId,
        ).order("account_id").range(from, to)
      );
      let checkedCount = 0;
      let skippedCount = 0;
      for (let i = 0; i < connections.length; i += 8) {
        const statuses = await Promise.all(
          connections.slice(i, i + 8).map((c) =>
            repository.refresh(userId, c.account_id).catch(() => "busy" as const)
          ),
        );
        for (const st of statuses) {
          if (st === "checked") checkedCount++;
          else skippedCount++;
        }
      }
      return { checked: checkedCount, skipped: skippedCount };
    },
  };
  return repository;
}
