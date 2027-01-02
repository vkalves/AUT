import { readPages } from "../../../supabase/functions/instagram-publisher/queue";
import { storage } from '@/lib/storage';
import { supabase, type SupabaseClient } from "@/integrations/supabase/client";
import { publisherRequest, uploadMedia } from "./api";
import type { FlowHealthReport } from "./flow-health";
import { chunks } from "./chunks";
import { mediaFolderNames } from "./media-folders";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
import type { FlowEdit } from "../../../supabase/functions/instagram-publisher/flow-edit";
import type { FlowResults } from "../../../supabase/functions/instagram-publisher/flow-favor";
import type { BestHours } from "../../../supabase/functions/instagram-publisher/best-hours";
export type Media = {
  id: string;
  user_id: string;
  url: string;
  kind: "posts" | "stories" | "cover";
  folder: string;
  caption: string;
  created_at: string;
  retired: boolean;
};
export type Flow = {
  id: string;
  name: string;
  created_at: string;
  settings: FlowInput;
  state?: "active" | "paused" | "stopped" | "completed";
  cycle?: number;
  last_error?: string | null;
};
type Prefs = {
  user_id: string;
  folders: string[];
  captions: string[];
  folder_captions?: Record<string, string[]>;
};
export type CampaignReport = {
  flows: { id: string; published: number; pending: number; review: number }[];
  /** One row for each video in each account. See `loadMediaUsage`. */
  usage?: {
    account_id: string;
    media_id: string;
    published: number;
    pending: number;
    last_published_at: string | null;
  }[];
};
type Table<T> = {
  Row: { [K in keyof T]: T[K] };
  Insert: Partial<T>;
  Update: Partial<T>;
  Relationships: [];
};
type MediaReference = {
  id: string;
  user_id: string;
  media_urls: string[];
  status: string;
};
type Schema = {
  public: {
    Tables: {
      ig_flow_library: Table<Media>;
      ig_account_metrics_daily: Table<FollowerRow & {user_id: string; day: string}>;
      ig_flow_preferences: Table<Prefs>;
      ig_flows: Table<Flow>;
      ig_publication_jobs: Table<MediaReference & { cover_url: string | null }>;
      instagram_publication_drafts: Table<MediaReference>;
    };
    Views: { ig_account_followers_latest: Table<FollowerRow & {user_id: string}> };
    Functions: Record<string, never>;
  };
};
const db = supabase as unknown as SupabaseClient<Schema>;
const DELETED_FLOWS_FIELD = "__deleted_flows__";

export type FollowerCounts = Record<string, number>;

type FollowerRow = { account_id: string; followers_count: number | string | null };

async function followerCountsFromView(
  userId: string,
): Promise<FollowerCounts | null> {
  try {
    const rows = await readPages<FollowerRow>(async (from, to) => {
      const result = await db
        .from("ig_account_followers_latest")
        .select("account_id,followers_count")
        .eq("user_id", userId)
        .order("account_id")
        .range(from, to);
      if (result.error) throw new Error("followers_unavailable");
      return (result.data ?? []) as FollowerRow[];
    });
    const counts: FollowerCounts = {};
    for (const row of rows) {
      const value = Number(row.followers_count);
      if (row.account_id && Number.isFinite(value)) counts[row.account_id] = value;
    }
    return counts;
  } catch {
    return null;
  }
}

/**
 * Fallback used only when the aggregated view is missing or empty: reads the
 * recent snapshots and keeps the newest row per account. Bounded to 45 days so
 * a refetch never scans the whole history.
 */
