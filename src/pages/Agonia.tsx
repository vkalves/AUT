import { supabase } from "@/integrations/supabase/client";
import { ON_TIME, publicationWait } from "@/features/instagram-publisher/publication-wait";
import { MediaPreview } from "@/features/instagram-publisher/MediaPreview";
import { mediaLabel } from "@/features/instagram-publisher/media-label";
import { InsightsPermissionNotice } from "@/features/instagram-publisher/InsightsPermissionNotice";
import { loginRequest } from "@/features/instagram-publisher/login";
import type { MetaConfig } from "@/features/meta-developer/meta-apps";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Film,
  Folder,
  Heart,
  Image as ImageIcon,
  Instagram,
  Layers,
  Link2,
  Loader2,
  MoreHorizontal,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Tag,
  Trash2,
  TrendingDown,
  TrendingUp,
  Trophy,
  Upload,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import "@/features/instagram-publisher/accounts-clean.css";
import { useAuth } from "@/contexts/AuthContext";
import { loadAccountPhotos } from "@/features/instagram-publisher/account-api";
import { AccountNotes } from "@/features/instagram-publisher/AccountNotes";
import { useInstagramAnalytics } from "@/features/instagram-publisher/useInstagramAnalytics";
import { accountViewsRanking } from "@/features/instagram-publisher/account-views-ranking";
import { reelMetrics } from "@/features/instagram-publisher/reel-metrics";
import { usePublishedReelsToday } from "@/features/instagram-publisher/usePublishedReelsToday";
import "@/features/instagram-publisher/account-views-ranking.css";
import { RemoveInstagramAccount } from "@/features/instagram-publisher/RemoveInstagramAccount";
import type { PublisherAccount } from "@/features/instagram-publisher/api";
import { ConnectAccount } from "@/features/instagram-publisher/ConnectAccount";
import Flows from "@/features/instagram-publisher/Flows";
import { useFlowHealth } from "@/features/instagram-publisher/flow-health";
import { AgoniaAlerts } from "@/components/agonia/AgoniaAlerts";
import { useInstagramMonitor } from "@/features/instagram-publisher/InstagramAlerts";
import { accountHealthState, healthLabels, monitorRequest } from "@/features/instagram-publisher/monitor";
import {
  cancelFlow,
  deleteFlow,
  loadFlowData,
} from "@/features/instagram-publisher/flows-api";
import {
  cancelAllScheduled,
  cancelPost,
  connections,
  queueCounts,
  listAccounts,
  listQueuePosts,
  publisherRequest,
  savePost,
  saveAccountNotes,
  uploadMedia,
} from "@/features/instagram-publisher/api";
import {
  consumeRecentInstagramConnection,
  subscribeOAuthPopupFinished,
} from "@/features/instagram-publisher/browser-login";
import {
  META_API_QUEUE_OPTIONS,
  runRateLimited,
} from "@/lib/rate-limit-queue";
import type { Post } from "@/features/instagram-publisher/model";
import {
  TIMEZONES,
  buildSchedule,
  clampInterval,
  groupAccountsByFolder,
  loadAccountMeta,
  loadAgoniaProfile,
  loadSettings,
  localToUtcIso,
  parseCaptionVariants,
  saveAccountMeta,
  saveAgoniaProfile,
  saveSettings,
  type AccountMetaMap,
} from "@/features/agonia/schedule";
import { AccountsOrganizer } from "@/features/instagram-publisher/AccountsOrganizer";
import { useAccountOrganization } from "@/features/instagram-publisher/useAccountOrganization";
import type { OrganizerAccount } from "@/features/instagram-publisher/account-organization";
import "@/features/agonia/agonia.css";
import { DashboardNext, DashboardNow, DashboardPublications, DashboardRecent, DashboardViewsChart } from "@/features/agonia/DashboardOverview";
import { useDashboardActivity } from "@/features/agonia/dashboard-activity";
import "@/features/agonia/dashboard.css";

const Administration = lazy(() => import("@/features/administration/Administration"));
const ConnectionAccessSummary = lazy(() => import("@/features/administration/ConnectionAccessSummary"));

const AccountViews = lazy(() => import("@/features/instagram-publisher/AccountViews"));
const MetaDeveloper = lazy(() => import("@/features/meta-developer/MetaDeveloper"));

type Section =
  | "admin"
  | "meta-developer"
  | "visualizacoes"
  | "metricas"
  | "dashboard"
  | "fluxos"
  | "alertas"
  | "conectar"
  | "instagram"
  | "reels-new"
  | "stories"
  | "scheduled"
  | "reels"
  | "reels-test"
  | "settings"
  | "profile";

const VALID_SECTIONS = new Set<Section>([
  "admin",
  "meta-developer",
  "visualizacoes",
  "metricas",
  "dashboard",
  "fluxos",
  "alertas",
  "conectar",
  "instagram",
  "reels-new",
  "stories",
  "scheduled",
  "reels",
  "reels-test",
  "settings",
  "profile",
]);

