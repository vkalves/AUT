import { workerPartition, type WorkerPartition } from "../_shared/publisher-workers.ts";
import { integrationOrigins, connectionSiteOrigin } from "../_shared/integration-origins.ts";
import {
  librarySharing,
  type LibrarySharingDatabase,
} from "./library-sharing.ts";
import { requireApprovedAccount } from "../_shared/account-approval.ts";
import { hybridStorage } from "../_shared/hybrid-storage.ts";
import {
  type AccountInsights,
  type AccountProfile,
  type VideoMetric,
  dedupeVideoMetrics,
  mergeVideoMetrics,
  normalizeTimestamp,
  readAccountOverview,
  readVideoAnalytics,
  reason as analyticsErrorReason,
} from "./analytics.ts";
import { dayWindow } from "./day-window.ts";
import { readSharedFlowProgress } from "./shared-flow-progress.ts";
import {
  type PublishedTodayReport,
  readPublishedReelsToday,
} from "./published-today.ts";
import { createBackendClient } from "../_shared/aws-backend.ts";
import { type Draft, mediaParams, trialFormatAllowed, validate } from "./model.ts";
import { buildFlowJobs, loopSplitOrder, type FlowInput, type LibraryMedia } from "./flow.ts";
import { type Favor, type FlowResults, judgeVideos } from "./flow-favor.ts";
import { type HourResult, pickHours } from "./best-hours.ts";
import { matchProfile, type ProfileMedia, type SentPost } from "./profile-search.ts";
import { isValidTimeZone } from "./schedule.ts";
import { flowChanges } from "./flow-edit.ts";
import { entryOptions, type EntrySnapshot, planEntry } from "./flow-entry.ts";
import { drainQueue, readPages, stageJobs } from "./queue.ts";
import { publishContainer } from "./publication.ts";
import { GraphFailure, accountBlocked, canRetryBeforePublication, quotaExhausted, temporaryGraphFailure } from "./publication-policy.ts";
import { refreshInstagramToken } from "./token-refresh.ts";
import { campaignMediaUrl } from "../instagram-media/token.ts";
import {
  checkProfile,
  connectionInput,
  discoverProfiles,
} from "./connection.ts";
const apiUrl = (Deno.env.get("AWS_API_URL") || Deno.env.get("SUPABASE_URL"))!;
const serviceKey = (Deno.env.get("AWS_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY"))!;
const db = createBackendClient();
requireApprovedAccount(db);
const fileStorage = hybridStorage(db, apiUrl);
const origins = integrationOrigins(Deno.env.get("AVANCA_EXTRA_ORIGINS"), connectionSiteOrigin(Deno.env.get("AVANCA_SITE_ORIGIN")));
function checked<T>({ data, error }: { data: T; error: unknown }): T {
  if (
    error && typeof error === "object" && "message" in error && [
      "invalid_campaign",
      "media_already_used",
      "flow_changed",
      "invalid_media",
      "campaign_stopped",
      "invalid_flow",
      "invalid_folder",
      "folder_exists",
      "duplicate_conflict",
      "invalid_media_owner",
      "account_connection_disabled",
      "account_limit_reached",
      "invalid_flow_invite",
      "campaign_not_active",
      "invalid_accounts",
      "account_not_connected",
      "flow_too_large",
      "trial_followers_required",
      "flow_account_limit_reached",
      "invalid_trial_media",
      "invalid_schedule",
      "last_flow_account",
      "cannot_retry",
      "retry_shared_account",
      "request_gone",
      "no_video_left",
      "account_restricted",
    ].includes(String(error.message))
  ) throw new Error(String(error.message));
  if (error) throw new Error("database_error");
  return data;
}
const version = "v24.0";
async function graph(
  path: string,
  token: string,
  params: Record<string, string> = {},
  post = false,
  provider = "facebook",
  deadline = Infinity,
) {
  const url = new URL(
    `https://${
      provider === "instagram" ? "graph.instagram.com" : "graph.facebook.com"
    }/${version}/${path}`,
  );
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (!post) {
    url.search = new URLSearchParams({
      ...params,
      access_token: token,
    }).toString();
  }
  const remaining = deadline - Date.now() - 5000;
  if (remaining < 1000) throw new Error("worker_deadline");
  const res = await fetch(url, {
    method: post ? "POST" : "GET",
    headers,
    body: post
      ? new URLSearchParams({ ...params, access_token: token })
      : undefined,
    signal: AbortSignal.timeout(Math.min(
      remaining, post && (path.endsWith("/media_publish") || path.endsWith("/media")) ? 60_000 : 20_000,
    )),
  });
  const data = await res.json().catch(() => null);
  if (!data || typeof data !== "object") throw new Error("network_error");
  if (!res.ok || data.error) {
    throw new GraphFailure(res.status, data.error || {}, token, path);
  }
  return data;
}
/**
 * Stores one follower snapshot per account per UTC day and returns the last 90 days.
 * Meta does not expose a historical follower total, so growth is built from snapshots.
 * Failures never block the analytics response.
 */
async function loadFollowersHistory(userId: string, accountId: string) {
  try {
    const since = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10);
    const { data, error } = await db.from("ig_account_metrics_daily")
      .select("day,followers_count")
      .eq("account_id", accountId)
      .eq("user_id", userId)
      .gte("day", since)
      .order("day", { ascending: true })
      .limit(120);
    if (error || !Array.isArray(data)) return [];
    return data.flatMap((row: { day: unknown; followers_count: unknown }) =>
      typeof row.day === "string" && typeof row.followers_count === "number"
        ? [{ day: row.day.slice(0, 10), followers_count: row.followers_count }]
        : []
    );
  } catch {
    return [];
  }
}
async function recordFollowerSnapshot(
  userId: string,
  accountId: string,
  profile: AccountProfile,
  insights?: AccountInsights | null,
) {
  try {
    const now = new Date();
    if (profile.followers_count !== null) {
      const row: Record<string, unknown> = {
        account_id: accountId,
        user_id: userId,
        day: now.toISOString().slice(0, 10),
        followers_count: profile.followers_count,
        follows_count: profile.follows_count,
        media_count: profile.media_count,
        updated_at: now.toISOString(),
      };
      // Only overwrite insight columns when this run actually read them, so a
      // later permission/network failure keeps the last successful snapshot.
      if (
        insights &&
        (insights.views !== null || insights.likes !== null ||
          insights.reach !== null)
      ) {
        if (insights.views !== null) row.views = insights.views;
        if (insights.likes !== null) row.likes = insights.likes;
        if (insights.reach !== null) row.reach = insights.reach;
        row.insights_updated_at = now.toISOString();
      }
      await db.from("ig_account_metrics_daily").upsert(row, {
        onConflict: "account_id,day",
      });
    }
    return await loadFollowersHistory(userId, accountId);
  } catch {
    return [];
  }
}
async function credential(id: string) {
  const c = checked(
    await db
      .from("ig_publisher_connections")
      .select("*")
      .eq("account_id", id)
      .single(),
  );
  const token = checked(await db.rpc("ig_vault_read", { p_id: c.secret_id }));
  if (!token) throw new Error("credential_missing");
  return { c, token };
}
function degradedStateForError(
  code: string,
  includePermissions = true,
): "reconnect" | "permissions" | null {
  if (["meta_190", "meta_102", "credential_missing"].includes(code)) {
    return "reconnect";
  }
  if (includePermissions) {
    const num = code.startsWith("meta_") ? Number(code.slice(5)) : NaN;
    if (num === 10 || (num >= 200 && num <= 299)) {
      return "permissions";
    }
  }
  return null;
}
async function syncLiveAccountHealth(
  accountId: string,
  userId: string | null | undefined,
  outcome:
    | { ok: true; publishVerified?: boolean }
    | { ok: false; code: string; includePermissions?: boolean },
) {
  try {
    let ownerId = userId;
    if (!ownerId) {
      const conn = await db
        .from("ig_publisher_connections")
        .select("user_id")
        .eq("account_id", accountId)
        .maybeSingle();
      ownerId = conn.data?.user_id;
    }
    if (!ownerId) return;
    const now = new Date().toISOString();
    const nextCheckAt = new Date(Date.now() + 60_000).toISOString();
    if (outcome.ok) {
      if (outcome.publishVerified) {
        await db
          .from("ig_account_health")
          .upsert(
            {
              account_id: accountId,
              user_id: ownerId,
              state: "healthy",
              candidate: "healthy",
              failures: 0,
              checked_at: now,
              last_healthy_at: now,
              error_code: null,
              next_check_at: nextCheckAt,
              lease: null,
            },
            { onConflict: "account_id" },
          );
        await db
          .from("ig_publisher_connections")
          .update({ reconnect_required: false })
          .eq("account_id", accountId)
          .eq("user_id", ownerId);
      } else {
        // Basic read succeeded; ensure health row exists and refresh timestamp without overwriting an active publish-permission alert.
        await db
          .from("ig_account_health")
          .upsert(
            {
              account_id: accountId,
              user_id: ownerId,
              state: "healthy",
              candidate: "healthy",
              failures: 0,
              checked_at: now,
              last_healthy_at: now,
              error_code: null,
              next_check_at: nextCheckAt,
            },
            { onConflict: "account_id", ignoreDuplicates: true },
          );
        await db
          .from("ig_account_health")
          .update({
            state: "healthy",
            candidate: "healthy",
            failures: 0,
            checked_at: now,
            last_healthy_at: now,
            error_code: null,
            next_check_at: nextCheckAt,
          })
          .eq("account_id", accountId)
          .eq("user_id", ownerId)
          .neq("state", "permissions");
      }
      return;
    }
    const degraded = degradedStateForError(
      outcome.code,
      outcome.includePermissions !== false,
    );
    if (!degraded) return;
    // Update ig_account_health FIRST so the connection trigger does not emit a transient 'reconnect' alert before 'permissions'.
    await db
      .from("ig_account_health")
      .upsert(
        {
          account_id: accountId,
          user_id: ownerId,
          state: degraded,
          candidate: degraded,
          failures: 1,
          checked_at: now,
          error_code: outcome.code,
          next_check_at: nextCheckAt,
          lease: null,
        },
        { onConflict: "account_id" },
      );
    // Only force reconnect_required on genuine token/credential failures (meta_190,
    // meta_102, credential_missing). A single media/permission error (meta_10 / 2xx)
    // must not immediately disconnect the entire account queue.
    if (degraded === "reconnect") {
      await db
        .from("ig_publisher_connections")
        .update({ reconnect_required: true })
        .eq("account_id", accountId)
        .eq("user_id", ownerId);
    }
  } catch {
    // Health sync is best-effort and must never mask primary publisher results.
  }
}
async function signed(value: string) {
  if (!value.startsWith("storage://")) return value;
  const data = checked(
    await fileStorage
      .from("instagram-publisher")
      .createSignedUrl(value.slice(10), 3600),
  );
  if (
    !data || typeof data !== "object" || !("signedUrl" in data) ||
    typeof data.signedUrl !== "string"
  ) throw new Error("storage_error");
  return data.signedUrl;
}
async function deliverClean(value: string, jobId: string, deadline: number) {
  if (!value.startsWith("storage://")) return value;
  if (Deno.env.get("AWS_S3_BUCKET")) {
    const remaining = deadline - Date.now() - 5000;
    if (remaining < 1000) throw new Error("worker_deadline");
    const res = await db.functions.invoke("s3-storage", {
      body: {
        action: "deliver",
        bucket: "instagram-publisher",
        path: value.slice(10),
        job: jobId,
      },
      timeout: Math.min(60_000, remaining),
    });
    if (!res.error && typeof res.data?.signedUrl === "string") {
      return res.data.signedUrl;
    }
    // Only the delivery service can distinguish a bad file from a temporary
    // outage. An unrecognized response must never discard the queued video.
    const details = await res.error?.context?.json?.().catch(() => null);
    const reason = details?.error ?? res.data?.error;
    if (reason === "invalid_media" || reason === "media_unavailable") throw new Error(reason);
    throw new Error("storage_error");
  }
  return campaignMediaUrl(value, jobId, apiUrl, serviceKey);
}
async function flowLibrary(user: string, input: FlowInput) {
  if (!Array.isArray(input.mediaIds) || !input.mediaIds.length) throw new Error("invalid_media");
  // Read only the selected IDs, including the optional cover. Library size
  // must not dictate how much work every loop does on each minute tick.
  const ids = [...new Set([...input.mediaIds, ...(input.coverId ? [input.coverId] : [])])];
  if (ids.some(id => typeof id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id))) {
    throw new Error("invalid_media");
  }
  const items: LibraryMedia[] = [];
  for (let i = 0; i < ids.length; i += 120) {
    const rows = checked(await db.from("ig_flow_library")
      .select("id,url,kind,caption,folder").eq("user_id", user).eq("retired", false)
      .in("id", ids.slice(i, i + 120)));
    items.push(...(rows ?? []));
  }
  return items;
}
async function flowUsed(user: string, urls: string[]) {
  // Each request stays below URL/body and PostgREST row limits.
  const rows: { account_id: string; url: string; flow_id: string }[] = [];
  for (let offset = 0; offset < urls.length; offset += 200) {
    rows.push(
      ...await readPages<{ account_id: string; url: string; flow_id: string }>(
        async (from, to) =>
          checked(
            await db.rpc("ig_flow_used", {
              p_user: user,
              p_urls: urls.slice(offset, offset + 200),
            }).order("account_id").order("url").order("flow_id").range(
              from,
              to,
            ),
          ),
      ),
    );
  }
  return rows;
}
async function enqueuePlan(
  user: string,
  jobs: ReturnType<typeof buildFlowJobs>,
  commit: (plan: { plan_id: string; batches: number }) => Promise<unknown>,
) {
  let planId: string | undefined;
  try {
    const plan = await stageJobs(jobs, async (batch) => {
      planId = batch.plan_id;
      checked(
        await db.from("ig_flow_job_batches").insert({
          ...batch,
          user_id: user,
        }),
      );
    });
    return await commit(plan);
  } finally {
    // Expiry maintenance also catches interrupted isolates; cleanup errors do not
    // turn a confirmed transaction into a client-visible failure.
    if (planId) {
      await db.from("ig_flow_job_batches").delete().eq("plan_id", planId).eq(
        "user_id",
        user,
      );
    }
  }
}
type AppendSnapshot = {
  state: string;
  revision: string;
  settings: FlowInput & { _splitOrder?: string[] };
  accounts: Record<string, { total: number; base_at: string; target_at: string }>;
};