async function followerCountsFromSnapshots(
  userId: string,
): Promise<FollowerCounts | null> {
  try {
    const since = new Date(Date.now() - 45 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const rows = await readPages<
      { account_id: string; day: string; followers_count: number | string | null }
    >(async (from, to) => {
      const result = await db
        .from("ig_account_metrics_daily")
        .select("account_id,day,followers_count")
        .eq("user_id", userId)
        .gte("day", since)
        .order("day", { ascending: false }).order("account_id")
        .range(from, to);
      if (result.error) throw new Error("metrics_unavailable");
      return (result.data ?? []) as {
        account_id: string;
        day: string;
        followers_count: number | string | null;
      }[];
    });
    const counts: FollowerCounts = {};
    for (const row of rows) {
      const value = Number(row.followers_count);
      if (!(row.account_id in counts) && Number.isFinite(value)) {
        counts[row.account_id] = value;
      }
    }
    return counts;
  } catch {
    return null;
  }
}

/**
 * Latest stored follower count per account, used by the flow builder to offer
 * only accounts above a threshold without one request per account. A missing
 * snapshot simply omits the account.
 */
async function loadFollowerCounts(
  userId: string,
): Promise<FollowerCounts | null> {
  const fromView = await followerCountsFromView(userId);
  if (fromView && Object.keys(fromView).length > 0) return fromView;
  // The view can be unavailable before its migration runs, and an empty result
  // must not hide every account, so confirm against the base table.
  const fromSnapshots = await followerCountsFromSnapshots(userId);
  return fromSnapshots ?? fromView;
}

async function savedFolders(userId: string) {
  const { data, error } = await db.from("ig_flow_preferences")
    .select("folders").eq("user_id", userId).maybeSingle();
  if (error) throw new Error("Não foi possível carregar as pastas.");
  return (data as Pick<Prefs, "folders"> | null)?.folders ?? [];
}

export async function loadFlowFolders(userId: string) {
  const [saved, used] = await Promise.all([
    savedFolders(userId),
    readPages<Pick<Media, "folder">>(async (from, to) => {
      const result = await db.from("ig_flow_library").select("folder").eq("user_id", userId)
        .eq("retired", false).neq("folder", "").order("id").range(from, to);
      if (result.error) throw new Error("Não foi possível carregar as pastas.");
      return (result.data ?? []) as Pick<Media, "folder">[];
    }, 2000),
  ]);
  return mediaFolderNames(saved, used);
}

export async function loadFlowData(userId: string) {
  const [media, prefs, flows, report, followers] = await Promise.all([
    readPages<Media>(async (from,to) => {
      const result = await db.from("ig_flow_library").select("*").eq("user_id",userId)
        .eq("retired",false).order("created_at").order("id").range(from,to);
      if(result.error) throw new Error("Não foi possível carregar a biblioteca.");
      return result.data as Media[];
    }),
    db
      .from("ig_flow_preferences")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle(),
    readPages<Flow>(async (from, to) => {
      const result = await db.from("ig_flows").select("*").eq("user_id", userId)
        .order("created_at", { ascending: false }).order("id").range(from, to);
      if (result.error) throw new Error("Não foi possível carregar os Fluxos. Tente atualizar.");
      return (result.data ?? []) as Flow[];
    }),
    publisherRequest<CampaignReport>("campaign_report", { summary: true }).catch(() => null),
    loadFollowerCounts(userId),
  ]);
  if (prefs.error)
    throw new Error("Não foi possível carregar os Fluxos. Tente atualizar.");
  const loadedPrefs = (prefs.data as unknown as Prefs | null) ?? {
    user_id: userId,
    folders: [],
    captions: [],
  };
  // Older clients could hide a live flow even if cancellation failed.
  // Show server state and keep legacy markers out of caption pools.
  if (loadedPrefs.folder_captions) delete loadedPrefs.folder_captions[DELETED_FLOWS_FIELD];
  return {
    media,
    prefs: loadedPrefs,
    flows,
    report,
    followers,
  };
}
/** Which videos each account already published or has queued. Large: load it only to show it. */
export async function loadMediaUsage() {
  return (await publisherRequest<CampaignReport>("campaign_report")).usage ?? [];
}
/** Situation of each account in the open flows, by the same rules the robot uses. */
export async function loadFlowHealth() {
  const report = await publisherRequest<FlowHealthReport>("flow_health");
  if (!report?.flows) throw new Error("flow_health_unavailable");
  return report;
}
export type UploadItemState = {
  index: number;
  name: string;
  status: "pending" | "processing" | "done" | "error";
  message: string;
};
const MEDIA_UPLOAD_CONCURRENCY = 3;
export async function addMedia(
  files: File[],
  userId: string,
  kind: Media["kind"],
  folder: string,
  progress: (message: string) => void,
  callbacks?: {
    onSaved?: (media: Media) => void;
    onItem?: (item: UploadItemState) => void;
  },
) {
  const savedMedia: (Media | undefined)[] = Array(files.length);
  const errors: ({ name: string; message: string } | undefined)[] = Array(
    files.length,
  );
  let nextIndex = 0;

  async function uploadOne(index: number) {
    const file = files[index];
    const notify = (
      message: string,
      status: UploadItemState["status"] = "processing",
    ) => {
      progress(`${index + 1}/${files.length} · ${message}`);
      callbacks?.onItem?.({ index, name: file.name, status, message });
    };
    try {
      // Give the browser a paint/input opportunity before starting each file.
      await new Promise((resolve) => setTimeout(resolve, 0));
      notify("Preparando limpeza…");
      const [url] = await uploadMedia([file], userId, notify);
      notify("Registrando na biblioteca…");
      const { data, error } = await db
        .from("ig_flow_library")
        .insert({ user_id: userId, url, kind, folder })
        .select("*")
        .single();
      if (error)
        throw new Error(
          "Arquivo enviado, mas não foi possível registrá-lo na biblioteca. Tente novamente.",
        );
      const saved = data as unknown as Media;
      if (!saved?.id)
        throw new Error("A biblioteca não confirmou o registro desta mídia.");
      savedMedia[index] = saved;
      callbacks?.onSaved?.(saved);
      notify("Pronta para publicar", "done");
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Não foi possível processar o arquivo.";
      errors[index] = { name: file.name, message };
      notify(message, "error");
      // A malformed file must not discard completed uploads or skip the rest.
    }
  }

  async function worker() {
    while (true) {
      const index = nextIndex++;
      if (index >= files.length) return;
      await uploadOne(index);
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(MEDIA_UPLOAD_CONCURRENCY, files.length) },
      () => worker(),
    ),
  );

  return {
    ids: savedMedia.flatMap((media) => (media ? [media.id] : [])),
    errors: errors.filter(
      (error): error is { name: string; message: string } => Boolean(error),
    ),
  };
}
/** Files sent with a single post also stay in the library, without a folder. False when that failed: the post still goes. */
export async function keepInLibrary(urls: string[], userId: string, kind: Media["kind"]): Promise<boolean> {
  try {
    const { error } = await db.from("ig_flow_library").insert(urls.map((url) => ({ user_id: userId, url, kind, folder: "" })));
    return !error;
  } catch {
    return false;
  }
}
export async function setMedia(
  id: string,
  changes: Pick<Partial<Media>, "caption" | "folder">,
) {
  const { error } = await db
    .from("ig_flow_library")
    .update(changes)
    .eq("id", id);
  if (error) throw new Error("Não foi possível salvar a mídia.");
}
/** Moves many videos with a few requests. Returns the ids the server confirmed. */
export async function moveMedia(ids: string[], folder: string): Promise<string[]> {
  const moved: string[] = [];
  for (const part of chunks(ids)) {
    const { data, error } = await db
      .from("ig_flow_library")
      .update({ folder })
      .in("id", part)
      .select("id");
    if (!error) moved.push(...((data ?? []) as unknown as Pick<Media, "id">[]).map((item) => item.id));
  }
  return moved;
}
const RELEASE_MEDIA = "Conclua ou cancele os fluxos, postagens e rascunhos que usam esta mídia antes de excluí-la.";
const JOB_IN_USE = `Esta mídia está em uma postagem agendada ou em processamento. ${RELEASE_MEDIA}`;
const DRAFT_IN_USE = `Esta mídia está em um rascunho ativo. ${RELEASE_MEDIA}`;
function flowInUseMessage(flow: { name?: string | null; state?: string | null }) {
  const label = flow.name?.trim() ? ` "${flow.name.trim()}"` : "";
  return `Esta mídia está em uso na campanha${label} (${flow.state === "paused" ? "pausada" : "ativa"}). ${RELEASE_MEDIA}`;
}
const fileNotDeleted = (detail?: string) =>
  `Não foi possível excluir o arquivo da mídia${detail ? ` (${detail})` : "."}`;
