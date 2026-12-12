import { readPages } from "../../../supabase/functions/instagram-publisher/queue";
import { storage } from '@/lib/storage';
import { supabase, type SupabaseClient } from "@/integrations/supabase/client";
import { publisherRequest, uploadMedia } from "./api";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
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
  usage: {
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
      ig_flow_preferences: Table<Prefs>;
      ig_flows: Table<Flow>;
      ig_publication_jobs: Table<MediaReference & { cover_url: string | null }>;
      instagram_publication_drafts: Table<MediaReference>;
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
};
const db = supabase as unknown as SupabaseClient<Schema>;
const DELETED_FLOWS_FIELD = "__deleted_flows__";

function deletedFlowsStorageKey(userId: string): string {
  return `organizafy:deleted_flows:${userId}`;
}

function readLocalDeletedFlowIds(userId: string): string[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = window.localStorage.getItem(deletedFlowsStorageKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === "string")
      : [];
  } catch {
    return [];
  }
}

function writeLocalDeletedFlowIds(userId: string, ids: string[]) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      deletedFlowsStorageKey(userId),
      JSON.stringify([...new Set(ids)]),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function getDeletedFlowIdsSet(userId: string, prefs?: Prefs | null): Set<string> {
  const fromPrefs = Array.isArray(prefs?.folder_captions?.[DELETED_FLOWS_FIELD])
    ? (prefs!.folder_captions![DELETED_FLOWS_FIELD] as string[])
    : [];
  const fromLocal = readLocalDeletedFlowIds(userId);
  return new Set([...fromPrefs, ...fromLocal]);
}

export type FollowerCounts = Record<string, number>;

function countsFromRows(
  rows: { account_id: string; followers_count: number | string | null }[],
): FollowerCounts {
  const counts: FollowerCounts = {};
  for (const row of rows) {
    const value = Number(row.followers_count);
    if (row.account_id && Number.isFinite(value)) {
      counts[row.account_id] = value;
    }
  }
  return counts;
}

async function followerCountsFromView(
  userId: string,
): Promise<FollowerCounts | null> {
  try {
    const result = await db
      .from("ig_account_followers_latest")
      .select("account_id,followers_count")
      .eq("user_id", userId);
    if (result.error) return null;
    return countsFromRows((result.data ?? []) as {
      account_id: string;
      followers_count: number | string | null;
    }[]);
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
        .order("day", { ascending: false })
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
    db
      .from("ig_flows")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(100),
    publisherRequest<CampaignReport>("campaign_report").catch(() => null),
    loadFollowerCounts(userId),
  ]);
  if (prefs.error || flows.error)
    throw new Error("Não foi possível carregar os Fluxos. Tente atualizar.");
  const loadedPrefs = (prefs.data as unknown as Prefs | null) ?? {
    user_id: userId,
    folders: [],
    captions: [],
  };
  const deletedIds = getDeletedFlowIdsSet(userId, loadedPrefs);
  if (deletedIds.size > 0) {
    writeLocalDeletedFlowIds(userId, [...deletedIds]);
  }
  const visibleFlows = ((flows.data as unknown as Flow[]) ?? []).filter(
    (flow) => !deletedIds.has(flow.id),
  );
  const filteredReport = report
    ? {
        ...report,
        flows: (report.flows ?? []).filter((f) => !deletedIds.has(f.id)),
      }
    : null;
  return {
    media,
    prefs: loadedPrefs,
    flows: visibleFlows,
    report: filteredReport,
    followers,
  };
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

  // Flows previously hidden via deleteFlow() may still have stale active/paused rows in DB
  // if the server stop/delete call failed earlier. Stop them and do not block media deletion.
  const deletedFlowIds = new Set(readLocalDeletedFlowIds(userId));
  const rawFlowRefs = [
    ...((activeFlows.data as unknown as { id: string; name?: string | null; state?: string | null }[] | null) ?? []),
    ...((activeCovers.data as unknown as { id: string; name?: string | null; state?: string | null }[] | null) ?? []),
  ];
  const zombieFlowIds = [...new Set(rawFlowRefs.filter((f) => deletedFlowIds.has(f.id)).map((f) => f.id))];
  if (zombieFlowIds.length > 0) {
    await Promise.all(zombieFlowIds.map((flowId) => cancelFlow(flowId).catch(() => null)));
  }
  const liveFlowRefs = rawFlowRefs.filter((f) => !deletedFlowIds.has(f.id));
  if (liveFlowRefs.length > 0) {
    const first = liveFlowRefs[0];
    const label = first.name?.trim() ? ` "${first.name.trim()}"` : "";
    const status = first.state === "paused" ? "pausada" : "ativa";
    return `Esta mídia está em uso na campanha${label} (${status}). Conclua ou cancele os fluxos, postagens e rascunhos que usam esta mídia antes de excluí-la.`;
  }
  if (pendingJobs.data?.length || pendingCovers.data?.length) {
    return "Esta mídia está em uma postagem agendada ou em processamento. Conclua ou cancele os fluxos, postagens e rascunhos que usam esta mídia antes de excluí-la.";
  }
  if (pendingDrafts.data?.length) {
    return "Esta mídia está em um rascunho ativo. Conclua ou cancele os fluxos, postagens e rascunhos que usam esta mídia antes de excluí-la.";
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
    throw new Error(
      `Não foi possível excluir o arquivo da mídia${storageError.message ? ` (${storageError.message})` : "."}`,
    );

  const { data, error } = await db
    .from("ig_flow_library")
    .delete()
    .eq("id", id)
    .eq("user_id", userId)
    .select("id")
    .maybeSingle();
  if (error || !data)
    throw new Error(
      `O arquivo foi excluído, mas não foi possível remover o registro da biblioteca${error?.message ? ` (${error.message})` : "."}`,
    );
}
export async function savePrefs(prefs: Prefs) {
  const deletedIds = [...getDeletedFlowIdsSet(prefs.user_id, prefs)];
  const folderCaptions =
    deletedIds.length > 0 || prefs.folder_captions
      ? {
          ...(prefs.folder_captions ?? {}),
          ...(deletedIds.length > 0
            ? { [DELETED_FLOWS_FIELD]: deletedIds }
            : {}),
        }
      : undefined;
  const payload: Prefs = {
    user_id: prefs.user_id,
    folders: prefs.folders ?? [],
    captions: prefs.captions ?? [],
    ...(folderCaptions ? { folder_captions: folderCaptions } : {}),
  };
  const { error } = await db
    .from("ig_flow_preferences")
    .upsert(payload, { onConflict: "user_id" });
  if (error) throw new Error("Não foi possível salvar suas preferências.");
}