// A paused or finished flow also receives media and accounts: ig_extend_flow decides
// whether it goes on. Only a cancelled one is over.
const RECEIVES = ["active", "paused", "completed"];
/** Nothing was saved: something changed between reading and writing, so plan again. */
async function replan<T>(plan: () => Promise<T>, reasons: string[]): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try { return await plan(); }
    catch (error) {
      if (attempt === 3 || !reasons.includes((error as Error)?.message)) throw error;
    }
  }
}

async function appendFlowMedia(user: string, id: string, ids: string[], position: unknown) {
  const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
  if (typeof id !== "string" || !uuid.test(id)) throw new Error("invalid_flow");
  if (!Array.isArray(ids) || !ids.length || ids.some(v => typeof v !== "string" || !uuid.test(v)))
    throw new Error("invalid_media");
  if (position !== undefined && !["first", "mixed", "end"].includes(position as string)) throw new Error("invalid_flow");

  const snapshot = checked(await db.rpc("ig_flow_append_snapshot", {
    p_user: user, p_id: id,
  })) as AppendSnapshot | null;
  if (!snapshot) throw new Error("invalid_flow");
  if (!RECEIVES.includes(snapshot.state)) throw new Error("campaign_not_active");
  const cfg = snapshot.settings;
  const existing = new Set(cfg.mediaIds);
  const additions = [...new Set(ids)].filter(value => !existing.has(value));
  if (!additions.length) return { added: 0, queued: 0, skipped: 0, state: snapshot.state };

  const input = { ...cfg, id, mediaIds: additions, gapPostDelay: true, startAt: null };
  const library = await flowLibrary(user, input);
  const used = cfg.avoidReuse
    ? await flowUsed(user, library.filter(m => m.kind !== "cover").map(m => m.url))
    : [];
  const offsets: Record<string, number> = {};
  const starts: Record<string, number> = {};
  const previousTargets: Record<string, number> = {};
  const now = Date.now();
  const fixed = cfg.schedule === "slots";
  const spacing = (fixed ? 3 : cfg.gapMinutes) * 60000;
  for (const account of cfg.accountIds) {
    const tail = snapshot.accounts[account];
    const earliest = Math.max(now + (fixed ? 1 : 60000), cfg.startAt ? Date.parse(cfg.startAt) : 0);
    if (!tail) {
      starts[account] = earliest;
      continue;
    }
    const rest = tail.total && tail.total % (cfg.batchSize || 500) === 0
      ? (cfg.restMinutes || 0) * 60000 : 0;
    offsets[account] = tail.total;
    previousTargets[account] = Date.parse(tail.target_at);
    starts[account] = Math.max(earliest, Date.parse(tail.base_at) + spacing + rest,
      previousTargets[account] + spacing + rest - 15 * 60000);
  }
  const splitOrder = cfg.distribution === "split" && cfg.random && cfg.repeat === "loop"
    ? loopSplitOrder(id, additions) : undefined;
  const jobs = buildFlowJobs(input, library, user, now, Math.random, {
    used, offsets, starts, previousTargets, splitOffset: cfg.mediaIds.length, splitOrder,
  });
  return enqueuePlan(user, jobs, async plan => checked(await db.rpc("ig_extend_flow", {
    p_user: user, p_id: id, p_accounts: null,
    p_jobs: {
      ...plan, position, revision: snapshot.revision, mediaIds: additions,
      ...(splitOrder ? { splitOrder: [...(cfg._splitOrder ?? loopSplitOrder(id, cfg.mediaIds)), ...splitOrder] } : {}),
    },
  })));
}

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
async function flowEntry(user: string, id: unknown, owner = user) {
  if (typeof id !== "string" || !UUID.test(id)) throw new Error("invalid_flow");
  const snapshot = checked(await db.rpc("ig_flow_entry", { p_user: user, p_id: id, p_owner: owner })) as EntrySnapshot | null;
  if (!snapshot) throw new Error("invalid_flow");
  if (!RECEIVES.includes(snapshot.state)) throw new Error("campaign_not_active");
  const cfg = snapshot.settings;
  const library = await flowLibrary(user, cfg);
  if (!cfg.favor || cfg.repeat !== "loop") return { id, snapshot, library };
  // A video the flow stopped is not offered to whoever joins it.
  const { verdicts } = await flowFavor(user, id, cfg);
  return { id, snapshot, library: library.filter((item) => verdicts.get(item.id)?.grade !== "stop") };
}
function idList(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.length || ids.some((value) => typeof value !== "string" || !UUID.test(value)))
    throw new Error("invalid_accounts");
  return ids;
}
/** `user` owns the flow; `owner`, the accounts. They differ when an invitation is accepted. */
async function enterFlow(
  user: string,
  id: unknown,
  owner: string,
  body: { account_ids?: unknown; media?: unknown; start?: unknown },
  commit: (accounts: string[], plan: Record<string, unknown>) => Promise<unknown>,
) {
  const ids = idList(body.account_ids);
  const options = {
    media: body.media === "remaining" ? "remaining" as const : "all" as const,
    // Without a choice, the two-hour rule decides at the moment of the entry.
    start: body.start === "next" ? "next" as const : body.start === "skip" ? "skip" as const : null,
  };
  return await replan(async () => {
    const { snapshot, library } = await flowEntry(user, id, owner);
    const { accepted, refused, cycles, jobs } = planEntry(snapshot, library, user, ids.map((value) => value.toLowerCase()), options);
    if (!accepted.length) return { added: 0, queued: 0, first_at: null, refused };
    const write = (plan: Record<string, unknown>) => commit(accepted, { ...plan, revision: snapshot.revision, cycles });
    const result = await (jobs ? enqueuePlan(user, jobs, write) : write({}));
    return { ...result as { added: number; queued: number; first_at: string | null }, refused };
    // A connection, the media or another entry may change in the meantime.
  }, ["flow_changed", "account_not_connected", "media_already_used"]);
}

async function saveVideoMetricsSnapshots(
  accountId: string,
  accountOwner: string,
  videos: VideoMetric[],
) {
  const uniqueVideos = dedupeVideoMetrics(videos);
  if (!uniqueVideos.length) return;
  const nowIso = new Date().toISOString();
  const rows = uniqueVideos
    .filter((v) => typeof v.id === "string" && v.id.length > 0)
    .map((v) => ({
      account_id: accountId,
      media_id: v.id,
      account_owner: accountOwner,
      caption: typeof v.caption === "string" ? v.caption.slice(0, 2200) : "",
      timestamp: v.timestamp && Number.isFinite(Date.parse(v.timestamp))
        ? new Date(v.timestamp).toISOString()
        : null,
      permalink: v.permalink ?? null,
      thumbnail_url: v.thumbnail_url ?? null,
      media_product_type: v.media_product_type ?? null,
      views: typeof v.views === "number" && Number.isFinite(v.views)
        ? Math.round(v.views)
        : null,
      likes: typeof v.likes === "number" && Number.isFinite(v.likes)
        ? Math.round(v.likes)
        : null,
      comments: typeof v.comments === "number" && Number.isFinite(v.comments)
        ? Math.round(v.comments)
        : null,
      shares: typeof v.shares === "number" && Number.isFinite(v.shares)
        ? Math.round(v.shares)
        : null,
      saves: typeof v.saves === "number" && Number.isFinite(v.saves)
        ? Math.round(v.saves)
        : null,
      reach: typeof v.reach === "number" && Number.isFinite(v.reach)
        ? Math.round(v.reach)
        : null,
      interactions:
        typeof v.interactions === "number" && Number.isFinite(v.interactions)
          ? Math.round(v.interactions)
          : null,
      updated_at: nowIso,
    }));
  for (let i = 0; i < rows.length; i += 100) {
    try {
      await db.from("ig_video_metrics_snapshots").upsert(
        rows.slice(i, i + 100),
        { onConflict: "account_id,media_id" },
      );
    } catch {
      // Best-effort snapshot persistence must never fail analytics.
      break;
    }
  }
}
async function loadVideoMetricsSnapshots(
  accountId: string,
  onlyMediaIds?: string[],
): Promise<VideoMetric[]> {
  try {
    let query = db
      .from("ig_video_metrics_snapshots")
      .select(
        "media_id,caption,timestamp,permalink,thumbnail_url,media_product_type,views,likes,comments,shares,saves,reach,interactions",
      )
      .eq("account_id", accountId);
    if (onlyMediaIds && onlyMediaIds.length > 0) {
      query = query.in("media_id", onlyMediaIds.slice(0, 500));
    }
    const { data, error } = await query
      .order("timestamp", { ascending: false })
      .limit(2000);
    if (error || !Array.isArray(data)) return [];
    const out: VideoMetric[] = [];
    for (
      const row of data as {
        media_id: string;
        caption?: string | null;
        timestamp?: string | null;
        permalink?: string | null;
        thumbnail_url?: string | null;
        media_product_type?: string | null;
        views?: number | null;
        likes?: number | null;
        comments?: number | null;
        shares?: number | null;
        saves?: number | null;
        reach?: number | null;
        interactions?: number | null;
      }[]
    ) {
      if (!row.media_id) continue;
      out.push({
        id: row.media_id,
        account_id: accountId,
        caption: row.caption ?? "",
        timestamp: row.timestamp ?? "",
        permalink: row.permalink ?? null,
        thumbnail_url: row.thumbnail_url ?? null,
        media_product_type: row.media_product_type ?? null,
        views: typeof row.views === "number" ? row.views : null,
        likes: typeof row.likes === "number" ? row.likes : null,
        comments: typeof row.comments === "number" ? row.comments : null,
        shares: typeof row.shares === "number" ? row.shares : null,
        saves: typeof row.saves === "number" ? row.saves : null,
        reach: typeof row.reach === "number" ? row.reach : null,
        interactions: typeof row.interactions === "number"
          ? row.interactions
          : null,
      });
    }
    return out;
  } catch {
    return [];
  }
}