const recordNotDeleted = (detail?: string) =>
  `O arquivo foi excluído, mas não foi possível remover o registro da biblioteca${detail ? ` (${detail})` : "."}`;
export async function mediaInUseReason(id: string, url: string, userId: string): Promise<string | null> {
  const [activeFlows, activeCovers, pendingJobs, pendingCovers, pendingDrafts] = await Promise.all([
    db
      .from("ig_flows")
      .select("id,name,state")
      .eq("user_id", userId)
      .in("state", ["active", "paused"])
      .contains("settings", { mediaIds: [id] })
      .limit(10),
    db
      .from("ig_flows")
      .select("id,name,state")
      .eq("user_id", userId)
      .in("state", ["active", "paused"])
      .eq("settings->>coverId", id)
      .limit(10),
    // Only scheduled/processing jobs still need the file to publish.
    // Historical failed/uncertain jobs from finished or cancelled flows must not trap media forever.
    db
      .from("ig_publication_jobs")
      .select("id")
      .eq("user_id", userId)
      .contains("media_urls", [url])
      .in("status", ["scheduled", "processing"])
      .limit(1),
    db
      .from("ig_publication_jobs")
      .select("id")
      .eq("user_id", userId)
      .eq("cover_url", url)
      .in("status", ["scheduled", "processing"])
      .limit(1),
    db
      .from("instagram_publication_drafts")
      .select("id")
      .eq("user_id", userId)
      .contains("media_urls", [url])
      .neq("status", "cancelled")
      .limit(1),
  ]);

  if (activeFlows.error || activeCovers.error || pendingJobs.error || pendingCovers.error || pendingDrafts.error)
    throw new Error("Não foi possível verificar se esta mídia está em uso.");

  const liveFlowRefs = [
    ...((activeFlows.data as unknown as { id: string; name?: string | null; state?: string | null }[] | null) ?? []),
    ...((activeCovers.data as unknown as { id: string; name?: string | null; state?: string | null }[] | null) ?? []),
  ];
  if (liveFlowRefs.length > 0) {
    return flowInUseMessage(liveFlowRefs[0]);
  }
  if (pendingJobs.data?.length || pendingCovers.data?.length) {
    return JOB_IN_USE;
  }
  if (pendingDrafts.data?.length) {
    return DRAFT_IN_USE;
  }
  return null;
}