export async function renameFolder(
  userId: string,
  oldName: string,
  newName: string,
  currentPrefs: Prefs,
): Promise<Prefs> {
  const trimmedNew = newName.trim();
  const trimmedOld = oldName.trim();
  if (!trimmedNew || trimmedNew === trimmedOld) {
    return currentPrefs;
  }
  if (!userId) {
    throw new Error("Usuário não autenticado.");
  }

  const { error: mediaError } = await db
    .from("ig_flow_library")
    .update({ folder: trimmedNew })
    .eq("user_id", userId)
    .eq("folder", trimmedOld);

  if (mediaError) {
    throw new Error("Não foi possível atualizar as mídias da pasta.");
  }

  const rawFolders = currentPrefs.folders ?? [];
  const updatedFolders = rawFolders.map((f) =>
    f === trimmedOld ? trimmedNew : f,
  );
  if (!updatedFolders.includes(trimmedNew)) {
    updatedFolders.push(trimmedNew);
  }
  const uniqueFolders = [...new Set(updatedFolders)];

  const updatedFolderCaptions: Record<string, string[]> = {
    ...(currentPrefs.folder_captions ?? {}),
  };
  if (updatedFolderCaptions[trimmedOld] !== undefined) {
    const oldCaptions = updatedFolderCaptions[trimmedOld];
    delete updatedFolderCaptions[trimmedOld];
    updatedFolderCaptions[trimmedNew] = [
      ...new Set([
        ...(updatedFolderCaptions[trimmedNew] ?? []),
        ...oldCaptions,
      ]),
    ];
  }

  const nextPrefs: Prefs = {
    ...currentPrefs,
    folders: uniqueFolders,
    ...(currentPrefs.folder_captions ? { folder_captions: updatedFolderCaptions } : {}),
  };

  await savePrefs(nextPrefs);
  return nextPrefs;
}
export const createFlow = (input: FlowInput) =>
  publisherRequest("create_flow", { flow: input });
export const addFlowAccounts = (id: string, accountIds: string[]) =>
  publisherRequest<{ added: number }>("add_flow_accounts", { id, account_ids: accountIds });
export const controlFlow = (id: string, control: "pause" | "resume" | "stop") =>
  publisherRequest("control_flow", { id, control });
export const cancelFlow = (id: string) =>
  publisherRequest("cancel_flow", { id });

export async function deleteFlow(id: string, userId?: string) {
  await cancelFlow(id).catch(() => null);
  await publisherRequest("delete_flow", { id }).catch(() => null);
  await db
    .from("ig_flows")
    .delete()
    .eq("id", id)
    .then(
      () => null,
      () => null,
    );

  let resolvedUserId = userId;
  if (!resolvedUserId) {
    const { data } = await supabase.auth.getUser().catch(() => ({ data: { user: null } }));
    resolvedUserId = data.user?.id;
  }

  if (resolvedUserId) {
    const existingLocal = readLocalDeletedFlowIds(resolvedUserId);
    const updatedLocal = [...new Set([...existingLocal, id])];
    writeLocalDeletedFlowIds(resolvedUserId, updatedLocal);

    const { data: currentPrefs } = await db
      .from("ig_flow_preferences")
      .select("*")
      .eq("user_id", resolvedUserId)
      .maybeSingle();

    const basePrefs = (currentPrefs as unknown as Prefs | null) ?? {
      user_id: resolvedUserId,
      folders: [],
      captions: [],
    };
    const allDeleted = [...getDeletedFlowIdsSet(resolvedUserId, basePrefs), id];
    const uniqueDeleted = [...new Set(allDeleted)];
    writeLocalDeletedFlowIds(resolvedUserId, uniqueDeleted);

    await db
      .from("ig_flow_preferences")
      .upsert(
        {
          user_id: basePrefs.user_id,
          folders: basePrefs.folders ?? [],
          captions: basePrefs.captions ?? [],
          folder_captions: {
            ...(basePrefs.folder_captions ?? {}),
            [DELETED_FLOWS_FIELD]: uniqueDeleted,
          },
        },
        { onConflict: "user_id" },
      )
      .then(
        () => null,
        () => null,
      );
  }
}

export async function previewMedia(url: string) {
  const { data, error } = await storage
    .from("instagram-publisher")
    .createSignedUrl(url.slice(10), 600);
  if (error) throw new Error("Não foi possível abrir esta mídia.");
  return data.signedUrl;
}
