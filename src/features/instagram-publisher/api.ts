import PQueue from "p-queue";
import { readPages } from "../../../supabase/functions/instagram-publisher/queue";
import { storage } from '@/lib/storage';
import { supabase, type SupabaseClient } from "@/integrations/supabase/client";
import { validatePost, type Post } from "./model";
import { chunks } from "./chunks";
import { cleanMedia } from "@/features/x/clean-media";
import { getFilePoster, seedVideoPoster } from "./video-poster";
import {
  MEDIA_UPLOAD_QUEUE_OPTIONS,
  runRateLimited,
} from "@/lib/rate-limit-queue";
export type PublisherAccount = {
  id: string;
  user_id: string;
  username: string;
  avatar_url?: string | null;
  created_at?: string;
  notes?: string | null;
  folder?: string | null;
  /** Name given by the person. Null until the first time it is saved. */
  custom_name?: string | null;
};
type AccountFoldersRow = {
  user_id: string;
  folders: string[];
};
type Schema = {
  public: {
    Tables: {
      instagram_accounts: {
        Row: PublisherAccount;
        Insert: Partial<PublisherAccount>;
        Update: Partial<PublisherAccount>;
        Relationships: [];
      };
      ig_account_folders: {
        Row: AccountFoldersRow;
        Insert: Partial<AccountFoldersRow>;
        Update: Partial<AccountFoldersRow>;
        Relationships: [];
      };
      instagram_publication_drafts: {
        Row: { [K in keyof Post]: Post[K] };
        Insert: Partial<Post>;
        Update: Partial<Post>;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
};
const db = supabase as unknown as SupabaseClient<Schema>;
export type Connection = {
  account_id: string;
  paused: boolean;
  reconnect_required: boolean;
};
const messages: Record<string, string> = {
  storage_quota_exceeded: "Limite de armazenamento atingido. Exclua mídias ou solicite mais espaço ao administrador.",
  copy_failed: "Não foi possível copiar esta mídia. Tente novamente.",
  library_import_failed: "Não foi possível registrar a cópia na sua biblioteca. Tente novamente.",
  account_connection_disabled: "O administrador não liberou novas conexões para seu usuário.",
  account_limit_reached: "Você atingiu o limite de contas permitido. Solicite um aumento ao administrador.",
  campaign_not_active: "Este fluxo não aceita mudanças agora. Se ele foi cancelado, use Reusar para criar outro.",
  last_flow_account: "O fluxo precisa de pelo menos uma conta. Para parar tudo, pause ou cancele o fluxo.",
  flow_changed: "A fila mudou durante a inclusão. Confira a campanha e tente novamente.",
  no_video_left: "Deixe pelo menos um vídeo repetindo.",
  no_split_media: "Não há vídeos suficientes na fila para dividir com mais contas. Adicione mídias ao fluxo e tente de novo.",
  invalid_campaign: "Revise o tamanho dos lotes e o descanso da campanha.",
  no_unused_media:
    "Todas as mídias selecionadas já foram usadas ou reservadas nessas contas. Escolha outras mídias ou desative a proteção contra repetição.",
  media_already_used:
    "Uma mídia foi reservada por outro fluxo. Atualize a seleção e tente novamente.",
  publication_needs_review:
    "Revise as publicações com falha ou resultado incerto antes de retomar. Nenhum reenvio será feito automaticamente.",
  campaign_stopped:
    "Esta campanha foi encerrada. Crie uma nova campanha para publicar novamente.",
  invalid_gap: "O intervalo mínimo entre mídias da mesma conta é de 3 minutos.",
  invalid_slots:
    "Informe de 1 a 24 horários HH:MM, sem repetir e com pelo menos 3 minutos entre eles.",
  invalid_timezone: "Escolha um fuso horário válido.",
  invalid_flow_invite: "O código é inválido, expirou ou o fluxo não está ativo.",
  invalid_flow: "Revise os dados do fluxo.",
  invalid_folder: "Escolha outro nome para a pasta.",
  folder_exists: "Já existe uma pasta com esse nome.",
  invalid_accounts: "Selecione ao menos uma conta.",
  flow_account_limit_reached: "Este fluxo atingiu o limite máximo de 50 contas.",
  trial_followers_required: "Fluxos de Reels Teste exigem contas com mais de 200 seguidores.",
  invalid_trial_media: "Reels Teste aceita apenas vídeos no formato Reel.",
  flow_too_large: "Não foi possível preparar este fluxo. Tente novamente.",
  invalid_caption: "Cada legenda deve ter até 2.200 caracteres.",
  invalid_media: "Selecione ao menos uma mídia da biblioteca.",
  use_instagram_login:
    "Use Conectar conta → Conectar meu Instagram para renovar este acesso.",
  missing_publish_permission:
    "Gere um token de usuário com instagram_basic e instagram_content_publish autorizadas para esta conta.",
  invalid_connection: "Cole um token de acesso válido da Meta.",
  invalid_instagram_id:
    "Informe o ID numérico da conta profissional do Instagram, não o ID do aplicativo ou da Página.",
  account_already_connected:
    "Este perfil já está conectado a outro usuário do site.",
  meta_100:
    "A Meta não encontrou esse perfil ou não permitiu o acesso. Confira o ID e as permissões do token.",
  meta_10:
    "O token não tem as permissões necessárias. Gere um token com acesso ao perfil e à publicação no Instagram.",
  meta_200:
    "A Meta não autorizou o acesso. Confira as permissões do token e o vínculo entre a Página e o Instagram.",
  account_not_connected: "Reconecte sua conta antes de agendar.",
  invalid_schedule: "Escolha uma data futura.",
  invalid_media_format:
    "Use JPG no Feed e Carrossel; MP4 nos Reels; JPG ou MP4 nos Stories.",
  invalid_media_owner: "Esta mídia não pertence à sua conta.",
  invalid_handle: "Use de 3 a 30 letras, números ou sublinhados no seu @.",
  handle_unavailable: "Este @ já está em uso.",
  invalid_recipient: "Usuário não encontrado ou igual à sua própria conta.",
  handle_required: "Salve seu @ antes de compartilhar.",
  library_access_denied: "O acesso a esta biblioteca foi retirado.",
  media_unavailable: "Esta mídia não está mais disponível.",
  cannot_cancel: "A postagem já está em processamento ou foi encerrada.",
  request_gone: "Este pedido não existe mais. Atualize a lista.",
  cannot_retry: "Este post mudou de situação. Atualize a lista.",
  retry_shared_account: "Esta conta é de outra pessoa: só o fluxo pode postar nela.",
  retry_too_early: "O envio é recente e ainda pode aparecer no Instagram. Espere uma hora e tente de novo.",
  account_restricted: "O Instagram ainda está recusando os posts desta conta. Abra o app nela, resolva o aviso e volte aqui depois.",
  retry_media_missing: "O arquivo deste post não está mais guardado. Envie a mídia em um post novo.",
  retry_unconfirmed: "O Instagram não disse se este post saiu. Confira na conta antes de enviar de novo.",
  retry_deleted_flow: "Este post era de um fluxo que já foi apagado.",
  storage_error: "Não foi possível abrir o arquivo agora. Tente de novo em instantes.",
  meta_190: "Token expirado ou inválido. Atualize a conexão.",
  unknown_action: "O servidor ainda está recebendo esta novidade. Tente de novo em alguns minutos.",
  duplicate_conflict: "Este rascunho já foi agendado. Atualize a fila.",
};
export async function publisherRequest<T = { ok: boolean }>(
  action: string,
  values: Record<string, unknown> = {},
): Promise<T> {
  const { data, error } = await supabase.functions.invoke(
    "instagram-publisher",
    { body: { action, ...values } },
  );
  if (error) {
    let code: string | undefined;
    try {
      code = (await error.context?.json())?.error;
    } catch {
      /* no JSON */
    }
    const failure = new Error(
      messages[code ?? ""] ||
        "Não foi possível concluir. Verifique sua conexão e tente novamente.",
    );
    // No code means the publisher never answered (gateway timeout, network):
    // the request may still be running on the server.
    throw Object.assign(failure, code ? { code } : { unanswered: true });
  }
  if (data?.error)
    throw new Error(messages[data.error] || "Não foi possível concluir.");
  return data;
}
export async function connections() {
  return (await publisherRequest<{ accounts: Connection[] }>("status"))
    .accounts;
}
/** The entire history, page by page. An open screen must use `listQueuePosts`. */
export async function listPosts(userId: string): Promise<Post[]> {
  const drafts = await readPages<Post>(async (from, to) => {
    const result = await db.from("instagram_publication_drafts").select("*")
      .eq("user_id", userId).order("created_at", { ascending: false })
      .order("id", { ascending: false }).range(from, to);
    if (result.error || !result.data) throw new Error("Não foi possível carregar os rascunhos.");
    return result.data as unknown as Post[];
  });
  const jobsDb = supabase as unknown as SupabaseClient<{
    public: {
      Tables: {
        ig_publication_jobs: {
          Row: { [K in keyof Post]: Post[K] };
          Insert: Partial<Post>;
          Update: Partial<Post>;
          Relationships: [];
        };
      };
      Views: Record<string, never>;
      Functions: Record<string, never>;
    };
  }>;
  const jobs = await readPages<Post>(async (from, to) => {
    const result = await jobsDb.from("ig_publication_jobs")
      .select("id,user_id,account_id,caption,format,media_urls,scheduled_at,status,created_at,published_at,error_code,media_id,flow_id,cover_url,next_attempt_at")
      .eq("user_id", userId).order("created_at", { ascending: false })
      .order("id", { ascending: false }).range(from, to);
    if (result.error || !result.data) throw new Error("Não foi possível carregar a fila.");
    return result.data as unknown as Post[];
  });
  const ids = new Set(jobs.map((p) => p.id));
  // Every account's counters and queue use this collection. A global display
  // limit here hides entire accounts after a large flow or account addition.
  return [
    ...drafts.filter((p) => !ids.has(p.id)).map((p) => ({ ...p, source: "draft" as const })),
    ...jobs.map((p) => ({ ...p, source: "job" as const })),
  ].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
}

const QUEUE_JOB_COLUMNS =
  "id,user_id,account_id,caption,format,media_urls,scheduled_at,status,created_at,published_at,error_code,media_id,flow_id,cover_url,next_attempt_at";

/**
 * Fast bounded loader for the Agendamentos screen.
 * Fetches drafts, upcoming scheduled/processing jobs, and the recent published,
 * failed and cancelled jobs in parallel so accounts with tens of thousands of
 * historical flow jobs never time out or render empty. Failures have their own
 * request: thousands of cancelled jobs would push all of them out of the list.
 */
export async function listQueuePosts(userId: string): Promise<Post[]> {
  const jobsDb = supabase as unknown as SupabaseClient<{
    public: {
      Tables: {
        ig_publication_jobs: {
          Row: { [K in keyof Post]: Post[K] };
          Insert: Partial<Post>;
          Update: Partial<Post>;
          Relationships: [];
        };
      };
      Views: Record<string, never>;
      Functions: Record<string, never>;
    };
  }>;

  const [draftsRes, activeRes, publishedRes, failedRes, cancelledRes] = await Promise.all([
    db
      .from("instagram_publication_drafts")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .range(0, 99),
    jobsDb
      .from("ig_publication_jobs")
      .select(QUEUE_JOB_COLUMNS)
      .eq("user_id", userId)
      .in("status", ["scheduled", "processing"])
      .order("scheduled_at", { ascending: true })
      .range(0, 299),
    jobsDb
      .from("ig_publication_jobs")
      .select(QUEUE_JOB_COLUMNS)
      .eq("user_id", userId)
      .eq("status", "published")
      .order("published_at", { ascending: false })
      .range(0, 149),
    jobsDb
      .from("ig_publication_jobs")
      .select(QUEUE_JOB_COLUMNS)
      .eq("user_id", userId)
      .in("status", ["failed", "uncertain"])
      .order("created_at", { ascending: false })
      .range(0, 149),
    jobsDb
      .from("ig_publication_jobs")
      .select(QUEUE_JOB_COLUMNS)
      .eq("user_id", userId)
      .eq("status", "cancelled")
      .order("created_at", { ascending: false })
      .range(0, 149),
  ]);

  if (activeRes.error || publishedRes.error || failedRes.error || cancelledRes.error) {
    throw new Error("Não foi possível carregar a fila.");
  }

  const jobRows = [
    ...((activeRes.data ?? []) as unknown as Post[]),
    ...((publishedRes.data ?? []) as unknown as Post[]),
    ...((failedRes.data ?? []) as unknown as Post[]),
    ...((cancelledRes.data ?? []) as unknown as Post[]),
  ];
  const seen = new Set<string>();
  const jobs: Post[] = [];
  for (const row of jobRows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    jobs.push({ ...row, source: "job" as const });
  }

  const drafts = ((draftsRes.data ?? []) as unknown as Post[])
    .filter((p) => !seen.has(p.id))
    .map((p) => ({ ...p, source: "draft" as const }));

  return [...drafts, ...jobs];
}

export type PostFilter = {
  statuses: Post["status"][];
  /** Only these accounts; left out when all of them count. */
  accounts?: string[];
  /** Every account but these: "Sem pasta" also has the accounts that are not listed. */
  except?: string[];
  format?: string;
  search?: string;
  /** The next to leave first; otherwise the most recent first. */
  upcoming?: boolean;
};

/** One page of the posts that match, taken from the whole queue and not from what is loaded. */
export async function listPostPage(filter: PostFilter, page: number, size: number): Promise<{ total: number; posts: Post[] }> {
  const result = await publisherRequest<{ total: number; posts: Post[] }>("list_posts", {
    ...filter, limit: size, offset: (page - 1) * size,
  });
  if (typeof result?.total !== "number" || !Array.isArray(result.posts)) throw new Error("Não foi possível carregar a lista.");
  return { total: result.total, posts: result.posts.map((post) => ({ ...post, source: "job" as const })) };
}

export async function savePost(post: Omit<Post, "created_at" | "updated_at">) {
  const clean = post;
  validatePost(post, post.status === "scheduled");
  if (post.status === "scheduled") {
    await publisherRequest("schedule", { post: clean });
    return;
  }
  const { error } = await db.from("instagram_publication_drafts").upsert(clean);
  if (error) throw new Error("Não foi possível salvar o rascunho.");
}
export type QueueCounts = Record<
  "scheduled" | "scheduled_today" | "queued_accounts" | "published" | "published_today" | "failed" | "cancelled",
  number
> & {
  /** Missing while the server is still the previous version. */
  accounts?: Record<string, AccountCounts>;
};
export type AccountCounts = {
  scheduled: number;
  published_today: number;
  published_month: number;
  failed: number;
  last_published_at: string | null;
};

/** Server totals of the whole queue; `listQueuePosts` only brings the first rows. */
export async function queueCounts(): Promise<QueueCounts> {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const counts = await publisherRequest<QueueCounts>("queue_counts", { since: today.toISOString() });
  if (typeof counts?.scheduled !== "number") throw new Error("queue_counts_unavailable");
  return counts;
}

/** Cancels every scheduled post: all flow and single jobs, plus the scheduled drafts given. */
export async function cancelAllScheduled(drafts: Post[], userId: string): Promise<number> {
  const { cancelled } = await publisherRequest<{ cancelled: number }>("cancel_scheduled");
  let total = cancelled;
  for (const draft of drafts) {
    if (draft.source !== "draft" || draft.status !== "scheduled") continue;
    await cancelPost(draft, userId);
    total++;
  }
  return total;
}

/** Puts a post that failed back in the queue. The server checks first that it did not go out. */
export const retryPost = (id: string, accepted: string[] = []) =>
  publisherRequest<{ ok: boolean; status: "scheduled" | "published"; scheduled_at?: string }>("retry_post", { id, accepted });
export type AccountFailures = {
  account_id: string;
  username: string;
  /** Different videos that can go out again right now. */
  ready: number;
  /** Failed posts those videos add up to. */
  posts: number;
  /** Posts that need the person: Instagram never said whether they went out. */
  doubtful: number;
  missing: number;
  /** Failed, but the same video went out in the account afterwards. */
  later: number;
  restricted: boolean;
  connected: boolean;
  paused: boolean;
};
export async function loadFailures(): Promise<AccountFailures[]> {
  const { accounts } = await publisherRequest<{ accounts: AccountFailures[] }>("failures");
  if (!Array.isArray(accounts)) throw new Error("Não foi possível ver as falhas agora.");
  return accounts;
}
/** Sends the failed posts of an account again, one every `gap` minutes. `onStep` hears how many went so far. */
export async function retryAccountPosts(accountId: string, gap: number, onStep: (sent: number) => void) {
  const total = { sent: 0, missing: 0, last_at: null as string | null };
  let from: string | undefined;
  for (let more = true; more;) {
    const step = await publisherRequest<{ sent: number; missing: number; last_at: string | null; next_at: string; more: boolean }>(
      "retry_account", { account_id: accountId, gap_minutes: gap, from });
    total.sent += step.sent;
    total.missing += step.missing;
    total.last_at = step.last_at ?? total.last_at;
    from = step.next_at;
    more = step.more;
    onStep(total.sent);
  }
  return total;
}
export async function cancelPost(post: Post, userId: string) {
  if (post.source === "job") {
    await publisherRequest("cancel", { id: post.id });
    return;
  }
  const { data, error } = await db
    .from("instagram_publication_drafts")
    .update({ status: "cancelled" })
    .eq("id", post.id)
    .eq("user_id", userId)
    .neq("status", "cancelled")
    .select("id");
  if (error || !data?.length)
    throw new Error(
      "Não foi possível cancelar. Atualize a lista e tente novamente.",
    );
}
export async function listAccounts(
  userId: string,
): Promise<PublisherAccount[]> {
  const links = await connections();
  if (!links.length) return [];
  const groups = chunks(links.map((c) => c.account_id));
  async function read(columns: string) {
    const pages = await Promise.all(groups.map((ids) =>
      db
        .from("instagram_accounts")
        .select(columns)
        .eq("user_id", userId)
        .in("id", ids)
        .order("username")));
    if (pages.some((page) => page.error || !page.data)) return null;
    const rows = pages.flatMap((page) => page.data as unknown as PublisherAccount[]);
    return groups.length > 1 ? rows.sort((a, b) => a.username.localeCompare(b.username)) : rows;
  }
  // Older databases do not have the last columns.
  const accounts = await read("id,user_id,username,avatar_url,created_at,notes,folder,custom_name") ??
    await read("id,user_id,username,avatar_url,created_at,notes,folder") ??
    await read("id,user_id,username,avatar_url,created_at,notes");
  if (!accounts) throw new Error("Não foi possível carregar as contas.");
  return accounts;
}

function cleanFolderName(folder: string): string {
  return folder.trim().slice(0, 60);
}

/** Null means the server could not be read; `exists` is false before the first save. */
export async function loadRemoteAccountFolders(
  userId: string,
): Promise<{ exists: boolean; folders: string[] } | null> {
  if (!userId) return null;
  try {
    const { data, error } = await db
      .from("ig_account_folders")
      .select("folders")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return null;
    if (!data || !Array.isArray(data.folders)) return { exists: false, folders: [] };
    const folders: unknown[] = data.folders;
    return {
      exists: true,
      folders: [
        ...new Set(
          folders
            .filter((item): item is string => typeof item === "string")
            .map(cleanFolderName)
            .filter(Boolean),
        ),
      ],
    };
  } catch {
    return null;
  }
}

export async function saveRemoteAccountFolders(
  userId: string,
  folders: string[],
): Promise<boolean> {
  if (!userId) return false;
  const clean = [...new Set(folders.map(cleanFolderName).filter(Boolean))];
  try {
    const { error } = await db
      .from("ig_account_folders")
      .upsert({ user_id: userId, folders: clean }, { onConflict: "user_id" });
    return !error;
  } catch {
    return false;
  }
}

export async function saveAccountsFolderBatch(
  userId: string,
  accountIds: string[],
  folder: string,
): Promise<boolean> {
  if (!userId || !accountIds.length) return false;
  try {
    for (const ids of chunks(accountIds)) {
      const { error } = await db
        .from("instagram_accounts")
        .update({ folder: cleanFolderName(folder) })
        .eq("user_id", userId)
        .in("id", ids);
      if (error) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function saveAccountCustomName(userId: string, accountId: string, name: string): Promise<boolean> {
  if (!userId || !accountId) return false;
  const { data, error } = await db
    .from("instagram_accounts")
    .update({ custom_name: name.trim().slice(0, 80) })
    .eq("user_id", userId)
    .eq("id", accountId)
    .select("id");
  return !error && !!data?.length;
}

/** Renames a folder on every account in it; an empty target removes them from it. */
export async function renameFolderOnAccounts(
  userId: string,
  from: string,
  to: string,
): Promise<boolean> {
  const source = cleanFolderName(from);
  if (!userId || !source) return false;
  try {
    const { error } = await db
      .from("instagram_accounts")
      .update({ folder: cleanFolderName(to) })
      .eq("user_id", userId)
      .eq("folder", source);
    return !error;
  } catch {
    return false;
  }
}

export async function saveAccountNotes(
  userId: string,
  accountId: string,
  notes: string,
): Promise<string> {
  if (!userId || !accountId || typeof notes !== "string" || notes.length > 20000)
    throw new Error("Revise as anotações antes de salvar.");
  const { data, error } = await db
    .from("instagram_accounts")
    .update({ notes })
    .eq("id", accountId)
    .eq("user_id", userId)
    .select("notes")
    .single();
  if (error || !data) throw new Error("Não foi possível salvar as anotações.");
  return data.notes ?? "";
}

/** Vale para todos os envios da aba juntos: mais que isto numa conexão lenta passaria do tempo limite de cada arquivo. */
const uploads = new PQueue({ concurrency: 3 });

export async function uploadMedia(
  files: File[],
  userId: string,
  progress?: (message: string) => void,
): Promise<string[]> {
  return runRateLimited(
    files,
    async (file) => {
      const cleaned = await cleanMedia(file, {
        maxBytes: 100 * 1024 * 1024,
        jpeg: true,
        copyHevc: true,
        ...(progress
          ? {
              onProgress: (stage, percent) =>
                progress(
                  stage === "loading"
                    ? "Preparando o processador de vídeo…"
                    : stage === "verifying"
                      ? "Verificando os metadados removidos…"
                      : `Limpando vídeo${percent === undefined ? "" : `: ${percent}%`}…`,
                ),
            }
          : {}),
      });
      const ext =
        cleaned.type === "image/jpeg"
          ? "jpg"
          : cleaned.type === "video/mp4"
            ? "mp4"
            : null;
      if (!ext || file.size > 100 * 1024 * 1024)
        throw new Error("Use JPG ou MP4, com até 100 MB por arquivo.");
      progress?.("Enviando arquivo limpo…");
      let path = userId + "/" + crypto.randomUUID() + "." + ext;
      const send = () => uploads.add(() => storage
        .from("instagram-publisher")
        .upload(path, cleaned, { contentType: cleaned.type, upsert: false }), { throwOnTimeout: true });
      let uploadRes = await send();
      if (
        uploadRes.error &&
        !/Limite de armazenamento|solicite mais espaço/i.test(
          uploadRes.error.message || "",
        )
      ) {
        await new Promise((r) => setTimeout(r, 600));
        path = userId + "/" + crypto.randomUUID() + "." + ext;
        uploadRes = await send();
      }
      if (uploadRes.error)
        throw new Error(
          uploadRes.error.message || "Falha no upload. Tente novamente.",
        );
      const storageUrl = "storage://" + path;
      if (ext === "mp4") {
        const poster = getFilePoster(cleaned) || getFilePoster(file);
        if (poster) {
          seedVideoPoster(`${userId}:${storageUrl}`, poster);
        }
      }
      return storageUrl;
    },
    MEDIA_UPLOAD_QUEUE_OPTIONS,
  );
}