export async function mediaInUse(id: string, url: string, userId: string) {
  return Boolean(await mediaInUseReason(id, url, userId));
}

export async function loadLibraryMedia(userId: string): Promise<Media[]> {
  const result: Media[] = [];
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await db.from("ig_flow_library").select("*")
      .eq("user_id", userId).eq("retired", false)
      .order("created_at").order("id").range(offset, offset + 499);
    if (error) throw new Error("Não foi possível carregar toda a biblioteca.");
    const page = (data ?? []) as unknown as Media[];
    result.push(...page);
    if (page.length < 500) return result;
  }
}

export async function deleteMedia(id: string, url: string, userId: string) {
  const prefix = `storage://${userId}/`;
  if (!url.startsWith(prefix) || url.includes(".."))
    throw new Error("Não foi possível validar o arquivo desta mídia.");
  const blockedReason = await mediaInUseReason(id, url, userId);
  if (blockedReason) throw new Error(blockedReason);

  const path = url.slice("storage://".length);
  const { error: storageError } = await storage
    .from("instagram-publisher")
    .remove([path]);
  if (storageError)
    throw new Error(fileNotDeleted(storageError.message));

  const { data, error } = await db
    .from("ig_flow_library")
    .delete()
    .eq("id", id)
    .eq("user_id", userId)
    .select("id")
    .maybeSingle();
  if (error || !data)
    throw new Error(recordNotDeleted(error?.message));
}
type DeletableMedia = Pick<Media, "id" | "url">;
type MediaDeletion = { deleted: string[]; failures: { id: string; message: string }[] };
// Each URL goes in the address of the check, which the gateway caps at 10 KB.
const DELETE_BATCH_SIZE = 25;
const DELETE_BATCH_CONCURRENCY = 3;
// Names that fit in an `or=(…)` filter without quoting. Uploads always do.
const PLAIN_VALUE = /^[\w:/.-]+$/;