function defaultDateTimeLocal() {
  const date = new Date(Date.now() + 10 * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function isToday(iso?: string | null) {
  if (!iso) return false;
  const d = new Date(iso);
  const now = new Date();
  return (
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  );
}

function isWithinDays(iso: string | null | undefined, days: number) {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && Date.now() - t <= days * 86_400_000;
}

function statusBadge(status: Post["status"]) {
  switch (status) {
    case "published":
      return <span className="badge badge-green">Publicado</span>;
    case "scheduled":
    case "processing":
      return (
        <span className="badge badge-yellow">
          {status === "processing" ? "Processando" : "Agendado"}
        </span>
      );
    case "failed":
    case "uncertain":
      return (
        <span className="badge badge-red">
          {status === "uncertain" ? "Verificar" : "Falhou"}
        </span>
      );
    default:
      return (
        <span className="badge badge-gray">
          {status === "cancelled" ? "Cancelado" : "Rascunho"}
        </span>
      );
  }
}

export default function Agonia() {
  const { section: rawSection } = useParams<{ section?: string }>();
  const section: Section =
    rawSection && VALID_SECTIONS.has(rawSection as Section)
      ? (rawSection as Section)
      : "dashboard";
  const navigate = useNavigate();
  const { user } = useAuth();
  const queryClient = useQueryClient();

  const accountsQuery = useQuery({
    queryKey: ["instagram-publisher-accounts", user?.id],
    queryFn: () => listAccounts(user!.id),
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const linksQuery = useQuery({
    queryKey: ["instagram-publisher-links", user?.id],
    queryFn: connections,
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const postsQuery = useQuery({
    queryKey: ["instagram-publisher", user?.id],
    queryFn: () => listQueuePosts(user!.id),
    enabled: !!user,
    refetchInterval: 20_000,
  });

  const [firstConnectionVisit, setFirstConnectionVisit] = useState(() => {
    try { return !!user && user.user_metadata?.avanca_connection_hint_seen !== true && localStorage.getItem(`avanca:first-connection-seen:${user.id}`) !== "1"; }
    catch { return true; }
  });
  const rememberingFirstVisit = useRef(false);
  useEffect(() => {
    if (!user || accountsQuery.isPending || accountsQuery.isError) return;
    const remember = () => {
      try { localStorage.setItem(`avanca:first-connection-seen:${user.id}`, "1"); } catch { /* Browser storage may be disabled. */ }
      if (!rememberingFirstVisit.current && user.user_metadata?.avanca_connection_hint_seen !== true) {
        rememberingFirstVisit.current = true;
        // Cosmetic onboarding preference, never used for access control.
        void supabase.auth.updateUser({ data: { avanca_connection_hint_seen: true } }).catch(() => {});
      }
    };
    if (accountsQuery.data?.length || postsQuery.data?.length) {
      setFirstConnectionVisit(false);
      remember();
      return;
    }
    if (section !== "dashboard") { setFirstConnectionVisit(false); return; }
    if (firstConnectionVisit) {
      remember();
    }
  }, [user, section, accountsQuery.isPending, accountsQuery.isError, accountsQuery.data, postsQuery.data, firstConnectionVisit]);

  const accounts = useMemo(() => accountsQuery.data ?? [], [accountsQuery.data]);
  const links = useMemo(() => linksQuery.data ?? [], [linksQuery.data]);
  const posts = useMemo(() => postsQuery.data ?? [], [postsQuery.data]);
  // The lists only bring the first rows; with many accounts the totals come from the server.
  const countsQuery = useQuery({
    queryKey: ["instagram-publisher", user?.id, "counts"],
    queryFn: queueCounts,
    enabled: !!user,
    refetchInterval: 30_000,
    retry: false,
  });
  const totals = useMemo(() => {
    const server = countsQuery.data;
    const today = new Date().toLocaleDateString("sv-SE");
    const tally = (list: Post[]) => ({
      scheduled: list.filter((p) => p.status === "scheduled" || p.status === "processing").length,
      published: list.filter((p) => p.status === "published").length,
      published_today: list.filter((p) => p.status === "published" && (p.published_at || p.scheduled_at) &&
        new Date(p.published_at || p.scheduled_at!).toLocaleDateString("sv-SE") === today).length,
      failed: list.filter((p) => p.status === "failed" || p.status === "uncertain").length,
      cancelled: list.filter((p) => p.status === "cancelled").length,
      active: list.filter((p) => p.status !== "cancelled").length,
    });
    if (!server) return tally(posts);
    // Drafts are not jobs: the server totals do not include them.
    const drafts = tally(posts.filter((p) => p.source === "draft"));
    return {
      scheduled: server.scheduled + drafts.scheduled,
      published: server.published + drafts.published,
      published_today: server.published_today + drafts.published_today,
      failed: server.failed + drafts.failed,
      cancelled: server.cancelled + drafts.cancelled,
      active: server.scheduled + server.published + server.failed + drafts.active,
    };
  }, [countsQuery.data, posts]);
  const [confirmCancelAll, setConfirmCancelAll] = useState(false);
  const [cancellingAll, setCancellingAll] = useState(false);
  const [flowToEnd, setFlowToEnd] = useState<{ id: string; name: string; paused: boolean; pending: number; action: "cancel" | "delete" } | null>(null);
  const [endingFlow, setEndingFlow] = useState(false);

  const photoQueryKey = ["instagram-account-photos", user?.id, accounts.map((a) => a.id).join(",")];
  const [photoRefreshBusy, setPhotoRefreshBusy] = useState(false);
  const photosQuery = useQuery({
    queryKey: photoQueryKey,
    queryFn: () => loadAccountPhotos(accounts.map((a) => a.id)),
    enabled: section === "instagram" && !!user && accounts.length > 0,
    staleTime: 30 * 60_000,
    retry: false,
  });
  const photoMap = useMemo(() => new Map((photosQuery.data || []).map((photo) => [photo.account_id, photo.avatar_url])), [photosQuery.data]);

  const monitor = useInstagramMonitor();
  const flowsQuery = useQuery({
    queryKey: ["ig-flows", user?.id],
    queryFn: () => loadFlowData(user!.id),
    enabled: !!user,
    refetchInterval: 30_000,
  });

  const flowById = useMemo(() => new Map((flowsQuery.data?.flows ?? []).map(flow => [flow.id, flow])), [flowsQuery.data?.flows]);
  const connectionById = useMemo(() => new Map(links.map(link => [link.account_id, link])), [links]);
  const waitingMessage = (post: Post) => publicationWait(post, flowById.get(post.flow_id ?? ""), connectionById.get(post.account_id));

  const activeAlerts = useMemo(
    () =>
      monitor.data?.alerts.filter((a) =>
        !a.resolved_at && a.state !== "followers"
      ) ?? [],
    [monitor.data?.alerts],
  );
  const unreadAlerts = useMemo(
    () => monitor.data?.alerts.filter((a) => !a.read_at && !a.resolved_at) ?? [],
    [monitor.data?.alerts],
  );
  const healthList = useMemo(
    () => monitor.data?.health ?? [],
    [monitor.data?.health],
  );
  const healthMap = useMemo(
    () => new Map(healthList.map((h) => [h.account_id, h])),
    [healthList],
  );
  const degradedAccounts = useMemo(() => {
    return accounts.filter((a) => {
      const h = healthMap.get(a.id);
      const c = links.find((conn) => conn.account_id === a.id);
      return (
        (h && h.state !== "healthy" && h.state !== "unknown") ||
        c?.reconnect_required
      );
    });
  }, [accounts, healthMap, links]);

  const activeFlows = useMemo(
    () =>
      flowsQuery.data?.flows.filter(
        (f) => !f.state || f.state === "active" || f.state === "paused",
      ) ?? [],
    [flowsQuery.data?.flows],
  );

  const flowHealthQuery = useFlowHealth(user?.id, section === "dashboard" && activeFlows.length > 0);

  // Settings & Local Persistence
  const [settings, setSettings] = useState(() => loadSettings(user?.id));
  const metaConfig = useQuery({ queryKey: ["meta-apps", user?.id],
    queryFn: () => loginRequest<MetaConfig>("apps"), enabled: !!user, staleTime: 30000 });
  const metaApps = useMemo(() => metaConfig.data?.apps || [], [metaConfig.data]);
  const [selectedAppId, setSelectedAppId] = useState<string>("");
  const [accountMeta, setAccountMeta] = useState<AccountMetaMap>(() =>
    loadAccountMeta(user?.id),
  );
  const organization = useAccountOrganization({
    userId: user?.id,
    accounts,
    accountsReady: accountsQuery.isSuccess,
    accountMeta,
    setAccountMeta,
  });
  const allKnownFolders = organization.folders;
  const [recentConnectedAccount, setRecentConnectedAccount] = useState<{
    username: string;
    accountId?: string;
  } | null>(null);
  const [recentFolderChoice, setRecentFolderChoice] = useState("");
  const [pendingFolderSync, setPendingFolderSync] = useState<{
    username: string;
    accountId?: string;
    folder: string;
  } | null>(null);
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});

  // Meta App form state

  const [opsBusy, setOpsBusy] = useState(false);

  // Reel Composer state
  const [reelVideos, setReelVideos] = useState<File[]>([]);
  const [reelCover, setReelCover] = useState<File | null>(null);
  const [reelCaption, setReelCaption] = useState("");
  const [reelVariants, setReelVariants] = useState("");
  const [reelMode, setReelMode] = useState<"sequence" | "schedule" | "now" | "repeat">("sequence");
  const [reelTimezone, setReelTimezone] = useState(settings.timezone);
  const [reelInterval, setReelInterval] = useState(settings.intervalMinutes || 10);
  const [reelScheduledAt, setReelScheduledAt] = useState(defaultDateTimeLocal);
  const [reelRepeatCount, setReelRepeatCount] = useState(2);
  const [reelAccountIds, setReelAccountIds] = useState<string[]>([]);
  const [reelBusy, setReelBusy] = useState(false);
  const [reelProgress, setReelProgress] = useState("");

  // Stories Composer state
  const [storyFile, setStoryFile] = useState<File | null>(null);
  const [storyMode, setStoryMode] = useState<"now" | "schedule">("now");
  const [storyTimezone, setStoryTimezone] = useState(settings.timezone);
  const [storyScheduledAt, setStoryScheduledAt] = useState(defaultDateTimeLocal);
  const [storyAccountIds, setStoryAccountIds] = useState<string[]>([]);
  const [storyBusy, setStoryBusy] = useState(false);

  // Scheduled & Published filters/pagination
  const [schedFolderFilter, setSchedFolderFilter] = useState("*");
  const [schedAccountFilter, setSchedAccountFilter] = useState("");
  const [schedFormatFilter, setSchedFormatFilter] = useState("all");
  const [schedSearch, setSchedSearch] = useState("");
  const [schedPage, setSchedPage] = useState(1);
  const [pubTab, setPubTab] = useState<"all" | "scheduled" | "published" | "failed" | "cancelled">("all");
  const [pubFolderFilter, setPubFolderFilter] = useState("*");
  const [pubAccountFilter, setPubAccountFilter] = useState("");
  const [pubFormatFilter, setPubFormatFilter] = useState("all");
  const [pubSearch, setPubSearch] = useState("");
  const [pubPage, setPubPage] = useState(1);

  // Diagnostic Reel Test state
  const [diagAccountId, setDiagAccountId] = useState("");
  const [diagVideo, setDiagVideo] = useState<File | null>(null);
  const [diagCaption, setDiagCaption] = useState("Teste");
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagSteps, setDiagSteps] = useState<
    Array<{ title: string; detail: string; done: boolean }>
  >([]);

  // Profile state
  const fallbackDisplayName =
    (typeof user?.user_metadata?.display_name === "string" &&
      user.user_metadata.display_name.trim()) ||
    user?.email?.split("@")[0] ||
    "Operador";
  const [profile, setProfile] = useState(() =>
    loadAgoniaProfile(user?.id, fallbackDisplayName),
  );

  useEffect(() => {
    const loaded = loadSettings(user?.id);
    setSettings(loaded);
    setReelTimezone(loaded.timezone);
    setStoryTimezone(loaded.timezone);
    setReelInterval(loaded.intervalMinutes || 10);
    setReelCaption((prev) => prev || loaded.defaultCaption);
    setAccountMeta(loadAccountMeta(user?.id));
    setProfile(loadAgoniaProfile(user?.id, fallbackDisplayName));
  }, [user?.id, fallbackDisplayName]);

  // Recebe conexões concluídas (popup ou mesma aba) para aplicar pasta ou oferecer organização rápida
  useEffect(() => {
    if (!user?.id) return;
    const handleIncoming = (incoming: {
      username?: string;
      accountId?: string;
      folder?: string;
      folderAssigned?: boolean;
    }) => {
      const cleanUsername = incoming.username?.trim().replace(/^@/, "");
      if (!cleanUsername) return;
      if (incoming.folderAssigned) {
        setPendingFolderSync({
          username: cleanUsername,
          accountId: incoming.accountId,
          folder: (incoming.folder || "").trim(),
        });
        setRecentConnectedAccount((current) =>
          current &&
          current.username.toLowerCase() === cleanUsername.toLowerCase()
            ? null
            : current,
        );
      } else {
        setRecentConnectedAccount({
          username: cleanUsername,
          accountId: incoming.accountId,
        });
        setRecentFolderChoice("");
      }
    };

    const recent = consumeRecentInstagramConnection();
    if (recent) {
      handleIncoming(recent);
    }

    return subscribeOAuthPopupFinished((evt) => {
      if (evt.username) {
        handleIncoming(evt);
      }
    });
  }, [user?.id]);

  // Aplica pasta escolhida na tela de confirmação assim que a conta estiver disponível
  useEffect(() => {
    if (!user?.id || !pendingFolderSync) return;
    const match = accounts.find(
      (acc) =>
        (pendingFolderSync.accountId &&
          acc.id === pendingFolderSync.accountId) ||
        acc.username.toLowerCase() ===
          pendingFolderSync.username.toLowerCase(),
    );
    const targetId = match?.id || pendingFolderSync.accountId;
    if (!targetId) return;

    organization.moveAccounts([targetId], pendingFolderSync.folder.trim());
    setPendingFolderSync(null);
  }, [user?.id, accounts, pendingFolderSync, organization]);

  // Garante que cada conta tenha um activeSince registrado
  useEffect(() => {
    if (!user?.id || !accounts.length) return;
    let metaChanged = false;
    const latest = loadAccountMeta(user.id);
    const next: AccountMetaMap = { ...accountMeta, ...latest };
    for (const id of Object.keys(accountMeta)) {
      if (latest[id]) {
        next[id] = { ...accountMeta[id], ...latest[id] };
      }
    }

    for (const acc of accounts) {
      if (!next[acc.id]?.activeSince) {
        const accPosts = posts.filter((p) => p.account_id === acc.id);
        const timestamps: number[] = [];
        if (acc.created_at) {
          const t = Date.parse(acc.created_at);
          if (Number.isFinite(t)) timestamps.push(t);
        }
        for (const p of accPosts) {
          const t = Date.parse(p.published_at || p.created_at);
          if (Number.isFinite(t)) timestamps.push(t);
        }
        const earliest =
          timestamps.length > 0
            ? new Date(Math.min(...timestamps)).toISOString()
            : new Date().toISOString();
        next[acc.id] = {
          ...next[acc.id],
          activeSince: earliest,
        };
        metaChanged = true;
      }
    }

    if (metaChanged) {
      setAccountMeta(next);
      saveAccountMeta(user.id, next);
    }
  }, [user?.id, accounts, posts, accountMeta]);

  useEffect(() => {
    if (accounts.length) {
      setReelAccountIds((prev) =>
        prev.length ? prev : accounts.map((a) => a.id),
      );
      setStoryAccountIds((prev) =>
        prev.length ? prev : accounts.map((a) => a.id),
      );
      setDiagAccountId((prev) => prev || accounts[0].id);
    }
  }, [accounts]);

  const activeMetaApp = useMemo(
    () =>
      metaApps.find((a) => a.id === selectedAppId) ||
      metaApps.find((a) => a.active) ||
      metaApps[0],
    [metaApps, selectedAppId],
  );

  const accountNames = useMemo(
    () => new Map(accounts.map((a) => [a.id, a.username])),
    [accounts],
  );

  const linkMap = useMemo(
    () => new Map(links.map((l) => [l.account_id, l])),
    [links],
  );

  const accountFolderGroups = useMemo(
    () => groupAccountsByFolder(accounts, accountMeta, allKnownFolders),
    [accounts, accountMeta, allKnownFolders],
  );

  const stats = useMemo(() => {
    return {
      connected: accounts.length,
      scheduled: totals.scheduled,
      failed: totals.failed,
    };
  }, [accounts.length, totals]);

  const activityQuery = useDashboardActivity(user?.id, section === "dashboard", settings.timezone);
  const flowNames = useMemo(() => new Map((flowsQuery.data?.flows ?? []).map((flow) => [flow.id, flow.name])), [flowsQuery.data?.flows]);
  const inviteToConnect = firstConnectionVisit && postsQuery.isSuccess && !posts.length && !accountsQuery.isPending && !accountsQuery.isError && accounts.length === 0;
  const flowCards = activeFlows.slice(0, 3).map((flow) => {
    const summary = flowsQuery.data?.report?.flows.find((item) => item.id === flow.id);
    const jobs = posts.filter((p) => p.flow_id === flow.id);
    return {
      flow,
      published: summary?.published ?? jobs.filter((p) => p.status === "published").length,
      pending: summary?.pending ?? jobs.filter((p) => p.status === "scheduled").length,
    };
  });

  // Filtro por modelo e por pasta no Ranking de Contas
  const MODEL_OPTIONS = [
    { id: "all", label: "Todas as contas" },
    { id: "bianca-rossi", label: "Bianca Rossi" },
    { id: "sara-isabel", label: "Sara Isabel" },
    { id: "leticia-torres", label: "Letícia Torres" },
  ] as const;
  const [selectedModel, setSelectedModel] = useState<string>("all");
  const [selectedDashboardFolder, setSelectedDashboardFolder] = useState<string>("*");
  const selectedModelLabel =
    MODEL_OPTIONS.find((m) => m.id === selectedModel)?.label ?? "Todas as contas";

  const getRankBadge = (pos: number) => (
    <span className="rank-pos-badge" title={`${pos}º Lugar no ranking`}>
      {pos}
    </span>
  );

  const dashHour = new Date().getHours();
  const dashGreeting = useMemo(() => {
    // ☀️ Manhã: das 5h às 12h
    if (dashHour >= 5 && dashHour < 12) {
      return "Bom dia! Vamos aos resultados.";
    }
    // 🌤️ Tarde: das 12h às 18h
    if (dashHour >= 12 && dashHour < 18) {
      return "Boa tarde! Vamos aos resultados.";
    }
    // 🌙 Noite: das 18h à 0h
    if (dashHour >= 18 && dashHour < 24) {
      return "Boa noite! Vamos aos resultados.";
    }
    // 🦉 Madrugada: da 0h às 5h
    return "Olá! Seu espaço está pronto.";
  }, [dashHour]);

  const { report: viewsReport, loadingMore: viewsLoadingMore, loadMore: loadMoreViews, refreshMetrics: refreshViews } = useInstagramAnalytics(user?.id, section === "dashboard", 300_000, { progressive: true });
  // With many accounts the first reading takes a while: what already arrived is shown.
  const loadingViews = useMemo(() => new Set((viewsReport.data?.accounts ?? []).filter((account) => account.loading).map((account) => account.account_id)), [viewsReport.data]);
  // The card only speaks when the number cannot be trusted; how it is counted stays in the hint.
  const viewsNote = (metric: { value: number | null }) => {
    const note = viewsReport.isError ? "Falha ao atualizar"
      : loadingViews.size ? `Consultando: ${viewsReport.data!.accounts.length - loadingViews.size} de ${viewsReport.data!.accounts.length} contas`
        : !viewsReport.isPending && metric.value === null ? "Métrica indisponível" : "";
    return note && <span className="home-metric-note">{note}</span>;
  };
  const viewsHint = (metric: { partial: boolean }) => `${metric.partial ? "Total parcial: há Reels que a consulta ainda não trouxe. " : ""}Total dos Reels consultados, atualizado a cada 5 minutos.`;
  const publishedToday = usePublishedReelsToday(user?.id, section === "dashboard", settings.timezone);
  const dashboardAccounts = useMemo(() => {
    const byId = new Map<string, { id: string; username: string; shared: boolean }>();
    for (const acc of accounts) {
      byId.set(acc.id, { id: acc.id, username: acc.username, shared: false });
    }
    for (const rep of viewsReport.data?.accounts ?? []) {
      if (!byId.has(rep.account_id)) {
        byId.set(rep.account_id, {
          id: rep.account_id,
          username: rep.profile?.username || rep.account_id,
          shared: !!rep.shared,
        });
      }
    }
    return [...byId.values()];
  }, [accounts, viewsReport.data]);
  const reels = useMemo(() => reelMetrics(dashboardAccounts.map(a => a.id), viewsReport.data), [dashboardAccounts, viewsReport.data]);
  const accountViewsMetrics = useMemo(() => {
    const rankedAccounts = dashboardAccounts.map((acc) => ({
      id: acc.id,
      username: acc.username,
      shared: acc.shared,
      model: accountMeta[acc.id]?.modelName ?? null,
      folder: accountMeta[acc.id]?.folder?.trim() || "",
    }));
    const target = MODEL_OPTIONS.find((m) => m.id === selectedModel)?.label.toLowerCase();
    const byModel = selectedModel === "all" ? rankedAccounts : rankedAccounts.filter((acc) => acc.model?.toLowerCase() === selectedModel || acc.model?.toLowerCase() === target);
    const filtered = selectedDashboardFolder === "*" ? byModel : byModel.filter((acc) => acc.folder === selectedDashboardFolder);
    return { ...accountViewsRanking(filtered, viewsReport.data), accountIds: filtered.map(account => account.id) };
  }, [dashboardAccounts, accountMeta, viewsReport.data, selectedModel, selectedDashboardFolder]);


  async function refreshAll() {
    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: ["instagram-publisher-accounts", user?.id],
      }),
      queryClient.invalidateQueries({
        queryKey: ["instagram-publisher-links", user?.id],
      }),
      queryClient.invalidateQueries({
        queryKey: ["instagram-publisher", user?.id],
      }),
      queryClient.invalidateQueries({
        queryKey: ["instagram-monitor", user?.id],
      }),
      queryClient.invalidateQueries({
        queryKey: ["ig-flows", user?.id],
      }),
      queryClient.invalidateQueries({ queryKey: ["ig-analytics", user?.id] }),
      queryClient.invalidateQueries({ queryKey: ["ig-published-today", user?.id] }),
    ]);
  }

  function saveModelForAccount(accountId: string, username: string) {
    if (!user) return;
    const value = (
      modelDrafts[accountId] ??
      accountMeta[accountId]?.modelName ??
      ""
    ).trim();
    const next: AccountMetaMap = {
      ...accountMeta,
      [accountId]: {
        ...accountMeta[accountId],
        modelName: value || "Sem modelo",
        metaAppId: activeMetaApp?.id,
      },
    };
    setAccountMeta(next);
    saveAccountMeta(user.id, next);
    toast.success(`Modelo salvo para @${username}`);
  }

  function saveNameForAccount(accountId: string, username: string) {
    if (!user) return;
    const value = (
      nameDrafts[accountId] ??
      accountMeta[accountId]?.customName ??
      ""
    ).trim();
    const next: AccountMetaMap = {
      ...accountMeta,
      [accountId]: {
        ...accountMeta[accountId],
        customName: value,
      },
    };
    setAccountMeta(next);
    saveAccountMeta(user.id, next);
    toast.success(
      value
        ? `Nome "${value}" salvo para @${username}`
        : `Nome personalizado removido de @${username}`,
    );
  }

  function setFolderForAccount(
    accountId: string,
    username: string,
    folderName: string,
  ) {
    if (!user) return;
    const cleanFolder = folderName.trim();
    organization.moveAccounts([accountId], cleanFolder);
    if (
      recentConnectedAccount &&
      (recentConnectedAccount.accountId === accountId ||
        recentConnectedAccount.username.toLowerCase() ===
          username.toLowerCase())
    ) {
      setRecentConnectedAccount(null);
      setRecentFolderChoice("");
    }
    toast.success(
      cleanFolder
        ? `@${username} movida para a pasta "${cleanFolder}".`
        : `@${username} movida para Sem pasta.`,
    );
  }

  function getAccountActiveDays(acc: { id: string; created_at?: string }) {
    const accPosts = posts.filter((p) => p.account_id === acc.id);
    const timestamps: number[] = [];
    const savedSince = accountMeta[acc.id]?.activeSince;
    if (savedSince) {
      const t = Date.parse(savedSince);
      if (Number.isFinite(t)) timestamps.push(t);
    }
    if (acc.created_at) {
      const t = Date.parse(acc.created_at);
      if (Number.isFinite(t)) timestamps.push(t);
    }
    for (const p of accPosts) {
      const t = Date.parse(p.published_at || p.created_at);
      if (Number.isFinite(t)) timestamps.push(t);
    }
    const startMs = timestamps.length > 0 ? Math.min(...timestamps) : Date.now();
    const elapsedDays = Math.floor((Date.now() - startMs) / 86_400_000) + 1;
    return Math.max(1, elapsedDays);
  }

  async function verifyAllAccounts() {
    if (!accounts.length || !user) return;
    setOpsBusy(true);
    let okCount = 0;
    const nowIso = new Date().toISOString();
    const nextMeta: AccountMetaMap = { ...accountMeta };
    try {
      await runRateLimited(
        accounts,
        async (acc) => {
          try {
            await monitorRequest("refresh", acc.id).catch(() => null);
            await publisherRequest("verify", { account_id: acc.id });
            okCount += 1;
            nextMeta[acc.id] = { ...nextMeta[acc.id], lastCheckedAt: nowIso };
          } catch {
            /* continue checking remaining accounts */
          }
        },
        META_API_QUEUE_OPTIONS,
      );
      setAccountMeta(nextMeta);
      saveAccountMeta(user.id, nextMeta);
      await refreshAll();
      toast.success(
        `Verificação concluída: ${okCount} de ${accounts.length} conta(s) saudável(is).`,
      );
    } finally {
      setOpsBusy(false);
    }
  }

  async function resumePausedAccounts() {
    const paused = links.filter((l) => l.paused);
    if (!paused.length) return;
    setOpsBusy(true);
    try {
      await runRateLimited(
        paused,
        async (item) => {
          await publisherRequest("pause", {
            account_id: item.account_id,
            paused: false,
          });
        },
        META_API_QUEUE_OPTIONS,
      );
      await refreshAll();
      toast.success(`${paused.length} conta(s) reativada(s).`);
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Erro ao reativar contas.",
      );
    } finally {
      setOpsBusy(false);
    }
  }

  const organizerAccounts = useMemo<OrganizerAccount[]>(() => {
    const queued = new Map<string, number>();
    const server = countsQuery.data?.accounts;
    for (const [id, counts] of Object.entries(server ?? {})) queued.set(id, counts.scheduled);
    for (const post of posts) {
      // The server already counted the jobs; drafts are not jobs.
      if (server && post.source !== "draft") continue;
      if (post.status === "scheduled" || post.status === "processing") queued.set(post.account_id, (queued.get(post.account_id) ?? 0) + 1);
    }
    const alerted = new Set(activeAlerts.map((alert) => alert.account_id));
    return accounts.map((acc) => {
      const link = linkMap.get(acc.id);
      const state = accountHealthState(healthMap.get(acc.id), link?.reconnect_required);
      const unhealthy = !["healthy", "unknown"].includes(state);
      return {
        id: acc.id,
        username: acc.username,
        name: accountMeta[acc.id]?.customName?.trim() || "",
        folder: accountMeta[acc.id]?.folder?.trim() || "",
        reconnect: !!link?.reconnect_required,
        problem: unhealthy || alerted.has(acc.id),
        paused: !!link?.paused,
        statusLabel: link?.reconnect_required || state === "reconnect" || state === "permissions"
          ? "Reconectar" : unhealthy ? healthLabels[state] : link?.paused ? "Pausada" : "Conectada",
        queue: queued.get(acc.id) ?? 0,
        connectedAt: Date.parse(acc.created_at || "") || 0,
        avatarUrl: photoMap.get(acc.id) || acc.avatar_url,
      };
    });
  }, [accounts, posts, countsQuery.data?.accounts, linkMap, healthMap, activeAlerts, accountMeta, photoMap]);

  async function setAccountsPaused(ids: string[], paused: boolean) {
    if (!ids.length) return;
    let done = 0;
    await runRateLimited(
      ids,
      async (id) => {
        try {
          await publisherRequest("pause", { account_id: id, paused });
          done += 1;
        } catch {
          /* keep going; the count below reports what failed */
        }
      },
      META_API_QUEUE_OPTIONS,
    );
    await refreshAll();
    if (done < ids.length) toast.error(`${ids.length - done} conta(s) não puderam ser ${paused ? "pausadas" : "retomadas"}.`);
    else toast.success(`${done} conta(s) ${paused ? "pausada(s)" : "retomada(s)"}.`);
  }

  async function forgetRemovedAccounts(ids: string[]) {
    setReelAccountIds((current) => current.filter((id) => !ids.includes(id)));
    setStoryAccountIds((current) => current.filter((id) => !ids.includes(id)));
    setDiagAccountId((current) => ids.includes(current) ? "" : current);
    queryClient.setQueryData<PublisherAccount[]>(["instagram-publisher-accounts", user?.id], (current) => current?.filter((item) => !ids.includes(item.id)));
    await refreshAll();
    if (ids.length) toast.success(ids.length === 1 ? "Conta removida da Avança." : `${ids.length} contas removidas da Avança.`);
  }

  function renderAccountDetails(id: string) {
    const acc = accounts.find((item) => item.id === id);
    if (!acc) return null;
    const link = linkMap.get(acc.id);
    const accPosts = posts.filter((p) => p.account_id === acc.id);
    // The loaded list is short: an account missing from the server totals has no job at all.
    const serverAccounts = countsQuery.data?.accounts;
    const server = serverAccounts
      ? serverAccounts[acc.id] ?? { published_today: 0, published_month: 0, failed: 0, last_published_at: null }
      : null;
    const todayCount = server?.published_today ??
      accPosts.filter((p) => p.status === "published" && isToday(p.published_at || p.created_at)).length;
    const days30Count = server?.published_month ??
      accPosts.filter((p) => p.status === "published" && isWithinDays(p.published_at || p.created_at, 30)).length;
    const failedCount = server?.failed ??
      accPosts.filter((p) => p.status === "failed" || p.status === "uncertain").length;
    const lastPublishedAt = server ? server.last_published_at : accPosts.find((p) => p.status === "published")?.published_at;
    const customName = nameDrafts[acc.id] ?? accountMeta[acc.id]?.customName ?? "";
    const currentFolder = accountMeta[acc.id]?.folder || "";
    const activeDays = getAccountActiveDays(acc);
    const checkedAt = healthMap.get(acc.id)?.checked_at || accountMeta[acc.id]?.lastCheckedAt;
    return (
      <>
        <div className="ig-account-edit-fields">
          <div className="ig-account-edit-field"><label htmlFor={`ig-account-name-${acc.id}`}>Nome da conta</label><div><input id={`ig-account-name-${acc.id}`} aria-label={`Nome personalizado da conta @${acc.username}`} placeholder="Adicionar nome" value={customName} onChange={(e) => setNameDrafts((current) => ({ ...current, [acc.id]: e.target.value }))} /><button type="button" className="button button-secondary" onClick={() => saveNameForAccount(acc.id, acc.username)}>Salvar</button></div></div>
          <div className="ig-account-edit-field"><label htmlFor={`ig-account-folder-${acc.id}`}>Pasta</label><select id={`ig-account-folder-${acc.id}`} aria-label={`Pasta da conta @${acc.username}`} value={currentFolder} onChange={(e) => setFolderForAccount(acc.id, acc.username, e.target.value)} className="ops-filter"><option value="">Sem pasta</option>{allKnownFolders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}</select></div>
        </div>
        <AccountNotes
          username={acc.username}
          value={noteDrafts[acc.id] ?? acc.notes ?? ""}
          savedValue={acc.notes ?? ""}
          onChange={(value) => setNoteDrafts((current) => ({ ...current, [acc.id]: value }))}
          onSave={async (value) => {
            if (!user) throw new Error("Sessão expirada.");
            const notes = await saveAccountNotes(user.id, acc.id, value);
            queryClient.setQueryData<PublisherAccount[]>(["instagram-publisher-accounts", user.id], (current) => current?.map((account) => account.id === acc.id ? { ...account, notes } : account));
          }}
        />
        <div className="ig-account-detail-stats">
          <span><strong>{todayCount}</strong> publicados hoje</span>
          <span><strong>{days30Count}</strong> nos últimos 30 dias</span>
          <span><strong>{failedCount}</strong> falhas</span>
          <span title="Dias de operação da conta na ferramenta"><strong>{activeDays}</strong> {activeDays === 1 ? "dia de operação" : "dias de operação"}</span>
        </div>
        <div className="ig-account-details-footer">
          <span>Última publicação: {lastPublishedAt ? new Date(lastPublishedAt).toLocaleDateString("pt-BR") : "nenhuma"}{checkedAt ? ` · Verificação: ${new Date(checkedAt).toLocaleString("pt-BR")}` : ""}</span>
          <button type="button" className="ig-accounts-text-button" onClick={async () => {
            try {
              await publisherRequest("pause", { account_id: acc.id, paused: !link?.paused });
              await refreshAll();
              toast.success(link?.paused ? `Conta @${acc.username} retomada.` : `Conta @${acc.username} pausada.`);
            } catch (error) { toast.error(error instanceof Error ? error.message : "Erro ao alterar pausa."); }
          }}>{link?.paused ? "Retomar publicações" : "Pausar publicações"}</button>
          <RemoveInstagramAccount account={acc} onRemoved={(id) => forgetRemovedAccounts([id])} />
        </div>
        {link?.reconnect_required && <Link className="ig-accounts-text-button" to="/avanca/conectar">Reconectar esta conta <ArrowRight size={14} /></Link>}
      </>
    );
  }

  async function handlePublishReels(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    const targets = accounts
      .map((a) => a.id)
      .filter((id) => reelAccountIds.includes(id));
    if (!targets.length) {
      toast.error("Selecione ao menos uma conta de destino.");
      return;
    }
    if (!reelVideos.length) {
      toast.error("Escolha pelo menos um vídeo MP4 ou MOV.");
      return;
    }

    setReelBusy(true);
    try {
      const urls = await uploadMedia(reelVideos, user.id, setReelProgress);
      const coverUrl = reelCover
        ? (await uploadMedia([reelCover], user.id, setReelProgress))[0] ?? null
        : null;
      const startIso =
        reelMode === "schedule"
          ? localToUtcIso(reelScheduledAt, reelTimezone)
          : new Date(Date.now() + 15_000).toISOString();
      const captions = parseCaptionVariants(reelCaption, reelVariants);
      const stepMs = clampInterval(reelInterval) * 60_000;
      const startMs = Date.parse(startIso);

      const videosToPublish =
        reelMode === "repeat"
          ? Array.from(
              { length: Math.max(1, Math.min(20, reelRepeatCount)) },
              (_, i) => urls[i % urls.length],
            )
          : urls;

      let jobIndex = 0;
      for (let vIdx = 0; vIdx < videosToPublish.length; vIdx++) {
        const mediaUrl = videosToPublish[vIdx];
        for (let aIdx = 0; aIdx < targets.length; aIdx++) {
          const accountId = targets[aIdx];
          const chosenCaption = captions[jobIndex % captions.length] || "";
          const scheduledAt = new Date(
            startMs + jobIndex * stepMs,
          ).toISOString();
          await savePost({
            id: crypto.randomUUID(),
            user_id: user.id,
            account_id: accountId,
            format: "Reel",
            caption: chosenCaption,
            media_urls: [mediaUrl],
            ...(coverUrl ? { cover_url: coverUrl } : {}),
            scheduled_at: scheduledAt,
            status: "scheduled",
          });
          jobIndex += 1;
        }
      }

      await refreshAll();
      setReelVideos([]);
      setReelCover(null);
      toast.success(
        `${jobIndex} Reel(s) enviado(s) para a fila de publicação oficial!`,
      );
      navigate("/avanca/scheduled");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Não foi possível agendar o Reel.",
      );
    } finally {
      setReelBusy(false);
      setReelProgress("");
    }
  }

  async function handlePublishStories(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    const targets = accounts
      .map((a) => a.id)
      .filter((id) => storyAccountIds.includes(id));
    if (!targets.length) {
      toast.error("Selecione ao menos uma conta para o Story.");
      return;
    }
    if (!storyFile) {
      toast.error("Escolha uma imagem ou vídeo para o Story.");
      return;
    }

    setStoryBusy(true);
    try {
      const urls = await uploadMedia([storyFile], user.id);
      const startIso =
        storyMode === "schedule"
          ? localToUtcIso(storyScheduledAt, storyTimezone)
          : new Date(Date.now() + 15_000).toISOString();
      const schedule = buildSchedule(targets, startIso, settings.intervalMinutes);

      for (const item of schedule) {
        await savePost({
          id: crypto.randomUUID(),
          user_id: user.id,
          account_id: item.accountId,
          format: "Story",
          caption: "",
          media_urls: urls,
          scheduled_at: item.scheduledAt,
          status: "scheduled",
        });
      }

      await refreshAll();
      setStoryFile(null);
      toast.success(`Story enviado para ${schedule.length} conta(s)!`);
      navigate("/avanca/scheduled");
    } catch (err) {
      toast.error(
        err instanceof Error
          ? err.message
          : "Não foi possível publicar o Story.",
      );
    } finally {
      setStoryBusy(false);
    }
  }

  async function handleRunDiagnostic(e: React.FormEvent) {
    e.preventDefault();
    if (!user || !diagAccountId || !diagVideo) {
      toast.error("Selecione uma conta de teste e um vídeo.");
      return;
    }
    setDiagBusy(true);
    setDiagSteps([
      {
        title: "1. Verificando token e permissões da conta",
        detail: "Consultando Instagram Graph API...",
        done: false,
      },
    ]);
    try {
      await publisherRequest("verify", { account_id: diagAccountId });
      setDiagSteps((prev) => [
        { ...prev[0], detail: "Token válido e autorizado pela Meta.", done: true },
        {
          title: "2. Limpando metadados e enviando vídeo",
          detail: "Enviando para o storage seguro...",
          done: false,
        },
      ]);

      const urls = await uploadMedia([diagVideo], user.id);
      setDiagSteps((prev) => [
        prev[0],
        { ...prev[1], detail: `Upload concluído (${urls[0]})`, done: true },
        {
          title: "3. Criando container de Reel e agendando envio imediato",
          detail: "Registrando job na fila oficial...",
          done: false,
        },
      ]);

      await savePost({
        id: crypto.randomUUID(),
        user_id: user.id,
        account_id: diagAccountId,
        format: "Reel",
        caption: diagCaption.trim(),
        media_urls: urls,
        scheduled_at: new Date(Date.now() + 15_000).toISOString(),
        status: "scheduled",
      });

      setDiagSteps((prev) => [
        prev[0],
        prev[1],
        {
          ...prev[2],
          detail:
            "Job registrado com sucesso! O worker enviará para a Meta no próximo ciclo.",
          done: true,
        },
      ]);
      await refreshAll();
      toast.success("Teste isolado enviado com sucesso!");
    } catch (err) {
      toast.error(
        err instanceof Error ? err.message : "Falha no teste de diagnóstico.",
      );
    } finally {
      setDiagBusy(false);
    }
  }


  return (
    <div className="agonia-root" data-section={section}>
      {section === "admin" && <Suspense fallback={<p role="status">Carregando administração…</p>}><Administration /></Suspense>}
      {section === "meta-developer" && (
        <Suspense fallback={<p role="status">Carregando guia de integração…</p>}>
          <MetaDeveloper onConnected={refreshAll} />
        </Suspense>
      )}
      {(section === "visualizacoes" || section === "metricas") && (
        <Suspense fallback={<p role="status">Carregando métricas…</p>}>
          <AccountViews />
        </Suspense>
      )}
      {/* 1. DASHBOARD */}
      {section === "dashboard" && (
        <div className="home">
          <header className="home-hero">
            <img className="home-king" src="/branding/painel/rei.webp" alt="" width={760} height={628} />
            <h1>{dashGreeting}</h1>
            <div className="home-hero-actions">
              <Link className="home-btn" to="/avanca/reels-new">
                <Film className="h-4 w-4" /> Novo Reel
              </Link>
              <Link className="home-btn is-primary" to="/avanca/fluxos">
                <Layers className="h-4 w-4" /> Modo Fluxo
              </Link>
            </div>
          </header>

          {inviteToConnect && <Link to="/avanca/meta-developer" className="home-card home-connect">
            <img src="/branding/painel/brilho-faixa.png" alt="" />
            <span className="home-connect-icon"><Instagram aria-hidden="true" /></span>
            <div><strong>Primeiro acesso? Conecte seu Instagram</strong><p>Abra o guia Meta Developer e siga um passo de cada vez.</p></div>
            <span className="home-connect-arrow"><ArrowRight aria-hidden="true" /></span>
          </Link>}

          {/* 1. SITUAÇÃO DOS FLUXOS */}
          {!inviteToConnect && (
            <DashboardNow
              flows={flowCards}
              more={activeFlows.length - flowCards.length}
              state={flowsQuery.data ? "ready" : flowsQuery.isError ? "error" : "pending"}
              onRetry={() => void flowsQuery.refetch()}
              health={flowHealthQuery.data}
              healthFailed={flowHealthQuery.isError}
              onRetryHealth={() => void flowHealthQuery.refetch()}
              accounts={accounts}
              accountsReady={accountsQuery.isSuccess}
              queued={stats.scheduled}
              ending={endingFlow}
              onEnd={({ flow, pending }, action) => setFlowToEnd({ id: flow.id, name: flow.name, paused: flow.state === "paused", pending, action })}
            />
          )}

          {/* 2. NÚMEROS */}
          <section className="home-metrics">
            <Link to="/avanca/instagram" className="home-metric">
              <span className="home-metric-icon"><Instagram className="h-4 w-4" /></span>
              <div className="home-metric-label">Contas conectadas</div>
              <div className="home-metric-value">{stats.connected.toLocaleString("pt-BR")}</div>
            </Link>
            <Link to="/avanca/scheduled" className="home-metric">
              <span className="home-metric-icon"><CalendarClock className="h-4 w-4" /></span>
              <div className="home-metric-label">Publicações na fila</div>
              <div className="home-metric-value">{stats.scheduled.toLocaleString("pt-BR")}</div>
            </Link>
            <div className="home-metric">
              <span className="home-metric-icon"><Play className="h-4 w-4" /></span>
              <div className="home-metric-label">Visualizações de Reels</div>
              <div className="home-metric-value" aria-label="Visualizações de Reels" title={viewsHint(reels.views)}>
                {viewsReport.isPending ? "…" : reels.views.value == null ? "—" : `${reels.views.value.toLocaleString("pt-BR")}${reels.views.partial ? "+" : ""}`}
              </div>
              {viewsNote(reels.views)}
            </div>
            <div className="home-metric">
              <span className="home-metric-icon"><Heart className="h-4 w-4" /></span>
              <div className="home-metric-label">Curtidas de Reels</div>
              <div className="home-metric-value" aria-label="Curtidas de Reels" title={viewsHint(reels.likes)}>
                {viewsReport.isPending ? "…" : reels.likes.value == null ? "—" : `${reels.likes.value.toLocaleString("pt-BR")}${reels.likes.partial ? "+" : ""}`}
              </div>
              {viewsNote(reels.likes)}
            </div>
            <div className="home-metric">
              <span className="home-metric-icon"><CheckCircle2 className="h-4 w-4" /></span>
              <div className="home-metric-label">Publicados hoje</div>
              <div className="home-metric-value" aria-label="Reels publicados hoje" title={`Reels publicados em todas as contas do Instagram, de 00:00 a 00:00 no fuso ${settings.timezone}`}>
                {publishedToday.isPending ? "…" : publishedToday.data?.count == null ? "—" : `${publishedToday.data.count.toLocaleString("pt-BR")}${publishedToday.data.partial ? "+" : ""}`}
              </div>
              {!publishedToday.isPending && publishedToday.data?.count == null && <span className="home-metric-note">{publishedToday.isError ? "Falha ao atualizar" : "Consulta indisponível"}</span>}
            </div>
            <Link to="/avanca/alertas" className="home-metric is-alert">
              <span className="home-metric-icon"><AlertTriangle className="h-4 w-4" /></span>
              <div className="home-metric-label">Alertas de contas</div>
              <div className={`home-metric-value ${(activeAlerts.length || degradedAccounts.length) > 0 ? "text-rose-400 font-semibold" : ""}`}>
                {Math.max(activeAlerts.length, degradedAccounts.length).toLocaleString("pt-BR")}
              </div>
              {(activeAlerts.length > 0 || degradedAccounts.length > 0) && <span className="home-metric-note">Ver o que fazer</span>}
            </Link>
          </section>

          {/* 3. O QUE SAIU E O QUE VEM */}
          <div className="home-main">
            <DashboardPublications data={activityQuery.data} failed={activityQuery.isError} onRetry={() => void activityQuery.refetch()} timezone={settings.timezone} />
            <DashboardNext data={activityQuery.data} waiting={activityQuery.isPending} posts={posts} flowNames={flowNames} accounts={accountNames} timezone={settings.timezone} pending={postsQuery.isPending} error={postsQuery.isError} />
          </div>

          {/* 4. RANKING DE CONTAS POR VISUALIZAÇÃO TOTAL DE REELS */}
          <div className="home-main">
          <section className="home-card home-ranking analytics-ranking">
            <div className="home-card-head">
              <h2><Trophy aria-hidden="true" /> Ranking por visualizações
                {/* The card above already has the total of every account. */}
                {(selectedModel !== "all" || selectedDashboardFolder !== "*") && <span className="home-muted" title="Visualizações dos vídeos consultados">{accountViewsMetrics.totalViews?.toLocaleString("pt-BR") ?? "—"} no filtro</span>}
              </h2>
              <Link to="/avanca/visualizacoes">Ver ranking <ArrowRight aria-hidden="true" /></Link>
            </div>

            <InsightsPermissionNotice report={viewsReport.data} accounts={dashboardAccounts} />
            <div className="home-ranking-data">
            <DashboardViewsChart report={viewsReport.data} accountIds={accountViewsMetrics.accountIds} />
            <div className="home-ranking-list">
            {dashboardAccounts.length === 0 ? (
              <div className="home-empty">
                Conecte uma conta do Instagram para consultar as visualizações dos seus vídeos.
              </div>
            ) : accountViewsMetrics.rows.length === 0 ? (
              <div className="home-empty">
                Nenhuma conta vinculada à modelo <strong>{selectedModelLabel}</strong> ainda.
                <p className="text-xs text-muted-foreground mt-1">
                  Confira a classificação das contas ou selecione Todas as contas.
                </p>
              </div>
            ) : (
              <div
                className="home-top"
                role="list"
                aria-label="Ranking de contas por visualizações de vídeos"
                tabIndex={0}
              >
                {accountViewsMetrics.rows.map((row, index) => (
                  <div
                    key={row.id}
                    className="home-top-row"
                    role="listitem"
                  >
                    <div className="home-top-account">
                      <div className="flex items-center gap-2 min-w-0">
                        {row.views !== null ? getRankBadge(index + 1) : <span className="text-xs text-muted-foreground">—</span>}
                        <span className="truncate" title={`@${row.username}`}>@{row.username}</span>
                        {row.shared && (
                          <span className="shrink-0 rounded-full border border-border px-1.5 py-0.2 text-[10px] text-muted-foreground">
                            Compartilhada
                          </span>
                        )}
                      </div>
                      <strong>
                        {row.views?.toLocaleString("pt-BR") ?? (viewsReport.isPending || loadingViews.has(row.id) ? "Aguardando" : "Indisponível")}{" "}
                        <span className="text-[10px] font-normal text-muted-foreground">{row.views !== null ? (row.partial ? "visualizações · parcial" : "visualizações") : ""}</span>
                      </strong>
                    </div>
                  </div>
                ))}
              </div>
            )}
            </div>
            </div>
            <details className="home-tools">
              <summary>Filtros e métricas</summary>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button type="button" className="button button-secondary" disabled={viewsReport.isFetching || viewsLoadingMore || dashboardAccounts.length === 0} onClick={() => void refreshViews()}>{viewsReport.isFetching ? "Atualizando métricas…" : "Atualizar métricas"}</button>
              {accountViewsMetrics.hasMore && <button type="button" className="button button-secondary" disabled={viewsReport.isFetching || viewsLoadingMore} onClick={() => void loadMoreViews()}>{viewsLoadingMore ? "Carregando vídeos…" : "Carregar mais vídeos"}</button>}
            </div>
            {viewsReport.isFetching && <p role="status" className="text-xs text-muted-foreground">Consultando visualizações na Meta…</p>}
            {viewsReport.isError && <p role="alert" className="text-xs text-rose-300">Não foi possível atualizar as métricas. Tente novamente; os dados já consultados são mantidos.</p>}
            {viewsReport.data && accountViewsMetrics.partial && <p className="text-xs text-muted-foreground">Consulta parcial: há mais vídeos ou métricas indisponíveis. Carregue mais vídeos; se o acesso estiver indisponível, confira a permissão de insights e reconecte a conta.</p>}
            {viewsReport.data && <p className="text-xs text-muted-foreground">Última consulta: {new Date(viewsReport.data.checked_at).toLocaleString("pt-BR")}.</p>}

            {/* Filtro de Ranking por Modelo e Pasta */}
            <div className="ranking-filter-bar" role="tablist" aria-label="Filtrar ranking por modelo">
              <span className="ranking-filter-label">Filtrar por modelo:</span>
              <div className="ranking-filter-tabs">
                {MODEL_OPTIONS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    role="tab"
                    aria-selected={selectedModel === m.id}
                    className={`ranking-filter-tab ${selectedModel === m.id ? "is-active" : ""}`}
                    onClick={() => setSelectedModel(m.id)}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>
            {allKnownFolders.length > 0 && (
              <div className="ranking-filter-bar" role="tablist" aria-label="Filtrar ranking por pasta">
                <span className="ranking-filter-label">Filtrar por pasta:</span>
                <div className="ranking-filter-tabs">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedDashboardFolder === "*"}
                    className={`ranking-filter-tab ${selectedDashboardFolder === "*" ? "is-active" : ""}`}
                    onClick={() => setSelectedDashboardFolder("*")}
                  >
                    Todas as pastas
                  </button>
                  {allKnownFolders.map((folder) => (
                    <button
                      key={folder}
                      type="button"
                      role="tab"
                      aria-selected={selectedDashboardFolder === folder}
                      className={`ranking-filter-tab ${selectedDashboardFolder === folder ? "is-active" : ""}`}
                      onClick={() => setSelectedDashboardFolder(folder)}
                    >
                      {folder}
                    </button>
                  ))}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={selectedDashboardFolder === ""}
                    className={`ranking-filter-tab ${selectedDashboardFolder === "" ? "is-active" : ""}`}
                    onClick={() => setSelectedDashboardFolder("")}
                  >
                    Sem pasta
                  </button>
                </div>
              </div>
            )}

            {accountViewsMetrics.best && (
              <div className="performance-highlights">
                <div className="performance-highlight performance-highlight-best">
                  <div className="performance-highlight-label">
                    <Trophy className="h-3.5 w-3.5 text-amber-400" /> 1º Lugar · Mais visualizações
                  </div>
                  <strong>
                    {accountViewsMetrics.best ? `@${accountViewsMetrics.best.username}` : "Nenhuma conta"}
                  </strong>
                  <span>
                    {accountViewsMetrics.best && accountViewsMetrics.best.views > 0
                      ? `${accountViewsMetrics.best.views.toLocaleString("pt-BR")} visualizações de vídeos`
                      : "0 visualizações"}
                  </span>
                </div>
                <div className="performance-highlight performance-highlight-low">
                  <div className="performance-highlight-label">
                    <TrendingDown className="h-3.5 w-3.5" /> Menos visualizações
                  </div>
                  <strong>
                    {accountViewsMetrics.lowestAccounts.length > 0
                      ? accountViewsMetrics.lowestAccounts
                          .slice(0, 3)
                          .map((a) => `@${a.username}`)
                          .join(", ") +
                        (accountViewsMetrics.lowestAccounts.length > 3
                          ? ` +${accountViewsMetrics.lowestAccounts.length - 3}`
                          : "")
                      : "Todas com mesmo alcance"}
                  </strong>
                  <span>
                    {accountViewsMetrics.lowest && accountViewsMetrics.lowest.views > 0
                      ? `${accountViewsMetrics.lowest.views.toLocaleString("pt-BR")} visualizações`
                      : "0 visualizações"}
                  </span>
                </div>
              </div>
            )}
            </details>

          </section>
          <DashboardRecent posts={posts} alerts={activeAlerts} accounts={accountNames} pending={postsQuery.isPending} error={postsQuery.isError} />
          </div>
        </div>
      )}

      {/* 1.5. MODO FLUXO AUTOMÁTICO */}
      {section === "fluxos" && (
        <>
          <div className="agonia-flows-wrapper">
            <Flows
              title={<h1 className="page-title">Modo Fluxo</h1>}
              accounts={accounts}
              connections={links}
              posts={posts}
              onCreated={refreshAll}
            />
          </div>
        </>
      )}

      {/* 1.6. CENTRAL DE ALERTAS E SAÚDE DAS CONTAS */}
      {section === "alertas" && (
        <AgoniaAlerts
          accounts={accounts}
          connections={links}
          onRefresh={refreshAll}
          accountsPending={accountsQuery.isPending || linksQuery.isPending}
          accountsError={accountsQuery.isError || linksQuery.isError}
          accountMeta={accountMeta}
          accountFolders={allKnownFolders}
        />
      )}

      {/* 2. CONECTAR */}
      {section === "conectar" && (
        <>
          <header className="topbar">
            <div>
              <h1 className="page-title">Conectar Instagram</h1>
              <p className="page-subtitle">Sem senha: a autorização acontece na tela oficial do Instagram.</p>
            </div>
            <ConnectAccount onConnected={refreshAll} />
          </header>

          <div className="ws-split ws-fill">
              <section className="panel" aria-label="Como conectar sua conta">
                <div className="wizard-grid">
                  <div className="wizard-step">
                    <span className="step-number">1</span>
                    <div><h3>Use uma conta profissional</h3><p>No Instagram, mude o perfil para Criador de Conteúdo ou Empresa.</p></div>
                  </div>
                  <div className="wizard-step">
                    <span className="step-number">2</span>
                    <div>
                      <h3>Aceite o convite, se enviarem um</h3>
                      <p>Pelo computador: Instagram → Configurações → Apps e sites → Convites. O convite liga o perfil a quem enviou o link.</p>
                    </div>
                  </div>
                  <div className="wizard-step">
                    <span className="step-number">3</span>
                    <div>
                      <h3>Conecte no Avança</h3>
                      <p>Clique em Conectar conta, escolha navegador, link ou QR Code e autorize na Meta.</p>
                    </div>
                  </div>
                </div>
              </section>
            <aside className="ws-stack">
              <Suspense fallback={<p role="status">Consultando limite de contas…</p>}><ConnectionAccessSummary /></Suspense>
              <Link to="/avanca/integracao" className="panel ws-link-card"><strong>Conferir uma conta e ligar a um fluxo</strong><ArrowRight size={16} aria-hidden="true" /></Link>

              <Link to="/avanca/meta-developer" className="panel ws-link-card">
                <strong>Usar sua própria API (opcional)</strong>
                <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Link>
            </aside>
          </div>
        </>
      )}

      {/* 3. INSTAGRAM (GERENCIAMENTO DE CONTAS) */}
      {section === "instagram" && (
        <section className="ig-accounts-page" aria-label="Contas do Instagram">
          <header className="ig-accounts-header">
            <div>
              <h1 className="page-title">Instagram</h1>
              <p className="page-subtitle">{accounts.length} {accounts.length === 1 ? "conta conectada" : "contas conectadas"}</p>
            </div>
            <div className="ig-accounts-header-actions">
              <ConnectAccount onConnected={refreshAll} variant="default" size="default" />
              <button type="button" className="ig-accounts-icon-button" aria-label="Atualizar contas" title="Atualizar contas" disabled={accountsQuery.isFetching} onClick={() => void refreshAll()}>
                <RefreshCw size={16} className={accountsQuery.isFetching ? "animate-spin" : ""} />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="ig-accounts-icon-button" aria-label="Mais ações das contas"><MoreHorizontal size={18} /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem disabled={photoRefreshBusy || !accounts.length} onSelect={() => {
                    setPhotoRefreshBusy(true);
                    void loadAccountPhotos(accounts.map((a) => a.id), true).then((photos) => {
                      queryClient.setQueryData(photoQueryKey, photos);
                      toast.success("Fotos de perfil atualizadas.");
                    }).catch((error) => toast.error(error instanceof Error ? error.message : "Não foi possível atualizar as fotos.")).finally(() => setPhotoRefreshBusy(false));
                  }}>{photoRefreshBusy ? "Atualizando fotos…" : "Atualizar fotos de perfil"}</DropdownMenuItem>
                  <DropdownMenuItem disabled={opsBusy || !accounts.length} onSelect={() => void verifyAllAccounts()}><ShieldCheck className="h-4 w-4" /> Verificar saúde das contas</DropdownMenuItem>
                  {links.some((l) => l.paused) && <DropdownMenuItem disabled={opsBusy} onSelect={() => void resumePausedAccounts()}>Verificar e reativar pausadas</DropdownMenuItem>}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </header>

          {recentConnectedAccount && allKnownFolders.length > 0 && (
            <div
              role="region"
              aria-label="Organizar conta recém-conectada"
              className="mb-3 flex flex-col gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="space-y-0.5 text-sm">
                <p className="font-semibold text-foreground">
                  @{recentConnectedAccount.username} conectada!
                </p>
                <p className="text-xs text-muted-foreground">
                  Adicione esta conta a uma das suas pastas já criadas.
                </p>
              </div>
              <form
                className="flex flex-wrap items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!user || !recentFolderChoice) return;
                  const target = accounts.find(
                    (acc) =>
                      (recentConnectedAccount.accountId &&
                        acc.id === recentConnectedAccount.accountId) ||
                      acc.username.toLowerCase() ===
                        recentConnectedAccount.username.toLowerCase(),
                  );
                  if (target) {
                    setFolderForAccount(
                      target.id,
                      target.username,
                      recentFolderChoice,
                    );
                    return;
                  }
                  setPendingFolderSync({
                    username: recentConnectedAccount.username,
                    accountId: recentConnectedAccount.accountId,
                    folder: recentFolderChoice,
                  });
                  setRecentConnectedAccount(null);
                  setRecentFolderChoice("");
                  void accountsQuery.refetch();
                  toast.success(
                    `@${recentConnectedAccount.username} será organizada na pasta "${recentFolderChoice}".`,
                  );
                }}
              >
                <select
                  aria-label="Escolher pasta para a conta recém-conectada"
                  className="ops-filter"
                  value={recentFolderChoice}
                  onChange={(e) => setRecentFolderChoice(e.target.value)}
                >
                  <option value="">Selecione uma pasta…</option>
                  {allKnownFolders.map((folder) => (
                    <option key={folder} value={folder}>
                      {folder}
                    </option>
                  ))}
                </select>
                <button
                  type="submit"
                  disabled={!recentFolderChoice}
                  className="button button-primary"
                >
                  Adicionar à pasta
                </button>
                <button
                  type="button"
                  className="ig-accounts-text-button"
                  onClick={() => {
                    setRecentConnectedAccount(null);
                    setRecentFolderChoice("");
                  }}
                >
                  Agora não
                </button>
              </form>
            </div>
          )}

          <AccountsOrganizer
            userId={user?.id}
            accounts={organizerAccounts}
            folders={allKnownFolders}
            loading={accountsQuery.isPending}
            failed={accountsQuery.isError}
            onRetry={() => void accountsQuery.refetch()}
            onCreateFolder={organization.createFolder}
            onRenameFolder={organization.renameFolder}
            onDeleteFolder={organization.deleteFolder}
            onReorderFolder={organization.reorderFolder}
            onMove={(ids, folder) => {
              organization.moveAccounts(ids, folder);
              toast.success(`${ids.length} conta(s) movida(s) para ${folder ? `"${folder}"` : "Sem pasta"}.`);
            }}
            onPublish={(ids) => { setReelAccountIds(ids); navigate("/avanca/reels-new"); }}
            onSetPaused={setAccountsPaused}
            onRemoved={forgetRemovedAccounts}
            renderDetails={renderAccountDetails}
          />
        </section>
      )}

      {/* 4. NOVO REEL */}
      {section === "reels-new" && (
        <>
          <header className="topbar">
            <div className="ws-title">
              <Link className="ws-back" to="/avanca/reels" aria-label="Voltar para Publicações" title="Voltar para Publicações"><ArrowLeft aria-hidden="true" /></Link>
              <h1 className="page-title">Novo Reel</h1>
            </div>
          </header>

          <form onSubmit={handlePublishReels} className="reel-composer">
            <div className="reel-composer-layout">
              <div className="reel-composer-main">
                <section className="panel" aria-labelledby="reel-media-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-media-title">
                        <span className="reel-step">1</span> Mídia
                      </h2>
                    </div>
                  </div>
                  <div className="reel-media-grid">
                    <div className="reel-media-card">
                      <label htmlFor="agonia-video" className="reel-media-label">
                        Vídeos
                      </label>
                      <label className="upload-drop" htmlFor="agonia-video">
                        <input
                          id="agonia-video"
                          type="file"
                          multiple
                          accept="video/mp4,video/quicktime,.mp4,.mov"
                          onChange={(e) =>
                            setReelVideos(Array.from(e.target.files || []))
                          }
                        />
                        <Upload className="h-6 w-6 text-muted-foreground" />
                        <strong>
                          {reelVideos.length > 0
                            ? `${reelVideos.length} vídeo(s) selecionado(s)`
                            : "Escolha os vídeos"}
                        </strong>
                        <span className="muted">
                          Até 50, na ordem em que vão sair
                        </span>
                      </label>
                      {reelVideos.length > 0 && (
                        <div className="sequence-file-list">
                          {reelVideos.map((file, idx) => (
                            <span key={`${file.name}-${idx}`}>
                              <strong>
                                {idx + 1}. {file.name}
                              </strong>
                              <small>
                                {(file.size / (1024 * 1024)).toFixed(1)} MB
                              </small>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="reel-media-card">
                      <label htmlFor="agonia-cover" className="reel-media-label">
                        Capa <span className="muted">(opcional)</span>
                      </label>
                      <label className="upload-drop" htmlFor="agonia-cover">
                        <input
                          id="agonia-cover"
                          type="file"
                          accept="image/jpeg,.jpg,.jpeg"
                          onChange={(e) =>
                            setReelCover(e.target.files?.[0] ?? null)
                          }
                        />
                        <ImageIcon className="h-6 w-6 text-muted-foreground" />
                        <strong>
                          {reelCover
                            ? reelCover.name
                            : "Escolha uma imagem"}
                        </strong>
                        <span className="muted">JPG até 8 MB</span>
                      </label>
                    </div>
                  </div>
                </section>

                <section className="panel" aria-labelledby="reel-caption-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-caption-title">
                        <span className="reel-step">2</span> Legenda <span className="muted">(opcional)</span>
                      </h2>
                    </div>
                  </div>
                  <div className="reel-caption-fields">
                    <div className="field">
                      <label htmlFor="agonia-caption">
                        Legenda principal{" "}
                        <span className="muted">
                          {reelCaption.length}/2200
                        </span>
                      </label>
                      <textarea
                        id="agonia-caption"
                        maxLength={2200}
                        value={reelCaption}
                        onChange={(e) => setReelCaption(e.target.value)}
                        placeholder="Escreva a legenda do Reel"
                      />
                    </div>
                    <div className="field reel-variants">
                      <label htmlFor="agonia-caption-variants">
                        Variações de legenda
                      </label>
                      <textarea
                        id="agonia-caption-variants"
                        maxLength={44000}
                        value={reelVariants}
                        onChange={(e) => setReelVariants(e.target.value)}
                        placeholder={"Uma legenda\n---\nOutra legenda"}
                      />
                      <span className="field-help">Separe com uma linha só de <strong>---</strong>. Elas se alternam entre contas e vídeos.</span>
                    </div>
                  </div>
                </section>

                <section className="panel" aria-labelledby="reel-publish-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-publish-title">
                        <span className="reel-step">3</span> Publicação
                      </h2>
                    </div>
                  </div>
                  <div className="form-grid ws-fields">
                    <div className="field">
                      <label htmlFor="agonia-mode">Quando publicar</label>
                      <select
                        id="agonia-mode"
                        value={reelMode}
                        onChange={(e) =>
                          setReelMode(
                            e.target.value as
                              | "sequence"
                              | "schedule"
                              | "now"
                              | "repeat",
                          )
                        }
                      >
                        <option value="sequence">Sequência de vídeos</option>
                        <option value="schedule">Agendar</option>
                        <option value="now">Publicar agora</option>
                        <option value="repeat">Repetir vídeo</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="agonia-timezone">Timezone</label>
                      <select
                        id="agonia-timezone"
                        value={reelTimezone}
                        onChange={(e) => setReelTimezone(e.target.value)}
                      >
                        {TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </select>
                    </div>
                    {reelMode === "schedule" && (
                      <div className="field">
                        <label htmlFor="agonia-schedule-at">Data e hora</label>
                        <input
                          id="agonia-schedule-at"
                          type="datetime-local"
                          value={reelScheduledAt}
                          onChange={(e) => setReelScheduledAt(e.target.value)}
                        />
                      </div>
                    )}
                    {reelMode === "repeat" && (
                      <div className="field">
                        <label htmlFor="agonia-repeat-count">
                          Quantas vezes repetir o vídeo
                        </label>
                        <input
                          id="agonia-repeat-count"
                          type="number"
                          min={2}
                          max={20}
                          value={reelRepeatCount}
                          onChange={(e) =>
                            setReelRepeatCount(Number(e.target.value))
                          }
                        />
                      </div>
                    )}
                    <div className="field">
                      <label htmlFor="agonia-sequence-interval">
                        Intervalo entre vídeos (minutos)
                      </label>
                      <input
                        id="agonia-sequence-interval"
                        type="number"
                        min={0}
                        max={1440}
                        step={1}
                        value={reelInterval}
                        onChange={(e) =>
                          setReelInterval(Number(e.target.value))
                        }
                      />
                    </div>
                  </div>
                </section>
              </div>

              <aside className="reel-composer-aside">
                <section
                  className="panel reel-destination"
                  aria-labelledby="reel-destination-title"
                >
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-destination-title">
                        <span className="reel-step">4</span> Contas
                      </h2>
                    </div>
                    <button
                      type="button"
                      className="link"
                      onClick={() =>
                        setReelAccountIds(
                          reelAccountIds.length === accounts.length
                            ? []
                            : accounts.map((a) => a.id),
                        )
                      }
                    >
                      {reelAccountIds.length === accounts.length
                        ? "Desmarcar todas"
                        : "Selecionar todas"}
                    </button>
                  </div>

                  {metaApps.length > 1 && <div className="reel-destination-app">
                    <div className="meta-app-picker">
                      <span className="meta-app-picker-label">
                        App Meta para publicar
                      </span>
                      <select
                        className="ops-filter"
                        value={activeMetaApp?.id || ""}
                        onChange={(e) => setSelectedAppId(e.target.value)}
                      >
                        {metaApps.map((app) => (
                          <option key={app.id} value={app.id}>
                            {app.name} ({accounts.length})
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>}

                  <div className="field">
                    <p className="muted reel-accounts-count">
                      {reelAccountIds.length} de {accounts.length} conta(s)
                      selecionadas
                    </p>
                    {accounts.length === 0 ? (
                      <div className="empty">Nenhuma conta conectada.</div>
                    ) : (
                      <div className="account-folders">
                        {accountFolderGroups.map((group) => {
                          const groupIds = group.accounts.map((a) => a.id);
                          const selectedInGroup = groupIds.filter((id) =>
                            reelAccountIds.includes(id),
                          ).length;
                          const allSelectedInGroup =
                            groupIds.length > 0 && selectedInGroup === groupIds.length;
                          return (
                            <div
                              key={group.folder || "__no_folder__"}
                              className="account-folder"
                            >
                              <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
                                <span className="flex items-center gap-1.5 text-xs font-medium text-white/90">
                                  <Folder size={13} className="text-emerald-400" />
                                  {group.label}{" "}
                                  <small className="text-muted-foreground">
                                    ({selectedInGroup}/{group.accounts.length})
                                  </small>
                                </span>
                                <button
                                  type="button"
                                  className="link text-xs"
                                  aria-label={`${allSelectedInGroup ? "Desmarcar pasta" : "Selecionar pasta"} ${group.label}`}
                                  onClick={() =>
                                    setReelAccountIds((prev) =>
                                      allSelectedInGroup
                                        ? prev.filter((id) => !groupIds.includes(id))
                                        : [...new Set([...prev, ...groupIds])],
                                    )
                                  }
                                >
                                  {allSelectedInGroup
                                    ? "Desmarcar"
                                    : "Selecionar"}
                                </button>
                              </div>
                              <div className="account-folder-list">
                                {group.accounts.map((acc) => {
                                  const checked = reelAccountIds.includes(acc.id);
                                  const model = accountMeta[acc.id]?.modelName;
                                  return (
                                    <label key={acc.id} className="account-option">
                                      <input
                                        type="checkbox"
                                        checked={checked}
                                        onChange={(e) =>
                                          setReelAccountIds((prev) =>
                                            e.target.checked
                                              ? [...prev, acc.id]
                                              : prev.filter((id) => id !== acc.id),
                                          )
                                        }
                                      />
                                      <span>
                                        <strong>@{acc.username}</strong>
                                        {model && <small>{model}</small>}
                                      </span>
                                    </label>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </section>

                <div className="panel reel-submit-panel">
                  <p className="field-help">
                    {reelProgress
                      ? reelProgress
                      : reelVideos.length === 0
                        ? "Escolha o vídeo para continuar."
                        : `${reelVideos.length} ${reelVideos.length === 1 ? "vídeo" : "vídeos"} em ${reelAccountIds.length} ${reelAccountIds.length === 1 ? "conta" : "contas"}${reelMode === "sequence" ? `: o primeiro sai agora, os outros a cada ${reelInterval} min` : ""}`}
                  </p>
                  <button
                    type="submit"
                    className="button button-primary"
                    disabled={
                      reelBusy ||
                      reelVideos.length === 0 ||
                      reelAccountIds.length === 0
                    }
                  >
                    {reelBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Play className="h-4 w-4" />
                    )}
                    {reelMode === "sequence"
                      ? `Iniciar sequência (${reelVideos.length * reelAccountIds.length})`
                      : reelMode === "schedule"
                        ? "Agendar Reel"
                        : "Publicar agora"}
                  </button>
                </div>
              </aside>
            </div>
          </form>
        </>
      )}

      {/* 5. STORIES */}
      {section === "stories" && (
        <>
          <header className="topbar">
            <div className="ws-title">
              <Link className="ws-back" to="/avanca/scheduled" aria-label="Voltar para Agendamentos" title="Voltar para Agendamentos"><ArrowLeft aria-hidden="true" /></Link>
              <h1 className="page-title">Novo Story</h1>
            </div>
          </header>

          <div className="stories-layout">
            <main>
              <form
                onSubmit={handlePublishStories}
                className="ws-stack"
              >
                {metaApps.length > 1 && <div className="panel stories-app-filter">
                  <div className="meta-app-picker">
                    <span className="meta-app-picker-label">
                      App Meta para publicar Stories
                    </span>
                    <select
                      className="ops-filter"
                      value={activeMetaApp?.id || ""}
                      onChange={(e) => setSelectedAppId(e.target.value)}
                    >
                      {metaApps.map((app) => (
                        <option key={app.id} value={app.id}>
                          {app.name} ({accounts.length})
                        </option>
                      ))}
                    </select>
                  </div>
                </div>}

                <div className="panel">
                  <div className="panel-header">
                    <h2 className="panel-title">Contas <span className="muted">{storyAccountIds.length} de {accounts.length}</span></h2>
                        <button
                          type="button"
                          className="link"
                          onClick={() =>
                            setStoryAccountIds(
                              storyAccountIds.length === accounts.length
                                ? []
                                : accounts.map((a) => a.id),
                            )
                          }
                        >
                          {storyAccountIds.length === accounts.length
                            ? "Desmarcar todas"
                            : "Selecionar todas"}
                        </button>
                  </div>
                      <div className="stories-account-panel">
                        {accounts.length === 0 ? (
                          <div className="empty">Nenhuma conta conectada.</div>
                        ) : (
                          <div
                            className="account-folders"
                          >
                            {accountFolderGroups.map((group) => {
                              const groupIds = group.accounts.map((a) => a.id);
                              const selectedInGroup = groupIds.filter((id) =>
                                storyAccountIds.includes(id),
                              ).length;
                              const allSelectedInGroup =
                                groupIds.length > 0 && selectedInGroup === groupIds.length;
                              return (
                                <div
                                  key={group.folder || "__no_folder__"}
                                  className="account-folder"
                                >
                                  <div className="flex items-center justify-between gap-2 pb-1 border-b border-white/10">
                                    <span className="flex items-center gap-1.5 text-xs font-medium text-white/90">
                                      <Folder size={13} className="text-emerald-400" />
                                      {group.label}{" "}
                                      <small className="text-muted-foreground">
                                        ({selectedInGroup}/{group.accounts.length})
                                      </small>
                                    </span>
                                    <button
                                      type="button"
                                      className="link text-xs"
                                      aria-label={`${allSelectedInGroup ? "Desmarcar pasta" : "Selecionar pasta"} ${group.label}`}
                                      onClick={() =>
                                        setStoryAccountIds((prev) =>
                                          allSelectedInGroup
                                            ? prev.filter((id) => !groupIds.includes(id))
                                            : [...new Set([...prev, ...groupIds])],
                                        )
                                      }
                                    >
                                      {allSelectedInGroup
                                        ? "Desmarcar"
                                        : "Selecionar"}
                                    </button>
                                  </div>
                                  <div className="account-folder-list">
                                    {group.accounts.map((acc) => (
                                      <label key={acc.id} className="account-option">
                                        <input
                                          type="checkbox"
                                          checked={storyAccountIds.includes(acc.id)}
                                          onChange={(e) =>
                                            setStoryAccountIds((prev) =>
                                              e.target.checked
                                                ? [...prev, acc.id]
                                                : prev.filter((id) => id !== acc.id),
                                            )
                                          }
                                        />
                                        <span>
                                          <strong>@{acc.username}</strong>
                                        </span>
                                      </label>
                                    ))}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                </div>

                <div className="panel stories-send">
                    <div className="field">
                      <label htmlFor="story-media">Imagem ou vídeo</label>
                      <label className="upload-drop" htmlFor="story-media">
                        <input
                          id="story-media"
                          type="file"
                          accept="image/jpeg,image/png,video/mp4,video/quicktime,.jpg,.jpeg,.png,.mp4,.mov"
                          onChange={(e) =>
                            setStoryFile(e.target.files?.[0] ?? null)
                          }
                        />
                        <Upload className="h-6 w-6 text-muted-foreground" />
                        <strong>
                          {storyFile
                            ? storyFile.name
                            : "Escolha uma imagem ou vídeo"}
                        </strong>
                        <span className="muted">
                          JPG, PNG, MP4 ou MOV · até 100 MB
                        </span>
                      </label>
                      {storyFile && <button type="button" className="link" onClick={() => setStoryFile(null)}>Remover arquivo</button>}
                    </div>
                  <div className="ws-stack">
                    <div className="field">
                      <label htmlFor="story-mode">Quando publicar</label>
                      <select
                        id="story-mode"
                        value={storyMode}
                        onChange={(e) =>
                          setStoryMode(e.target.value as "now" | "schedule")
                        }
                      >
                        <option value="now">Publicar agora</option>
                        <option value="schedule">Agendar</option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="story-timezone">Timezone</label>
                      <select
                        id="story-timezone"
                        value={storyTimezone}
                        onChange={(e) => setStoryTimezone(e.target.value)}
                      >
                        {TIMEZONES.map((tz) => (
                          <option key={tz} value={tz}>
                            {tz}
                          </option>
                        ))}
                      </select>
                    </div>
                    {storyMode === "schedule" && (
                      <div className="field">
                        <label htmlFor="story-schedule-at">Data e hora</label>
                        <input
                          id="story-schedule-at"
                          type="datetime-local"
                          value={storyScheduledAt}
                          onChange={(e) => setStoryScheduledAt(e.target.value)}
                        />
                      </div>
                    )}
                  <button
                    type="submit"
                    className="button button-primary"
                    disabled={
                      storyBusy || !storyFile || storyAccountIds.length === 0
                    }
                  >
                    {storyBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                    Publicar Story em {storyAccountIds.length} conta(s)
                  </button>
                  </div>
                </div>
              </form>
            </main>

            <aside className="stories-sidebar">
              <section className="panel stories-history">
                <div className="panel-header">
                  <h2 className="panel-title">Últimos Stories</h2>
                  <span className="muted">
                    {posts.filter((p) => p.format === "Story" && p.status === "published" && isToday(p.published_at || p.created_at)).length} hoje
                  </span>
                </div>
                {posts.filter((p) => p.format === "Story").length === 0 ? (
                  <p className="muted" style={{ fontSize: 12 }}>
                    Nenhum Story enviado recentemente.
                  </p>
                ) : (
                  <div className="stories-history-list">
                    {posts
                      .filter((p) => p.format === "Story")
                      .slice(0, 5)
                      .map((p) => (
                        <div key={p.id}>
                          <strong>
                            @{accountNames.get(p.account_id) || "conta"}
                          </strong>
                          <span>
                            {p.media_urls[0]?.split("/").pop() || "story"}
                          </span>
                        </div>
                      ))}
                  </div>
                )}
              </section>
            </aside>
          </div>
        </>
      )}

      {/* 6. STORIES COM LINK */}

      {/* 7. AGENDAMENTOS */}
      {section === "scheduled" && (
        <>
          <header className="topbar">
            <h1 className="page-title">Agendamentos</h1>
            <div className="actions">
              <button type="button" className="ig-accounts-icon-button" aria-label="Atualizar" title="Atualizar" disabled={postsQuery.isFetching} onClick={() => void refreshAll()}>
                <RefreshCw size={16} className={postsQuery.isFetching ? "animate-spin" : ""} />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="ig-accounts-icon-button" aria-label="Mais opções da fila" title="Mais opções"><MoreHorizontal size={18} /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem className="text-destructive focus:text-destructive" disabled={stats.scheduled === 0 || cancellingAll} onSelect={() => setConfirmCancelAll(true)}>
                    <Trash2 className="h-4 w-4" /> {cancellingAll ? "Cancelando…" : "Apagar registros"}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Link className="button button-secondary" to="/avanca/stories">
                Novo Story
              </Link>
              <Link className="button button-primary" to="/avanca/reels-new">
                Novo Reel
              </Link>
            </div>
          </header>

          {postsQuery.isError && (
            <div role="alert" className="panel" style={{ borderColor: "hsl(var(--destructive) / 0.5)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <span className="text-sm text-destructive">
                  {postsQuery.error instanceof Error ? postsQuery.error.message : "Não foi possível carregar os agendamentos."}
                </span>
                <button type="button" className="button button-secondary" onClick={() => void postsQuery.refetch()}>
                  Tentar novamente
                </button>
              </div>
            </div>
          )}

          {(() => {
            const allActive = posts
              .filter((p) => p.status === "scheduled" || p.status === "processing")
              .sort((a, b) => {
                const ta = a.scheduled_at ? Date.parse(a.scheduled_at) : 0;
                const tb = b.scheduled_at ? Date.parse(b.scheduled_at) : 0;
                return ta - tb;
              });
            const todayIso = new Date().toLocaleDateString("sv-SE");
            const tomorrowDate = new Date();
            tomorrowDate.setDate(tomorrowDate.getDate() + 1);
            const tomorrowIso = tomorrowDate.toLocaleDateString("sv-SE");
            const todayCount = allActive.filter((p) => p.scheduled_at && new Date(p.scheduled_at).toLocaleDateString("sv-SE") === todayIso).length;
            const processingCount = allActive.filter((p) => p.status === "processing").length;
            const nextJob = allActive[0] ?? null;
            const queuedAccounts = new Set(allActive.map((p) => p.account_id)).size;

            const term = schedSearch.trim().toLowerCase();
            const filtered = allActive.filter((p) => {
              if (schedAccountFilter && p.account_id !== schedAccountFilter) return false;
              if (schedFolderFilter !== "*") {
                const folder = accountMeta[p.account_id]?.folder?.trim() || "";
                if (folder !== schedFolderFilter) return false;
              }
              if (schedFormatFilter !== "all" && p.format !== schedFormatFilter) return false;
              if (term) {
                const uname = (accountNames.get(p.account_id) || "").toLowerCase();
                const flowName = (p.flow_id ? flowById.get(p.flow_id)?.name || "" : "").toLowerCase();
                const hay = `${uname} ${p.caption || ""} ${flowName}`.toLowerCase();
                if (!hay.includes(term)) return false;
              }
              return true;
            });

            const pageSize = 30;
            const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
            const safePage = Math.min(schedPage, totalPages);
            const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

            const dayGroups = new Map<string, { label: string; items: Post[] }>();
            for (const post of slice) {
              const d = post.scheduled_at ? new Date(post.scheduled_at) : null;
              const key = d && Number.isFinite(d.getTime()) ? d.toLocaleDateString("sv-SE") : "no-date";
              if (!dayGroups.has(key)) {
                let label = "Sem horário";
                if (d && Number.isFinite(d.getTime())) {
                  const fmt = d.toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
                  label = key === todayIso ? `Hoje · ${fmt}` : key === tomorrowIso ? `Amanhã · ${fmt}` : fmt;
                }
                dayGroups.set(key, { label, items: [] });
              }
              dayGroups.get(key)!.items.push(post);
            }

            return (
              <>
                <div className="stats-grid ws-stats">
                  <div className="stat-card">
                    <div className="label">Na fila</div>
                    <div className="value">{postsQuery.isLoading ? "…" : totals.scheduled.toLocaleString("pt-BR")}</div>
                    {processingCount > 0 && <div className="muted">{processingCount} publicando agora</div>}
                  </div>
                  <div className="stat-card">
                    <div className="label">Próximo envio</div>
                    <div className="value">
                      {nextJob?.scheduled_at
                        ? new Date(nextJob.scheduled_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
                        : "—"}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="label">Hoje</div>
                    <div className="value">{postsQuery.isLoading ? "…" : countsQuery.data?.scheduled_today ?? todayCount}</div>
                  </div>
                  <div className="stat-card">
                    <div className="label">Contas na fila</div>
                    <div className="value">{postsQuery.isLoading ? "…" : countsQuery.data?.queued_accounts ?? queuedAccounts}</div>
                  </div>
                </div>

                <section className="panel">
                  <div className="toolbar ws-toolbar">
                  <h2 className="panel-title">Próximos envios{filtered.length !== allActive.length && <span className="muted"> {filtered.length} no filtro</span>}</h2>
                  <div className="ws-filters">
                      <input
                        type="text"
                        aria-label="Buscar agendamentos"
                        className="ops-filter"
                        placeholder="@conta, legenda ou fluxo…"
                        value={schedSearch}
                        onChange={(e) => {
                          setSchedSearch(e.target.value);
                          setSchedPage(1);
                        }}
                      />
                      <select
                        aria-label="Pasta"
                        className="ops-filter"
                        value={schedFolderFilter}
                        onChange={(e) => {
                          setSchedFolderFilter(e.target.value);
                          setSchedAccountFilter("");
                          setSchedPage(1);
                        }}
                      >
                        <option value="*">Todas as pastas</option>
                        {allKnownFolders.map((folder) => (
                          <option key={folder} value={folder}>
                            {folder}
                          </option>
                        ))}
                        <option value="">Sem pasta</option>
                      </select>
                      <select
                        aria-label="Conta"
                        className="ops-filter"
                        value={schedAccountFilter}
                        onChange={(e) => {
                          setSchedAccountFilter(e.target.value);
                          setSchedPage(1);
                        }}
                      >
                        <option value="">Todas as contas</option>
                        {accountFolderGroups
                          .filter((g) => schedFolderFilter === "*" || g.folder === schedFolderFilter)
                          .map((group) => (
                            <optgroup key={group.folder || "__no_folder__"} label={group.label}>
                              {group.accounts.map((acc) => (
                                <option key={acc.id} value={acc.id}>
                                  @{acc.username}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                      </select>
                      <select
                        aria-label="Formato"
                        className="ops-filter"
                        value={schedFormatFilter}
                        onChange={(e) => {
                          setSchedFormatFilter(e.target.value);
                          setSchedPage(1);
                        }}
                      >
                        <option value="all">Todos os formatos</option>
                        <option value="Reel">Reel</option>
                        <option value="Story">Story</option>
                        <option value="Feed">Feed</option>
                        <option value="Carrossel">Carrossel</option>
                      </select>
                  </div>
                  {(schedSearch || schedFolderFilter !== "*" || schedAccountFilter || schedFormatFilter !== "all") && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => {
                          setSchedFolderFilter("*");
                          setSchedAccountFilter("");
                          setSchedFormatFilter("all");
                          setSchedSearch("");
                          setSchedPage(1);
                        }}
                      >
                        Limpar filtros
                      </button>
                  )}
                  </div>

                  {postsQuery.isLoading ? (
                    <div className="empty">Carregando agendamentos…</div>
                  ) : filtered.length === 0 ? (
                    <div className="empty">
                      {allActive.length ? "Nenhum agendamento neste filtro." : "Nada na fila."}
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {[...dayGroups.entries()].map(([dayKey, group]) => (
                        <div key={dayKey} className="space-y-2">
                          <div className="flex items-center justify-between">
                            <strong className="text-xs text-muted-foreground">
                              {group.label}
                            </strong>
                            <span className="text-xs text-muted-foreground tabular-nums">
                              {group.items.length} envio(s)
                            </span>
                          </div>
                          <div className="list">
                            {group.items.map((post) => {
                              const flowName = post.flow_id ? flowById.get(post.flow_id)?.name : null;
                              const timeStr = post.scheduled_at
                                ? new Date(post.scheduled_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
                                : "Agora";
                              return (
                                <div key={post.id} className="list-row">
                                  <strong className="ws-clock">{timeStr}</strong>
                                  {(post.cover_url || post.media_urls[0]) && (
                                    <span className="video-thumb scheduled-cover">
                                      <MediaPreview
                                        url={post.cover_url || post.media_urls[0]}
                                        label={`Capa de ${mediaLabel(post)}`}
                                        minimal
                                      />
                                    </span>
                                  )}
                                  <div className="list-main">
                                    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                      <strong>
                                        {accountNames.get(post.account_id)
                                          ? `@${accountNames.get(post.account_id)}`
                                          : post.flow_id
                                            ? "Conta compartilhada"
                                            : "Conta"}
                                      </strong>
                                      {post.status !== "scheduled" && statusBadge(post.status)}
                                    </div>
                                    <span className="text-xs text-muted-foreground">
                                      {[mediaLabel(post), post.format !== "Reel" && post.format, flowName || (post.flow_id ? "Fluxo" : "Manual")].filter(Boolean).join(" · ")}
                                    </span>
                                    {/* On time and nothing in the way: the hour says it all. */}
                                    {waitingMessage(post) !== ON_TIME && <span className="text-xs text-muted-foreground">{waitingMessage(post)}</span>}
                                  </div>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    {post.status === "scheduled" && (
                                      <button
                                        type="button"
                                        className="ig-accounts-text-button"
                                        onClick={async () => {
                                          if (!user) return;
                                          try {
                                            await cancelPost(post, user.id);
                                            await refreshAll();
                                            toast.success("Agendamento cancelado.");
                                          } catch (err) {
                                            toast.error(
                                              err instanceof Error ? err.message : "Erro ao cancelar.",
                                            );
                                          }
                                        }}
                                      >
                                        Cancelar
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {totalPages > 1 && (
                    <div className="pagination">
                      <span className="muted">
                        Página {safePage} de {totalPages}
                        {totals.scheduled > allActive.length && ` · os ${allActive.length} próximos de ${totals.scheduled.toLocaleString("pt-BR")}`}
                      </span>
                      <div className="pagination-actions">
                        <button
                          type="button"
                          disabled={safePage <= 1}
                          onClick={() => setSchedPage((p) => Math.max(1, p - 1))}
                          className="button button-secondary"
                        >
                          Anterior
                        </button>
                        <button
                          type="button"
                          disabled={safePage >= totalPages}
                          onClick={() => setSchedPage((p) => Math.min(totalPages, p + 1))}
                          className="button button-secondary"
                        >
                          Próxima
                        </button>
                      </div>
                    </div>
                  )}
                </section>
              </>
            );
          })()}
        </>
      )}

      {/* 8. PUBLICADOS (BIBLIOTECA) */}
      {section === "reels" && (
        <>
          <header className="topbar">
            <h1 className="page-title">Publicações</h1>
            <div className="actions">
              <button type="button" className="ig-accounts-icon-button" aria-label="Atualizar" title="Atualizar" disabled={postsQuery.isFetching} onClick={() => void refreshAll()}>
                <RefreshCw size={16} className={postsQuery.isFetching ? "animate-spin" : ""} />
              </button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button type="button" className="ig-accounts-icon-button" aria-label="Mais opções das publicações" title="Mais opções"><MoreHorizontal size={18} /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onSelect={() => navigate("/avanca/reels-test")}>Publicar Reel de teste</DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              <Link className="button button-secondary" to="/avanca/stories">
                Novo Story
              </Link>
              <Link className="button button-primary" to="/avanca/reels-new">
                Novo Reel
              </Link>
            </div>
          </header>

          {postsQuery.isError && (
            <div role="alert" className="panel" style={{ borderColor: "hsl(var(--destructive) / 0.5)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
                <span className="text-sm text-destructive">
                  {postsQuery.error instanceof Error ? postsQuery.error.message : "Não foi possível carregar as publicações."}
                </span>
                <button type="button" className="button button-secondary" onClick={() => void postsQuery.refetch()}>
                  Tentar novamente
                </button>
              </div>
            </div>
          )}

          {(() => {
            const term = pubSearch.trim().toLowerCase();
            const filtered = posts
              .filter((p) => {
                if (pubTab === "all" && p.status === "cancelled") return false;
                if (pubTab === "scheduled" && p.status !== "scheduled" && p.status !== "processing") return false;
                if (pubTab === "published" && p.status !== "published") return false;
                if (pubTab === "failed" && p.status !== "failed" && p.status !== "uncertain") return false;
                if (pubTab === "cancelled" && p.status !== "cancelled") return false;
                if (pubAccountFilter && p.account_id !== pubAccountFilter) return false;
                if (pubFolderFilter !== "*") {
                  const folder = accountMeta[p.account_id]?.folder?.trim() || "";
                  if (folder !== pubFolderFilter) return false;
                }
                if (pubFormatFilter !== "all" && p.format !== pubFormatFilter) return false;
                if (term) {
                  const uname = (accountNames.get(p.account_id) || "").toLowerCase();
                  const flowName = (p.flow_id ? flowById.get(p.flow_id)?.name || "" : "").toLowerCase();
                  const hay = `${uname} ${p.caption || ""} ${flowName} ${p.error_code || ""}`.toLowerCase();
                  if (!hay.includes(term)) return false;
                }
                return true;
              })
              .sort((a, b) => {
                if (pubTab === "scheduled") {
                  const ta = Date.parse(a.scheduled_at || a.created_at) || 0;
                  const tb = Date.parse(b.scheduled_at || b.created_at) || 0;
                  return ta - tb;
                }
                const ta = Date.parse(a.published_at || a.created_at || a.scheduled_at || "") || 0;
                const tb = Date.parse(b.published_at || b.created_at || b.scheduled_at || "") || 0;
                return tb - ta;
              });

            const pageSize = 25;
            const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
            const safePage = Math.min(pubPage, totalPages);
            const slice = filtered.slice((safePage - 1) * pageSize, safePage * pageSize);

            return (
              <>
                <section className="panel">
                  <div className="toolbar ws-toolbar">
                    <div className="filter-tabs">
                      {(
                        [
                          ["all", "Todos", totals.active],
                          ["published", "Publicados", totals.published],
                          ["scheduled", "Agendados", totals.scheduled],
                          ["failed", "Falharam", totals.failed],
                          ["cancelled", "Cancelados", totals.cancelled],
                        ] as const
                      ).map(([key, label, count]) => (
                        <button
                          key={key}
                          type="button"
                          className={`filter-tab ${pubTab === key ? "active" : ""} ${key === "failed" && count > 0 ? "is-bad" : ""}`}
                          onClick={() => {
                            setPubTab(key);
                            setPubPage(1);
                          }}
                        >
                          {label} <span>{count.toLocaleString("pt-BR")}</span>
                        </button>
                      ))}
                    </div>
                    <div className="ws-filters">
                      <input
                        type="text"
                        aria-label="Buscar publicações"
                        className="ops-filter"
                        placeholder="Buscar @conta, legenda, erro…"
                        value={pubSearch}
                        onChange={(e) => {
                          setPubSearch(e.target.value);
                          setPubPage(1);
                        }}
                      />
                      <select
                        aria-label="Filtrar publicações por pasta"
                        className="ops-filter"
                        value={pubFolderFilter}
                        onChange={(e) => {
                          setPubFolderFilter(e.target.value);
                          setPubAccountFilter("");
                          setPubPage(1);
                        }}
                      >
                        <option value="*">Todas as pastas</option>
                        {allKnownFolders.map((folder) => (
                          <option key={folder} value={folder}>
                            {folder}
                          </option>
                        ))}
                        <option value="">Sem pasta</option>
                      </select>
                      <select
                        aria-label="Filtrar publicações por conta"
                        className="ops-filter"
                        value={pubAccountFilter}
                        onChange={(e) => {
                          setPubAccountFilter(e.target.value);
                          setPubPage(1);
                        }}
                      >
                        <option value="">Todas as contas</option>
                        {accountFolderGroups
                          .filter((g) => pubFolderFilter === "*" || g.folder === pubFolderFilter)
                          .map((group) => (
                            <optgroup key={group.folder || "__no_folder__"} label={group.label}>
                              {group.accounts.map((acc) => (
                                <option key={acc.id} value={acc.id}>
                                  @{acc.username}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                      </select>
                      <select
                        aria-label="Filtrar publicações por formato"
                        className="ops-filter"
                        value={pubFormatFilter}
                        onChange={(e) => {
                          setPubFormatFilter(e.target.value);
                          setPubPage(1);
                        }}
                      >
                        <option value="all">Todos os formatos</option>
                        <option value="Reel">Reel</option>
                        <option value="Story">Story</option>
                        <option value="Feed">Feed</option>
                        <option value="Carrossel">Carrossel</option>
                      </select>
                    </div>
                  </div>

                  {postsQuery.isLoading ? (
                    <div className="empty">Carregando publicações…</div>
                  ) : slice.length === 0 ? (
                    <div className="empty">
                      Nenhum registro encontrado neste filtro.
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Conteúdo</th>
                            <th>Conta</th>
                            <th>Quando</th>
                            <th>Situação</th>
                            <th><span className="sr-only">Ação</span></th>
                          </tr>
                        </thead>
                        <tbody>
                          {slice.map((post) => {
                            const flowName = post.flow_id ? flowById.get(post.flow_id)?.name : null;
                            const knownUsername = accountNames.get(post.account_id);
                            const accountDisplay = knownUsername
                              ? `@${knownUsername}`
                              : post.error_code === "account_disconnected"
                                ? "Conta desconectada"
                                : post.flow_id
                                  ? "Conta compartilhada"
                                  : "Conta removida";
                            const isFailure = post.status === "failed" || post.status === "uncertain";
                            return (
                              <tr key={post.id}>
                                <td>
                                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                    <span className="video-thumb publication-cover">
                                      {post.cover_url || post.media_urls[0] ? (
                                        <MediaPreview
                                          url={post.cover_url || post.media_urls[0]}
                                          label={`Capa de ${mediaLabel(post)}`}
                                          minimal
                                        />
                                      ) : (
                                        <Film className="h-4 w-4" />
                                      )}
                                    </span>
                                    <div style={{ maxWidth: 240, minWidth: 0 }}>
                                      <strong
                                        style={{
                                          display: "block",
                                          overflow: "hidden",
                                          textOverflow: "ellipsis",
                                          whiteSpace: "nowrap",
                                        }}
                                      >
                                        {mediaLabel(post)}
                                      </strong>
                                      <span className="muted" style={{ fontSize: 11 }}>
                                        {post.format} · {flowName || (post.flow_id ? "Fluxo" : "Manual")}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td className={knownUsername ? undefined : "muted"}>{accountDisplay}</td>
                                <td style={{ fontVariantNumeric: "tabular-nums" }} title={post.published_at && post.scheduled_at ? `Agendado para ${new Date(post.scheduled_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}` : undefined}>
                                  {post.published_at || post.scheduled_at
                                    ? new Date(post.published_at || post.scheduled_at!).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
                                    : "—"}
                                </td>
                                <td>
                                  {statusBadge(post.status)}
                                  {/* The badge already says it when everything went as planned. */}
                                  {post.status !== "published" && ![ON_TIME, "Publicação cancelada."].includes(waitingMessage(post)) && (
                                    <small className={isFailure ? "ws-why text-destructive" : "ws-why muted"}>{waitingMessage(post)}</small>
                                  )}
                                  {post.status === "scheduled" &&
                                    post.flow_id &&
                                    flowById.get(post.flow_id)?.state === "paused" && (
                                      <Link to="/avanca/fluxos" className="block mt-1 underline underline-offset-4">
                                        Revisar fluxo
                                      </Link>
                                    )}
                                </td>
                                <td>
                                  {post.status === "scheduled" && (
                                    <button
                                      type="button"
                                      className="ig-accounts-text-button"
                                      onClick={async () => {
                                        if (!user) return;
                                        await cancelPost(post, user.id);
                                        await refreshAll();
                                        toast.success("Cancelado.");
                                      }}
                                    >
                                      Cancelar
                                    </button>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {filtered.length > 0 && <div className="pagination">
                    <span className="muted" title={countsQuery.data && totals.active + totals.cancelled > posts.length ? "A lista traz só os próximos agendados e os mais recentes; os totais das abas contam tudo." : undefined}>
                      Página {safePage} de {totalPages}
                      {countsQuery.data && totals.active + totals.cancelled > posts.length && " · só os registros mais próximos"}
                    </span>
                    <div className="pagination-actions">
                      <button
                        type="button"
                        disabled={safePage <= 1}
                        onClick={() => setPubPage((p) => Math.max(1, p - 1))}
                        className="button button-secondary"
                      >
                        Anterior
                      </button>
                      <button
                        type="button"
                        disabled={safePage >= totalPages}
                        onClick={() => setPubPage((p) => Math.min(totalPages, p + 1))}
                        className="button button-secondary"
                      >
                        Próxima
                      </button>
                    </div>
                  </div>}
                </section>
              </>
            );
          })()}
        </>
      )}

      {/* 9. DIAGNÓSTICO DE PUBLICAÇÃO (REELS TEST) */}
      {section === "reels-test" && (
        <>
          <header className="topbar">
            <div>
              <div className="ws-title">
                <Link className="ws-back" to="/avanca/reels" aria-label="Voltar para Publicações" title="Voltar para Publicações"><ArrowLeft aria-hidden="true" /></Link>
                <h1 className="page-title">Diagnóstico de publicação</h1>
              </div>
              <p className="page-subtitle">Cria uma publicação real em uma conta e registra cada etapa da Meta.</p>
            </div>
          </header>

          <form
            onSubmit={handleRunDiagnostic}
            className="grid"
            style={{ gap: 18 }}
          >
            <div className="panel">
              <div className="form-grid">
                <div className="field form-full">
                  <label htmlFor="diagnostic-account">Conta de teste</label>
                  <select
                    id="diagnostic-account"
                    value={diagAccountId}
                    onChange={(e) => setDiagAccountId(e.target.value)}
                  >
                    {accountFolderGroups.map((group) => (
                      <optgroup key={group.folder || "__no_folder__"} label={group.label}>
                        {group.accounts.map((acc) => (
                          <option key={acc.id} value={acc.id}>
                            @{acc.username}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                </div>
                <div className="field form-full">
                  <label htmlFor="diagnostic-video">Vídeo</label>
                  <label className="upload-drop" htmlFor="diagnostic-video">
                    <input
                      id="diagnostic-video"
                      type="file"
                      accept="video/mp4,video/quicktime,.mp4,.mov"
                      onChange={(e) =>
                        setDiagVideo(e.target.files?.[0] ?? null)
                      }
                    />
                    <Upload className="h-6 w-6 text-muted-foreground" />
                    <strong>
                      {diagVideo
                        ? diagVideo.name
                        : "Escolha um vídeo real para o teste"}
                    </strong>
                    <span className="muted">
                      Use um vídeo seguro da sua pasta de vídeos.
                    </span>
                  </label>
                </div>
                <div className="field form-full">
                  <label htmlFor="diagnostic-caption">
                    Legenda do teste{" "}
                    <span className="muted">({diagCaption.length}/2200)</span>
                  </label>
                  <textarea
                    id="diagnostic-caption"
                    maxLength={2200}
                    value={diagCaption}
                    onChange={(e) => setDiagCaption(e.target.value)}
                  />
                </div>
              </div>

              {diagSteps.length > 0 && (
                <div className="diagnostic-steps" style={{ marginTop: 18 }}>
                  {diagSteps.map((step, i) => (
                    <div
                      key={i}
                      className={`diagnostic-step ${step.done ? "done" : ""}`}
                    >
                      <span className="diagnostic-step-icon">
                        {step.done ? "✓" : i + 1}
                      </span>
                      <div>
                        <strong>{step.title}</strong>
                        <p>{step.detail}</p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="actions">
              <button
                type="submit"
                className="button button-primary"
                disabled={diagBusy || !diagAccountId || !diagVideo}
              >
                {diagBusy && <Loader2 className="h-4 w-4 animate-spin" />}
                Publicar Reel de teste
              </button>
            </div>
          </form>
        </>
      )}

      {/* 10. CONFIGURAÇÕES */}
      {section === "settings" && (
        <>
          <header className="topbar">
            <h1 className="page-title">Configurações</h1>
          </header>

          <div className="settings-stack ws-even ws-fill">
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Padrões da fila</h2>
                </div>
              </div>
              <div className="settings-grid">
                <div className="field">
                  <label htmlFor="settings-timezone">Timezone padrão</label>
                  <select
                    id="settings-timezone"
                    value={settings.timezone}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, timezone: e.target.value }))
                    }
                  >
                    {TIMEZONES.map((tz) => (
                      <option key={tz} value={tz}>
                        {tz}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="settings-interval">
                    Intervalo padrão entre posts (minutos)
                  </label>
                  <input
                    id="settings-interval"
                    type="number"
                    min={0}
                    max={1440}
                    value={settings.intervalMinutes}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        intervalMinutes: Number(e.target.value),
                      }))
                    }
                  />
                </div>
                <div className="field">
                  <label htmlFor="settings-limit">
                    Limite diário por usuário
                  </label>
                  <input
                    id="settings-limit"
                    type="number"
                    min={0}
                    max={10000}
                    value={settings.dailyLimit ?? 0}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        dailyLimit: Number(e.target.value),
                      }))
                    }
                  />
                  <span className="field-help">0 = sem limite</span>
                </div>
                <div className="field">
                  <label htmlFor="settings-retries">
                    Tentativas automáticas
                  </label>
                  <input
                    id="settings-retries"
                    type="number"
                    min={1}
                    max={5}
                    value={settings.maxRetries ?? 3}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        maxRetries: Number(e.target.value),
                      }))
                    }
                  />
                </div>
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Legenda e proteção</h2>
                </div>
              </div>
              <div className="field">
                <label htmlFor="settings-caption">
                  Legenda padrão dos Reels
                </label>
                <textarea
                  id="settings-caption"
                  maxLength={2200}
                  value={settings.defaultCaption}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      defaultCaption: e.target.value,
                    }))
                  }
                  placeholder="Já vem preenchida nos novos Reels; dá para editar antes de publicar"
                />
              </div>
              <label className="settings-toggle">
                <input
                  type="checkbox"
                  checked={settings.pauseOnRepeatedFailures ?? true}
                  onChange={(e) =>
                    setSettings((s) => ({
                      ...s,
                      pauseOnRepeatedFailures: e.target.checked,
                    }))
                  }
                />
                <span>
                  <strong>Pausar contas com falhas repetidas</strong>
                </span>
              </label>
              <div className="settings-actions">
                <button
                  type="button"
                  className="button button-primary"
                  onClick={() => {
                    if (!user) return;
                    const normalized = {
                      ...settings,
                      intervalMinutes: clampInterval(settings.intervalMinutes),
                    };
                    setSettings(normalized);
                    saveSettings(user.id, normalized);
                    toast.success("Configurações salvas com sucesso!");
                  }}
                >
                  Salvar configurações
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* 11. MEU PERFIL */}
      {section === "profile" && (
        <>
          <header className="topbar">
            <h1 className="page-title">Meu Perfil</h1>
          </header>

          <div className="ws-split ws-split-reverse ws-fill profile-form">
            <div className="panel profile-preview-wrap">
              <div className="profile-preview">
                {profile.avatarDataUrl ? (
                  <img
                    alt="Sua foto de perfil"
                    width={96}
                    height={96}
                    src={profile.avatarDataUrl}
                  />
                ) : (
                  profile.username.slice(0, 2).toUpperCase()
                )}
              </div>
              <strong className="profile-preview-name">{profile.username || "Sem nome"}</strong>
              <span className="profile-preview-label">{user?.email || "Pré-visualização"}</span>
            </div>

            <div className="panel profile-fields">
              <label className="profile-field">
                <span>Nome de usuário</span>
                <input
                  type="text"
                  maxLength={80}
                  placeholder="Digite seu nome"
                  value={profile.username}
                  onChange={(e) =>
                    setProfile((p) => ({ ...p, username: e.target.value }))
                  }
                />
              </label>

              <label className="profile-field">
                <span>Foto de perfil</span>
                <small>PNG, JPG ou WebP até 1,5 MB</small>
                <input
                  className="profile-file-input"
                  type="file"
                  accept="image/png,image/jpeg,image/webp"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    if (file.size > 1.5 * 1024 * 1024) {
                      toast.error("Escolha uma imagem de até 1,5 MB.");
                      return;
                    }
                    const reader = new FileReader();
                    reader.onload = () => {
                      if (typeof reader.result === "string") {
                        setProfile((p) => ({
                          ...p,
                          avatarDataUrl: reader.result as string,
                        }));
                      }
                    };
                    reader.readAsDataURL(file);
                  }}
                />
              </label>

              <div className="profile-actions">
                <button
                  className="button button-primary"
                  type="button"
                  onClick={() => {
                    if (!user) return;
                    saveAgoniaProfile(user.id, profile);
                    toast.success("Perfil atualizado!");
                  }}
                >
                  Salvar perfil
                </button>
                {profile.avatarDataUrl && <button
                  className="button button-secondary"
                  type="button"
                  onClick={() => {
                    if (!user) return;
                    const next = { ...profile, avatarDataUrl: "" };
                    setProfile(next);
                    saveAgoniaProfile(user.id, next);
                    toast.success("Foto removida.");
                  }}
                >
                  Remover foto
                </button>}
              </div>
            </div>
          </div>
        </>
      )}

      {flowToEnd && (
        <AlertDialog open onOpenChange={(open) => !open && setFlowToEnd(null)}>
          <AlertDialogContent className="w-[calc(100%_-_2rem)] rounded-xl">
            <AlertDialogHeader>
              <AlertDialogTitle>
                {flowToEnd.action === "delete" ? "Apagar" : "Cancelar"} {flowToEnd.name ? `o fluxo “${flowToEnd.name}”` : "este fluxo"}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {flowToEnd.pending > 0
                  ? `${flowToEnd.pending.toLocaleString("pt-BR")} envio(s) na fila serão cancelados e as contas param de postar por ele. `
                  : "As contas param de postar por ele. "}
                {flowToEnd.action === "delete"
                  ? "Não é possível desfazer."
                  : "Um fluxo cancelado não pode ser retomado."}{" "}
                O que já foi publicado continua no Instagram.
                {!flowToEnd.paused && " Para só dar um tempo, use “Pausar campanha” no Modo Fluxo."}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Voltar</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={async () => {
                  const { id, action } = flowToEnd;
                  setEndingFlow(true);
                  try {
                    await (action === "delete" ? deleteFlow(id) : cancelFlow(id));
                    await refreshAll();
                    await flowsQuery.refetch();
                    toast.success(
                      action === "delete"
                        ? "Fluxo apagado com sucesso."
                        : "Fluxo cancelado e envios pendentes interrompidos.",
                    );
                  } catch (error) {
                    toast.error(
                      error instanceof Error
                        ? error.message
                        : `Não foi possível ${action === "delete" ? "apagar" : "cancelar"} o fluxo.`,
                    );
                  } finally {
                    setEndingFlow(false);
                  }
                }}
              >
                {flowToEnd.action === "delete" ? "Apagar fluxo" : "Cancelar fluxo"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <AlertDialog open={confirmCancelAll} onOpenChange={setConfirmCancelAll}>
        <AlertDialogContent className="w-[calc(100%_-_2rem)] rounded-xl">
          <AlertDialogHeader>
            <AlertDialogTitle>Cancelar os {stats.scheduled.toLocaleString("pt-BR")} agendamentos da fila?</AlertDialogTitle>
            <AlertDialogDescription>
              Vale para todas as contas, inclusive os que não aparecem na lista. Um Fluxo ativo em repetição volta a
              agendar sozinho: para parar de vez, pare o Fluxo.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={async () => {
                if (!user) return;
                setCancellingAll(true);
                try {
                  const cancelled = await cancelAllScheduled(posts, user.id);
                  toast.success(`${cancelled} agendamento(s) cancelado(s).`);
                } catch (error) {
                  toast.error(error instanceof Error ? error.message : "Não foi possível cancelar os agendamentos.");
                } finally {
                  setCancellingAll(false);
                  await refreshAll();
                }
              }}
            >
              Cancelar agendamentos
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