/** What the videos of a flow did, and what each of them deserves in the next turn. */
async function flowFavor(user: string, id: string, input: FlowInput): Promise<Favor> {
  let known: FlowResults = { results: [], turns: {}, read_at: null };
  try {
    known = checked(await db.rpc("ig_flow_results", { p_user: user, p_id: id })) as FlowResults ?? known;
  } catch {
    // Without the numbers the turn goes on with every video the person did not stop.
    console.error("instagram_flow_results_failed");
  }
  const turns = Object.fromEntries(Object.entries(known.turns).map(([account, turn]) => [account, (turn ?? 0) + 1]));
  return { verdicts: judgeVideos(input.mediaIds, known.results, input.favorRules), turns };
}

/** Reads the numbers a flow decides with, a few accounts at a time and once a day each. */
async function refreshFlowResults(deadline: number) {
  const due = checked(await db.rpc("ig_results_due", { p_limit: 3 })) as { account_id: string; owner_id: string }[];
  await Promise.all((due ?? []).map(async (account) => {
    try {
      const { c, token } = await credential(account.account_id);
      const read = (path: string, params: Record<string, string>) => graph(path, token, params, false, c.provider, deadline);
      const videos: VideoMetric[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 4 && Date.now() + 10_000 < deadline; page++) {
        const answer = await readVideoAnalytics(account.account_id, c.graph_id, read, cursor);
        videos.push(...answer.videos);
        // Older videos have had their views: the numbers already saved are enough.
        const oldest = Date.parse(answer.videos[answer.videos.length - 1]?.timestamp ?? "");
        if (!answer.nextCursor || oldest < Date.now() - 14 * 86_400_000) break;
        cursor = answer.nextCursor;
      }
      if (!videos.length) return;
      const fresh = new Set(videos.map((video) => video.id));
      const saved = await loadVideoMetricsSnapshots(account.account_id, [...fresh]);
      // A number Instagram left out this time never erases the one it gave before.
      await saveVideoMetricsSnapshots(account.account_id, account.owner_id,
        mergeVideoMetrics(saved, videos).filter((video) => fresh.has(video.id)));
    } catch {
      console.error("instagram_results_read_failed", account.account_id);
    }
  }));
}