/** The reason for each item in use; items left out are free. Throws when any check fails. */
async function mediaInUseReasons(items: DeletableMedia[], userId: string): Promise<Map<string, string>> {
  const reasons = new Map<string, string>();
  type Rows = { data: unknown; error: unknown };
  // Each answer names the items it blocks. A full page may hide other items,
  // so the ones still free are asked again until the page is not full.
  async function check<Row>(
    limit: number,
    filter: (item: DeletableMedia) => string,
    read: (filters: string, limit: number) => PromiseLike<Rows>,
    uses: (row: Row, item: DeletableMedia) => boolean,
    reason: (row: Row) => string,
  ) {
    const found = new Map<string, string>();
    for (let left = items; left.length;) {
      const { data, error } = await read(left.map(filter).join(","), limit);
      if (error || !Array.isArray(data)) throw new Error("Não foi possível verificar se esta mídia está em uso.");
      const rows = data as Row[];
      const free = left.filter((item) => {
        const row = rows.find((candidate) => uses(candidate, item));
        if (row) found.set(item.id, reason(row));
        return !row;
      });
      if (rows.length < limit) break;
      if (free.length === left.length) throw new Error("Não foi possível verificar se esta mídia está em uso.");
      left = free;
    }
    return found;
  }
  type FlowRow = Pick<Flow, "name" | "state"> & { settings: { mediaIds?: string[]; coverId?: string | null } };
  type PostRow = { media_urls?: string[]; cover_url?: string | null };
  const flows = (filters: string, limit: number) => db.from("ig_flows").select("id,name,state,settings")
    .eq("user_id", userId).in("state", ["active", "paused"]).or(filters).limit(limit);
  const jobs = (column: string) => (filters: string, limit: number) => db.from("ig_publication_jobs").select(`id,${column}`)
    .eq("user_id", userId).in("status", ["scheduled", "processing"]).or(filters).limit(limit);
  const drafts = (filters: string, limit: number) => db.from("instagram_publication_drafts").select("id,media_urls")
    .eq("user_id", userId).neq("status", "cancelled").or(filters).limit(limit);
  const hasUrl = (row: PostRow, item: DeletableMedia) => Boolean(row.media_urls?.includes(item.url));
  const urlFilter = (item: DeletableMedia) => `media_urls.cs.{${item.url}}`;

  // In the order of priority of the messages.
  const found = await Promise.all([
    check<FlowRow>(10, (item) => `settings.cs.{"mediaIds":["${item.id}"]}`, flows,
      (row, item) => Boolean(row.settings.mediaIds?.includes(item.id)), flowInUseMessage),
    check<FlowRow>(10, (item) => `settings->>coverId.eq.${item.id}`, flows,
      (row, item) => row.settings.coverId === item.id, flowInUseMessage),
    check<PostRow>(200, urlFilter, jobs("media_urls"), hasUrl, () => JOB_IN_USE),
    check<PostRow>(200, (item) => `cover_url.eq.${item.url}`, jobs("cover_url"),
      (row, item) => row.cover_url === item.url, () => JOB_IN_USE),
    check<PostRow>(200, urlFilter, drafts, hasUrl, () => DRAFT_IN_USE),
  ]);
  for (const group of found)
    for (const [id, message] of group) if (!reasons.has(id)) reasons.set(id, message);
  return reasons;
}

/**
 * Deletes many items with a few requests, under the same protection as `deleteMedia`.
 * One item in use, or one batch that fails, does not stop the others.
 */
