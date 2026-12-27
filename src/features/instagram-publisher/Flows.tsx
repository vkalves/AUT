import { mediaLabel } from "./media-label";
import { importReelFile, parseReelUrl } from "./reel-import";
import { LocalMediaPreviews } from "./LocalMediaPreviews";
import { MediaPreview } from "./MediaPreview";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  groupAccountsByFolder,
  loadAccountFolders,
  loadAccountMeta,
  type AccountMetaMap,
} from "@/features/agonia/schedule";
import {
  Upload,
  Link2,
  RefreshCw,
  Eye,
  Plus,
  X,
  Copy,
  AlertTriangle,
  FolderPlus,
  Folder,
  ChevronDown,
  Check,
  Ban,
  Trash2,
  MoreHorizontal,
  Pencil,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/contexts/AuthContext";
import {
  addMedia,
  loadFlowData,
  loadMediaUsage,
  savePrefs,
  renameFolder,
  setMedia,
  createFlow,
  addFlowAccounts,
  cancelFlow,
  controlFlow,
  deleteFlow,
  previewMedia,
  deleteMedia,
  type CampaignReport,
  type Flow,
  type Media,
  type UploadItemState,
} from "./flows-api";
import { FlowHealthPanel } from "./FlowHealthPanel";
import { useFlowHealth } from "./flow-health";
import type { Connection } from "./api";
import type { Post } from "./model";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
import {
  isValidTimeZone,
  parseSlots,
  flowStartMs,
  slotInstants,
} from "../../../supabase/functions/instagram-publisher/schedule";
import { playConfirmation, unlockAudio } from "./sound";
import { AppendFlowMediaDialog } from "./AppendFlowMediaDialog";
import { FlowSharingDialog } from "./FlowSharingDialog";
import { LibrarySharingDialog } from "./LibrarySharingDialog";
import { DuplicateMediaDialog } from "./DuplicateMediaDialog";
import { SharedFlowProgress } from "./SharedFlowProgress";
import "./flows.css";

type UploadSource = { file: File; reelUrl?: never } | { file?: never; reelUrl: string };

type UploadJob = UploadSource & {
  index: number;
  name: string;
  userId: string;
  kind: Media["kind"];
  folder: string;
};

type WorkspaceTab = "composer" | "campaigns";
type CampaignFilter = "all" | "active" | "paused" | "done";
type CampaignType = "normal" | "trial";
type CaptionTool =
  | "none"
  | "saved"
  | "per-media"
  | "variations"
  | "folders"
  | "cover";

const selectField =
  "h-8 rounded-[8px] border border-border bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

// Reels Teste is restricted to accounts that already crossed 200 followers.
const TRIAL_MIN_FOLLOWERS = 200;

function followerLabel(count?: number) {
  return count === undefined
    ? ""
    : ` · ${count.toLocaleString("pt-BR")} seguidores`;
}

type FlowCounts = Pick<CampaignReport["flows"][number], "published" | "pending" | "review">;
const emptyCounts: FlowCounts = { published: 0, pending: 0, review: 0 };

function countsByFlow(posts: Post[], report?: CampaignReport["flows"]) {
  const counts = new Map<string, FlowCounts>();
  // The fallback queue is bounded. Prefer complete server counts when available.
  for (const post of posts) {
    if (!post.flow_id) continue;
    const row = counts.get(post.flow_id) ?? { ...emptyCounts };
    if (post.status === "scheduled" || post.status === "processing") row.pending++;
    if (post.status === "published") row.published++;
    if (post.status === "failed" || post.status === "uncertain") row.review++;
    counts.set(post.flow_id, row);
  }
  for (const row of report ?? []) counts.set(row.id, row);
  return counts;
}

function summarizeFlows(flows: Flow[], counts: Map<string, FlowCounts>) {
  let active = 0;
  let paused = 0;
  let done = 0;
  let needsAttention = 0;
  let totalPending = 0;

  for (const flow of flows) {
    const state = flow.state || "active";
    if (state === "active") active += 1;
    else if (state === "paused") paused += 1;
    else done += 1;

    const {pending, review} = counts.get(flow.id) ?? emptyCounts;
    totalPending += pending;
    if (flow.last_error || review > 0) needsAttention += 1;
  }

  return { active, paused, done, needsAttention, totalPending };
}

export default function Flows({
  accounts,
  connections,
  posts,
  onCreated,
}: {
  accounts: { id: string; username: string }[];
  connections: Connection[];
  posts: Post[];
  onCreated: () => Promise<unknown>;
}) {
  const { user } = useAuth();
  const cache = useQueryClient();
  const key = ["ig-flows", user?.id];
  const query = useQuery({
    queryKey: key,
    queryFn: () => loadFlowData(user!.id),
    enabled: !!user,
    refetchInterval: 30000,
  });

  // Navegação de contexto principal (uma tarefa principal por tela)
  const [sharing, setSharing] = useState<{ id: string; name: string } | "join" | null>(null);
  const [librarySharing, setLibrarySharing] = useState(false);
  const [duplicateCleanup, setDuplicateCleanup] = useState(false);
  const [workspace, setWorkspace] = useState<WorkspaceTab>("composer");
  const [campaignFilter, setCampaignFilter] = useState<CampaignFilter>("all");
  const [campaignType, setCampaignType] = useState<CampaignType>("normal");
  const [campaignSearch, setCampaignSearch] = useState("");

  // Inspetor individual de mídia (prévia + pasta + legenda individual sob demanda)
  const [inspector, setInspector] = useState<{
    mediaId: string;
    url: string;
    video: boolean;
    captionDraft: string;
  } | null>(null);
  const [mediaToDelete, setMediaToDelete] = useState<Media[]>([]);
  const [deleteProgress, setDeleteProgress] = useState(0);

  // Estado de upload e biblioteca
  const [uploadItems, setUploadItems] = useState<UploadItemState[]>([]);
  const [chosenFiles, setChosenFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [reelImportOpen, setReelImportOpen] = useState(false);
  const [reelUrl, setReelUrl] = useState("");
  const [reelError, setReelError] = useState("");
  const [kind, setKind] = useState<"posts" | "stories">("posts");
  const [selected, setSelected] = useState<string[]>([]);
  const [folder, setFolder] = useState("*");
  const [addingFolder, setAddingFolder] = useState(false);
  const [newFolder, setNewFolder] = useState("");
  const [editingFolder, setEditingFolder] = useState<string | null>(null);
  const [editFolderName, setEditFolderName] = useState("");
  const [editFolderError, setEditFolderError] = useState("");
  const [appendId, setAppendId] = useState<string | null>(null);
  const [syncFlowId, setSyncFlowId] = useState<string | null>(null);
  /** Cancelling or deleting flows cannot be undone, so it waits for this answer. */
  const [confirmation, setConfirmation] = useState<{
    title: string;
    description: string;
    label: string;
    run: () => void;
  } | null>(null);
  const [syncAccountIds, setSyncAccountIds] = useState<string[]>([]);

  // Estado do configurador de fluxo
  const [accountIds, setAccounts] = useState<string[]>([]);
  const [showAccountHistory, setShowAccountHistory] = useState(false);
  const [name, setName] = useState("");
  const [when, setWhen] = useState<"now" | "schedule">("now");
  const [start, setStart] = useState("");
  const [scheduleMode, setScheduleMode] = useState<"gap" | "slots">("gap");
  const [gap, setGap] = useState(1);
  const [unit, setUnit] = useState(60);
  const [slotDraft, setSlotDraft] = useState("09:00\n12:30\n18:00\n21:00");
  const [slotTime, setSlotTime] = useState("");
  const [timeZone, setTimeZone] = useState(
    () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  );

  const supportedValuesOf = (
    Intl as typeof Intl & {
      supportedValuesOf?: (key: "timeZone") => string[];
    }
  ).supportedValuesOf;
  const zones = useMemo(
    () =>
      supportedValuesOf
        ? [...new Set(["UTC", timeZone, ...supportedValuesOf("timeZone")])].sort()
        : [timeZone],
    [supportedValuesOf, timeZone],
  );

  const [distribution, setDistribution] = useState<"all" | "split">("all");
  const [random, setRandom] = useState(true);
  const [format, setFormat] = useState<FlowInput["format"]>("auto");
  const [trialReels, setTrialReels] = useState(false);
  const [trialGraduation, setTrialGraduation] = useState<"MANUAL" | "SS_PERFORMANCE">("MANUAL");
  const [repeat, setRepeat] = useState<"once" | "loop">("once");
  const [avoidReuse, setAvoidReuse] = useState(false);
  const [batchRest, setBatchRest] = useState(false);
  const [batchSize, setBatchSize] = useState(3);
  const [restMinutes, setRestMinutes] = useState(20);

  // Legendas e recursos opcionais (apenas 1 subpainel aberto por vez)
  const [caption, setCaption] = useState("");
  const [variations, setVariations] = useState("");
  const [folderDrafts, setFolderDrafts] = useState<Record<string, string>>({});
  const [coverId, setCoverId] = useState<string | null>(null);
  const [activeTool, setActiveTool] = useState<CaptionTool>("none");

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const submitting = useRef(false);
  const activeUploadWorkers = useRef(0);
  const batchCounters = useRef({ saved: 0, errors: 0 });
  const pendingUploads = useRef<UploadJob[]>([]);
  const failedUploadJobs = useRef(new Map<number, UploadJob>());
  const uploadedOrder = useRef(new Map<string, number>());
  const nextUploadIndex = useRef(0);
  const [uploadInProgress, setUploadInProgress] = useState(false);
  const [flowId, setFlowId] = useState(() => crypto.randomUUID());

  const media = useMemo(() => query.data?.media ?? [], [query.data?.media]);
  const mediaById = useMemo(() => new Map(media.map(item => [item.id, item])), [media]);
  const prefs = query.data?.prefs;
  const flows = useMemo(() => query.data?.flows ?? [], [query.data?.flows]);
  const report = query.data?.report;
  const healthQuery = useFlowHealth(user?.id, workspace === "campaigns"
    && flows.some(flow => ["active", "paused"].includes(flow.state ?? "active")));
  const usageQuery = useQuery({
    queryKey: [...key, "usage"],
    queryFn: loadMediaUsage,
    enabled: !!user && showAccountHistory,
    staleTime: 30_000,
  });
  // Contas já usadas em outro fluxo continuam selecionáveis; o marcador serve
  // apenas para o usuário saber que o perfil está compartilhado entre fluxos.
  const occupiedAccountIds = new Set(
    flows
      .filter(flow => (flow.state ?? "active") === "active")
      .flatMap(flow => flow.settings.accountIds ?? []),
  );
  const [accountMeta, setAccountMeta] = useState<AccountMetaMap>(() =>
    loadAccountMeta(user?.id),
  );
  const [accountFolders, setAccountFolders] = useState<string[]>(() =>
    loadAccountFolders(user?.id),
  );
  useEffect(() => {
    const sync = () => {
      setAccountMeta(loadAccountMeta(user?.id));
      setAccountFolders(loadAccountFolders(user?.id));
    };
    sync();
    window.addEventListener("agonia-account-folders-updated", sync);
    return () => window.removeEventListener("agonia-account-folders-updated", sync);
  }, [user?.id]);

  useEffect(() => {
    void import("@/features/x/clean-video")
      .then((m) => m.warmVideoCleaner())
      .catch(() => {});
  }, []);

  const isTrialFlow = kind === "posts" && trialReels;

  // Reels Teste is only offered to accounts that already passed 200 followers.
  // The count comes from the daily snapshots captured by the account monitor.
  const followerCounts = query.data?.followers;
  const followersKnown = followerCounts !== undefined && followerCounts !== null;
  const eligibleAccounts = useMemo(() => {
    if (!isTrialFlow) return accounts;
    return accounts.filter((account) =>
      (followerCounts?.[account.id] ?? 0) > TRIAL_MIN_FOLLOWERS
    );
  }, [accounts, followerCounts, isTrialFlow]);
  // Switching to Reels Teste must drop accounts below the threshold so they are
  // never submitted with the flow.
  useEffect(() => {
    if (!isTrialFlow || !followerCounts) return;
    setAccounts((previous) => {
      const next = previous.filter((id) =>
        (followerCounts[id] ?? 0) > TRIAL_MIN_FOLLOWERS
      );
      return next.length === previous.length ? previous : next;
    });
  }, [isTrialFlow, followerCounts]);
  const eligibleFolderGroups = useMemo(
    () => groupAccountsByFolder(eligibleAccounts, accountMeta, accountFolders),
    [eligibleAccounts, accountMeta, accountFolders],
  );
  const appendFlow = flows.find(flow => flow.id === appendId);
  const syncFlow = flows.find(flow => flow.id === syncFlowId);
  const syncCandidates = accounts.filter(account =>
    // Adding accounts to an existing Reels Teste flow keeps the 200+ rule even
    // when the editor itself is in the standard mode.
    (!syncFlow?.settings.trialReels ||
      (followerCounts?.[account.id] ?? 0) > TRIAL_MIN_FOLLOWERS) &&
    !syncFlow?.settings.accountIds.includes(account.id) &&
    connections.some(c => c.account_id === account.id && !c.paused && !c.reconnect_required));
  const syncCandidateGroups = useMemo(
    () => groupAccountsByFolder(syncCandidates, accountMeta, accountFolders),
    [syncCandidates, accountMeta, accountFolders],
  );

  const visible = media.filter(
    (m) =>
      m.kind === kind &&
      (folder === "*" || m.folder === folder) &&
      (!isTrialFlow || /\.mp4$/i.test(m.url)),
  );
  const selectedIds = new Set(selected);
  const selectedVisible = visible.filter(m => selectedIds.has(m.id));
  const destinationFolders = [...new Set([...(prefs?.folders ?? []), ...media.map(m => m.folder).filter(Boolean)])];
  const picked = selected.flatMap(id => {
    const item = mediaById.get(id);
    return item && item.kind === kind && (!isTrialFlow || /\.mp4$/i.test(item.url)) ? [item] : [];
  });
  const selectedUsage = new Map<string, NonNullable<CampaignReport["usage"]>>();
  if (showAccountHistory && usageQuery.data) {
    const mediaIds = new Set(picked.map(item => item.id));
    for (const row of usageQuery.data) {
      if (!mediaIds.has(row.media_id)) continue;
      const usage = selectedUsage.get(row.account_id) ?? [];
      usage.push(row);
      selectedUsage.set(row.account_id, usage);
    }
  }
  const available = accountIds.filter((id) =>
    eligibleAccounts.some((account) => account.id === id) &&
    connections.some(
      (c) => c.account_id === id && !c.paused && !c.reconnect_required,
    ),
  );
  const activeAccountsCount = eligibleAccounts.filter((a) =>
    connections.some(
      (c) => c.account_id === a.id && !c.paused && !c.reconnect_required,
    ),
  ).length;

  const captionFolders = [
    ...new Set(["", ...(prefs?.folders ?? []), ...picked.map((m) => m.folder)]),
  ];
  const folderPools = Object.fromEntries(
    captionFolders.map((f) => [
      f,
      (folderDrafts[f] ?? (prefs?.folder_captions?.[f] ?? []).join("\n---\n"))
        .split("\n---\n")
        .map((v) => v.trim())
        .filter(Boolean),
    ]),
  );
  const total =
    distribution === "all" ? picked.length * available.length : picked.length;

  const inspectedMedia = inspector
    ? media.find((m) => m.id === inspector.mediaId) ?? null
    : null;

  // O tipo escolhido define qual lista aparece: fluxos normais ou Reels Teste.
  const typedFlows = useMemo(
    () =>
      flows.filter((flow) =>
        campaignType === "trial"
          ? Boolean(flow.settings.trialReels)
          : !flow.settings.trialReels
      ),
    [flows, campaignType],
  );

  const typeCounts = useMemo(() => {
    let normal = 0;
    let trial = 0;
    for (const flow of flows) {
      if (flow.settings.trialReels) trial += 1;
      else normal += 1;
    }
    return { normal, trial };
  }, [flows]);

  // Métricas globais alimentam o indicador de atenção; as métricas por tipo
  // alimentam os filtros e as ações do painel de campanhas.
  const counts = useMemo(() => countsByFlow(posts, report?.flows), [posts, report?.flows]);
  const campaignStats = useMemo(
    () => summarizeFlows(flows, counts),
    [flows, counts],
  );
  const typedStats = useMemo(
    () => summarizeFlows(typedFlows, counts),
    [typedFlows, counts],
  );

  const filteredFlows = useMemo(() => {
    const term = campaignSearch.trim().toLowerCase();
    return typedFlows.filter((flow) => {
      const state = flow.state || "active";
      if (campaignFilter === "active" && state !== "active") return false;
      if (campaignFilter === "paused" && state !== "paused") return false;
      if (
        campaignFilter === "done" &&
        state !== "completed" &&
        state !== "stopped"
      )
        return false;
      if (term && !(flow.name || "campanha sem nome").toLowerCase().includes(term))
        return false;
      return true;
    });
  }, [typedFlows, campaignFilter, campaignSearch]);

  async function perform(run: () => Promise<void>) {
    if (submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      await run();
      await cache.invalidateQueries({ queryKey: key });
    } catch (error) {
      toast.error(
        error instanceof Error ? error.message : "Não foi possível concluir.",
      );
    } finally {
      submitting.current = false;
      setBusy(false);
      setProgress("");
    }
  }

  function moveSelectedMedia(destination: string) {
    const targets = selectedVisible.map(m => m.id);
    if (!targets.length || busy || uploadInProgress) return;
    void perform(async () => {
      const moved: string[] = [];
      let failed = 0;
      for (let offset = 0; offset < targets.length; offset += 4) {
        const batch = targets.slice(offset, offset + 4);
        const results = await Promise.allSettled(batch.map(id => setMedia(id, { folder: destination })));
        results.forEach((result, index) => {
          if (result.status === "fulfilled") moved.push(batch[index]);
          else failed++;
        });
      }
      cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(key, previous => previous ? {
        ...previous, media: previous.media.map(m => moved.includes(m.id) ? { ...m, folder: destination } : m),
      } : previous);
      setSelected(previous => previous.filter(id => !moved.includes(id)));
      if (moved.length) toast.success(`${moved.length} mídia(s) movida(s) para ${destination || "Sem pasta"}.`);
      if (failed) toast.error(`${failed} mídia(s) não foram movidas. Elas continuam selecionadas para tentar novamente.`);
    });
  }

  function confirmDeleteMedia() {
    const targets = mediaToDelete;
    if (!user || !targets.length || uploadInProgress) return;
    void perform(async () => {
      setDeleteProgress(0);
      const deleted = new Set<string>();
      const failures: string[] = [];
      for (const [index, target] of targets.entries()) {
        try {
          await deleteMedia(target.id, target.url, user.id);
          deleted.add(target.id);
        } catch (error) {
          failures.push(error instanceof Error ? error.message : "Não foi possível excluir esta mídia.");
        }
        setDeleteProgress(index + 1);
      }
      cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(key, previous => previous ? {
        ...previous, media: previous.media.filter(item => !deleted.has(item.id)),
      } : previous);
      setSelected(current => current.filter(id => !deleted.has(id)));
      if (inspector && deleted.has(inspector.mediaId)) setInspector(null);
      setMediaToDelete([]);
      if (deleted.size) toast.success(`${deleted.size} mídia(s) excluída(s).`);
      if (failures.length) toast.error(`${failures.length} mídia(s) não foram excluídas e permanecem na biblioteca. ${failures[0]}`);
    });
  }

  async function upload(files: File[], target: Media["kind"] = kind, sourceUrl?: string) {
    if (!user || (!files.length && !sourceUrl) || submitting.current) return;
    if (target === "cover" && (files.length !== 1 || !files[0].type.startsWith("image/"))) {
      toast.error("Escolha uma imagem JPG ou PNG para a capa.");
      return;
    }
    const rawSources: UploadSource[] = sourceUrl
      ? [{ reelUrl: sourceUrl }]
      : files.map(file => ({ file }));
    const jobs = rawSources.map(source => ({
      ...source,
      name: source.file?.name ?? `Reel ${parseReelUrl(source.reelUrl).shortcode}`,
      userId: user.id,
      kind: target,
      folder: folder === "*" ? "" : folder,
      index: nextUploadIndex.current++,
    }));
    // Start images first without changing the order selected by the user.
    await enqueueUploads(jobs.sort((a,b) =>
      Number(Boolean(b.file?.type.startsWith("image/"))) - Number(Boolean(a.file?.type.startsWith("image/")))));
  }

  async function enqueueUploads(jobs: UploadJob[]) {
    const fresh = !activeUploadWorkers.current && !pendingUploads.current.length && !failedUploadJobs.current.size;
    if (fresh) uploadedOrder.current.clear();
    pendingUploads.current.push(...jobs);
    const files = jobs.flatMap(job => job.file ? [job.file] : []);
    if (files.length) setChosenFiles(previous => [...previous, ...files]);
    const queued = new Map(jobs.map(job => [job.index, {
      index: job.index, name: job.name, status: "pending" as const, message: "Na fila",
    }]));
    setUploadItems(previous => [
      ...(fresh ? [] : previous.filter(item => !queued.has(item.index))),
      ...queued.values(),
    ].sort((a,b) => a.index - b.index));
    unlockAudio();
    setUploadInProgress(true);
    const FLOW_UPLOAD_CONCURRENCY = 3;
    const noopProgress = () => {};

    async function runUploadWorker() {
      activeUploadWorkers.current += 1;
      try {
        while (pendingUploads.current.length > 0) {
          const job = pendingUploads.current.shift()!;
          try {
            if (job.reelUrl) {
              setUploadItems(previous => previous.map(entry => entry.index === job.index
                ? { ...entry, status: "processing", message: "Baixando Reel do Instagram…" } : entry));
            }
            const file = job.file ?? await importReelFile(job.reelUrl!);
            const result = await addMedia(
              [file], job.userId, job.kind, job.folder, noopProgress,
              {
                onItem: item => setUploadItems(previous => {
                  const idx = previous.findIndex(entry => entry.index === job.index);
                  if (idx === -1) return previous;
                  const existing = previous[idx];
                  if (existing.status === item.status && existing.message === item.message) {
                    return previous;
                  }
                  const next = previous.slice();
                  next[idx] = { ...item, index: job.index };
                  return next;
                }),
                onSaved: saved => {
                  if (saved.url.endsWith(".mp4")) playConfirmation("uploaded");
                  cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(key, previous =>
                    previous ? { ...previous, media: [...previous.media.filter(m => m.id !== saved.id), saved] } : previous,
                  );
                  if (job.kind === "cover") setCoverId(saved.id);
                },
              },
            );
            batchCounters.current.saved += result.ids.length;
            batchCounters.current.errors += result.errors.length;
            if (result.errors.length > 0) {
              failedUploadJobs.current.set(job.index, job);
            } else {
              failedUploadJobs.current.delete(job.index);
            }
            if (job.kind !== "cover" && result.ids.length > 0) {
              for (const id of result.ids) uploadedOrder.current.set(id, job.index);
              // A slow upload or retry may complete after later videos.
              const laterIds = new Set([...uploadedOrder.current]
                .filter(([, index]) => index > job.index).map(([id]) => id));
              setSelected(previous => {
                const next = previous.filter(id => !result.ids.includes(id));
                const before = next.findIndex(id => laterIds.has(id));
                next.splice(before < 0 ? next.length : before, 0, ...result.ids);
                return next;
              });
            }
          } catch (error) {
            batchCounters.current.errors += 1;
            failedUploadJobs.current.set(job.index, job);
            const message = error instanceof Error ? error.message : "Não foi possível processar o arquivo.";
            setUploadItems(previous => previous.map(entry => entry.index === job.index
              ? { ...entry, status: "error", message } : entry));
          } finally {
            // Release previews as each file leaves the queue instead of holding the whole batch.
            if (job.file) setChosenFiles(previous => previous.filter(file => file !== job.file));
          }
        }
      } finally {
        activeUploadWorkers.current -= 1;
        if (pendingUploads.current.length > 0 && activeUploadWorkers.current < FLOW_UPLOAD_CONCURRENCY) {
          void runUploadWorker();
        } else if (activeUploadWorkers.current === 0 && pendingUploads.current.length === 0) {
          const { saved, errors } = batchCounters.current;
          batchCounters.current = { saved: 0, errors: 0 };
          if (saved) toast.success(`${saved} mídia(s) pronta(s) para publicar.`);
          if (errors) toast.error(`${errors} arquivo(s) não foram enviados. Confira os detalhes na lista.`);
          setUploadInProgress(false);
          setProgress("");
          void cache.invalidateQueries({ queryKey: key });
        }
      }
    }

    const needed = Math.min(
      FLOW_UPLOAD_CONCURRENCY - activeUploadWorkers.current,
      pendingUploads.current.length,
    );
    if (needed <= 0) return;
    await Promise.all(Array.from({ length: needed }, () => runUploadWorker()));
  }

  function retryFailedUpload(targetIndex?: number) {
    if (!user || uploadInProgress || submitting.current || activeUploadWorkers.current) return;
    const retry = [...failedUploadJobs.current.values()].filter(job =>
      job.userId === user.id && (targetIndex === undefined || job.index === targetIndex));
    // Keep failed entries until success. Retrying one must not clear the rest.
    if (retry.length) void enqueueUploads(retry);
  }

  function readSlots(draft: string) {
    return draft
      .split(/[\n,;]+/)
      .map((slot) => slot.trim())
      .filter(Boolean);
  }

  function normalizedSlots(draft: string) {
    return parseSlots(readSlots(draft)).map(
      (minutes) =>
        `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`,
    );
  }

  const parsedSlotTags = readSlots(slotDraft);
  const slotWarning = scheduleMode !== "slots" ? "" : slotTime
    ? "Clique em Adicionar para incluir o horário digitado ou limpe o campo."
    : (() => {
      try {
        parseSlots(parsedSlotTags);
        return "";
      } catch {
        return "Informe de 1 a 24 horários HH:MM, sem repetir e com pelo menos 3 minutos entre eles.";
      }
    })();

  function addSlotChip(value: string) {
    const clean = value.trim();
    if (!clean) return;
    const next = [...new Set([...parsedSlotTags, clean])].sort();
    setSlotDraft(next.join("\n"));
    setSlotTime("");
  }

  function removeSlotChip(value: string) {
    const next = parsedSlotTags.filter((item) => item !== value);
    setSlotDraft(next.join("\n"));
  }

  function reuseFlow(flow: Flow) {
    const s = flow.settings;
    const targetKind = s.kind === "stories" ? "stories" : "posts";
    setKind(targetKind);
    setFolder("*");
    setSlotTime("");
    setFolderDrafts(Object.fromEntries(Object.entries(s.folderCaptions ?? {})
      .map(([folder, captions]) => [folder, captions.join("\n---\n")])));
    setName(flow.name || "");
    setSelected(
      (s.mediaIds ?? []).filter((id) =>
        mediaById.get(id)?.kind === targetKind,
      ),
    );
    setAccounts(
      (s.accountIds ?? []).filter((id) => accounts.some((a) => a.id === id)),
    );
    setDistribution(s.distribution ?? "all");
    setRandom(s.random ?? true);
    setFormat(s.trialReels ? "Reel" : (s.format ?? "auto"));
    setTrialReels(Boolean(s.trialReels));
    setTrialGraduation(s.trialGraduation === "SS_PERFORMANCE" ? "SS_PERFORMANCE" : "MANUAL");
    setCaption(s.caption ?? "");
    setVariations((s.variations ?? []).join("\n---\n"));

    if (s.schedule === "slots" && s.slots?.length) {
      setScheduleMode("slots");
      setSlotDraft(s.slots.join("\n"));
      if (s.timeZone) setTimeZone(s.timeZone);
    } else {
      setScheduleMode("gap");
      if (s.gapMinutes && s.gapMinutes >= 60 && s.gapMinutes % 60 === 0) {
        setUnit(60);
        setGap(s.gapMinutes / 60);
      } else {
        setUnit(1);
        setGap(s.gapMinutes || 60);
      }
    }

    setRepeat(s.repeat ?? "once");
    const hasRest = Boolean(
      s.restMinutes && s.restMinutes > 0 && s.batchSize && s.batchSize <= 500,
    );
    setBatchRest(hasRest);
    if (hasRest) {
      setBatchSize(s.batchSize ?? 3);
      setRestMinutes(s.restMinutes ?? 20);
    }
    setAvoidReuse(s.avoidReuse ?? false);
    setCoverId(media.find(m => m.id === s.coverId && m.kind === "cover")?.id ?? null);
    setWhen("now");
    setStart("");
    setActiveTool("none");
    setFlowId(crypto.randomUUID());
    setWorkspace("composer");
    toast.success("Configurações carregadas no editor.");
  }

  const startMs = flowStartMs(start, scheduleMode === "slots" ? timeZone : undefined);

  function submit() {
    unlockAudio();
    void perform(async () => {
      if (!picked.length || !available.length)
        throw new Error(
          isTrialFlow
            ? "Selecione ao menos uma conta com mais de 200 seguidores e um vídeo MP4 para Reels Teste."
            : "Selecione ao menos uma conta ativa e uma mídia.",
        );
      if (uploadInProgress || activeUploadWorkers.current || pendingUploads.current.length)
        throw new Error("Aguarde a conclusão dos uploads antes de criar o fluxo.");
      if (selected.some(id => !mediaById.has(id))) {
        setSelected(previous => previous.filter(id => mediaById.has(id)));
        throw new Error("Uma mídia selecionada não está mais disponível e foi retirada. Revise os arquivos antes de continuar.");
      }
      if (available.length !== accountIds.length)
        throw new Error("Uma conta selecionada ficou indisponível. Revise as contas do fluxo.");
      if (new Set(picked.map(m => m.url)).size !== picked.length)
        throw new Error("O mesmo arquivo foi selecionado mais de uma vez. Revise as mídias.");
      const videoCount = picked.filter(m => /\.mp4$/i.test(m.url)).length;
      if (kind === "posts" && format === "Reel" && videoCount !== picked.length)
        throw new Error("Para publicar como Reel, selecione apenas vídeos MP4.");
      if (kind === "posts" && format === "Feed" && videoCount)
        throw new Error("Para publicar no Feed, selecione apenas imagens JPEG.");
      const reelCover = kind === "posts" && videoCount ? coverId : null;
      if (reelCover && !media.some(m => m.id === reelCover && m.kind === "cover"))
        throw new Error("A capa selecionada não está mais disponível. Revise a capa do Reel.");
      let slotList: string[] | null = null;
      if (scheduleMode === "slots") {
        if (slotWarning) throw new Error(slotWarning);
        try {
          slotList = normalizedSlots(slotDraft);
        } catch {
          throw new Error(
            "Informe de 1 a 24 horários HH:MM, sem repetir e com pelo menos 3 minutos entre eles.",
          );
        }
        if (!isValidTimeZone(timeZone))
          throw new Error("Escolha um fuso horário válido.");
      } else if (gap * unit < 3 || !Number.isFinite(gap * unit)) {
        throw new Error("O intervalo mínimo é de 3 minutos.");
      }
      if (when === "schedule" && (!Number.isFinite(startMs) || startMs <= Date.now()))
        throw new Error("Escolha uma data futura.");
      const selectedFolders = new Set(picked.map(item => item.folder));
      const input: FlowInput = {
        id: flowId,
        name,
        accountIds: available,
        mediaIds: picked.map((m) => m.id),
        gapMinutes: scheduleMode === "slots" ? 3 : gap * unit,
        gapPostDelay: true,
        random,
        distribution,
        format: isTrialFlow ? "Reel" : format,
        kind,
        caption,
        variations: variations
          .split("\n---\n")
          .map((v) => v.trim())
          .filter(Boolean),
        startAt: when === "schedule" ? new Date(startMs).toISOString() : null,
        coverId: reelCover,
        ...(isTrialFlow ? { trialReels: true, trialGraduation } : {}),
        ...(slotList
          ? { schedule: "slots" as const, slots: slotList, timeZone }
          : {}),
        repeat,
        batchSize: batchRest ? batchSize : 500,
        restMinutes: batchRest ? restMinutes : 0,
        avoidReuse,
        folderCaptions: Object.fromEntries(Object.entries(folderPools)
          .filter(([folder, captions]) => selectedFolders.has(folder) && captions.length > 0)),
      };
      await createFlow(input);
      setFlowId(crypto.randomUUID());
      setSelected([]);
      setName("");
      playConfirmation("scheduled");
      toast.success(
        when === "schedule"
          ? "Fluxo agendado."
          : "Fluxo enviado à fila. A publicação começa no próximo ciclo.",
      );
      await onCreated();
    });
  }

  function nextSlotPreview() {
    if (scheduleMode !== "slots" || !picked.length) return [];
    try {
      const now = Date.now();
      const from = when === "schedule" ? startMs : now + 1;
      if (!Number.isFinite(from) || from <= now) return [];
      return slotInstants(
        Math.min(3, picked.length),
        from,
        parseSlots(readSlots(slotDraft)),
        timeZone,
        {
          batch: batchRest ? batchSize : 500,
          restMs: batchRest ? restMinutes * 60000 : 0,
        },
      ).map((ms) => new Date(ms).toLocaleString("pt-BR", { timeZone }));
    } catch {
      return [];
    }
  }
  const slotPreview = nextSlotPreview();

  function toggleCaptionTool(tool: Exclude<CaptionTool, "none">) {
    setActiveTool((current) => (current === tool ? "none" : tool));
  }

  async function updateCampaigns(targets: Flow[], action: "cancel" | "delete") {
    const run = action === "cancel" ? cancelFlow : deleteFlow;
    let failed = 0;
    for (const flow of targets) {
      try {
        await run(flow.id);
      } catch {
        failed++;
      }
    }
    await onCreated();
    if (failed) {
      toast.error(`Não foi possível confirmar a operação em ${failed} de ${targets.length} campanha(s). Confira a lista atualizada.`);
    } else {
      toast.success(action === "cancel" ? "Todos os fluxos ativos foram cancelados." : "Fluxos encerrados apagados.");
    }
  }

  const flowLabel = (id: string) => {
    const name = flows.find((flow) => flow.id === id)?.name;
    return name ? `o fluxo “${name}”` : "este fluxo";
  };

  function handleCancelFlow(flowIdToCancel: string) {
    setConfirmation({
      title: `Cancelar ${flowLabel(flowIdToCancel)}?`,
      description: "Os envios pendentes serão interrompidos e um fluxo cancelado não pode ser retomado. O que já foi publicado continua no Instagram.",
      label: "Cancelar fluxo",
      run: () => cancelNow(flowIdToCancel),
    });
  }

  function handleDeleteFlow(flowIdToDelete: string) {
    setConfirmation({
      title: `Apagar ${flowLabel(flowIdToDelete)}?`,
      description: "O fluxo sai da lista e os envios pendentes são cancelados. O que já foi publicado continua no Instagram. Não é possível desfazer.",
      label: "Apagar fluxo",
      run: () => deleteNow(flowIdToDelete),
    });
  }

  function cancelNow(flowIdToCancel: string) {
    void perform(async () => {
      await cancelFlow(flowIdToCancel);
      cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(
        key,
        (previous) =>
          previous
            ? {
                ...previous,
                flows: previous.flows.map((f) =>
                  f.id === flowIdToCancel ? { ...f, state: "stopped" } : f,
                ),
                report: previous.report
                  ? {
                      ...previous.report,
                      flows: previous.report.flows.map((rf) =>
                        rf.id === flowIdToCancel ? { ...rf, pending: 0 } : rf,
                      ),
                    }
                  : null,
              }
            : previous,
      );
      await onCreated();
      toast.success("Fluxo cancelado e envios pendentes interrompidos.");
    });
  }

  function deleteNow(flowIdToDelete: string) {
    void perform(async () => {
      await deleteFlow(flowIdToDelete);
      cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(
        key,
        (previous) =>
          previous
            ? {
                ...previous,
                flows: previous.flows.filter((f) => f.id !== flowIdToDelete),
                report: previous.report
                  ? {
                      ...previous.report,
                      flows: previous.report.flows.filter(
                        (rf) => rf.id !== flowIdToDelete,
                      ),
                    }
                  : null,
              }
            : previous,
      );
      await onCreated();
      toast.success("Fluxo apagado com sucesso.");
    });
  }

  if (query.isLoading)
    return (
      <p role="status" className="py-8 text-center text-xs text-muted-foreground">
        Carregando seus Fluxos…
      </p>
    );

  if (query.isError)
    return (
      <div
        role="alert"
        className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] border border-border bg-card p-4"
      >
        <p className="text-xs text-foreground">{query.error.message}</p>
        <Button size="sm" variant="outline" onClick={() => void query.refetch()}>
          Tentar novamente
        </Button>
      </div>
    );

  function appendButton(flow: Flow) {
    if (flow.state !== "active") return null;
    return <Button size="sm" variant="outline" disabled={busy || uploadInProgress}
      className="h-8 text-xs" onClick={() => setAppendId(flow.id)}>
      <Plus size={13} className="mr-1.5" />Adicionar mídias
    </Button>;
  }

  const customFolderEmpty =
    folder !== "*" &&
    folder !== "" &&
    !media.some((m) => m.folder === folder);

  return (
    <div className="ig-flows">
      <AlertDialog open={!!confirmation} onOpenChange={(open) => { if (!open) setConfirmation(null); }}>
        <AlertDialogContent className="w-[calc(100%_-_2rem)] rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirmation?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => confirmation?.run()}
            >
              {confirmation?.label}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {appendFlow && user && <AppendFlowMediaDialog key={appendFlow.id} flow={appendFlow} userId={user.id}
        library={media} onClose={() => setAppendId(null)}
        onUploaded={items => {
          cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(key, previous => {
            if (!previous) return previous;
            const saved = new Map(previous.media.map(item => [item.id,item]));
            for (const item of items) saved.set(item.id,item);
            return { ...previous, media: [...saved.values()] };
          });
        }}
        onChanged={() => {
          void query.refetch();
          void onCreated();
        }}
      />}
      {sharing && user && <FlowSharingDialog target={sharing === "join" ? null : sharing} userId={user.id}
        onClose={() => setSharing(null)} onChanged={() => {
          void query.refetch();
          void cache.invalidateQueries({ queryKey: ["ig-shared-flow-progress", user.id] });
          void onCreated();
        }} />}
      {user && (
        <SharedFlowProgress
          userId={user.id}
          onChanged={() => {
            void query.refetch();
            void onCreated();
          }}
        />
      )}
      <Dialog open={!!syncFlowId} onOpenChange={open => { if (!open && !busy) setSyncFlowId(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Conectar conta ao fluxo</DialogTitle>
            <DialogDescription>{syncFlow?.settings.distribution === "split"
              ? "Neste fluxo os vídeos são divididos entre as contas. As selecionadas assumem parte dos vídeos que ainda não começaram, sem repetir nenhum, a partir do segundo horário previsto. As postagens já concluídas não serão repetidas."
              : "As contas selecionadas entram na campanha, pulam sempre a próxima postagem e começam na seguinte, nos horários do fluxo. As contas já conectadas continuam normalmente. As postagens já concluídas não serão repetidas."}</DialogDescription>
          </DialogHeader>
          {syncCandidates.length > 0 && (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-muted-foreground">
                {syncAccountIds.length} de {syncCandidates.length} conta(s) selecionada(s)
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={busy}
                  className="ig-ghost-action"
                  onClick={() =>
                    setSyncAccountIds(
                      syncAccountIds.length === syncCandidates.length
                        ? []
                        : syncCandidates.map((a) => a.id),
                    )
                  }
                >
                  {syncAccountIds.length === syncCandidates.length
                    ? "Desmarcar todas"
                    : "Selecionar todas"}
                </button>
              </div>
            </div>
          )}
          <div className="max-h-72 space-y-3 overflow-y-auto">
            {syncCandidateGroups.map((group) => {
              const groupIds = group.accounts.map((a) => a.id);
              const selectedInGroup = groupIds.filter((id) =>
                syncAccountIds.includes(id),
              ).length;
              const allInGroupSelected =
                groupIds.length > 0 && selectedInGroup === groupIds.length;
              return (
                <div
                  key={group.folder || "__unassigned__"}
                  className="space-y-1.5 rounded-lg border border-border/70 p-2.5"
                >
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="flex items-center gap-1.5 font-medium">
                      <Folder size={13} aria-hidden="true" />
                      {group.label} ({selectedInGroup}/{groupIds.length})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      className="ig-ghost-action"
                      onClick={() =>
                        setSyncAccountIds((prev) =>
                          allInGroupSelected
                            ? prev.filter((id) => !groupIds.includes(id))
                            : [...new Set([...prev, ...groupIds])],
                        )
                      }
                    >
                      {allInGroupSelected ? "Desmarcar pasta" : "Selecionar pasta"}
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {group.accounts.map((account) => (
                      <label
                        key={account.id}
                        className="flex items-center gap-2 rounded-md border border-border p-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          checked={syncAccountIds.includes(account.id)}
                          disabled={busy}
                          onChange={(e) =>
                            setSyncAccountIds((previous) =>
                              e.target.checked
                                ? [...previous, account.id]
                                : previous.filter((id) => id !== account.id),
                            )
                          }
                        />
                        @{account.username}
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
            {!syncCandidates.length && <p className="text-sm text-muted-foreground">Não há novas contas disponíveis. Conecte uma conta do Instagram para adicioná-la aqui.</p>}
          </div>
          <Button disabled={busy || !syncAccountIds.length || syncFlow?.state !== "active"} onClick={() => {
            if (!syncFlowId) return;
            void perform(async () => {
              if (syncAccountIds.some(id => !syncCandidates.some(account => account.id === id)))
                throw new Error("As contas disponíveis mudaram. Revise a seleção antes de sincronizar.");
              const result = await addFlowAccounts(syncFlowId, syncAccountIds);
              await onCreated();
              setSyncFlowId(null);
              setSyncAccountIds([]);
              if (!result.added) toast.info("Essas contas já estavam no fluxo.");
              else if (!result.queued && syncFlow?.settings.repeat !== "loop")
                toast.info("Contas conectadas. Não restam postagens após o horário de entrada.");
              else if (!result.queued)
                toast.info("Contas conectadas. Elas recebem vídeos a partir do próximo ciclo.");
              else toast.success("Contas conectadas. Elas começam após a próxima postagem.");
            });
          }}>Sincronizar contas</Button>
        </DialogContent>
      </Dialog>
      {/* Modal de Inspeção Individual da Mídia (Prévia + Pasta + Legenda Individual) */}
      <Dialog
        open={!!inspector}
        onOpenChange={(open) => {
          if (!open) setInspector(null);
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold">
              Detalhes da mídia
            </DialogTitle>
            <DialogDescription className="sr-only">
              Confira a prévia e edite a pasta ou a legenda desta mídia.
            </DialogDescription>
          </DialogHeader>
          {inspector && (
            <div className="space-y-4">
              <div className="overflow-hidden rounded-[10px] border border-border bg-background">
                {inspector.video ? (
                  <video
                    src={inspector.url}
                    controls
                    className="max-h-[52vh] w-full object-contain"
                  />
                ) : (
                  <img
                    src={inspector.url}
                    alt="Mídia selecionada para publicação"
                    className="max-h-[52vh] w-full object-contain"
                  />
                )}
              </div>

              {inspectedMedia && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label
                      htmlFor="inspector-folder"
                      className="text-xs text-muted-foreground"
                    >
                      Pasta
                    </Label>
                    <select
                      id="inspector-folder"
                      aria-label="Pasta desta mídia"
                      className={`${selectField} w-48`}
                      value={inspectedMedia.folder}
                      disabled={busy}
                      onChange={(e) => {
                        const targetFolder = e.target.value;
                        void perform(() =>
                          setMedia(inspectedMedia.id, { folder: targetFolder }),
                        );
                      }}
                    >
                      <option value="">Sem pasta</option>
                      {prefs?.folders.map((f) => (
                        <option key={f} value={f}>
                          {f}
                        </option>
                      ))}
                    </select>
                  </div>

                  {inspectedMedia.kind === "posts" && (
                    <div className="space-y-1.5">
                      <Label
                        htmlFor="inspector-caption"
                        className="text-xs text-muted-foreground"
                      >
                        Legenda individual (sobrepõe a legenda padrão)
                      </Label>
                      <Textarea
                        id="inspector-caption"
                        rows={2}
                        maxLength={2200}
                        className="text-xs"
                        placeholder="Opcional para esta mídia…"
                        value={inspector.captionDraft}
                        onChange={(e) =>
                          setInspector((prev) =>
                            prev
                              ? { ...prev, captionDraft: e.target.value }
                              : prev,
                          )
                        }
                      />
                      <div className="flex justify-end">
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={
                            busy ||
                            inspector.captionDraft === inspectedMedia.caption
                          }
                          onClick={() =>
                            void perform(async () => {
                              await setMedia(inspectedMedia.id, {
                                caption: inspector.captionDraft,
                              });
                              toast.success("Legenda salva.");
                            })
                          }
                        >
                          Salvar legenda
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={mediaToDelete.length > 0}
        onOpenChange={(open) => {
          if (!open && !busy) setMediaToDelete([]);
        }}
      >
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="text-sm font-semibold">
              {mediaToDelete.length > 1 ? `Excluir ${mediaToDelete.length} mídias selecionadas?` : "Excluir mídia?"}
            </DialogTitle>
          </DialogHeader>
          <DialogDescription className="text-xs text-muted-foreground">
            {mediaToDelete.length > 1 ? "Os arquivos selecionados serão removidos permanentemente." : "O arquivo será removido permanentemente."}
            {" "}Mídias usadas em fluxos, postagens ou rascunhos serão preservadas até
            que eles sejam concluídos ou cancelados. As demais serão excluídas.
          </DialogDescription>
          {busy && <p role="status" className="text-xs">Excluindo {deleteProgress} de {mediaToDelete.length} mídia(s)…</p>}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setMediaToDelete([])}
            >
              Cancelar
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={busy || uploadInProgress}
              onClick={confirmDeleteMedia}
            >
              {busy ? "Excluindo…" : mediaToDelete.length > 1 ? "Excluir mídias selecionadas" : "Excluir mídia"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* BARRA SUPERIOR DE CONTEXTO: Separa Criação vs. Monitoramento */}
      <div className="ig-flows-topbar">
        <div className="ig-segmented-tabs" aria-label="Área do Modo Fluxo">
          <button
            type="button"
            aria-pressed={workspace === "composer"}
            onClick={() => setWorkspace("composer")}
            className={`ig-tab-pill ${workspace === "composer" ? "is-active" : ""}`}
          >
            Novo fluxo
          </button>
          <button
            type="button"
            aria-pressed={workspace === "campaigns"}
            onClick={() => setWorkspace("campaigns")}
            className={`ig-tab-pill ${workspace === "campaigns" ? "is-active" : ""}`}
          >
            <span>Campanhas ({flows.length})</span>
            {campaignStats.needsAttention > 0 && (
              <span
                className="ig-attention-dot"
                title="Há campanhas que precisam de revisão"
              />
            )}
          </button>
        </div>

        <Button size="sm" variant="outline" className="ig-flows-join" onClick={() => setSharing("join")}>Participar com código</Button>

        {workspace === "composer" ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void query.refetch()}
              aria-label="Atualizar biblioteca"
              className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw size={14} />
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  aria-label="Selecionar tipo de fluxo"
                >
                  {campaignType === "trial" ? "Reels Teste" : "Fluxos normais"}
                  <ChevronDown size={13} className="ml-1.5" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem onSelect={() => setCampaignType("normal")}>
                  <Check
                    size={14}
                    aria-hidden="true"
                    className={campaignType === "normal" ? "opacity-100" : "opacity-0"}
                  />
                  Fluxos normais ({typeCounts.normal})
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setCampaignType("trial")}>
                  <Check
                    size={14}
                    aria-hidden="true"
                    className={campaignType === "trial" ? "opacity-100" : "opacity-0"}
                  />
                  Reels Teste ({typeCounts.trial})
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <div className="ig-segmented-tabs" aria-label="Filtro de campanhas">
              {(
                [
                  ["all", "Todas"],
                  ["active", `Ativas (${typedStats.active})`],
                  ["paused", `Pausadas (${typedStats.paused})`],
                  ["done", `Concluídas (${typedStats.done})`],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  aria-pressed={campaignFilter === id}
                  onClick={() => setCampaignFilter(id)}
                  className={`ig-tab-pill ${campaignFilter === id ? "is-active" : ""}`}
                >
                  {label}
                </button>
              ))}
            </div>
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => {
                void query.refetch();
                void onCreated();
              }}
              aria-label="Atualizar fluxos"
              className="h-8 w-8 p-0 text-muted-foreground hover:text-foreground"
            >
              <RefreshCw size={14} />
            </Button>
          </div>
        )}
      </div>

      {/* Aviso enxuto de atenção apenas quando alguma campanha pausou com erro */}
      {workspace === "composer" && campaignStats.needsAttention > 0 && (
        <div className="ig-attention-banner" role="status">
          <div className="flex items-center gap-2 text-xs text-foreground">
            <AlertTriangle size={14} className="shrink-0 text-warning" />
            <span>
              {campaignStats.needsAttention} campanha(s) com itens para revisão.
            </span>
          </div>
          <button
            type="button"
            className="text-xs font-medium text-foreground underline underline-offset-2"
            onClick={() => setWorkspace("campaigns")}
          >
            Ver campanhas
          </button>
        </div>
      )}

      {/* ====================================================================
          WORKSPACE 1: NOVO FLUXO (Biblioteca limpa + Configurador flat)
          ==================================================================== */}
      {workspace === "composer" && (
        <div className="ig-flows-workspace">
          {/* PAINEL ESQUERDO: BIBLIOTECA DE MÍDIAS */}
          <section
            className={`operation-panel ig-panel ig-library-panel ${dragOver ? "is-dragover" : ""}`}
            aria-labelledby="ig-library-heading"
            onDragOver={(e) => {
              e.preventDefault();
              if (!dragOver) setDragOver(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                setDragOver(false);
              }
            }}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (!busy && e.dataTransfer.files.length) {
                void upload(Array.from(e.dataTransfer.files));
              }
            }}
          >
            {/* Cabeçalho da biblioteca + botão direto de upload */}
            <div className="ig-panel-head">
              <div className="flex flex-wrap items-baseline gap-2">
                <h2 id="ig-library-heading">Biblioteca de mídias</h2>
                <Button size="sm" variant="outline" onClick={() => setLibrarySharing(true)}>Compartilhar por @</Button>
                <details className="avanca-secondary-actions"><summary>Organizar</summary><div className="avanca-secondary-menu"><Button size="sm" variant="outline" disabled={busy || uploadInProgress} onClick={() => setDuplicateCleanup(true)}>Remover repetidos</Button></div></details>
                {duplicateCleanup && user && <DuplicateMediaDialog userId={user.id} onClose={() => setDuplicateCleanup(false)} onDeleted={(ids) => {
                  const deleted = new Set(ids);
                  cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(key, previous => previous ? { ...previous, media: previous.media.filter(item => !deleted.has(item.id)) } : previous);
                  setSelected(previous => previous.filter(id => !deleted.has(id)));
                  if (coverId && deleted.has(coverId)) setCoverId(null);
                  if (inspector && deleted.has(inspector.mediaId)) setInspector(null);
                  void cache.invalidateQueries({ queryKey: key });
                }} />}
                {librarySharing && user && <LibrarySharingDialog userId={user.id} onClose={() => setLibrarySharing(false)} onChanged={() => { void cache.invalidateQueries({ queryKey: key }); }} />}

              </div>

              <div className="flex items-center gap-1.5">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button
                      type="button"
                      disabled={busy}
                      className="ig-folder-picker-btn"
                      aria-label="Selecionar pasta"
                      title="Selecionar pasta"
                    >
                      <Folder size={13} className="text-muted-foreground shrink-0" />
                      <span className="truncate max-w-[130px]">
                        {folder === "*"
                          ? "Todas as pastas"
                          : folder === ""
                            ? "Sem pasta"
                            : folder}
                      </span>
                      <ChevronDown size={12} className="opacity-60 shrink-0" />
                    </button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="w-52 border-white/10 bg-[#12131a] p-1.5 text-foreground shadow-xl"
                  >
                    <div className="px-2 py-1 text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
                      Filtrar por pasta
                    </div>
                    <DropdownMenuItem
                      onSelect={() => setFolder("*")}
                      onClick={() => setFolder("*")}
                      className={`flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs ${folder === "*" ? "bg-white/10 font-semibold text-white" : "text-muted-foreground hover:text-white"}`}
                    >
                      <div className="flex items-center gap-2">
                        <Folder size={13} />
                        <span>Todas as pastas</span>
                      </div>
                      {folder === "*" && <Check size={13} className="text-emerald-400" />}
                    </DropdownMenuItem>

                    <DropdownMenuItem
                      onSelect={() => setFolder("")}
                      onClick={() => setFolder("")}
                      className={`flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs ${folder === "" ? "bg-white/10 font-semibold text-white" : "text-muted-foreground hover:text-white"}`}
                    >
                      <div className="flex items-center gap-2">
                        <Folder size={13} />
                        <span>Sem pasta</span>
                      </div>
                      {folder === "" && <Check size={13} className="text-emerald-400" />}
                    </DropdownMenuItem>

                    {prefs?.folders && prefs.folders.length > 0 && (
                      <DropdownMenuSeparator className="my-1 bg-white/10" />
                    )}

                    {prefs?.folders.map((f) => (
                      <DropdownMenuItem
                        key={f}
                        onSelect={() => setFolder(f)}
                        onClick={() => setFolder(f)}
                        className={`group flex cursor-pointer items-center justify-between rounded-md px-2 py-1.5 text-xs ${folder === f ? "bg-white/10 font-semibold text-white" : "text-muted-foreground hover:text-white"}`}
                      >
                        <div className="flex items-center gap-2 truncate">
                          <Folder size={13} />
                          <span className="truncate">{f}</span>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            title={`Editar nome da pasta "${f}"`}
                            aria-label={`Editar nome da pasta "${f}"`}
                            onPointerDown={(e) => e.stopPropagation()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setEditingFolder(f);
                              setEditFolderName(f);
                              setEditFolderError("");
                            }}
                            className="rounded p-1 text-muted-foreground transition hover:bg-white/15 hover:text-white"
                          >
                            <Pencil size={11} />
                          </button>
                          {folder === f && (
                            <Check size={13} className="shrink-0 text-emerald-400" />
                          )}
                        </div>
                      </DropdownMenuItem>
                    ))}

                    <DropdownMenuSeparator className="my-1 bg-white/10" />

                    <DropdownMenuItem
                      onSelect={() => setAddingFolder(true)}
                      onClick={() => setAddingFolder(true)}
                      className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-white"
                    >
                      <FolderPlus size={13} />
                      <span>Nova pasta…</span>
                    </DropdownMenuItem>

                    {prefs && folder !== "*" && folder !== "" && (
                      <DropdownMenuItem
                        onSelect={() => {
                          setEditingFolder(folder);
                          setEditFolderName(folder);
                          setEditFolderError("");
                        }}
                        onClick={() => {
                          setEditingFolder(folder);
                          setEditFolderName(folder);
                          setEditFolderError("");
                        }}
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground hover:text-white"
                      >
                        <Pencil size={13} />
                        <span>Editar nome da pasta</span>
                      </DropdownMenuItem>
                    )}

                    {customFolderEmpty && prefs && folder !== "*" && folder !== "" && (
                      <DropdownMenuItem
                        onClick={() =>
                          void perform(async () => {
                            await savePrefs({
                              ...prefs,
                              folders: prefs.folders.filter((item) => item !== folder),
                            });
                            setFolder("*");
                            toast.success(`Pasta "${folder}" excluída.`);
                          })
                        }
                        className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-xs text-destructive hover:bg-destructive/10"
                      >
                        <X size={13} />
                        <span>Excluir pasta atual</span>
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>

                {prefs && folder !== "*" && folder !== "" && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setEditingFolder(folder);
                      setEditFolderName(folder);
                      setEditFolderError("");
                    }}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-[10px] border border-white/10 bg-white/5 text-muted-foreground transition hover:border-white/20 hover:bg-white/10 hover:text-white disabled:opacity-50"
                    title={`Editar nome da pasta "${folder}"`}
                    aria-label={`Editar nome da pasta "${folder}"`}
                  >
                    <Pencil size={13} />
                  </button>
                )}
              </div>
            </div>

            {/* Fila de upload (dispensável após concluir) */}
            {!!uploadItems.length && (() => {
              const doneCount = uploadItems.filter((item) => item.status === "done").length;
              const processingCount = uploadItems.filter((item) => item.status === "processing").length;
              const pendingCount = uploadItems.filter((item) => item.status === "pending").length;
              const errorCount = uploadItems.filter((item) => item.status === "error").length;
              const completedCount = doneCount + errorCount;
              const pct = Math.round((completedCount / uploadItems.length) * 100);
              return (
                <section aria-label="Fila de upload" className="ig-upload-queue">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-foreground">
                      {doneCount}/{uploadItems.length} mídia(s) pronta(s)
                      {processingCount > 0 && ` · ${processingCount} limpando agora`}
                      {` · ${pendingCount} na fila`}
                      {errorCount > 0 && ` · ${errorCount} com erro`}
                    </span>
                    {!uploadInProgress && (
                      <div className="flex items-center gap-2">
                        {errorCount > 0 && (
                          <button
                            type="button"
                            onClick={() => retryFailedUpload()}
                            className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] text-foreground transition hover:bg-white/10"
                          >
                            <RefreshCw size={11} /> Reenviar falhas
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            failedUploadJobs.current.clear();
                            setUploadItems([]);
                          }}
                          className="inline-flex items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
                        >
                          <X size={12} /> Fechar
                        </button>
                      </div>
                    )}
                  </div>
                  <div
                    className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-white/10"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct}
                  >
                    <div
                      className="h-full rounded-full bg-emerald-400 transition-all duration-300"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <ol className="max-h-32 space-y-1 overflow-y-auto pt-1.5">
                    {uploadItems.map((item) => (
                      <li
                        key={item.index}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="truncate text-muted-foreground">
                          {item.name}
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <span
                            className={
                              item.status === "error"
                                ? "text-destructive"
                                : item.status === "done"
                                  ? "text-emerald-400"
                                  : "text-muted-foreground"
                            }
                          >
                            {item.message}
                          </span>
                          {item.status === "error" && !uploadInProgress && failedUploadJobs.current.has(item.index) && (
                            <button
                              type="button"
                              onClick={() => retryFailedUpload(item.index)}
                              className="inline-flex items-center gap-1 rounded border border-white/15 px-1.5 py-0.5 text-[10px] text-foreground hover:bg-white/10"
                            >
                              <RefreshCw size={10} /> Tentar novamente
                            </button>
                          )}
                        </span>
                      </li>
                    ))}
                  </ol>
                </section>
              );
            })()}

            <LocalMediaPreviews files={chosenFiles} />

            {/* Espaço das pastas agora ocupado pelo botão amplo de envio com opção de arrastar vídeos */}
            <label
              className={`ig-upload-dropzone ${dragOver ? "is-dragover" : ""} ${busy ? "is-disabled" : ""}`}
              onDragOver={(e) => {
                e.preventDefault();
                if (!dragOver) setDragOver(true);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  setDragOver(false);
                }
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setDragOver(false);
                if (!busy && e.dataTransfer.files.length) {
                  void upload(Array.from(e.dataTransfer.files));
                }
              }}
            >
              <input
                type="file"
                accept={
                  isTrialFlow
                    ? "video/mp4,video/quicktime,.mp4,.mov"
                    : "image/jpeg,image/png,video/mp4,video/quicktime,.jpg,.jpeg,.png,.mp4,.mov"
                }
                aria-label="Adicionar mídias à fila"
                multiple
                disabled={busy}
                className="sr-only"
                onChange={(e) => {
                  void upload(Array.from(e.target.files ?? []));
                  e.target.value = "";
                }}
              />
              <div className="ig-upload-dropzone-inner">
                <div className="ig-upload-dropzone-icon">
                  <Upload size={18} />
                </div>
                <div className="ig-upload-dropzone-content">
                  <span className="ig-upload-dropzone-title">
                    {uploadInProgress
                      ? "Adicione mais arquivos à fila"
                      : dragOver
                        ? "Solte as mídias aqui para enviar"
                        : "Arraste arquivos ou clique para selecionar vários"}
                  </span>
                  <span className="ig-upload-dropzone-subtitle">
                    {isTrialFlow
                      ? "Apenas vídeos MP4 (Reels Teste) · até 100 MB por arquivo"
                      : "JPG, PNG ou MP4 · até 100 MB por arquivo"}
                  </span>
                </div>
              </div>
            </label>

            <Button type="button" size="sm" variant="ghost" className="h-8 justify-start gap-2 text-xs text-muted-foreground" disabled={busy} onClick={() => { setReelError(""); setReelImportOpen(true); }}>
              <Link2 size={14} aria-hidden="true" /> Importar Reel por link
            </Button>
            <Dialog open={reelImportOpen} onOpenChange={setReelImportOpen}>
              <DialogContent className="max-w-md">
                <DialogHeader>
                  <DialogTitle>Importar Reel do Instagram</DialogTitle>
                  <DialogDescription>Cole o link de um Reel público. O vídeo entra na fila para baixar, limpar os metadados e salvar nesta biblioteca.</DialogDescription>
                </DialogHeader>
                <form className="space-y-3" onSubmit={event => {
                  event.preventDefault();
                  try {
                    const reel = parseReelUrl(reelUrl);
                    void upload([], kind, reel.url);
                    setReelImportOpen(false); setReelUrl(""); setReelError("");
                  } catch { setReelError("Cole um link válido de Reel do Instagram."); }
                }}>
                  <Label htmlFor="reel-import-url">Link do Reel</Label>
                  <Input id="reel-import-url" type="url" required maxLength={2048} placeholder="https://www.instagram.com/reel/…" value={reelUrl} onChange={event => { setReelUrl(event.target.value); setReelError(""); }} aria-describedby="reel-import-note" />
                  <p id="reel-import-note" className="text-xs text-muted-foreground">Até 100 MB. Reels privados, bloqueados ou indisponíveis não podem ser importados.</p>
                  {reelError && <p role="alert" className="text-sm text-destructive">{reelError}</p>}
                  <div className="flex justify-end gap-2"><Button type="button" variant="ghost" onClick={() => setReelImportOpen(false)}>Cancelar</Button><Button type="submit" disabled={busy || !reelUrl.trim()}>Adicionar à fila</Button></div>
                </form>
              </DialogContent>
            </Dialog>

            <Dialog open={addingFolder} onOpenChange={setAddingFolder}>
              <DialogContent className="max-w-xs border-white/10 bg-[#12131a] text-white">
                <DialogHeader>
                  <DialogTitle className="text-sm font-semibold">Nova pasta</DialogTitle>
                </DialogHeader>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = newFolder.trim();
                    const basePrefs =
                      prefs ??
                      (user
                        ? { user_id: user.id, folders: [], captions: [] }
                        : null);
                    if (!basePrefs || !trimmed) {
                      setAddingFolder(false);
                      return;
                    }
                    void perform(async () => {
                      const nextPrefs = {
                        ...basePrefs,
                        folders: [...new Set([...basePrefs.folders, trimmed])],
                      };
                      await savePrefs(nextPrefs);
                      cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(
                        key,
                        (previous) =>
                          previous
                            ? { ...previous, prefs: nextPrefs }
                            : previous,
                      );
                      setFolder(trimmed);
                      setNewFolder("");
                      setAddingFolder(false);
                      toast.success(`Pasta "${trimmed}" criada!`);
                    });
                  }}
                  className="space-y-3 pt-2"
                >
                  <Input
                    autoFocus
                    aria-label="Nome da nova pasta"
                    placeholder="Ex: Ofertas, Bastidores..."
                    value={newFolder}
                    maxLength={80}
                    onChange={(e) => setNewFolder(e.target.value)}
                    className="h-8 text-xs bg-white/5 border-white/10 text-white"
                  />
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setAddingFolder(false);
                        setNewFolder("");
                      }}
                      className="h-7 text-xs text-muted-foreground hover:text-white"
                    >
                      Cancelar
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={busy || !newFolder.trim()}
                      className="h-7 text-xs"
                    >
                      Criar pasta
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>

            <Dialog
              open={Boolean(editingFolder)}
              onOpenChange={(open) => {
                if (!open) {
                  setEditingFolder(null);
                  setEditFolderName("");
                  setEditFolderError("");
                }
              }}
            >
              <DialogContent className="max-w-xs border-white/10 bg-[#12131a] text-white">
                <DialogHeader>
                  <DialogTitle className="text-sm font-semibold">Editar nome da pasta</DialogTitle>
                  <DialogDescription className="sr-only">
                    Modifique o nome da pasta selecionada.
                  </DialogDescription>
                </DialogHeader>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const trimmed = editFolderName.trim();
                    const oldName = editingFolder;
                    if (!oldName) return;
                    if (!trimmed) {
                      setEditFolderError("Informe um nome para a pasta.");
                      return;
                    }
                    if (trimmed === oldName) {
                      setEditingFolder(null);
                      return;
                    }
                    if (trimmed === "*" || trimmed === "__deleted_flows__") {
                      setEditFolderError("Nome de pasta reservado.");
                      return;
                    }
                    if (
                      prefs?.folders.some(
                        (f) =>
                          f.toLowerCase() === trimmed.toLowerCase() &&
                          f.toLowerCase() !== oldName.toLowerCase(),
                      )
                    ) {
                      setEditFolderError("Já existe uma pasta com esse nome.");
                      return;
                    }

                    void perform(async () => {
                      try {
                        const currentPrefs = prefs ?? {
                          user_id: user?.id ?? "",
                          folders: [],
                          captions: [],
                        };
                        const nextPrefs = await renameFolder(
                          user?.id ?? "",
                          oldName,
                          trimmed,
                          currentPrefs,
                        );
                        cache.setQueryData<Awaited<ReturnType<typeof loadFlowData>>>(
                          key,
                          (previous) => {
                            if (!previous) return previous;
                            return {
                              ...previous,
                              prefs: nextPrefs,
                              media: previous.media.map((m) =>
                                m.folder === oldName ? { ...m, folder: trimmed } : m,
                              ),
                            };
                          },
                        );
                        if (folder === oldName) {
                          setFolder(trimmed);
                        }
                        if (folderDrafts[oldName] !== undefined) {
                          setFolderDrafts((prev) => {
                            const copy = { ...prev };
                            copy[trimmed] = copy[oldName];
                            delete copy[oldName];
                            return copy;
                          });
                        }
                        setEditingFolder(null);
                        setEditFolderName("");
                        setEditFolderError("");
                        toast.success(`Pasta renomeada para "${trimmed}".`);
                      } catch (err) {
                        toast.error(
                          err instanceof Error
                            ? err.message
                            : "Não foi possível renomear a pasta.",
                        );
                      }
                    });
                  }}
                  className="space-y-3 pt-2"
                >
                  <Input
                    autoFocus
                    aria-label="Nome da pasta"
                    placeholder="Ex: Ofertas, Bastidores..."
                    value={editFolderName}
                    maxLength={80}
                    onChange={(e) => {
                      setEditFolderName(e.target.value);
                      setEditFolderError("");
                    }}
                    className="h-8 text-xs bg-white/5 border-white/10 text-white"
                  />
                  {editFolderError && (
                    <p className="text-xs text-destructive">{editFolderError}</p>
                  )}
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setEditingFolder(null);
                        setEditFolderName("");
                        setEditFolderError("");
                      }}
                      className="h-7 text-xs text-muted-foreground hover:text-white"
                    >
                      Cancelar
                    </Button>
                    <Button
                      type="submit"
                      size="sm"
                      disabled={busy || !editFolderName.trim()}
                      className="h-7 text-xs"
                    >
                      Salvar
                    </Button>
                  </div>
                </form>
              </DialogContent>
            </Dialog>

            {visible.length > 0 && <div className="ig-media-selection" role="group" aria-label="Ações das mídias da pasta aberta">
              <label className="ig-media-select-all">
                <input
                  type="checkbox"
                  aria-label="Selecionar todas as mídias desta pasta"
                  checked={selectedVisible.length === visible.length}
                  ref={node => { if (node) node.indeterminate = selectedVisible.length > 0 && selectedVisible.length < visible.length; }}
                  disabled={busy || uploadInProgress}
                  onChange={event => {
                    const ids = new Set(visible.map(m => m.id));
                    const check = event.target.checked;
                    setSelected(previous => check
                      ? [...new Set([...previous, ...ids])]
                      : previous.filter(id => !ids.has(id)));
                  }}
                />
                <span>Selecionar todas</span>
              </label>
              <span className="ig-media-selection-count" role="status">
                {selectedVisible.length ? `${selectedVisible.length} selecionada${selectedVisible.length === 1 ? "" : "s"}` : `${visible.length} mídia${visible.length === 1 ? "" : "s"}`}
              </span>
              {selectedVisible.length > 0 && <div className="ig-media-selection-actions">
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" size="sm" variant="outline" disabled={busy || uploadInProgress} className="h-8 gap-1.5 text-xs">
                      <Folder size={13} aria-hidden="true" /> Mover para <ChevronDown size={12} aria-hidden="true" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => moveSelectedMedia("")}><Folder size={14} aria-hidden="true" />Sem pasta</DropdownMenuItem>
                    {destinationFolders.map(f => <DropdownMenuItem key={f} onSelect={() => moveSelectedMedia(f)}><Folder size={14} aria-hidden="true" />{f}</DropdownMenuItem>)}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Button type="button" size="sm" variant="destructive" className="h-8 gap-1.5 text-xs" disabled={busy || uploadInProgress}
                  onClick={() => { setDeleteProgress(0); setMediaToDelete([...selectedVisible]); }}>
                  <Trash2 size={13} aria-hidden="true" /> Excluir selecionadas
                </Button>
                <Button type="button" size="icon" variant="ghost" className="h-8 w-8 text-muted-foreground" disabled={busy || uploadInProgress} aria-label="Limpar seleção" title="Limpar seleção" onClick={() => setSelected([])}><X size={14} /></Button>
              </div>}
            </div>}
            {folder !== "*" && folder !== "" && <p className="text-[11px] text-muted-foreground">Enviando para {folder}</p>}

            {/* Grade minimalista de miniaturas (borda única, zero dropdown por item) */}
            {visible.length > 0 ? (
              <div className="ig-library-grid">
                {visible.map((m) => {
                  const isVideo = m.url.endsWith(".mp4");
                  const itemName = mediaLabel({ ...m, format: isVideo ? "Reel" : "Foto" });
                  const isSelected = selectedIds.has(m.id);

                  return (
                    <article
                      key={m.id}
                      className={`ig-media-tile ${isSelected ? "is-selected" : ""}`}
                    >
                      <MediaPreview
                        url={m.url}
                        label={`Prévia de ${itemName}`}
                        minimal
                      />

                      <div className="ig-media-badges">
                        {folder === "*" && m.folder && (
                          <span className="ig-media-tag is-folder">
                            {m.folder}
                          </span>
                        )}

                      </div>

                      <label className="ig-media-tile-hit">
                        <span className="ig-media-tile-bar">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            disabled={busy}
                            onChange={(e) =>
                              setSelected((prev) =>
                                e.target.checked
                                  ? [...prev, m.id]
                                  : prev.filter((id) => id !== m.id),
                              )
                            }
                          />
                          <span>{itemName}</span>
                        </span>
                      </label>

                      <button
                        type="button"
                        className="ig-thumb-inspect-btn"
                        disabled={busy}
                        title="Detalhes, pasta e legenda"
                        aria-label={`Visualizar ${itemName}`}
                        onClick={() =>
                          void perform(async () => {
                            const url = m.url.startsWith("storage://")
                              ? await previewMedia(m.url)
                              : m.url;
                            setInspector({
                              mediaId: m.id,
                              url,
                              video: isVideo,
                              captionDraft: m.caption ?? "",
                            });
                          })
                        }
                      >
                        <Eye size={12} />
                      </button>

                      <button
                        type="button"
                        className="ig-thumb-delete-btn"
                        disabled={busy}
                        title="Excluir mídia"
                        aria-label={`Excluir ${itemName}`}
                        onClick={() => { setDeleteProgress(0); setMediaToDelete([m]); }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </article>
                  );
                })}
              </div>
            ) : (
              <label
                className={`ig-empty-dropzone ${dragOver ? "is-dragover" : ""}`}
                onDragOver={(e) => {
                  e.preventDefault();
                  if (!dragOver) setDragOver(true);
                }}
                onDragLeave={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                    setDragOver(false);
                  }
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setDragOver(false);
                  if (!busy && e.dataTransfer.files.length) {
                    void upload(Array.from(e.dataTransfer.files));
                  }
                }}
              >
                <Upload size={18} className="text-muted-foreground" />
                <span className="text-xs font-medium text-foreground">
                  Nenhuma mídia nesta pasta
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {isTrialFlow
                    ? "Arraste vídeos MP4 aqui ou clique para enviar"
                    : "Arraste arquivos JPG, PNG ou MP4 aqui ou clique para enviar"}
                </span>
                <input
                  type="file"
                  accept={
                    isTrialFlow
                      ? "video/mp4,video/quicktime,.mp4,.mov"
                      : "image/jpeg,image/png,video/mp4,video/quicktime,.jpg,.jpeg,.png,.mp4,.mov"
                  }
                  aria-label="Adicionar mídias à pasta vazia"
                  multiple
                  disabled={busy}
                  className="sr-only"
                  onChange={(e) => {
                    void upload(Array.from(e.target.files ?? []));
                    e.target.value = "";
                  }}
                />
              </label>
            )}
          </section>

          {/* PAINEL DIREITO: CONFIGURADOR FLAT (Sem caixas aninhadas) */}
          <section
            className="operation-panel ig-panel ig-flow-composer"
            aria-labelledby="ig-new-flow-heading"
          >
            {/* Cabeçalho do configurador */}
            <div className="ig-panel-head pb-3">
              <div>
                <h2 id="ig-new-flow-heading">
                  {kind === "stories"
                    ? "Story em várias contas"
                    : "Configurar fluxo"}
                </h2>
                {kind === "stories" && (
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    Formato vertical 9:16 · enviado diretamente como Story.
                  </p>
                )}
              </div>
              <span className="text-xs tabular-nums text-muted-foreground">
                {picked.length} mídia(s) · {available.length} conta(s)
              </span>
            </div>

            {/* SEÇÃO 1: Nome, Modo de Reels Teste & Contas */}
            <div className="ig-composer-section space-y-3">
              {kind === "posts" && (
                <fieldset className="space-y-2 border-0 p-0 m-0">
                  <legend className="ig-section-label">Modo do fluxo</legend>
                  <div className="ig-segmented-full">
                    <button
                      type="button"
                      aria-pressed={!trialReels}
                      onClick={() => {
                        setTrialReels(false);
                        setFormat("auto");
                      }}
                    >
                      Fluxo padrão
                    </button>
                    <button
                      type="button"
                      aria-pressed={trialReels}
                      onClick={() => {
                        setTrialReels(true);
                        setFormat("Reel");
                        setSelected((prev) =>
                          prev.filter((id) => {
                            const item = mediaById.get(id);
                            return item ? /\.mp4$/i.test(item.url) : false;
                          }),
                        );
                      }}
                    >
                      Apenas Reels Teste
                    </button>
                  </div>
                  {trialReels && (
                    <div className="rounded-lg border border-border bg-background/50 p-2.5 space-y-2">
                      <p className="text-[11px] text-muted-foreground">
                        Todos os vídeos deste fluxo serão enviados exclusivamente como{" "}
                        <strong className="text-foreground">Reels de Teste</strong> no Instagram
                        (entregues para não-seguidores, fora da grade do perfil).
                      </p>
                      <div className="ig-segmented-full">
                        <button
                          type="button"
                          aria-pressed={trialGraduation === "MANUAL"}
                          onClick={() => setTrialGraduation("MANUAL")}
                        >
                          Manter em teste (Manual)
                        </button>
                        <button
                          type="button"
                          aria-pressed={trialGraduation === "SS_PERFORMANCE"}
                          onClick={() => setTrialGraduation("SS_PERFORMANCE")}
                        >
                          Graduar por desempenho
                        </button>
                      </div>
                    </div>
                  )}
                </fieldset>
              )}

              <div>
                <Label htmlFor="flow-name" className="sr-only">
                  Nome do fluxo (opcional)
                </Label>
                <Input
                  id="flow-name"
                  maxLength={120}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={
                    isTrialFlow
                      ? "Nome do fluxo de Reels Teste (opcional)"
                      : "Nome do fluxo (opcional)"
                  }
                  className="h-9 text-xs"
                />
              </div>

              <fieldset className="space-y-2 border-0 p-0 m-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <legend className="ig-section-label">
                    Contas ({available.length}/{activeAccountsCount})
                  </legend>

                  <div className="flex flex-wrap items-center gap-2">
                    {accountIds.length > 0 && report && (
                      <button
                        type="button"
                        onClick={() => setShowAccountHistory((v) => !v)}
                        className="ig-ghost-action"
                      >
                        {showAccountHistory ? "Ocultar histórico" : "Ineditismo"}
                      </button>
                    )}
                    {accounts.length > 0 && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          className="ig-ghost-action"
                          onClick={() => {
                            const valid = eligibleAccounts
                              .filter((a) => {
                                const c = connections.find(
                                  (conn) => conn.account_id === a.id,
                                );
                                return c && !c.paused && !c.reconnect_required;
                              })
                              .map((a) => a.id);
                            setAccounts(valid);
                          }}
                        >
                          Todas ativas
                        </button>
                        {accountIds.length > 0 && (
                          <button
                            type="button"
                            disabled={busy}
                            className="ig-ghost-action"
                            onClick={() => setAccounts([])}
                          >
                            Limpar
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {isTrialFlow && (
                  <p className="text-xs text-muted-foreground">
                    Reels Teste: apenas contas com mais de {TRIAL_MIN_FOLLOWERS}
                    {" "}seguidores aparecem como opção.
                    {followersKnown
                      ? ` ${eligibleAccounts.length} conta(s) elegível(is).`
                      : followerCounts === null
                      ? " Não foi possível carregar a contagem de seguidores agora."
                      : " Carregando a contagem de seguidores…"}
                  </p>
                )}

                {eligibleAccounts.length > 0 ? (
                  <div className="ig-flow-accounts space-y-2.5">
                    {eligibleFolderGroups.map((group) => {
                      const activeInGroup = group.accounts
                        .filter((a) => {
                          const c = connections.find(
                            (conn) => conn.account_id === a.id,
                          );
                          return c && !c.paused && !c.reconnect_required;
                        })
                        .map((a) => a.id);
                      const selectedInGroup = activeInGroup.filter((id) =>
                        accountIds.includes(id),
                      ).length;
                      const allGroupSelected =
                        activeInGroup.length > 0 &&
                        selectedInGroup === activeInGroup.length;
                      return (
                        <div
                          key={group.folder || "__unassigned__"}
                          className="space-y-1.5 rounded-lg border border-border/60 p-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                            <span className="flex items-center gap-1.5 font-medium text-foreground">
                              <Folder size={13} aria-hidden="true" />
                              <span>{group.label}</span>
                              <span className="text-muted-foreground">
                                ({selectedInGroup}/{activeInGroup.length})
                              </span>
                            </span>
                            {activeInGroup.length > 0 && (
                              <button
                                type="button"
                                disabled={busy}
                                className="ig-ghost-action"
                                aria-label={
                                  allGroupSelected
                                    ? `Desmarcar pasta ${group.label}`
                                    : `Selecionar pasta ${group.label}`
                                }
                                onClick={() =>
                                  setAccounts((prev) =>
                                    allGroupSelected
                                      ? prev.filter(
                                          (id) => !activeInGroup.includes(id),
                                        )
                                      : [...new Set([...prev, ...activeInGroup])],
                                  )
                                }
                              >
                                {allGroupSelected
                                  ? "Desmarcar pasta"
                                  : "Selecionar pasta"}
                              </button>
                            )}
                          </div>
                          <div className="ig-flow-options">
                            {group.accounts.map((a) => {
                              const c = connections.find(
                                (conn) => conn.account_id === a.id,
                              );
                              const disabled =
                                !c || c.paused || c.reconnect_required;
                              const checked = accountIds.includes(a.id);
                              return (
                                <label
                                  key={a.id}
                                  className={checked ? "is-checked" : undefined}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={busy || (disabled && !checked)}
                                    checked={checked}
                                    onChange={(e) =>
                                      setAccounts((prev) =>
                                        e.target.checked
                                          ? [...prev, a.id]
                                          : prev.filter((id) => id !== a.id),
                                      )
                                    }
                                  />
                                  <span>
                                    @{a.username.replace(/^@/, "")}
                                    {isTrialFlow
                                      ? followerLabel(followerCounts?.[a.id])
                                      : ""}
                                    {disabled
                                      ? " · pausada"
                                      : occupiedAccountIds.has(a.id)
                                      ? " · em outro fluxo"
                                      : ""}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {isTrialFlow
                      ? followerCounts === null
                        ? "Não foi possível carregar a contagem de seguidores. Atualize a página para tentar novamente."
                        : followersKnown
                        ? `Nenhuma conta conectada tem mais de ${TRIAL_MIN_FOLLOWERS} seguidores ainda. O monitor mede os seguidores a cada verificação.`
                        : "Carregando a contagem de seguidores das contas…"
                      : "Conecte um perfil na aba Contas para habilitar envios."}
                  </p>
                )}

                {showAccountHistory && accountIds.length > 0 && !usageQuery.data && (
                  <p role="status" className="text-[11px] text-muted-foreground">
                    {usageQuery.isError ? "Não foi possível carregar o histórico das contas." : "Carregando o histórico das contas…"}{" "}
                    {usageQuery.isError && (
                      <button type="button" className="ig-ghost-action" onClick={() => void usageQuery.refetch()}>Tentar novamente</button>
                    )}
                  </p>
                )}
                {showAccountHistory && accountIds.length > 0 && usageQuery.data && (
                  <div className="ig-table-scroll">
                    <table className="ig-table">
                      <thead>
                        <tr>
                          <th>Conta</th>
                          <th>Publicadas</th>
                          <th>Na fila</th>
                          <th>Inéditas</th>
                        </tr>
                      </thead>
                      <tbody>
                        {accounts
                          .filter((a) => accountIds.includes(a.id))
                          .map((a) => {
                            const usage = selectedUsage.get(a.id) ?? [];
                            return (
                              <tr key={a.id}>
                                <td>@{a.username.replace(/^@/, "")}</td>
                                <td>
                                  {usage.filter((u) => u.published > 0).length}
                                </td>
                                <td>
                                  {usage.filter((u) => u.pending > 0).length}
                                </td>
                                <td>
                                  {picked.length -
                                    usage.filter(
                                      (u) => u.published > 0 || u.pending > 0,
                                    ).length}
                                </td>
                              </tr>
                            );
                          })}
                      </tbody>
                    </table>
                  </div>
                )}
              </fieldset>
            </div>

            {/* SEÇÃO 2: Programação (Cadência) */}
            <div className="ig-composer-section space-y-3">
              <fieldset className="border-0 p-0 m-0">
                <legend className="ig-section-label mb-1.5">Cadência</legend>
                <div className="ig-segmented-full">
                  <button
                    type="button"
                    aria-pressed={scheduleMode === "gap"}
                    onClick={() => setScheduleMode("gap")}
                  >
                    Intervalo (GAP)
                  </button>
                  <button
                    type="button"
                    aria-pressed={scheduleMode === "slots"}
                    onClick={() => setScheduleMode("slots")}
                  >
                    Horários fixos
                  </button>
                </div>
              </fieldset>

              {scheduleMode === "gap" ? (
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label
                      htmlFor="flow-gap"
                      className="text-xs text-muted-foreground"
                    >
                      Intervalo entre envios
                    </Label>
                    <div className="flex items-center gap-1.5">
                      <Input
                        id="flow-gap"
                        type="number"
                        min={unit === 60 ? 0.05 : 3}
                        step="any"
                        value={gap}
                        onChange={(e) => setGap(Number(e.target.value))}
                        className="h-8 w-20 text-xs tabular-nums"
                      />
                      <select
                        className={selectField}
                        aria-label="Unidade do intervalo"
                        value={unit}
                        onChange={(e) => setUnit(Number(e.target.value))}
                      >
                        <option value={60}>horas</option>
                        <option value={1}>minutos</option>
                      </select>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        ["15m", 15, 1],
                        ["30m", 30, 1],
                        ["1h", 1, 60],
                        ["2h", 2, 60],
                        ["4h", 4, 60],
                        ["6h", 6, 60],
                        ["12h", 12, 60],
                      ] as const
                    ).map(([label, g, u]) => {
                      const active = gap === g && unit === u;
                      return (
                        <button
                          key={label}
                          type="button"
                          aria-pressed={active}
                          className={`ig-preset-pill ${active ? "is-active" : ""}`}
                          onClick={() => {
                            setGap(g);
                            setUnit(u);
                          }}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">
                      Horários do dia ({parsedSlotTags.length})
                    </span>
                  </div>

                  <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        {parsedSlotTags.map((slot) => (
                          <span key={slot} className="ig-slot-chip">
                            <span>{slot}</span>
                            <button
                              type="button"
                              aria-label={`Remover horário ${slot}`}
                              onClick={() => removeSlotChip(slot)}
                            >
                              <X size={11} />
                            </button>
                          </span>
                        ))}

                        <div className="inline-flex items-center gap-1">
                          <Input
                            type="time"
                            aria-label="Novo horário"
                            value={slotTime}
                            onChange={(e) => setSlotTime(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                addSlotChip(slotTime);
                              }
                            }}
                            className="h-7 w-28 px-2 text-xs"
                          />
                          <button
                            type="button"
                            disabled={!slotTime}
                            onClick={() => addSlotChip(slotTime)}
                            className="ig-preset-pill h-7 inline-flex items-center gap-1"
                          >
                            <Plus size={11} /> Adicionar
                          </button>
                        </div>
                      </div>
                    </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex items-center gap-2">
                      <Label
                        htmlFor="flow-zone"
                        className="text-[11px] text-muted-foreground"
                      >
                        Fuso
                      </Label>
                      <select
                        id="flow-zone"
                        className={`${selectField} max-w-[190px] h-7 text-[11px]`}
                        value={timeZone}
                        onChange={(e) => setTimeZone(e.target.value)}
                      >
                        {zones.map((zone) => (
                          <option key={zone} value={zone}>
                            {zone}
                          </option>
                        ))}
                      </select>
                    </div>

                    <span
                      aria-live="polite"
                      className="text-[11px] tabular-nums text-muted-foreground"
                    >
                      {slotWarning || (slotPreview.length
                        ? `Próximo: ${slotPreview[0]} (+1 a 15 min)`
                        : picked.length ? "Verifique a data de início e o fuso." : "Selecione mídias para prévia")}
                    </span>
                  </div>
                </div>
              )}

              <p className="text-xs text-muted-foreground">
                Cada postagem recebe um atraso de 1 a 15 minutos. A fila mantém a ordem dos vídeos e
                respeita o intervalo do fluxo e o mínimo de 3 minutos por conta entre fluxos.
                Vídeos que perderem a janela passam para os próximos horários disponíveis.
              </p>
            </div>

            {/* SEÇÃO 3: Distribuição, Ordem & Regras de Automação */}
            <div className="ig-composer-section space-y-3">
              <div className="space-y-2.5">
                <fieldset className="border-0 p-0 m-0">
                  <legend className="ig-section-label mb-1.5">Distribuição</legend>
                  <div className="ig-segmented-full">
                    <button
                      type="button"
                      aria-pressed={distribution === "all"}
                      onClick={() => setDistribution("all")}
                    >
                      Todas as contas postam tudo
                    </button>
                    <button
                      type="button"
                      aria-pressed={distribution === "split"}
                      onClick={() => setDistribution("split")}
                    >
                      Dividir entre as contas
                    </button>
                  </div>
                </fieldset>

                <fieldset className="border-0 p-0 m-0">
                  <legend className="ig-section-label mb-1.5">Ordem</legend>
                  <div className="ig-segmented-full">
                    <button
                      type="button"
                      aria-pressed={random}
                      onClick={() => setRandom(true)}
                    >
                      Randomizar por conta
                    </button>
                    <button
                      type="button"
                      aria-pressed={!random}
                      onClick={() => setRandom(false)}
                    >
                      Manter ordem
                    </button>
                  </div>
                </fieldset>

                {kind === "posts" && !trialReels && (
                  <fieldset className="border-0 p-0 m-0">
                    <legend className="ig-section-label mb-1.5">Formato</legend>
                    <div className="ig-segmented-full">
                      {(["auto", "Reel", "Feed"] as const).map((f) => (
                        <button
                          key={f}
                          type="button"
                          aria-pressed={format === f}
                          onClick={() => setFormat(f)}
                        >
                          {f === "auto"
                            ? "Automático"
                            : f === "Feed"
                              ? "Post"
                              : f}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                )}
              </div>

              {!report && (
                <p role="status" className="text-[11px] text-muted-foreground">
                  O histórico avançado está indisponível no momento. As regras do fluxo continuam valendo.
                </p>
              )}

              <fieldset
                disabled={busy}
                className="ig-check-list border-0 p-0 m-0"
              >
                <legend className="sr-only">Automação e proteção</legend>

                <label className="ig-check-row">
                  <input
                    type="checkbox"
                    checked={repeat === "loop"}
                    disabled={busy}
                    onChange={(e) =>
                      setRepeat(e.target.checked ? "loop" : "once")
                    }
                  />
                  <span>Repetir campanha em loop</span>
                </label>

                <label className="ig-check-row">
                  <input
                    type="checkbox"
                    checked={avoidReuse}
                    aria-describedby="flow-reuse-help"
                    disabled={busy}
                    onChange={(e) => setAvoidReuse(e.target.checked)}
                  />
                  <span>
                    Evitar mídias já usadas ou reservadas na mesma conta
                  </span>
                </label>

                <p id="flow-reuse-help" className="pl-6 text-[11px] text-muted-foreground">
                  {avoidReuse
                    ? "Mídias já publicadas ou reservadas nessas contas serão bloqueadas. Desmarque para reutilizá-las neste fluxo."
                    : "Você pode reutilizar neste fluxo mídias já publicadas nas mesmas contas."}
                </p>

                <label className="ig-check-row">
                  <input
                    type="checkbox"
                    checked={batchRest}
                    disabled={busy}
                    onChange={(e) => setBatchRest(e.target.checked)}
                  />
                  <span>Descansar entre lotes</span>
                </label>

                {batchRest && (
                  <div className="ig-flow-grid pt-1.5 pl-6">
                    <div>
                      <Label
                        htmlFor="flow-batch-size"
                        className="text-[11px] text-muted-foreground"
                      >
                        Publicações por lote, por conta
                      </Label>
                      <Input
                        id="flow-batch-size"
                        type="number"
                        min={1}
                        max={500}
                        value={batchSize}
                        onChange={(e) => setBatchSize(Number(e.target.value))}
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                    <div>
                      <Label
                        htmlFor="flow-rest"
                        className="text-[11px] text-muted-foreground"
                      >
                        Descanso extra entre lotes (minutos)
                      </Label>
                      <Input
                        id="flow-rest"
                        type="number"
                        min={0}
                        max={10080}
                        value={restMinutes}
                        onChange={(e) => setRestMinutes(Number(e.target.value))}
                        className="mt-1 h-8 text-xs"
                      />
                    </div>
                  </div>
                )}
              </fieldset>
            </div>

            {/* SEÇÃO 4: Legendas & Recursos Opcionais (Divulgação Progressiva Unificada) */}
            {kind === "posts" && (
              <div className="ig-composer-section space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="flow-caption" className="ig-section-label">
                    Legenda automática
                  </Label>
                  <div className="flex items-center gap-2">
                    {caption.trim() && prefs && (
                      <button
                        type="button"
                        disabled={busy}
                        className="ig-ghost-action"
                        onClick={() =>
                          void perform(async () => {
                            await savePrefs({
                              ...prefs,
                              captions: [
                                ...new Set([...prefs.captions, caption]),
                              ],
                            });
                            toast.success("Legenda salva nos modelos.");
                          })
                        }
                      >
                        Salvar modelo
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!caption.trim()}
                      className="ig-ghost-action"
                      onClick={() => {
                        setVariations(
                          [
                            caption,
                            caption.split(/\n+/).reverse().join("\n"),
                            caption.replace(/([.!?])\s+/g, "$1\n\n"),
                          ]
                            .filter((v, i, a) => a.indexOf(v) === i)
                            .join("\n---\n"),
                        );
                        setActiveTool("variations");
                      }}
                    >
                      Gerar variações
                    </button>
                  </div>
                </div>

                <Textarea
                  id="flow-caption"
                  rows={2}
                  maxLength={2200}
                  value={caption}
                  onChange={(e) => setCaption(e.target.value)}
                  placeholder="Aplicada às mídias sem legenda individual…"
                  className="text-xs"
                />

                {/* Barra de ferramentas secundárias — apenas 1 aberta por vez */}
                <div className="flex flex-wrap items-center gap-1">
                  <button
                    type="button"
                    aria-expanded={activeTool === "saved"}
                    onClick={() => toggleCaptionTool("saved")}
                    className={`ig-preset-pill ${activeTool === "saved" ? "is-active" : ""}`}
                  >
                    Legendas salvas
                    {prefs?.captions.length ? ` (${prefs.captions.length})` : ""}
                  </button>

                  <button
                    type="button"
                    aria-expanded={activeTool === "per-media"}
                    onClick={() => toggleCaptionTool("per-media")}
                    className={`ig-preset-pill ${activeTool === "per-media" ? "is-active" : ""}`}
                  >
                    Por mídia ({picked.length})
                  </button>

                  <button
                    type="button"
                    aria-expanded={activeTool === "variations"}
                    onClick={() => toggleCaptionTool("variations")}
                    className={`ig-preset-pill ${activeTool === "variations" || variations.trim() ? "is-active" : ""}`}
                  >
                    Variações
                  </button>

                  <button
                    type="button"
                    aria-expanded={activeTool === "folders"}
                    onClick={() => toggleCaptionTool("folders")}
                    className={`ig-preset-pill ${activeTool === "folders" ? "is-active" : ""}`}
                  >
                    Legendas sorteadas por pasta
                  </button>

                  <button
                    type="button"
                    aria-expanded={activeTool === "cover"}
                    onClick={() => toggleCaptionTool("cover")}
                    className={`ig-preset-pill ${activeTool === "cover" || coverId ? "is-active" : ""}`}
                  >
                    Capa do Reel{coverId ? " · ativa" : ""}
                  </button>
                </div>

                {/* Painel sob demanda: Legendas salvas */}
                {activeTool === "saved" && (
                  <div className="ig-tool-drawer space-y-1.5">
                    {prefs?.captions.length ? (
                      prefs.captions.map((text, i) => (
                        <div
                          key={i}
                          className="flex items-center justify-between gap-2 rounded-md px-2 py-1 hover:bg-secondary/60"
                        >
                          <button
                            type="button"
                            className="flex-1 truncate text-left text-xs text-foreground"
                            onClick={() => {
                              setCaption(text);
                              setActiveTool("none");
                            }}
                          >
                            {text}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            className="text-[11px] text-muted-foreground hover:text-destructive"
                            onClick={() =>
                              prefs &&
                              void perform(() =>
                                savePrefs({
                                  ...prefs,
                                  captions: prefs.captions.filter(
                                    (_, n) => n !== i,
                                  ),
                                }),
                              )
                            }
                          >
                            Excluir
                          </button>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Nenhuma legenda salva ainda. Digite acima e clique em “Salvar modelo”.
                      </p>
                    )}
                  </div>
                )}

                {/* Painel sob demanda: Legenda por mídia */}
                {activeTool === "per-media" && (
                  <div className="ig-tool-drawer max-h-56 space-y-2.5 overflow-y-auto">
                    {picked.length ? (
                      picked.map((m, i) => (
                        <MediaCaption
                          key={m.id}
                          media={m}
                          index={i}
                          busy={busy}
                          save={(text) =>
                            perform(() => setMedia(m.id, { caption: text }))
                          }
                        />
                      ))
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        Selecione mídias na biblioteca ao lado para definir legendas individuais.
                      </p>
                    )}
                  </div>
                )}

                {/* Painel sob demanda: Variações */}
                {activeTool === "variations" && (
                  <div className="ig-tool-drawer space-y-1.5">
                    <Label
                      htmlFor="flow-variations"
                      className="text-[11px] text-muted-foreground"
                    >
                      Separe cada variação com uma linha contendo ---
                    </Label>
                    <Textarea
                      id="flow-variations"
                      rows={3}
                      value={variations}
                      onChange={(e) => setVariations(e.target.value)}
                      className="text-xs"
                    />
                  </div>
                )}

                {/* Painel sob demanda: Legendas sorteadas por pasta */}
                {activeTool === "folders" && (
                  <div className="ig-tool-drawer space-y-2.5">
                    <p className="text-[11px] text-muted-foreground">
                      Separe opções com ---. Cada envio sorteia uma legenda da pasta da mídia.
                    </p>
                    <div className="max-h-56 space-y-2 overflow-y-auto pr-1">
                      {captionFolders.map((f) => (
                        <div key={f}>
                          <Label
                            htmlFor={`folder-caption-${encodeURIComponent(f)}`}
                            className="text-xs"
                          >
                            {f || "Sem pasta"}
                          </Label>
                          <Textarea
                            id={`folder-caption-${encodeURIComponent(f)}`}
                            rows={2}
                            className="mt-1 text-xs"
                            value={
                              folderDrafts[f] ??
                              (prefs?.folder_captions?.[f] ?? []).join(
                                "\n---\n",
                              )
                            }
                            onChange={(e) =>
                              setFolderDrafts((previous) => ({
                                ...previous,
                                [f]: e.target.value,
                              }))
                            }
                          />
                        </div>
                      ))}
                    </div>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy || !prefs}
                      onClick={() =>
                        void perform(async () => {
                          await savePrefs({
                            ...prefs!,
                            folder_captions: folderPools,
                          });
                          toast.success("Legendas das pastas salvas.");
                        })
                      }
                    >
                      Salvar legendas das pastas
                    </Button>
                  </div>
                )}

                {/* Painel sob demanda: Capa do Reel */}
                {activeTool === "cover" && (
                  <div className="ig-tool-drawer space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Label
                        htmlFor="flow-cover"
                        className="text-xs text-muted-foreground"
                      >
                        Capa selecionada
                      </Label>
                      <label className="ig-ghost-action cursor-pointer">
                        + Enviar JPG/PNG
                        <input
                          id="flow-cover"
                          type="file"
                          accept="image/jpeg,image/png"
                          disabled={busy || uploadInProgress}
                          className="sr-only"
                          onChange={(e) => {
                            void upload(
                              Array.from(e.target.files ?? []),
                              "cover",
                            );
                            e.target.value = "";
                          }}
                        />
                      </label>
                    </div>
                    <select
                      aria-label="Capa selecionada"
                      className={`${selectField} w-full`}
                      value={coverId ?? ""}
                      onChange={(e) => setCoverId(e.target.value || null)}
                    >
                      <option value="">Sem capa personalizada</option>
                      {media
                        .filter((m) => m.kind === "cover")
                        .map((m, i) => (
                          <option key={m.id} value={m.id}>
                            Capa {i + 1}
                          </option>
                        ))}
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* SEÇÃO: Quando publicar (última opção antes do resumo) */}
            <div className="ig-composer-section space-y-3">
              <fieldset className="border-0 p-0 m-0">
                <legend className="ig-section-label mb-1.5">Quando publicar</legend>
                <div className="ig-segmented-full">
                  <button
                    type="button"
                    aria-pressed={when === "now"}
                    onClick={() => setWhen("now")}
                  >
                    Publicar agora
                  </button>
                  <button
                    type="button"
                    aria-pressed={when === "schedule"}
                    onClick={() => setWhen("schedule")}
                  >
                    Agendar
                  </button>
                </div>
              </fieldset>

              {when === "schedule" && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Label htmlFor="flow-start" className="text-xs text-muted-foreground">
                    Início do fluxo{scheduleMode === "slots" ? ` (${timeZone})` : ""}
                  </Label>
                  <Input
                    id="flow-start"
                    type="datetime-local"
                    value={start}
                    onChange={(e) => setStart(e.target.value)}
                    className="h-8 w-auto text-xs"
                  />
                </div>
              )}
            </div>

            {/* SEÇÃO 5: Resumo Enxuto + Ação Principal Única */}
            <div className="ig-composer-section ig-composer-submit space-y-2.5 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground tabular-nums">
                  {available.length} conta(s) · {picked.length} mídia(s) →{" "}
                  {total} publicação(ões)
                </span>
                <span className="text-[11px] text-muted-foreground">
                  {scheduleMode === "slots"
                    ? `${parsedSlotTags.length} horário(s)/dia`
                    : `GAP ${gap}${unit === 60 ? "h" : "min"}`}
                </span>
              </div>

              <Button
                className="w-full"
                disabled={
                  busy ||
                  uploadInProgress ||
                  !picked.length ||
                  !available.length ||
                  (scheduleMode === "gap"
                    ? gap * unit < 3 || !Number.isFinite(gap * unit)
                    : Boolean(slotWarning) || slotPreview.length === 0) ||
                  (batchRest &&
                    (!Number.isInteger(batchSize) ||
                      batchSize < 1 ||
                      batchSize > 500 ||
                      !Number.isFinite(restMinutes) ||
                      restMinutes < 0 ||
                      restMinutes > 10080))
                }
                onClick={submit}
              >
                {busy
                  ? "Processando…"
                  : kind === "stories"
                    ? "Criar fluxo de Stories"
                    : isTrialFlow
                      ? when === "schedule"
                        ? "Agendar fluxo de Reels Teste"
                        : "Criar fluxo de Reels Teste"
                      : when === "schedule"
                        ? "Criar e agendar fluxo"
                        : "Criar fluxo e iniciar"}
              </Button>
            </div>
          </section>
        </div>
      )}

      {/* LISTA DIRETA DE FLUXOS NO MODO COMPOSER (Cancelar / Apagar sem precisar trocar de aba) */}
      {workspace === "composer" && flows.length > 0 && (
        <section
          className="operation-panel ig-panel space-y-3"
          aria-label="Fluxos criados"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">
                Fluxos criados ({flows.length})
              </h2>
              <span className="text-xs text-muted-foreground">
                · {campaignStats.totalPending} envio(s) na fila
              </span>
            </div>
            <button
              type="button"
              onClick={() => setWorkspace("campaigns")}
              className="text-xs font-medium text-muted-foreground hover:text-foreground underline underline-offset-2"
            >
              Ver painel completo de campanhas
            </button>
          </div>

          <div className="divide-y divide-border border-t border-border">
            {flows.map((flow) => {
              const { published: done, pending } = counts.get(flow.id) ?? emptyCounts;
              const state = flow.state || "active";
              const stateLabel = {
                active: "Ativa",
                paused: "Pausada",
                stopped: "Cancelada",
                completed: "Concluída",
              }[state];
              const canCancel =
                pending > 0 || state === "active" || state === "paused";

              return (
                <div
                  key={flow.id}
                  className="ig-campaign-row"
                >
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`ig-state-dot is-${state}`}
                        aria-hidden="true"
                      />
                      <span className="truncate text-sm font-medium text-foreground">
                        {flow.name || "Campanha sem nome"}
                      </span>
                      <span className="chip">{stateLabel}</span>
                      {flow.settings.trialReels && (
                        <span className="chip">Reels Teste</span>
                      )}
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {done} publicado(s) · {pending} na fila
                      </span>
                    </div>
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    {appendButton(flow)}
                    {state === "active" && (
                      <Button size="sm" variant="outline" disabled={busy} className="h-8 text-xs"
                        onClick={() => setSharing({ id: flow.id, name: flow.name || "Campanha sem nome" })}>
                        <Link2 size={13} className="mr-1.5" />
                        Compartilhar fluxo
                      </Button>
                    )}
                    {canCancel && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        className="h-8 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-500/10 hover:text-amber-300"
                        onClick={() => handleCancelFlow(flow.id)}
                      >
                        <Ban size={13} className="mr-1.5" />
                        Cancelar fluxo
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      className="h-8 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => handleDeleteFlow(flow.id)}
                    >
                      <Trash2 size={13} className="mr-1.5" />
                      Apagar fluxo
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* ====================================================================
          WORKSPACE 2: CAMPANHAS (Gestão linear, limpa e orientada a ações)
          ==================================================================== */}
      {workspace === "campaigns" && (
        <section
          id="agonia-flows-active-anchor"
          className="operation-panel ig-panel space-y-4"
          aria-label="Campanhas criadas"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
              <strong className="font-semibold text-foreground">
                {typedFlows.length} campanha(s)
              </strong>
              <span>·</span>
              <span className="tabular-nums">
                {typedStats.totalPending} envio(s) na fila
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {typedFlows.length > 2 && (
                <Input
                  aria-label="Buscar campanha"
                  placeholder="Filtrar por nome…"
                  value={campaignSearch}
                  onChange={(e) => setCampaignSearch(e.target.value)}
                  className="h-8 w-48 text-xs"
                />
              )}
              {(typedStats.active > 0 ||
                typedStats.paused > 0 ||
                typedStats.totalPending > 0) && (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  className="h-8 text-xs text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
                  onClick={() => {
                    const activeTargets = typedFlows.filter(
                      (f) =>
                        !f.state ||
                        f.state === "active" ||
                        f.state === "paused",
                    );
                    setConfirmation({
                      title: `Cancelar ${activeTargets.length} fluxo(s) ativo(s)?`,
                      description: "Os envios pendentes de todos eles serão interrompidos e fluxos cancelados não podem ser retomados.",
                      label: "Cancelar fluxos",
                      run: () => void perform(() => updateCampaigns(activeTargets, "cancel")),
                    });
                  }}
                >
                  <Ban size={13} className="mr-1.5" />
                  Cancelar todos ativos
                </Button>
              )}
              {typedStats.done > 0 && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  className="h-8 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => {
                    const doneTargets = typedFlows.filter(
                      (f) =>
                        f.state === "stopped" || f.state === "completed",
                    );
                    setConfirmation({
                      title: `Apagar ${doneTargets.length} fluxo(s) encerrado(s)?`,
                      description: "Eles saem da lista, junto com o histórico mostrado aqui. Não é possível desfazer.",
                      label: "Apagar fluxos",
                      run: () => void perform(() => updateCampaigns(doneTargets, "delete")),
                    });
                  }}
                >
                  <Trash2 size={13} className="mr-1.5" />
                  Apagar encerrados
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="h-8 text-xs"
                onClick={() => setWorkspace("composer")}
              >
                <Plus size={13} className="mr-1" /> Novo fluxo
              </Button>
            </div>
          </div>

          {filteredFlows.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <p className="text-xs text-muted-foreground">
                {typedFlows.length === 0
                  ? campaignType === "trial"
                    ? "Nenhum fluxo de Reels Teste criado ainda."
                    : "Nenhum fluxo normal criado ainda."
                  : "Nenhuma campanha corresponde ao filtro selecionado."}
              </p>
              {typedFlows.length === 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      if (campaignType === "trial") {
                        setKind("posts");
                        setTrialReels(true);
                        setFormat("Reel");
                      }
                      setWorkspace("composer");
                    }}
                  >
                    {campaignType === "trial"
                      ? "Criar fluxo de Reels Teste"
                      : "Criar primeiro fluxo"}
                  </Button>
                  {campaignType === "normal" && typeCounts.trial > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setCampaignType("trial")}
                    >
                      Ver Reels Teste ({typeCounts.trial})
                    </Button>
                  )}
                  {campaignType === "trial" && typeCounts.normal > 0 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setCampaignType("normal")}
                    >
                      Ver fluxos normais ({typeCounts.normal})
                    </Button>
                  )}
                </div>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setCampaignFilter("all");
                    setCampaignSearch("");
                  }}
                >
                  Limpar filtros
                </Button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border border-t border-border">
              {filteredFlows.map((flow) => {
                const { published: done, pending, review } = counts.get(flow.id) ?? emptyCounts;
                const pct = Math.min(
                  100,
                  Math.round((done / (done + pending || 1)) * 100),
                );
                const state = flow.state || "active";
                const stateLabel = {
                  active: "Ativa",
                  paused: "Pausada",
                  stopped: "Cancelada",
                  completed: "Concluída",
                }[state];

                return (
                  <article key={flow.id} className="ig-campaign-row">
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`ig-state-dot is-${state}`}
                          aria-hidden="true"
                        />
                        <strong className="truncate text-sm font-medium text-foreground">
                          {flow.name || "Campanha sem nome"}
                        </strong>
                        <span className="chip">{stateLabel}</span>
                        {flow.settings.trialReels && (
                          <span className="chip">Reels Teste</span>
                        )}
                        <span className="text-xs text-muted-foreground">
                          {flow.settings.kind === "stories"
                            ? "Stories"
                            : flow.settings.trialReels
                              ? flow.settings.trialGraduation === "SS_PERFORMANCE"
                                ? "Reels Teste (graduação automática)"
                                : "Reels Teste (manual)"
                              : "Posts"}{" "}
                          ·{" "}
                          {flow.settings.repeat === "loop"
                            ? `Loop (ciclo ${flow.cycle || 1})`
                            : "Ciclo único"}
                        </span>
                      </div>

                      {["active", "paused"].includes(state) && <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="text-xs text-muted-foreground">{flow.settings.accountIds.length} conta(s) neste fluxo</span>
                        <Button size="sm" variant="outline" disabled={busy || state !== "active"} className="h-8 text-xs" onClick={() => {
                          setSyncFlowId(flow.id);
                          setSyncAccountIds([]);
                          void onCreated();
                        }}><Plus size={13} className="mr-1.5" />Conectar conta ao fluxo</Button>
                        {state === "paused" && <span className="text-xs text-muted-foreground">Retome a campanha para conectar uma conta.</span>}
                      </div>}
                      {flow.last_error && (
                        <p role="status" className="text-xs text-warning">
                          {flow.last_error === "no_available_accounts"
                            ? "Nenhuma conta disponível para publicar neste fluxo."
                            : flow.last_error === "no_available_media"
                              ? "Nenhuma mídia disponível para continuar neste fluxo."
                              : "Não foi possível preparar o próximo ciclo. As tentativas anteriores estão registradas na fila."}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs tabular-nums text-muted-foreground">
                        <span>{done} publicado(s)</span>
                        <span>·</span>
                        <span>{pending} na fila</span>
                        {review > 0 && (
                          <>
                            <span>·</span>
                            <span className="text-warning">
                              {review} item(ns) ignorado(s) após erro ou falta de confirmação
                            </span>
                          </>
                        )}
                        <span>·</span>
                        <span>
                          {flow.settings.schedule === "slots"
                            ? `Horários: ${flow.settings.slots?.join(", ")}`
                            : `GAP ${flow.settings.gapMinutes} min`}
                        </span>
                      </div>

                      <div className="flex max-w-md items-center gap-2.5 pt-0.5">
                        <div className="h-1 flex-1 overflow-hidden rounded-full bg-secondary">
                          <div
                            className="h-full rounded-full bg-primary transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <span className="text-[11px] tabular-nums text-muted-foreground">
                          {pct}%
                        </span>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {appendButton(flow)}
                      {state === "active" && (
                        <Button size="sm" variant="outline" disabled={busy} className="h-8 text-xs"
                          onClick={() => setSharing({ id: flow.id, name: flow.name || "Campanha sem nome" })}>
                          <Link2 size={13} className="mr-1.5" />
                          Compartilhar fluxo
                        </Button>
                      )}
                      {["active", "paused"].includes(state) && (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy}
                          className="h-8 text-xs"
                          onClick={() =>
                            void perform(async () => {
                              await controlFlow(
                                flow.id,
                                state === "paused" ? "resume" : "pause",
                              );
                              await onCreated();
                            })
                          }
                        >
                          {state === "paused"
                            ? "Retomar campanha"
                            : "Pausar campanha"}
                        </Button>
                      )}

                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button
                            size="icon"
                            variant="ghost"
                            disabled={busy}
                            className="h-8 w-8"
                            aria-label={`Mais ações de ${flow.name || "Campanha sem nome"}`}
                            title="Mais ações"
                          >
                            <MoreHorizontal size={16} aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem onSelect={() => reuseFlow(flow)}>
                            <Copy size={14} aria-hidden="true" />
                            Reusar
                          </DropdownMenuItem>
                          <DropdownMenuSeparator />
                          {(pending > 0 || state === "active" || state === "paused") && (
                            <DropdownMenuItem onSelect={() => handleCancelFlow(flow.id)}>
                              <Ban size={14} aria-hidden="true" />
                              Cancelar fluxo
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem
                            className="text-destructive focus:text-destructive"
                            onSelect={() => handleDeleteFlow(flow.id)}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            Apagar fluxo
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                    {["active", "paused"].includes(state) && (
                      <FlowHealthPanel
                        flow={flow}
                        rows={healthQuery.data && (healthQuery.data.flows[flow.id] ?? [])}
                        accounts={accounts}
                        checkedAt={healthQuery.data?.checked_at}
                        failed={healthQuery.isError}
                        onRetry={() => void healthQuery.refetch()}
                      />
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function MediaCaption({
  media,
  index,
  busy,
  save,
}: {
  media: Media;
  index: number;
  busy: boolean;
  save: (text: string) => Promise<void>;
}) {
  const [text, setText] = useState(media.caption);
  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2">
        <Label
          htmlFor={`caption-${media.id}`}
          className="text-[11px] text-muted-foreground"
        >
          Mídia {index + 1}
        </Label>
        {text !== media.caption && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void save(text)}
            className="text-[11px] font-medium text-foreground underline underline-offset-2"
          >
            Salvar
          </button>
        )}
      </div>
      <Textarea
        id={`caption-${media.id}`}
        rows={2}
        className="text-xs"
        value={text}
        maxLength={2200}
        placeholder="Legenda exclusiva desta mídia…"
        onChange={(e) => setText(e.target.value)}
      />
    </div>
  );
}