async function advanceCampaigns(deadline: number) {
  if (Date.now() + 10_000 >= deadline) return;
  const due = checked(await db.rpc("ig_campaign_due"));
  for (const flow of due) {
    if (Date.now() + 10_000 >= deadline) break;
    try {
      const input = flow.settings as FlowInput & { _splitOrder?: string[] };
      const runtime = checked(
        await db.rpc("ig_flow_runtime", {
          p_user: flow.user_id,
          p_id: flow.id,
        }),
      ) as {
        available: string[];
        excluded: { account_id: string; url: string }[];
      };
      if (!runtime?.available.length) continue;
      const available = new Set(runtime.available);
      const library = await flowLibrary(flow.user_id, input);
      const progress = await readPages<{ account_id: string; total: number; last_at: string }>(
        async (from, to) => checked(
          await db.rpc("ig_campaign_progress", {
            p_user: flow.user_id,
            p_id: flow.id,
          }).order("account_id").range(from, to),
        ),
      );
      const used = input.avoidReuse
        ? (await flowUsed(flow.user_id, library.map((m) => m.url)))
          .filter((row) => row.flow_id !== flow.id)
        : [];
      const offsets: Record<string, number> = {},
        starts: Record<string, number> = {};
      const now = Date.now();
      for (const row of progress) {
        offsets[row.account_id] = Number(row.total);
        const rest = Number(row.total) > 0 &&
            Number(row.total) % (input.batchSize || 500) === 0
          ? (input.restMinutes || 0) * 60000
          : 0;
        const spacing = input.schedule === "slots"
          ? 180_000
          : input.gapMinutes * 60000;
        starts[row.account_id] = Math.max(
          now + (input.schedule === "slots" ? 1 : 60000),
          Date.parse(row.last_at) + spacing + rest,
        );
      }
      const jobs = buildFlowJobs(
        { ...input, gapPostDelay: true, startAt: null },
        library,
        flow.user_id,
        now,
        Math.random,
        {
          used,
          offsets,
          starts,
          splitOrder: input._splitOrder,
          disabledAccounts: input.accountIds.filter((id) =>
            !available.has(id)
          ),
          excluded: runtime.excluded,
          favor: input.favor ? await flowFavor(flow.user_id, flow.id, input) : undefined,
        },
      );
      await enqueuePlan(
        flow.user_id,
        jobs,
        async (plan) =>
          checked(
            await db.rpc("ig_append_flow_cycle", {
              p_user: flow.user_id,
              p_id: flow.id,
              p_cycle: flow.cycle,
              p_jobs: { ...plan, plan_token: flow.plan_token },
            }),
          ),
      );
    } catch (error) {
      const reason = error instanceof Error ? error.message : "network_error";
      if (
        ![
          "no_unused_media",
          "invalid_flow",
          "invalid_accounts",
          "invalid_media",
          "invalid_media_owner",
          "invalid_gap",
          "invalid_schedule",
          "invalid_campaign",
          "invalid_caption",
          "invalid_timezone",
          "invalid_slots",
          "invalid_media_format",
        ].includes(reason)
      ) {
        console.error("instagram_cycle_preparation_failed");
        continue;
      }
      try {
        checked(await db.rpc("ig_flow_plan_failed", {
          p_user: flow.user_id,
          p_id: flow.id,
          p_token: flow.plan_token,
          p_reason: reason === "no_unused_media" ? "no_available_media" : "campaign_needs_review",
        }));
      } catch {
        console.error("instagram_cycle_status_update_failed", flow.id);
      }
    }
  }
}
async function reconcilePublications(deadline: number) {
  const jobs = checked(await db.from("ig_publication_jobs")
    .select("id,account_id,container_id,lock_token,flow_dispatch_at")
    .eq("status", "uncertain").eq("publish_started", true)
    .not("container_id", "is", null)
    .lte("next_attempt_at", new Date().toISOString())
    .order("next_attempt_at").limit(4)) ?? [];
  await Promise.all(jobs.map(async (job) => {
    try {
      const { c, token } = await credential(job.account_id);
      const state = await graph(job.container_id, token, { fields: "status_code" }, false, c.provider, deadline);
      const confirmed = state.status_code === "PUBLISHED";
      // Meta drops containers after a day. Once one has expired or failed, or a
      // week has passed, asking again cannot change the answer: the job stays
      // uncertain for review and stops taking a place in this check.
      const hopeless = !confirmed && (["EXPIRED", "ERROR"].includes(state.status_code ?? "") ||
        Date.now() - Date.parse(job.flow_dispatch_at ?? "") > 7 * 86_400_000);
      checked(await db.from("ig_publication_jobs").update({
        // The post went out when it was sent, not when we managed to confirm it.
        ...(confirmed ? { status: "published", published_at: job.flow_dispatch_at ?? new Date().toISOString(), error_code: null, last_error_details: null } : {}),
        next_attempt_at: hopeless ? "2999-01-01T00:00:00Z" : new Date(Date.now() + 15 * 60_000).toISOString(),
      }).eq("id", job.id).eq("status", "uncertain").eq("lock_token", job.lock_token));
    } catch {
      // A failed confirmation never causes a second publication.
      await db.from("ig_publication_jobs").update({
        next_attempt_at: new Date(Date.now() + 15 * 60_000).toISOString(),
      }).eq("id", job.id).eq("status", "uncertain").eq("lock_token", job.lock_token);
    }
  }));
}
/** Sends a failed post again, only when it cannot come out twice. `accepted`: the doubts the person already answered. */
async function retryPost(user: string, id: unknown, accepted: unknown[]) {
  const post = typeof id !== "string" ? null : checked(
    await db.from("ig_publication_jobs")
      .select("account_id,format,status,media_urls,cover_url,container_id,publish_started,flow_dispatch_at,locked_at,flow_id,flow_base_at,flow_origin,shared_account_owner")
      .eq("id", id).eq("user_id", user).maybeSingle(),
  );
  if (!post || !["failed", "uncertain"].includes(post.status)) throw new Error("cannot_retry");
  if (post.shared_account_owner) throw new Error("retry_shared_account");
  const link = checked(
    await db.from("ig_publisher_connections").select("reconnect_required").eq("account_id", post.account_id).eq("user_id", user).maybeSingle(),
  );
  if (!link || link.reconnect_required) throw new Error("account_not_connected");
  // Meta was already told to publish it. Its answer may have been lost, so ask before sending again.
  if (post.status === "uncertain" || post.publish_started) {
    let state = "";
    try {
      const { c, token } = await credential(post.account_id);
      if (post.container_id) {
        state = (await graph(post.container_id, token, { fields: "status_code" }, false, c.provider, Date.now() + 25_000)).status_code ?? "";
      }
    } catch { /* No answer about this post: the person has to look at the profile. */ }
    if (state === "PUBLISHED") {
      checked(await db.from("ig_publication_jobs").update({
        status: "published", published_at: post.flow_dispatch_at ?? post.locked_at ?? new Date().toISOString(),
        error_code: null, last_error_details: null,
      }).eq("id", id).eq("user_id", user).eq("status", post.status));
      return { ok: true, status: "published" };
    }
    // EXPIRED and ERROR are final: Meta says it was never published.
    if (!["EXPIRED", "ERROR"].includes(state)) {
      const sent = Date.parse(post.flow_dispatch_at ?? post.locked_at ?? "");
      if (Date.now() - sent < 3_600_000) throw new Error("retry_too_early");
      if (state !== "FINISHED" && !accepted.includes("retry_unconfirmed")) throw new Error("retry_unconfirmed");
    }
  }
  // Deleted flows used to leave no trace of whether the Reel was a trial.
  if (post.format === "Reel" && !post.flow_id && post.flow_base_at && !post.flow_origin &&
    !accepted.includes("retry_deleted_flow")) throw new Error("retry_deleted_flow");
  await Promise.all([...post.media_urls, ...(post.cover_url ? [post.cover_url] : [])].map(async (value: string) => {
    if (!value.startsWith("storage://")) return;
    const { error } = await fileStorage.from("instagram-publisher").createSignedUrl(value.slice(10), 60);
    if (error) throw new Error(Number(error.statusCode) === 404 ? "retry_media_missing" : "storage_error");
  }));
  const at = checked(await db.rpc("ig_retry_post", { p_user: user, p_id: id, p_container: post.container_id }));
  return { ok: true, status: "scheduled", scheduled_at: at };
}
/** Sends the failed posts of one account again, one every `gap` minutes. The page asks until nothing is left. */
async function retryAccount(user: string, account: unknown, gap: unknown, from: unknown) {
  if (typeof account !== "string" || !UUID.test(account)) throw new Error("invalid_accounts");
  if (!Number.isInteger(gap) || (gap as number) < 3 || (gap as number) > 1440) throw new Error("invalid_gap");
  const start = from == null ? Date.now() : Date.parse(String(from));
  // Later batches follow the first one: two hundred posts, a day apart at most.
  if (!Number.isFinite(start) || start > Date.now() + 400 * 86_400_000) throw new Error("invalid_schedule");
  const posts = checked(await db.rpc("ig_failed_posts", { p_user: user, p_account: account, p_limit: 60 })) as
    { id: string; media_urls: string[]; cover_url: string | null }[];
  // The cleaning of old files may have taken one of them: it would only fail again.
  const files = [...new Set(posts.flatMap((post) => [...post.media_urls, ...(post.cover_url ? [post.cover_url] : [])]))]
    .filter((value) => value.startsWith("storage://"));
  const gone = new Set<string>();
  for (let i = 0; i < files.length; i += 10) {
    await Promise.all(files.slice(i, i + 10).map(async (value) => {
      const { error } = await fileStorage.from("instagram-publisher").createSignedUrl(value.slice(10), 60);
      if (!error) return;
      if (Number(error.statusCode) !== 404) throw new Error("storage_error");
      gone.add(value);
    }));
  }
  const lost = posts.filter((post) => [...post.media_urls, post.cover_url ?? ""].some((value) => gone.has(value)));
  if (lost.length) {
    checked(await db.from("ig_publication_jobs").update({ error_code: "media_unavailable" })
      .in("id", lost.map((post) => post.id)).eq("user_id", user).eq("status", "failed"));
  }
  const ready = posts.filter((post) => !lost.includes(post));
  const result = !ready.length ? { sent: 0, last_at: null } : checked(await db.rpc("ig_retry_posts", {
    p_user: user, p_account: account, p_ids: ready.map((post) => post.id), p_from: new Date(start).toISOString(), p_gap: gap,
  })) as { sent: number; last_at: string | null };
  return {
    sent: result.sent,
    missing: lost.length,
    last_at: result.last_at,
    next_at: result.last_at ? new Date(Date.parse(result.last_at) + (gap as number) * 60_000).toISOString() : new Date(start).toISOString(),
    // Something moved, so there may be more. Nothing moved: the list ended.
    more: posts.length === 60 && result.sent + lost.length > 0,
  };
}
/** Looks on one profile at a time for the posts Instagram never confirmed. */
async function searchProfiles(deadline: number) {
  const next = checked(await db.rpc("ig_unconfirmed_posts")) as
    { account_id: string; posts: SentPost[]; known: string[]; confirmed: string[] } | null;
  if (!next?.posts?.length) return;
  const { c, token } = await credential(next.account_id);
  const since = Date.parse(next.posts[0].sent_at);
  const media: ProfileMedia[] = [];
  let after: string | undefined, complete = false;
  // A profile with many posts may not fit: what the list does not reach stays unclear.
  for (let page = 0; page < 10; page++) {
    const answer = await graph(`${c.graph_id}/media`, token, {
      fields: "id,caption,timestamp,media_product_type", limit: "100", ...(after ? { after } : {}),
    }, false, c.provider, deadline);
    if (!Array.isArray(answer.data)) throw new Error("invalid_profile_answer");
    const items = answer.data as ProfileMedia[];
    media.push(...items);
    after = answer.paging?.next ? answer.paging?.cursors?.after : undefined;
    complete = !after;
    const last = items[items.length - 1]?.timestamp;
    if (complete || (last && Date.parse(normalizeTimestamp(last)) < since - 600_000)) break;
  }
  const answers = matchProfile(next.posts, media, { known: next.known, confirmed: next.confirmed, complete });
  checked(await db.rpc("ig_confirm_posts", { p_account: next.account_id, p_answers: answers }));
  const total = (result: string) => answers.filter((answer) => answer.result === result).length;
  console.info(JSON.stringify({ event: "instagram_profile_search", found: total("found"), absent: total("absent"), unclear: total("unclear") }));
}
// Renew every Instagram Login token in its last 30 days. Best effort: a failure
// keeps the current token and tries again the next day.
async function refreshTokens() {
  const now = Date.now();
  const at = (days: number) => new Date(now + days * 86_400_000).toISOString();
  const due = checked(await db.from("ig_publisher_connections").select("account_id,secret_id")
    .eq("provider", "instagram").eq("reconnect_required", false)
    .gt("token_expires_at", at(0)).lte("token_expires_at", at(30)).lte("token_refresh_at", at(0))
    .order("token_expires_at").limit(5)) ?? [];
  await Promise.all(due.map(async (row) => {
    try {
      checked(await db.from("ig_publisher_connections").update({ token_refresh_at: at(1) }).eq("account_id", row.account_id));
      const token = checked(await db.rpc("ig_vault_read", { p_id: row.secret_id }));
      if (!token) return;
      const fresh = await refreshInstagramToken(token);
      checked(await db.rpc("ig_save_refreshed_token", {
        p_account: row.account_id, p_old: token, p_token: fresh.token, p_expires: fresh.expiresAt,
      }));
    } catch {
      console.error("instagram_token_refresh_failed", row.account_id);
    }
  }));
}
async function maintenance(deadline: number) {
  // Dispatch may start zero workers when the last job was interrupted.
  checked(await db.rpc("ig_recover_publication_leases"));
  // An unavailable confirmation endpoint must not prevent queue repair.
  // Run them in sequence so a confirmed dispatch is visible to the planner.
  try { await reconcilePublications(deadline); }
  catch { console.error("instagram_confirmation_check_failed"); }
  checked(await db.rpc("ig_realign_flow_queue"));
  await advanceCampaigns(deadline);
  if (Date.now() + 5000 >= deadline) return;
  if (Date.now() + 25_000 < deadline) {
    try { await refreshTokens(); }
    catch { console.error("instagram_token_refresh_check_failed"); }
  }
  if (Date.now() + 25_000 < deadline) {
    try { await searchProfiles(Math.min(deadline - 5_000, Date.now() + 30_000)); }
    catch { console.error("instagram_profile_search_failed"); }
  }
  if (Date.now() + 25_000 < deadline) {
    try { await refreshFlowResults(Math.min(deadline - 5_000, Date.now() + 40_000)); }
    catch { console.error("instagram_results_check_failed"); }
  }
  // Delete only abandoned preparation, never queued publications.
  checked(
    await db.from("ig_flow_job_batches").delete().lt(
      "created_at",
      new Date(Date.now() - 86400000).toISOString(),
    ),
  );
  // Cleanup failures never change the outcome of a confirmed publication.
  try {
    checked(await db.rpc("ig_retire_flow_media"));
    const retired = checked(
      await db.from("ig_flow_library").select("id,url").eq("retired", true)
        .limit(100),
    );
    if (retired?.length) {
      checked(
        await fileStorage.from("instagram-publisher").remove(
          retired.map((m) => m.url.slice(10)),
        ),
      );
      checked(
        await db.from("ig_flow_library").delete().in(
          "id",
          retired.map((m) => m.id),
        ),
      );
    }
  } catch { /* Retry cleanup on the next tick. */ }
}
async function processJob(partition: WorkerPartition, deadline: number, dedicated = false) {
  const lock = crypto.randomUUID();
  // The dedicated robot only takes work of the logins that have one.
  const job = checked(
    dedicated
      ? await db.rpc("ig_claim_job_dedicated", { p_token: lock })
      : await db.rpc("ig_claim_job_partition", { p_token: lock, p_shard: partition.shard, p_shards: partition.shards }),
  )?.[0];
  if (!job) return { processed: 0, claimed: false };
  let publishing = job.publish_started;
  async function update(values: Record<string, unknown>) {
    const rows = checked(
      await db
        .from("ig_publication_jobs")
        .update(values)
        .eq("id", job.id)
        .eq("lock_token", lock)
        // If the begin RPC committed but its response was lost, leave the
        // lease for reconciliation. Never requeue a started publication.
        .eq("publish_started", publishing)
        .eq("status", "processing")
        .select("id"),
    );
    if (!rows?.length && (publishing || values.status === undefined)) throw new Error("lock_lost");
  }
  try {
    const { c, token } = await credential(job.account_id);
    const accountGraph = (
      path: string,
      access: string,
      params: Record<string, string> = {},
      post = false,
    ) => graph(path, access, params, post, c.provider, deadline);
    if (c.paused || c.reconnect_required) {
      await update({ status: "scheduled" });
      return { processed: 0, claimed: true };
    }
    let quotaChecked = false;
    async function quotaAvailable() {
      if (quotaChecked) return true;
      quotaChecked = true;
      let report;
      try {
        report = await accountGraph(c.graph_id + "/content_publishing_limit", token, { fields: "quota_usage,config" });
      } catch (error) {
        // Older connections can publish without exposing this optional read.
        // An actual publishing-permission error is still handled on /media.
        if (error instanceof GraphFailure && !temporaryGraphFailure(error) && [100, 10, 200].includes(error.details.code || 0)) return true;
        throw error;
      }
      if (!quotaExhausted(report)) return true;
      const retryAt = new Date(Date.now() + 15 * 60_000).toISOString();
      checked(await db.from("ig_publisher_connections").update({ publish_retry_at: retryAt }).eq("account_id", job.account_id));
      await update({ status: "scheduled", next_attempt_at: retryAt, error_code: "publishing_quota_wait" });
      return false;
    }
    let container = job.container_id;
    if (!container) {
      const flowRow = job.flow_id
        ? checked(
          await db
            .from("ig_flows")
            .select("state,settings")
            .eq("id", job.flow_id)
            .single(),
        )
        : null;
      if (flowRow && flowRow.state !== "active") {
        await update({
          status: flowRow.state === "stopped" ? "cancelled" : "scheduled",
        });
        return { processed: 0, claimed: true };
      }
      // A flow post sent again on its own keeps the rules of the flow it left.
      const flowSettings = (flowRow?.settings ?? job.flow_origin ?? null) as Partial<FlowInput> | null;
      const trialFlow = flowSettings?.trialReels === true;
      // A trial flow must never leak a normal post. The database trigger and the
      // flow builder already force Reel, but a legacy or hand-edited job must
      // fail here instead of publishing outside the trial.
      if (trialFlow && !trialFormatAllowed(true, job.format)) {
        throw new Error("invalid_trial_media");
      }
      const trialGraduation = trialFlow
        ? flowSettings!.trialGraduation === "SS_PERFORMANCE"
          ? "SS_PERFORMANCE"
          : "MANUAL"
        : null;
      if (!await quotaAvailable()) return { processed: 1 };
      // A new capability per publication makes Meta download through a fresh
      // server-side cleaning pass, including existing flows and later cycles.
      // Polling an existing container must never recreate it or publish twice.
      const deliveryUrl = job.flow_id || job.flow_origin?.clean
        ? (value: string) => deliverClean(value, job.id, deadline)
        : signed;
      const urls = await Promise.all(job.media_urls.map(deliveryUrl));
      let params: Record<string, string>;
      if (job.format === "Carrossel") {
        const children = [];
        for (const url of urls) {
          const child = await accountGraph(
            c.graph_id + "/media",
            token,
            { image_url: url, is_carousel_item: "true" },
            true,
          );
          if (!child.id) throw new Error("invalid_container");
          children.push(child.id);
        }
        params = {
          media_type: "CAROUSEL",
          children: children.join(","),
          caption: job.caption,
        };
      } else {
        params = mediaParams(job.format, urls[0], job.media_urls[0], {
          trialGraduation,
        });
        if (job.format === "Reel" && job.cover_url) {
          params.cover_url = await deliveryUrl(job.cover_url);
        }
        if (job.format !== "Story") params.caption = job.caption;
      }
      const created = await accountGraph(
        c.graph_id + "/media",
        token,
        params,
        true,
      );
      if (!created.id) throw new Error("invalid_container");
      container = created.id;
      await update({ container_id: container, container_created_at: new Date().toISOString() });
    }
    const state = await accountGraph(container, token, {
      fields: "status_code",
    });
    if (state.status_code === "PUBLISHED") {
      await update({
        status: "published",
        published_at: new Date().toISOString(),
        error_code: null,
        last_error_details: null,
      });
      return { processed: 1 };
    }
    if (state.status_code === "IN_PROGRESS") {
      const checks = (job.container_checks || 0) + 1;
      if (checks >= 30) throw new Error("media_processing_timeout");
      await update({
        status: "scheduled",
        container_checks: checks,
        // A batch worker can claim again during this tick; defer polling so one
        // processing video cannot consume the whole batch or exhaust attempts.
        // Leave headroom for jitter between consecutive minute ticks.
        next_attempt_at: new Date(Date.now() + 45_000).toISOString(),
      });
      return { processed: 1 };
    }
    if (!state?.status_code) throw new Error("incomplete_container_status");
    if (state.status_code !== "FINISHED") {
      throw new Error("container_" + String(state.status_code));
    }
    if (!await quotaAvailable()) return { processed: 1 };
    const current = checked(
      await db
        .from("ig_publisher_connections")
        .select("paused,reconnect_required")
        .eq("account_id", job.account_id)
        .single(),
    );
    const campaign = job.flow_id
      ? checked(
        await db.from("ig_flows").select("state").eq("id", job.flow_id)
          .single(),
      )
      : null;
    if (campaign && campaign.state !== "active") {
      await update({
        status: campaign.state === "stopped" ? "cancelled" : "scheduled",
      });
      return { processed: 0, claimed: true };
    }
    if (!current || current.paused || current.reconnect_required) {
      await update({ status: "scheduled" });
      return { processed: 0, claimed: true };
    }
    // Keep a finished container and let the next tick publish if there is
    // insufficient time to receive and persist a Meta response.
    if (Date.now() + 25_000 >= deadline) throw new Error("worker_deadline");
    // Persist the publication boundary BEFORE calling Meta. Never retry after this point.
    const canPublish = checked(
      await db.rpc("ig_begin_flow_publication", {
        p_job: job.id,
        p_lock: lock,
      }),
    );
    if (!canPublish) return { processed: 0, claimed: true };
    publishing = true;
    const result = await publishContainer(
      (path, params, post) => accountGraph(path, token, params, post),
      c.graph_id,
      container,
    );
    await update({
      status: "published",
      media_id: result.mediaId,
      published_at: new Date().toISOString(),
      error_code: null,
      last_error_details: null,
    });
    await syncLiveAccountHealth(job.account_id, job.shared_account_owner || job.user_id, {
      ok: true,
      publishVerified: true,
    });
  } catch (err) {
    const code = err instanceof Error && /^[a-zA-Z0-9_]+$/.test(err.message)
      ? err.message
      : "network_error";
    if (code === "lock_lost" && !publishing) return { processed: 0, claimed: true };
    if (!temporaryGraphFailure(err)) {
      await syncLiveAccountHealth(job.account_id, job.shared_account_owner || job.user_id, {
        ok: false,
        code,
        includePermissions: true,
      });
    }
    const blocked = accountBlocked(err);
    // Meta could not process the video. Nothing was published, so send it once
    // more from scratch before giving up on it.
    const rebuild = !publishing && (code === "container_EXPIRED" ||
      (["container_ERROR", "media_processing_timeout"].includes(code) && job.error_code !== code));
    const transient = rebuild || canRetryBeforePublication(err, code, publishing);
    const retryDelay = blocked
      ? 3_600_000
      : code === "worker_deadline" || code === "container_EXPIRED"
      ? 15_000
      : Math.min(900_000, 30_000 * 2 ** Math.min(job.attempts, 5)) + Math.floor(Math.random() * 10_000);
    const retryAt = new Date(Date.now() + retryDelay).toISOString();
    if (code === "meta_4" && !blocked) {
      checked(await db.rpc("ig_defer_publication_app", { p_account: job.account_id, p_retry_at: retryAt }));
    } else if (blocked) {
      checked(await db.rpc("ig_account_restricted", { p_account: job.account_id, p_retry_at: retryAt }));
    } else if (["meta_17", "meta_32", "meta_613", "meta_429"].includes(code)) {
      checked(await db.from("ig_publisher_connections").update({ publish_retry_at: retryAt }).eq("account_id", job.account_id));
    }
    const details = err instanceof GraphFailure ? err.details : null;
    console.warn(JSON.stringify({ event: "instagram_publication_error", job_id: job.id, account_id: job.account_id, code, publishing, details }));
    await update({
      status: publishing ? "uncertain" : transient ? "scheduled" : "failed",
      error_code: blocked && !publishing ? "account_restricted" : code,
      last_error_details: details,
      ...(rebuild
        ? { container_id: null, container_created_at: null, container_checks: 0 }
        : {}),
      ...(transient
        ? {
          next_attempt_at: retryAt,
        }
        : {}),
    });
  }
  return { processed: 1 };
}
// Each account is asked again only after this long; the button on the screen asks
// at once. Every call counts against the hourly limit that publishing also uses.
const METRICS_FRESH_MS = 30 * 60_000;
const PUBLISHED_TODAY_FRESH_MS = 15 * 60_000;
/** API Gateway gives up at 30 seconds: what is left waits for the next request. */
const PUBLISHED_TODAY_BUDGET_MS = 15_000;
const ANALYTICS_CACHE_TTL_MS = 90_000;
const PUBLISHED_TODAY_CACHE_TTL_MS = 60_000;
const analyticsCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();
const publishedTodayCache = new Map<string, { expiresAt: number; payload: PublishedTodayReport }>();
function cacheSet<T>(map: Map<string, { expiresAt: number; payload: T }>, key: string, payload: T, ttlMs: number, maxEntries: number) {
  const now = Date.now();
  if (map.size >= maxEntries) {
    for (const [k, entry] of map) {
      if (entry.expiresAt <= now) map.delete(k);
    }
    if (map.size >= maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest !== undefined) map.delete(oldest);
    }
  }
  map.set(key, { expiresAt: now + ttlMs, payload });
}
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  const headers = {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": origins.has(origin)
      ? origin
      : "https://www.organizafy.site",
    "Access-Control-Allow-Headers":
      "authorization,apikey,content-type,x-client-info",
    "Access-Control-Allow-Methods": "POST,OPTIONS",
    Vary: "Origin",
  };
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers });
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "POST") return reply({ error: "method_not_allowed" }, 405);
  try {
    if (Number(req.headers.get("content-length") || 0) > 100000) {
      return reply({ error: "request_too_large" }, 413);
    }
    const raw = await req.text();
    if (raw.length > 100000) return reply({ error: "request_too_large" }, 413);
    const body = JSON.parse(raw);
    if (["worker", "maintenance", "health"].includes(body.action)) {
      const key = checked(await db.rpc("ig_worker_key"));
      const supplied = req.headers.get("x-worker-secret");
      if (!key || !supplied || supplied !== key) {
        return reply({ error: "unauthorized" }, 401);
      }
      if (body.action === "health") {
        const c = checked(
          await db
            .from("ig_publisher_connections")
            .select("account_id")
            .eq("graph_id", body.graph_id)
            .single(),
        );
        const { c: connection, token } = await credential(c!.account_id);
        const profile = await graph(
          connection.graph_id,
          token,
          {
            fields: "id,username",
          },
          false,
          connection.provider,
        );
        return reply({
          ok: profile.id === connection.graph_id,
          username: profile.username,
        });
      }
      const requestedDeadline = Number(req.headers.get("x-worker-deadline-ms"));
      const deadline = Math.min(Date.now() + 120_000, requestedDeadline > 0 ? requestedDeadline : Infinity);
      if (body.action === "maintenance") {
        if (deadline - Date.now() < 10_000) return reply({ skipped: true });
        const lock = crypto.randomUUID();
        const claimed = checked(await db.rpc("publisher_claim_maintenance", { p_token: lock }));
        if (!claimed) return reply({ skipped: true });
        try { await maintenance(deadline); }
        finally { checked(await db.rpc("publisher_release_maintenance", { p_token: lock })); }
        return reply({ ok: true });
      }
      let partition: WorkerPartition;
      try { partition = workerPartition(body); } catch { return reply({ error: "invalid_worker_partition" }, 400); }
      const dedicated = body.dedicated === true;
      const result = await drainQueue(() => processJob(partition, deadline, dedicated), {
        concurrency: 8,
        // Checking a video still being processed is a cheap step and goes first.
        // The time budget ends the tick; this cap must not leave new videos waiting.
        maxJobs: 600,
        budgetMs: Math.max(0, Math.min(55_000, deadline - Date.now() - 30_000)),
      });
      console.info(JSON.stringify({ event: "publisher_tick", platform: "instagram", ...partition, dedicated, ...result }));
      return reply(result);
    }
    const jwt = req.headers.get("authorization")?.replace(/^Bearer /i, "");
    if (!jwt) return reply({ error: "unauthorized" }, 401);
    const {
      data: { user },
      error,
    } = await db.auth.getUser(jwt);
    if (error || !user) return reply({ error: "unauthorized" }, 401);
    if (
      [
        "library_identity",
        "library_set_handle",
        "library_shares",
        "library_grant",
        "library_revoke",
        "library_browse",
        "library_download",
        "library_import",
      ].includes(body.action)
    ) {
      return reply(
        await librarySharing(
          db as unknown as LibrarySharingDatabase,
          user.id,
          body,
          signed,
          fileStorage.from("instagram-publisher"),
        ),
      );
    }
    if (body.action === "discover" || body.action === "connect") {
      const token = connectionInput(body.token, body.graph_id);
      if (body.action === "discover") {
        const profiles = body.graph_id
          ? [await checkProfile(graph, token, body.graph_id)]
          : await discoverProfiles(graph, token);
        return reply({ profiles });
      }
      if (!body.graph_id) throw new Error("invalid_instagram_id");
      // Revalidate at save time; never trust profile names or owner IDs from the browser.
      const profile = await checkProfile(graph, token, body.graph_id);
      const existing = checked(
        await db
          .from("ig_publisher_connections")
          .select("provider")
          .eq("graph_id", profile.id)
          .maybeSingle(),
      );
      if (existing?.provider === "instagram") {
        throw new Error("use_instagram_login");
      }
      const saved = await db.rpc("ig_connect_account", {
        p_user: user.id,
        p_graph: profile.id,
        p_username: profile.username,
        p_token: token,
      });
      if (saved.error?.message === "account_already_connected") {
        return reply({ error: "account_already_connected" }, 409);
      }
      const account_id = checked(saved);
      return reply({ account_id, username: profile.username });
    }
    /** The person's own accounts and, from other people, only the ones in their open flows now. */
    async function listAccessibleAnalyticsAccounts(userId: string) {
      const owned = checked(
        await db.from("ig_publisher_connections").select("account_id,user_id").eq(
          "user_id",
          userId,
        ),
      ) ?? [];
      let sharedRows: {
        account_id: string;
        account_owner: string;
      }[] = [];
      const rpcShared = await db.rpc("ig_list_owner_shared_accounts", {
        p_user: userId,
      });
      if (!rpcShared.error && Array.isArray(rpcShared.data)) {
        sharedRows = rpcShared.data as {
          account_id: string;
          account_owner: string;
        }[];
      } else {
        const ownedFlows = checked(
          await db.from("ig_flows").select("id").eq("user_id", userId)
            .in("state", ["active", "paused"]),
        ) ?? [];
        const ownedFlowIds = ownedFlows.map((f: { id: string }) => f.id);
        for (let i = 0; i < ownedFlowIds.length; i += 100) {
          const chunk = ownedFlowIds.slice(i, i + 100);
          const rows = checked(
            await db
              .from("ig_flow_shared_accounts")
              .select("account_id,account_owner")
              .in("flow_id", chunk),
          ) ?? [];
          sharedRows.push(
            ...(rows as { account_id: string; account_owner: string }[]),
          );
        }
      }
      const accountMap = new Map<
        string,
        {
          account_id: string;
          owner_id: string;
          shared: boolean;
        }
      >();
      for (const row of owned as { account_id: string; user_id: string }[]) {
        accountMap.set(row.account_id, {
          account_id: row.account_id,
          owner_id: row.user_id,
          shared: false,
        });
      }
      for (const row of sharedRows) {
        if (!accountMap.has(row.account_id)) {
          accountMap.set(row.account_id, {
            account_id: row.account_id,
            owner_id: row.account_owner,
            shared: true,
          });
        }
      }
      return [...accountMap.values()];
    }
    async function loadFallbackProfile(
      accountId: string,
      ownerId: string,
    ): Promise<AccountProfile | null> {
      try {
        const [accRes, followersRes] = await Promise.all([
          db
            .from("instagram_accounts")
            .select("username,avatar_url")
            .eq("id", accountId)
            .eq("user_id", ownerId)
            .maybeSingle(),
          db
            .from("ig_account_metrics_daily")
            .select("followers_count,follows_count,media_count")
            .eq("account_id", accountId)
            .eq("user_id", ownerId)
            .order("day", { ascending: false })
            .limit(1)
            .maybeSingle(),
        ]);
        const username = typeof accRes.data?.username === "string" &&
            accRes.data.username
          ? accRes.data.username
          : null;
        const avatar = typeof accRes.data?.avatar_url === "string" &&
            accRes.data.avatar_url
          ? accRes.data.avatar_url
          : null;
        const finiteOrNull = (value: unknown) =>
          typeof value === "number" && Number.isFinite(value) ? value : null;
        const followers = finiteOrNull(followersRes.data?.followers_count);
        const follows = finiteOrNull(followersRes.data?.follows_count);
        const mediaCount = finiteOrNull(followersRes.data?.media_count);
        if (!username && !avatar && followers === null) return null;
        return {
          username,
          name: null,
          followers_count: followers,
          follows_count: follows,
          media_count: mediaCount,
          profile_picture_url: avatar,
        };
      } catch {
        return null;
      }
    }
    type AnalyticsAccount = Awaited<ReturnType<typeof listAccessibleAnalyticsAccounts>>[number];
    async function savedReadings(accounts: AnalyticsAccount[]) {
      const readings = new Map<string, { entry: Record<string, unknown>; checked_at: string }>();
      const viewers = new Map(accounts.map((account) => [account.account_id, account.owner_id]));
      for (let start = 0; start < accounts.length; start += 100) {
        const { data, error } = await db.from("ig_account_readings")
          .select("account_id,viewer_id,entry,checked_at")
          .in("account_id", accounts.slice(start, start + 100).map((account) => account.account_id));
        // Without the saved copy every account is simply asked again.
        if (error || !Array.isArray(data)) return readings;
        for (const row of data) {
          if (viewers.get(row.account_id) === row.viewer_id) {
            readings.set(row.account_id, { entry: row.entry, checked_at: new Date(row.checked_at).toISOString() });
          }
        }
      }
      return readings;
    }
    const isFresh = (checkedAt: string | undefined, freshMs: number) =>
      !!checkedAt && Date.now() - Date.parse(checkedAt) < freshMs;
    /** Keeps the answer of Instagram; the videos already have their own table. */
    async function saveReading(account: AnalyticsAccount, entry: Record<string, unknown>) {
      const { videos: _videos, followers_history: _history, ...rest } = entry;
      const checkedAt = new Date().toISOString();
      const { error } = await db.from("ig_account_readings").upsert(
        { account_id: account.account_id, viewer_id: account.owner_id, entry: rest, checked_at: checkedAt },
        { onConflict: "account_id,viewer_id" },
      );
      return error ? {} : { saved_at: checkedAt };
    }
    async function savedEntry(
      account: AnalyticsAccount,
      reading: { entry: Record<string, unknown>; checked_at: string },
    ) {
      const [videos, history] = await Promise.all([
        loadVideoMetricsSnapshots(account.account_id),
        loadFollowersHistory(account.owner_id, account.account_id),
      ]);
      return {
        ...reading.entry,
        account_id: account.account_id,
        shared: account.shared,
        videos,
        followers_history: history,
        unavailable: false,
        saved_at: reading.checked_at,
      };
    }
    if (body.action === "published_today") {
      const now = Date.now();
      const timezone = typeof body.timezone === "string"
        ? body.timezone
        : "America/Fortaleza";
      const pubCacheKey = `${user.id}:${timezone}`;
      const cachedPub = body.force === true ? undefined : publishedTodayCache.get(pubCacheKey);
      if (cachedPub && cachedPub.expiresAt > now) {
        return reply(cachedPub.payload);
      }
      const { start, end } = dayWindow(timezone, now);
      const accessible = await listAccessibleAnalyticsAccounts(user.id);
      const startAt = new Date(start).toISOString();
      type SavedCount = { count: number; complete: boolean; checked_at: string };
      const savedCounts: Record<string, SavedCount> = {};
      for (let offset = 0; offset < accessible.length; offset += 500) {
        const { data } = await db.rpc("ig_published_today_saved", {
          p_accounts: accessible.slice(offset, offset + 500).map((a) => a.account_id),
          p_start: startAt,
        });
        if (data && typeof data === "object") Object.assign(savedCounts, data);
      }
      const answers = new Map<string, PublishedTodayReport["accounts"][number]>();
      // Never read first, then the oldest: one slow round never leaves the same ones out.
      const due = accessible
        .filter((a) => body.force === true || !isFresh(savedCounts[a.account_id]?.checked_at, PUBLISHED_TODAY_FRESH_MS))
        .sort((a, b) =>
          (Date.parse(savedCounts[a.account_id]?.checked_at ?? "") || 0) -
          (Date.parse(savedCounts[b.account_id]?.checked_at ?? "") || 0)
        );
      const queue = due.values();
      await Promise.all(Array.from({ length: 6 }, async () => {
        for (const account of queue) {
          if (Date.now() - now > PUBLISHED_TODAY_BUDGET_MS) return;
          const askedAt = new Date().toISOString();
          try {
            const { c, token } = await credential(account.account_id);
            const result = await readPublishedReelsToday(
              c.graph_id,
              (path, params) => graph(path, token, params, false, c.provider),
              timezone,
              now,
            );
            await syncLiveAccountHealth(account.account_id, account.owner_id, { ok: true });
            answers.set(account.account_id, { account_id: account.account_id, ...result, unavailable: false });
            await db.rpc("ig_save_published_today", {
              p_account: account.account_id,
              p_start: startAt,
              p_count: result.count,
              p_complete: result.complete,
              p_checked_at: askedAt,
            });
          } catch (err) {
            const code = err instanceof Error && /^[a-zA-Z0-9_]+$/.test(err.message)
              ? err.message
              : "network_error";
            await syncLiveAccountHealth(account.account_id, account.owner_id, {
              ok: false,
              code,
              includePermissions: false,
            });
          }
        }
      }));
      const accounts: PublishedTodayReport["accounts"] = accessible.map((account) => {
        const answer = answers.get(account.account_id);
        if (answer) return answer;
        const saved = savedCounts[account.account_id];
        return saved
          ? {
            account_id: account.account_id,
            count: saved.count,
            complete: saved.complete && isFresh(saved.checked_at, 2 * PUBLISHED_TODAY_FRESH_MS),
            unavailable: false,
          }
          : { account_id: account.account_id, count: null, complete: false, unavailable: true };
      });
      const reportPayload: PublishedTodayReport = {
        accounts,
        start_at: new Date(start).toISOString(),
        end_at: new Date(end).toISOString(),
        checked_at: new Date(now).toISOString(),
        timezone,
      };
      if (accounts.some((a) => !a.unavailable)) {
        cacheSet(publishedTodayCache, pubCacheKey, reportPayload, PUBLISHED_TODAY_CACHE_TTL_MS, 200);
      }
      return reply(reportPayload);
    }
    if (body.action === "analytics") {
      const accessible = await listAccessibleAnalyticsAccounts(user.id);
      if (body.list_only === true) {
        const readings = await savedReadings(accessible);
        return reply({
          metadata_only: true,
          checked_at: new Date().toISOString(),
          accounts: accessible.map((account) => {
            const savedAt = readings.get(account.account_id)?.checked_at;
            return {
              account_id: account.account_id,
              shared: account.shared,
              videos: [],
              complete: false,
              unavailable: false,
              saved_at: savedAt ?? null,
              due: !isFresh(savedAt, METRICS_FRESH_MS),
            };
          }),
        });
      }
      if (Array.isArray(body.saved)) {
        const wanted = new Set(body.saved.slice(0, 20));
        const listed = accessible.filter((account) => wanted.has(account.account_id));
        const readings = await savedReadings(listed);
        const accounts = [];
        let videos = 0;
        for (let offset = 0; offset < listed.length; offset += 4) {
          // The rest is asked again by the screen: an answer cannot pass 6 MB.
          if (videos > 4000) break;
          const entries = await Promise.all(
            listed.slice(offset, offset + 4).filter((account) => readings.has(account.account_id))
              .map((account) => savedEntry(account, readings.get(account.account_id)!)),
          );
          for (const entry of entries) videos += entry.videos.length;
          accounts.push(...entries);
        }
        return reply({ accounts, checked_at: new Date().toISOString() });
      }
      const accounts = [];
      const force = body.force === true;
      for (
        const account of accessible.filter((a) =>
          !body.account_id || a.account_id === body.account_id
        )
      ) {
        const after = typeof body.after === "string" && body.after.length <= 2000
          ? body.after
          : undefined;
        const cacheKey = `${account.owner_id}:${account.account_id}:${after ?? ""}`;
        const cached = !force ? analyticsCache.get(cacheKey) : undefined;
        if (cached && cached.expiresAt > Date.now()) {
          accounts.push({ ...cached.payload, shared: account.shared });
          continue;
        }
        // Another tab, device or server already asked not long ago.
        if (!force && !after) {
          const reading = (await savedReadings([account])).get(account.account_id);
          if (reading && isFresh(reading.checked_at, METRICS_FRESH_MS)) {
            accounts.push(await savedEntry(account, reading));
            continue;
          }
        }
        try {
          const { c, token } = await credential(account.account_id);
          const read = (path: string, params: Record<string, string>) =>
            graph(path, token, params, false, c.provider);
          // Account counters are only read with the first page; later pages only add videos.
          // Run independently so a /media failure does not discard profile/followers overview.
          const [videoOutcome, overviewOutcome] = await Promise.allSettled([
            readVideoAnalytics(account.account_id, c.graph_id, read, after),
            after
              ? Promise.resolve(null)
              : readAccountOverview(c.graph_id, read),
          ]);
          const overview = overviewOutcome.status === "fulfilled"
            ? overviewOutcome.value
            : null;
          if (videoOutcome.status === "rejected" && !overview?.profile && !overview?.insights) {
            throw videoOutcome.reason;
          }
          let result = videoOutcome.status === "fulfilled"
            ? videoOutcome.value
            : {
              videos: [] as VideoMetric[],
              complete: false,
              nextCursor: null as string | null,
              insights_error: analyticsErrorReason(videoOutcome.reason),
            };
          // On initial load, automatically fetch up to 3 additional pages (up to ~200 videos)
          // within an 8s budget so older videos ("métricas antigas") appear right away.
          if (!after && videoOutcome.status === "fulfilled" && result.nextCursor) {
            const started = Date.now();
            const collected = [...result.videos];
            let cursor: string | null | undefined = result.nextCursor;
            let complete = result.complete;
            let insightsErr = result.insights_error;
            for (let page = 1; page < 4 && cursor && Date.now() - started < 8000; page++) {
              try {
                const extra = await readVideoAnalytics(
                  account.account_id,
                  c.graph_id,
                  read,
                  cursor,
                );
                collected.push(...extra.videos);
                if (extra.insights_error && !insightsErr) {
                  insightsErr = extra.insights_error;
                }
                cursor = extra.nextCursor;
                complete = extra.complete;
                if (complete) break;
              } catch {
                break;
              }
            }
            result = {
              videos: dedupeVideoMetrics(collected),
              complete,
              nextCursor: cursor ?? null,
              insights_error: insightsErr,
            };
          } else if (result.videos.length) {
            result = {
              ...result,
              videos: dedupeVideoMetrics(result.videos),
            };
          }
          // Load existing snapshots BEFORE saving so transient null insights never overwrite
          // previously captured views/likes/reach in ig_video_metrics_snapshots.
          const freshIds = new Set(result.videos.map((v) => v.id));
          const cachedSnapshots = after
            ? (result.videos.length
              ? await loadVideoMetricsSnapshots(
                account.account_id,
                [...freshIds],
              )
              : [])
            : await loadVideoMetricsSnapshots(account.account_id);
          const mergedAll = mergeVideoMetrics(cachedSnapshots, result.videos);
          const mergedFresh = mergedAll.filter((v) => freshIds.has(v.id));
          if (mergedFresh.length) {
            await saveVideoMetricsSnapshots(
              account.account_id,
              account.owner_id,
              mergedFresh,
            );
          }
          result = {
            ...result,
            videos: after ? mergedFresh : mergedAll,
          };
          await syncLiveAccountHealth(account.account_id, account.owner_id, { ok: true });
          const followersHistory = overview?.profile
            ? await recordFollowerSnapshot(
              account.owner_id,
              account.account_id,
              overview.profile,
              overview.insights,
            )
            : !after
            ? await loadFollowersHistory(account.owner_id, account.account_id)
            : undefined;
          if (overview?.profile) {
            const patch: Record<string, unknown> = {};
            const normalizedUsername = overview.profile.username?.toLowerCase();
            if (
              normalizedUsername &&
              /^[a-z0-9._]{1,30}$/.test(normalizedUsername)
            ) {
              patch.username = normalizedUsername;
            }
            if (overview.profile.profile_picture_url) {
              patch.avatar_url = overview.profile.profile_picture_url;
            }
            if (Object.keys(patch).length > 0) {
              try {
                await db
                  .from("instagram_accounts")
                  .update(patch)
                  .eq("id", account.account_id)
                  .eq("user_id", account.owner_id);
              } catch {
                // Best-effort profile cache sync must never fail analytics.
              }
            }
          }
          const fallbackProfile = !overview?.profile?.username
            ? await loadFallbackProfile(account.account_id, account.owner_id)
            : null;
          const resolvedProfile = overview?.profile ?? fallbackProfile;
          const entry = {
            account_id: account.account_id,
            shared: account.shared,
            ...result,
            insights_error: result.insights_error ??
              (overview?.insights_error === "permission_required" ? "permission_required" : null),
            ...(overview || resolvedProfile || followersHistory
              ? {
                ...(resolvedProfile ? { profile: resolvedProfile } : {}),
                ...(overview ? { overview: overview.insights } : {}),
                ...(followersHistory ? { followers_history: followersHistory } : {}),
              }
              : {}),
            unavailable: false,
          };
          // Half an answer is shown, but asked again: it never stands for the next half hour.
          const saved = !after && videoOutcome.status === "fulfilled" ? await saveReading(account, entry) : {};
          if (videoOutcome.status === "fulfilled") {
            cacheSet(analyticsCache, cacheKey, { ...entry, ...saved }, ANALYTICS_CACHE_TTL_MS, 500);
          }
          accounts.push({ ...entry, ...saved });
        } catch (err) {
          const code = err instanceof Error && /^[a-zA-Z0-9_]+$/.test(err.message)
            ? err.message
            : "network_error";
          await syncLiveAccountHealth(account.account_id, account.owner_id, {
            ok: false,
            code,
            includePermissions: false,
          });
          const [cachedSnapshots, fallbackProfile, followersHistory] = await Promise.all([
            after ? Promise.resolve([]) : loadVideoMetricsSnapshots(account.account_id),
            loadFallbackProfile(account.account_id, account.owner_id),
            after
              ? Promise.resolve(undefined)
              : loadFollowersHistory(account.owner_id, account.account_id),
          ]);
          const errReason = analyticsErrorReason(err);
          accounts.push({
            account_id: account.account_id,
            shared: account.shared,
            ...(fallbackProfile ? { profile: fallbackProfile } : {}),
            ...(followersHistory ? { followers_history: followersHistory } : {}),
            ...(errReason === "permission_required"
              ? { insights_error: "permission_required" }
              : {}),
            videos: cachedSnapshots,
            complete: false,
            nextCursor: null,
            unavailable: cachedSnapshots.length === 0,
          });
        }
      }
      return reply({ accounts, checked_at: new Date().toISOString() });
    }
    if (body.action === "metrics_snapshot") {
      const accountId = typeof body.account_id === "string" ? body.account_id : "";
      if (!accountId) return reply({ error: "invalid_account" }, 400);
      const owned = checked(
        await db.from("ig_publisher_connections").select("account_id").eq(
          "account_id",
          accountId,
        ).eq("user_id", user.id).maybeSingle(),
      );
      if (!owned) return reply({ error: "account_missing" }, 404);
      // Optional live capture: only used when no snapshot exists yet.
      if (body.refresh === true) {
        try {
          const { c, token } = await credential(accountId);
          const read = (path: string, params: Record<string, string>) =>
            graph(path, token, params, false, c.provider);
          const overview = await readAccountOverview(c.graph_id, read);
          if (overview.profile) {
            await recordFollowerSnapshot(
              user.id,
              accountId,
              overview.profile,
              overview.insights,
            );
          }
        } catch {
          // Keep the last stored snapshot when the API is unavailable.
        }
      }
      const { data, error } = await db.from("ig_account_metrics_daily")
        .select(
          "day,followers_count,follows_count,media_count,views,likes,reach,updated_at,insights_updated_at",
        )
        .eq("account_id", accountId)
        .eq("user_id", user.id)
        .order("updated_at", { ascending: false })
        .limit(1);
      if (error) return reply({ error: "database_error" }, 500);
      let snapshot = Array.isArray(data) && data[0] ? { ...data[0] } : null;
      // Daily monitor rows after UTC midnight start with null insights; preserve the
      // last captured views/likes/reach from the most recent row that has insights.
      if (snapshot && !snapshot.insights_updated_at) {
        const { data: latestInsights } = await db.from("ig_account_metrics_daily")
          .select("views,likes,reach,insights_updated_at")
          .eq("account_id", accountId)
          .eq("user_id", user.id)
          .not("insights_updated_at", "is", null)
          .order("insights_updated_at", { ascending: false })
          .limit(1);
        const prevInsights = Array.isArray(latestInsights) && latestInsights[0]
          ? latestInsights[0]
          : null;
        if (prevInsights) {
          snapshot = {
            ...snapshot,
            views: snapshot.views ?? prevInsights.views,
            likes: snapshot.likes ?? prevInsights.likes,
            reach: snapshot.reach ?? prevInsights.reach,
            insights_updated_at: prevInsights.insights_updated_at,
          };
        }
      }
      return reply({ snapshot });
    }
    if (body.action === "status") {
      const accounts = checked(
        await db
          .from("ig_publisher_connections")
          .select("account_id,paused,reconnect_required")
          .eq("user_id", user.id),
      );
      return reply({ accounts });
    }
    if (body.action === "verify") {
      const owned = checked(
        await db
          .from("ig_publisher_connections")
          .select("account_id")
          .eq("account_id", body.account_id)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (!owned) return reply({ error: "account_missing" }, 404);
      try {
        const { c, token } = await credential(body.account_id);
        const profile = await graph(
          c.graph_id,
          token,
          { fields: "id,username" },
          false,
          c.provider,
        );
        if (
          typeof profile.username === "string" &&
          /^[a-zA-Z0-9._]{1,30}$/.test(profile.username)
        ) {
          await db
            .from("instagram_accounts")
            .update({ username: profile.username })
            .eq("id", body.account_id)
            .eq("user_id", user.id);
        }
        await syncLiveAccountHealth(body.account_id, user.id, { ok: true });
        await db
          .from("ig_publisher_connections")
          .update({ reconnect_required: false })
          .eq("account_id", body.account_id)
          .eq("user_id", user.id);
        return reply({ id: profile.id, username: profile.username });
      } catch (err) {
        const code = err instanceof Error && /^[a-zA-Z0-9_]+$/.test(err.message)
          ? err.message
          : "network_error";
        await syncLiveAccountHealth(body.account_id, user.id, {
          ok: false,
          code,
          includePermissions: true,
        });
        throw err;
      }
    }
    if (body.action === "reconnect") {
      const owned = checked(
        await db
          .from("ig_publisher_connections")
          .select("account_id,graph_id,provider")
          .eq("account_id", body.account_id)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (
        !owned || typeof body.token !== "string" || body.token.length > 4096
      ) {
        return reply({ error: "invalid_connection" }, 400);
      }
      if (owned.provider === "instagram") {
        return reply({ error: "use_instagram_login" }, 400);
      }
      const profile = await graph(owned.graph_id, body.token, {
        fields: "id,username",
      });
      if (profile.id !== owned.graph_id) throw new Error("account_mismatch");
      checked(
        await db.rpc("ig_replace_token", {
          p_account: owned.account_id,
          p_token: body.token,
        }),
      );
      return reply({ ok: true });
    }
    if (body.action === "pause") {
      if (typeof body.paused !== "boolean") throw new Error("invalid_pause");
      const rows = checked(
        await db
          .from("ig_publisher_connections")
          .update({ paused: body.paused })
          .eq("account_id", body.account_id)
          .eq("user_id", user.id)
          .select("account_id"),
      );
      if (!rows?.length) return reply({ error: "account_missing" }, 404);
      return reply({ ok: true });
    }
    if (body.action === "cancel") {
      const rows = checked(
        await db
          .from("ig_publication_jobs")
          .update({ status: "cancelled", error_code: "user_cancelled" })
          .eq("id", body.id)
          .eq("user_id", user.id)
          .eq("status", "scheduled")
          .select("id"),
      );
      if (!rows?.length) return reply({ error: "cannot_cancel" }, 409);
      return reply({ ok: true });
    }
    if (body.action === "retry_post") return reply(await retryPost(user.id, body.id, Array.isArray(body.accepted) ? body.accepted : []));
    if (body.action === "failures") return reply({ accounts: checked(await db.rpc("ig_failures", { p_user: user.id })) });
    if (body.action === "retry_account") return reply(await retryAccount(user.id, body.account_id, body.gap_minutes, body.from));
    if (body.action === "cancel_scheduled") {
      // The whole queue in one statement, not only the rows the screen loaded.
      const rows = checked(
        await db
          .from("ig_publication_jobs")
          .update({ status: "cancelled", error_code: "user_cancelled" })
          .eq("user_id", user.id)
          .eq("status", "scheduled")
          .select("id"),
      );
      return reply({ ok: true, cancelled: rows?.length ?? 0 });
    }
    if (body.action === "queue_counts") {
      const since = Date.parse(body.since);
      return reply(
        checked(
          await db.rpc("ig_queue_counts", {
            p_user: user.id,
            p_since: new Date(Number.isFinite(since) ? since : Date.now() - 86_400_000).toISOString(),
          }),
        ),
      );
    }
    if (body.action === "list_posts") {
      const statuses = ["scheduled", "processing", "published", "failed", "uncertain", "cancelled"];
      const ids = (value: unknown) =>
        Array.isArray(value) && value.length <= 5000 &&
          value.every((item) => typeof item === "string" && /^[0-9a-f-]{36}$/i.test(item))
          ? value
          : null;
      const wanted = Array.isArray(body.statuses) ? body.statuses.filter((s: unknown) => statuses.includes(s as string)) : [];
      if (!wanted.length || (body.accounts != null && !ids(body.accounts)) || (body.except != null && !ids(body.except))) {
        return reply({ error: "invalid_filter" }, 400);
      }
      const search = typeof body.search === "string" ? body.search.trim().slice(0, 100) : "";
      const whole = (value: unknown, fallback: number, max: number) =>
        Number.isInteger(value) ? Math.min(max, Math.max(0, value as number)) : fallback;
      return reply(checked(
        await db.rpc("ig_list_posts", {
          p_user: user.id,
          p_statuses: wanted,
          p_accounts: ids(body.accounts),
          p_except: ids(body.except),
          p_format: typeof body.format === "string" ? body.format : null,
          p_search: search || null,
          p_upcoming: body.upcoming === true,
          p_limit: whole(body.limit, 30, 100),
          p_offset: whole(body.offset, 0, 1_000_000),
        }),
      ));
    }
    if (body.action === "shared_flow_progress") {
      return reply(
        await readSharedFlowProgress(
          db as unknown as Parameters<typeof readSharedFlowProgress>[0],
          user.id,
        ),
      );
    }
    if (body.action === "list_shared_flow_accounts") {
      return reply(
        checked(
          await db.rpc("ig_list_shared_flow_accounts", { p_user: user.id }),
        ),
      );
    }
    if (
      body.action === "create_flow_invite" ||
      body.action === "list_flow_participants" ||
      body.action === "revoke_shared_flow_account"
    ) {
      const validId = (value: unknown) =>
        typeof value === "string" &&
        /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
      if (!validId(body.id)) throw new Error("invalid_flow");
      if (body.action === "create_flow_invite") {
        const code = checked(
          await db.rpc("ig_create_flow_invite", {
            p_user: user.id,
            p_flow: body.id,
          }),
        );
        return reply({ code });
      }
      if (body.action === "list_flow_participants") {
        return reply(
          checked(
            await db.rpc("ig_list_flow_participants", {
              p_user: user.id,
              p_flow: body.id,
            }),
          ),
        );
      }
      if (!validId(body.account_id)) throw new Error("invalid_accounts");
      checked(
        await db.rpc("ig_revoke_shared_flow_account", {
          p_user: user.id,
          p_flow: body.id,
          p_account: body.account_id,
        }),
      );
      return reply({ ok: true });
    }
    if (
      body.action === "preview_flow_invite" ||
      body.action === "accept_flow_invite"
    ) {
      const code = typeof body.code === "string"
        ? body.code.trim().toLowerCase()
        : "";
      if (!/^[0-9a-f]{32}$/.test(code)) throw new Error("invalid_flow_invite");
      if (body.action === "preview_flow_invite") {
        return reply(
          checked(
            await db.rpc("ig_preview_flow_invite", {
              p_user: user.id,
              p_code: code,
            }),
          ),
        );
      }
      // Who receives the invitation only offers accounts: the owner of the flow answers.
      return reply(checked(await db.rpc("ig_request_flow_entry", {
        p_user: user.id, p_code: code, p_accounts: idList(body.account_ids),
      })));
    }
    if (body.action === "list_flow_requests") {
      return reply(checked(await db.rpc("ig_flow_join_requests_of", { p_user: user.id })));
    }
    if (body.action === "accept_flow_request") {
      const person = body.person_id;
      if (typeof person !== "string" || !UUID.test(person)) throw new Error("request_gone");
      return reply(await enterFlow(user.id, body.id, person, { account_ids: body.account_ids },
        async (accounts, plan) => checked(await db.rpc("ig_admit_flow", {
          p_user: user.id, p_id: body.id, p_owner: person, p_accounts: accounts, p_jobs: plan,
        }))));
    }
    if (body.action === "drop_flow_requests") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Error("invalid_flow");
      return reply({ ok: true, dropped: checked(await db.rpc("ig_drop_flow_requests", {
        p_user: user.id, p_id: body.id, p_accounts: idList(body.account_ids),
      })) });
    }
    if (body.action === "add_flow_media") {
      return reply(await replan(() => appendFlowMedia(user.id, body.id, body.media_ids, body.position), ["flow_changed", "media_already_used"]));
    }
    if (body.action === "flow_entry_options") {
      const { snapshot, library } = await flowEntry(user.id, body.id);
      return reply(entryOptions(snapshot, library));
    }
    if (body.action === "add_flow_accounts") {
      return reply(await enterFlow(user.id, body.id, user.id, body,
        async (accounts, plan) => checked(await db.rpc("ig_extend_flow", {
          p_user: user.id, p_id: body.id, p_accounts: accounts, p_jobs: plan,
        }))));
    }
    if (body.action === "edit_flow") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Error("invalid_flow");
      return reply(checked(await db.rpc("ig_edit_flow", {
        p_user: user.id, p_id: body.id, p_changes: flowChanges(body.changes),
      })));
    }
    if (body.action === "flow_results") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Error("invalid_flow");
      const results = checked(await db.rpc("ig_flow_results", { p_user: user.id, p_id: body.id }));
      if (!results) throw new Error("invalid_flow");
      return reply(results);
    }
    if (body.action === "best_hours") {
      if (!isValidTimeZone(body.time_zone)) throw new Error("invalid_timezone");
      const wanted = Number.isInteger(body.count) ? Math.min(24, Math.max(1, body.count)) : 4;
      const hours = checked(await db.rpc("ig_best_hours", {
        p_user: user.id, p_accounts: idList(body.account_ids), p_zone: body.time_zone,
      })) as HourResult[];
      return reply(pickHours(hours, wanted));
    }
    if (body.action === "remove_flow_accounts") {
      if (typeof body.id !== "string" || !UUID.test(body.id)) throw new Error("invalid_flow");
      return reply(checked(await db.rpc("ig_remove_flow_accounts", {
        p_user: user.id, p_id: body.id, p_accounts: idList(body.account_ids),
      })));
    }
    if (body.action === "create_flow") {
      const rawInput = body.flow as FlowInput;
      if (!rawInput || typeof rawInput !== "object" || typeof rawInput.id !== "string" ||
        !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(rawInput.id) ||
        Object.keys(rawInput).some(key => key.startsWith("_"))) throw new Error("invalid_flow");
      const input: FlowInput & { _delay1to15Migrated: true } = {
        ...rawInput,
        // The AWS migration runner replays the legacy delay upgrade on deploy.
        // New plans already include their draws and must not be randomized again.
        _delay1to15Migrated: true,
        id: rawInput.id.toLowerCase(),
        accountIds: Array.isArray(rawInput.accountIds)
          ? rawInput.accountIds.map(id => typeof id === "string" ? id.toLowerCase() : id)
          : rawInput.accountIds,
        gapPostDelay: true,
      };
      const existing = checked(
        await db.from("ig_flows").select("id").eq("id", input.id).eq(
          "user_id",
          user.id,
        ).maybeSingle(),
      );
      if (existing) {
        checked(
          await db.rpc("ig_create_flow", {
            p_user: user.id,
            p_id: input.id,
            p_name: input.name,
            p_settings: input,
            p_jobs: [],
          }),
        );
        return reply({ ok: true });
      }
      const library = await flowLibrary(user.id, input);
      const used = input.avoidReuse
        ? await flowUsed(user.id, library.map((m) => m.url))
        : [];
      const jobs = buildFlowJobs(
        input,
        library,
        user.id,
        Date.now(),
        Math.random,
        { used },
      );
      await enqueuePlan(
        user.id,
        jobs,
        async (plan) =>
          checked(
            await db.rpc("ig_create_flow", {
              p_user: user.id,
              p_id: input.id,
              p_name: input.name.trim() ||
                (input.kind === "stories"
                  ? "Fluxo de Stories"
                  : input.trialReels
                    ? "Fluxo de Reels Teste"
                    : "Novo fluxo"),
              p_settings: input,
              p_jobs: plan,
            }),
          ),
      );
      return reply({ ok: true });
    }
    if (body.action === "cancel_flow") {
      checked(
        await db.rpc("ig_control_flow", {
          p_user: user.id,
          p_id: body.id,
          p_action: "stop",
        }),
      );
      return reply({ ok: true });
    }
    if (body.action === "delete_flow") {
      checked(await db.rpc("ig_delete_flow", { p_user: user.id, p_id: body.id }));
      return reply({ ok: true });
    }
    if (body.action === "control_flow") {
      checked(
        await db.rpc("ig_control_flow", {
          p_user: user.id,
          p_id: body.id,
          p_action: body.control,
        }),
      );
      return reply({ ok: true });
    }
    if (body.action === "replace_media_folder") {
      if (typeof body.from !== "string" || typeof body.to !== "string") throw new Error("invalid_folder");
      return reply(checked(await db.rpc("ig_replace_media_folder", {
        p_user: user.id, p_from: body.from, p_to: body.to,
      })));
    }
    if (body.action === "flow_health") {
      return reply(checked(await db.rpc("ig_flow_health", { p_user: user.id })));
    }
    if (body.action === "dashboard_activity") {
      const timezone = typeof body.timezone === "string" ? body.timezone : "America/Sao_Paulo";
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone });
      } catch {
        return reply({ error: "invalid_timezone" }, 400);
      }
      return reply(
        checked(await db.rpc("ig_dashboard_activity", { p_user: user.id, p_timezone: timezone })),
      );
    }
    if (body.action === "campaign_report") {
      // The open screen repeats this: only the panel of each video asks for the whole report.
      return reply(
        checked(await db.rpc(body.summary === true ? "ig_campaign_totals" : "ig_campaign_report", { p_user: user.id })),
      );
    }
    if (body.action === "schedule") {
      const d = body.post as Draft;
      validate(d, user.id);
      const account = checked(
        await db
          .from("ig_publisher_connections")
          .select("account_id,paused,reconnect_required")
          .eq("account_id", d.account_id)
          .eq("user_id", user.id)
          .maybeSingle(),
      );
      if (!account || account.reconnect_required) {
        return reply({ error: "account_not_connected" }, 409);
      }
      const row = {
        id: d.id,
        user_id: user.id,
        account_id: d.account_id,
        caption: d.caption,
        format: d.format,
        media_urls: d.media_urls,
        ...(d.cover_url ? { cover_url: d.cover_url } : {}),
        scheduled_at: d.scheduled_at,
      };
      const result = await db.from("ig_publication_jobs").insert(row);
      if (result.error && result.error.code !== "23505") {
        throw new Error("database_error");
      }
      if (result.error) {
        const old = checked(
          await db
            .from("ig_publication_jobs")
            .select(
              "id,user_id,account_id,caption,format,media_urls,scheduled_at",
            )
            .eq("id", d.id)
            .eq("user_id", user.id)
            .maybeSingle(),
        );
        if (
          !old ||
          old.account_id !== row.account_id ||
          old.caption !== row.caption ||
          old.format !== row.format ||
          JSON.stringify(old.media_urls) !== JSON.stringify(row.media_urls) ||
          Date.parse(old.scheduled_at) !== Date.parse(row.scheduled_at!)
        ) {
          return reply({ error: "duplicate_conflict" }, 409);
        }
      }
      return reply({ ok: true });
    }
    return reply({ error: "unknown_action" }, 400);
  } catch (err) {
    const message = err instanceof Error && /^[a-zA-Z0-9_]+$/.test(err.message)
      ? err.message
      : "request_failed";
    return reply({ error: message }, message === "database_error" ? 500 : 400);
  }
});