export async function deleteMediaBatch(
  items: DeletableMedia[],
  userId: string,
  onProgress: (completed: number) => void = () => {},
): Promise<MediaDeletion> {
  const result: MediaDeletion = { deleted: [], failures: [] };
  let completed = 0;
  const fail = (id: string, error: unknown) => result.failures.push({
    id, message: error instanceof Error ? error.message : "Não foi possível excluir esta mídia.",
  });

  async function removeBatch(batch: DeletableMedia[]) {
    const reasons = await mediaInUseReasons(batch, userId);
    for (const [id, message] of reasons) fail(id, new Error(message));
    const free = batch.filter((item) => !reasons.has(item.id));
    if (!free.length) return;
    try {
      const { error: storageError } = await storage.from("instagram-publisher")
        .remove(free.map((item) => item.url.slice("storage://".length)));
      if (storageError) throw new Error(fileNotDeleted(storageError.message));
      const { data, error } = await db.from("ig_flow_library").delete()
        .in("id", free.map((item) => item.id)).eq("user_id", userId).select("id");
      const gone = new Set(((data ?? []) as unknown as { id: string }[]).map((row) => row.id));
      for (const item of free) {
        if (!error && gone.has(item.id)) result.deleted.push(item.id);
        else fail(item.id, new Error(recordNotDeleted(error?.message)));
      }
    } catch (error) {
      for (const item of free) fail(item.id, error);
    }
  }

  const prefix = `storage://${userId}/`;
  const plain = (item: DeletableMedia) => item.url.startsWith(prefix) && !item.url.includes("..")
    && PLAIN_VALUE.test(item.url) && PLAIN_VALUE.test(item.id);
  const queue = [...chunks(items.filter(plain), DELETE_BATCH_SIZE), ...items.filter((item) => !plain(item)).map((item) => [item])];
  async function worker() {
    for (let batch = queue.shift(); batch; batch = queue.shift()) {
      try {
        if (plain(batch[0])) await removeBatch(batch);
        else {
          await deleteMedia(batch[0].id, batch[0].url, userId);
          result.deleted.push(batch[0].id);
        }
      } catch (error) {
        for (const item of batch) fail(item.id, error);
      }
      completed += batch.length;
      onProgress(completed);
    }
  }
  await Promise.all(Array.from({ length: Math.min(DELETE_BATCH_CONCURRENCY, queue.length) }, worker));
  return result;
}
/**
 * Saves only the preferences that changed. Sending all of them would undo a folder
 * created or renamed in another tab since this screen was loaded.
 */
export async function savePrefs(
  userId: string,
  changes: Partial<Pick<Prefs, "folders" | "captions" | "folder_captions">>,
) {
  const { error } = await db
    .from("ig_flow_preferences")
    .upsert({ user_id: userId, ...changes }, { onConflict: "user_id" });
  if (error) throw new Error("Não foi possível salvar suas preferências.");
}

/** Adds a folder to the list as it is on the server now. Returns the new list. */
export async function createFolder(userId: string, name: string): Promise<string[]> {
  const folders = [...new Set([...await savedFolders(userId), name])];
  await savePrefs(userId, { folders });
  return folders;
}

type FolderChange = { folders: string[]; folder_captions: Record<string, string[]>; moved: number };

async function replaceFolder(from: string, to: string) {
  const result = await publisherRequest<FolderChange>("replace_media_folder", { from, to });
  if (!Array.isArray(result?.folders)) throw new Error("Não foi possível confirmar a mudança. Atualize a biblioteca.");
  return result;
}
/** Renames the folder, its captions and the flows that use them, all or nothing. */
export const renameFolder = (from: string, to: string) => replaceFolder(from, to);
/** Removes the folder. Its videos stay in the library, without a folder. */
export const deleteFolder = (name: string) => replaceFolder(name, "");
// The AWS gateway stops waiting after 30 s, but the server goes on saving for up
// to two minutes. The flow appears only when it is complete.
async function flowSaved(id: string, started: number) {
  // A quick failure never got that far: look once. After a long one, keep looking.
  const until = Date.now() - started < 25_000 ? 0 : started + 125_000;
  for (;;) {
    const { data } = await db.from("ig_flows").select("id").eq("id", id).maybeSingle();
    if (data) return true;
    if (Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  }
}
export async function createFlow(input: FlowInput) {
  const started = Date.now();
  const result = await publisherRequest("create_flow", { flow: input }).catch(async (error) => {
    if (error?.unanswered && await flowSaved(input.id, started)) return { ok: true };
    throw error;
  });
  if (!result?.ok) throw new Error("Não foi possível confirmar a criação. Confira as campanhas antes de tentar novamente.");
  return result;
}
/** Where new media enter the queue of each account. */
export type MediaPosition = "end" | "mixed" | "first";
export async function addFlowMedia(id: string, mediaIds: string[], position: MediaPosition = "end") {
  // The publisher rejects bodies over 100,000 characters. Validate before
  // sending so a large library selection can be adjusted without losing it.
  if (JSON.stringify({ action: "add_flow_media", id, media_ids: mediaIds }).length > 100000)
    throw new Error("A seleção é grande demais para um único envio. Adicione as mídias em grupos menores.");
  const result = await publisherRequest<{added: number; queued: number; skipped: number; state?: Flow["state"]}>(
    "add_flow_media", { id, media_ids: mediaIds, ...(position !== "end" && { position }) },
  );
  if (![result?.added, result?.queued, result?.skipped].every(value => Number.isSafeInteger(value) && value >= 0))
    throw new Error("Não foi possível confirmar a inclusão. Confira a fila antes de tentar novamente.");
  return result;
}
export type EntryAccountState =
  | "ready" | "in_flow" | "disconnected" | "paused" | "permissions"
  | "reconnect" | "unavailable" | "followers" | "no_media";
/** Who can join an active flow, when and with how many videos. */
export type FlowEntry = {
  split: boolean;
  loop: boolean;
  time_zone: string | null;
  times: { skip: string; next: string };
  /** What happens without a choice: the next post is skipped when it is two hours away or less. */
  start: "skip" | "next";
  videos: { all: number; remaining: number };
  movable: number;
  accounts: { id: string; username: string; state: EntryAccountState; all: number; remaining: number }[];
};
export async function loadFlowEntry(id: string) {
  const entry = await publisherRequest<FlowEntry>("flow_entry_options", { id });
  if (!Array.isArray(entry?.accounts) || !entry.times || !entry.videos)
    throw new Error("Não foi possível carregar as contas deste fluxo.");
  return entry;
}
export async function addFlowAccounts(
  id: string,
  accountIds: string[],
  options: { media?: "all" | "remaining"; start?: "skip" | "next" } = {},
) {
  const result = await publisherRequest<{
    added: number;
    queued: number;
    first_at: string | null;
    refused: { id: string; username: string | null; state: EntryAccountState }[];
  }>("add_flow_accounts", { id, account_ids: accountIds, ...options });
  if (!Number.isInteger(result?.added) || !Number.isInteger(result?.queued))
    throw new Error("Não foi possível confirmar a inclusão. Confira as contas do fluxo.");
  return { ...result, refused: result.refused ?? [] };
}
/** Changes only what `changes` brings. The posts waiting in the queue follow it. */
export async function editFlow(id: string, changes: FlowEdit) {
  const result = await publisherRequest<{ retimed: number; rewritten: number; next_at: string | null }>("edit_flow", { id, changes });
  if (!Number.isInteger(result?.retimed)) throw new Error("Não foi possível confirmar a mudança. Confira o fluxo antes de tentar novamente.");
  return result;
}
/** What the videos of a flow did, from the numbers already read from Instagram. */
export async function loadFlowResults(id: string) {
  const result = await publisherRequest<FlowResults>("flow_results", { id });
  if (!Array.isArray(result?.results)) throw new Error("Não foi possível ver os resultados agora.");
  return result;
}
export async function loadBestHours(accountIds: string[], timeZone: string, wanted: number) {
  const result = await publisherRequest<BestHours>("best_hours", { account_ids: accountIds, time_zone: timeZone, count: wanted });
  if (!Array.isArray(result?.slots)) throw new Error("Não foi possível ver os horários agora. Tente de novo.");
  return result;
}
export async function removeFlowAccounts(id: string, accountIds: string[]) {
  const result = await publisherRequest<{ removed: number; cancelled: number; moved: number }>("remove_flow_accounts", { id, account_ids: accountIds });
  if (!Number.isInteger(result?.removed)) throw new Error("Não foi possível confirmar a retirada. Confira as contas do fluxo.");
  return result;
}
export async function controlFlow(id: string, control: "pause" | "resume" | "stop") {
  const result = await publisherRequest("control_flow", { id, control });
  if (!result?.ok) throw new Error("Não foi possível confirmar a mudança. Atualize a lista de campanhas.");
  return result;
}
export async function cancelFlow(id: string) {
  const result = await publisherRequest("cancel_flow", { id });
  if (!result?.ok) throw new Error("Não foi possível confirmar o cancelamento do fluxo.");
}

export async function deleteFlow(id: string) {
  const result = await publisherRequest("delete_flow", { id });
  if (!result?.ok) throw new Error("Não foi possível confirmar a exclusão do fluxo.");
}

export async function previewMedia(url: string) {
  const { data, error } = await storage
    .from("instagram-publisher")
    .createSignedUrl(url.slice(10), 600);
  if (error) throw new Error("Não foi possível abrir esta mídia.");
  return data.signedUrl;
}
