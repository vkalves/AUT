import { supabase } from "@/integrations/supabase/client";
import { publicationWait } from "@/features/instagram-publisher/publication-wait";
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
  Ban,
  BarChart3,
  CalendarClock,
  ChevronDown,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Film,
  Folder,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Instagram,
  Layers,
  Link2,
  Loader2,
  MoreHorizontal,
  Search,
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
  X,
} from "lucide-react";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import "@/features/instagram-publisher/accounts-clean.css";
import { useAuth } from "@/contexts/AuthContext";
import { loadAccountPhotos } from "@/features/instagram-publisher/account-api";
import { InstagramAccountAvatar } from "@/features/instagram-publisher/InstagramAccountAvatar";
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
import { AgoniaAlerts } from "@/components/agonia/AgoniaAlerts";
import { useInstagramMonitor } from "@/features/instagram-publisher/InstagramAlerts";
import { accountHealthState, healthLabels, monitorRequest } from "@/features/instagram-publisher/monitor";
import {
  cancelFlow,
  deleteFlow,
  loadFlowData,
} from "@/features/instagram-publisher/flows-api";
import {
  cancelPost,
  clearFolderFromAccounts,
  connections,
  listAccounts,
  listQueuePosts,
  loadRemoteAccountFolders,
  publisherRequest,
  saveAccountFolder,
  saveAccountsFolderBatch,
  savePost,
  saveAccountNotes,
  saveRemoteAccountFolders,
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
  collectAllKnownAccountFolders,
  groupAccountsByFolder,
  loadAccountFolders,
  loadAccountMeta,
  loadAgoniaProfile,
  loadSettings,
  localToUtcIso,
  parseCaptionVariants,
  saveAccountFolders,
  saveAccountMeta,
  saveAgoniaProfile,
  saveSettings,
  type AccountMetaMap,
} from "@/features/agonia/schedule";
import "@/features/agonia/agonia.css";
import { DashboardOverview, DashboardSchedule, DashboardViewsChart, type DashboardPeriod } from "@/features/agonia/DashboardOverview";
import "@/features/agonia/dashboard-concept.css";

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

  // Settings & Local Persistence
  const [settings, setSettings] = useState(() => loadSettings(user?.id));
  const metaConfig = useQuery({ queryKey: ["meta-apps", user?.id],
    queryFn: () => loginRequest<MetaConfig>("apps"), enabled: !!user, staleTime: 30000 });
  const metaApps = useMemo(() => metaConfig.data?.apps || [], [metaConfig.data]);
  const [selectedAppId, setSelectedAppId] = useState<string>("");
  const [accountMeta, setAccountMeta] = useState<AccountMetaMap>(() =>
    loadAccountMeta(user?.id),
  );
  const [accountFolders, setAccountFolders] = useState<string[]>(() =>
    loadAccountFolders(user?.id),
  );
  const [selectedAccountFolder, setSelectedAccountFolder] = useState<string>("*");
  const [addingAccountFolder, setAddingAccountFolder] = useState(false);
  const [newAccountFolderName, setNewAccountFolderName] = useState("");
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
  const backfilledAccountFoldersRef = useRef<Set<string>>(new Set());
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});
  const [modelDrafts, setModelDrafts] = useState<Record<string, string>>({});

  // Meta App form state

  // Instagram Operations Map state
  const [opsFilter, setOpsFilter] = useState("ALL");
  const [opsSearch, setOpsSearch] = useState("");
  const [opsExpandedAccountId, setOpsExpandedAccountId] = useState<string | null>(null);
  const [opsSelectedIds, setOpsSelectedIds] = useState<string[]>([]);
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
  const [schedAppFilter, setSchedAppFilter] = useState("");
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
    setAccountFolders(loadAccountFolders(user?.id));
    setProfile(loadAgoniaProfile(user?.id, fallbackDisplayName));
  }, [user?.id, fallbackDisplayName]);

  // Sincroniza a lista de pastas de contas com o banco de dados (cross-browser / celular)
  useEffect(() => {
    if (!user?.id) return;
    let cancelled = false;
    void loadRemoteAccountFolders(user.id).then((remote) => {
      if (cancelled || remote === null) return;
      const localFolders = loadAccountFolders(user.id);
      const localMeta = loadAccountMeta(user.id);
      const fromMeta = Object.values(localMeta)
        .map((entry) => entry?.folder?.trim() || "")
        .filter(Boolean);
      const merged = [...new Set([...remote, ...localFolders, ...fromMeta])];
      const localChanged =
        merged.length !== localFolders.length ||
        merged.some((item, idx) => localFolders[idx] !== item);
      if (localChanged) {
        setAccountFolders(merged);
        saveAccountFolders(user.id, merged);
      }
      const remoteMissing = merged.some((item) => !remote.includes(item));
      if (remoteMissing) {
        void saveRemoteAccountFolders(user.id, merged);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  // Hidrata pastas das contas vindas do banco e faz backfill das pastas locais antigas
  useEffect(() => {
    if (!user?.id || !accounts.length) return;
    const currentMeta = loadAccountMeta(user.id);
    const currentFolders = loadAccountFolders(user.id);
    let metaChanged = false;
    const nextMeta: AccountMetaMap = { ...currentMeta };
    const discoveredFolders = new Set(currentFolders);

    for (const acc of accounts) {
      const remoteFolder =
        typeof acc.folder === "string" ? acc.folder.trim() : "";
      const localFolder = (currentMeta[acc.id]?.folder || "").trim();
      if (remoteFolder) {
        discoveredFolders.add(remoteFolder);
        if (remoteFolder !== localFolder) {
          nextMeta[acc.id] = {
            ...nextMeta[acc.id],
            folder: remoteFolder,
          };
          metaChanged = true;
        }
      } else if (
        localFolder &&
        !backfilledAccountFoldersRef.current.has(acc.id)
      ) {
        backfilledAccountFoldersRef.current.add(acc.id);
        void saveAccountFolder(user.id, acc.id, localFolder);
      }
    }

    if (metaChanged) {
      setAccountMeta(nextMeta);
      saveAccountMeta(user.id, nextMeta);
    }
    const mergedFolders = [...discoveredFolders];
    if (mergedFolders.length !== currentFolders.length) {
      setAccountFolders(mergedFolders);
      saveAccountFolders(user.id, mergedFolders);
    }
  }, [user?.id, accounts]);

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

    const cleanFolder = pendingFolderSync.folder.trim();
    const currentMeta = loadAccountMeta(user.id);
    const nextMeta: AccountMetaMap = {
      ...currentMeta,
      [targetId]: {
        ...currentMeta[targetId],
        folder: cleanFolder,
      },
    };
    setAccountMeta(nextMeta);
    saveAccountMeta(user.id, nextMeta);
    if (cleanFolder) {
      const currentFolders = loadAccountFolders(user.id);
      if (!currentFolders.includes(cleanFolder)) {
        const nextFolders = [...currentFolders, cleanFolder];
        setAccountFolders(nextFolders);
        saveAccountFolders(user.id, nextFolders);
        void saveRemoteAccountFolders(user.id, nextFolders);
      }
    }
    void saveAccountFolder(user.id, targetId, cleanFolder);
    setPendingFolderSync(null);
  }, [user?.id, accounts, pendingFolderSync]);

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

  const allKnownFolders = useMemo(
    () => collectAllKnownAccountFolders(user?.id, accountMeta, accountFolders),
    [user?.id, accountMeta, accountFolders],
  );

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

  const filteredOpsAccounts = useMemo(() => {
    const search = opsSearch.trim().toLocaleLowerCase("pt-BR");
    return accounts.filter((acc) => {
      const link = linkMap.get(acc.id);
      if (opsFilter === "CONNECTED" && (link?.paused || link?.reconnect_required)) return false;
      if (opsFilter === "REAUTH_REQUIRED" && !link?.reconnect_required) return false;
      if (opsFilter === "PAUSED" && !link?.paused) return false;
      const health = healthMap.get(acc.id);
      const hasAccessIssue = link?.reconnect_required || (health && health.state !== "healthy" && health.state !== "unknown") || activeAlerts.some((alert) => alert.account_id === acc.id);
      if (opsFilter === "ATTENTION" && !hasAccessIssue) return false;
      const meta = accountMeta[acc.id];
      if (selectedAccountFolder !== "*" && (meta?.folder || "") !== selectedAccountFolder) return false;
      return !search || `${acc.username} ${meta?.customName || ""}`.toLocaleLowerCase("pt-BR").includes(search);
    });
  }, [accounts, linkMap, opsFilter, opsSearch, accountMeta, selectedAccountFolder, healthMap, activeAlerts]);

  const filteredOpsFolderGroups = useMemo(
    () => groupAccountsByFolder(filteredOpsAccounts, accountMeta, allKnownFolders),
    [filteredOpsAccounts, accountMeta, allKnownFolders],
  );

  const accountFolderGroups = useMemo(
    () => groupAccountsByFolder(accounts, accountMeta, allKnownFolders),
    [accounts, accountMeta, allKnownFolders],
  );

  const stats = useMemo(() => {
    const scheduled = posts.filter(
      (p) => p.status === "scheduled" || p.status === "processing",
    );
    const failed = posts.filter(
      (p) => p.status === "failed" || p.status === "uncertain",
    );
    return {
      connected: accounts.length,
      scheduled: scheduled.length,
      failed: failed.length,
      nextPosts: [...scheduled]
        .sort(
          (a, b) =>
            Date.parse(a.scheduled_at || a.created_at) -
            Date.parse(b.scheduled_at || b.created_at),
        )
        .slice(0, 6),
    };
  }, [accounts.length, posts]);

  const [dashPeriod, setDashPeriod] = useState<DashboardPeriod>("today");
  const dashPeriodLabel = { today: "Hoje", yesterday: "Ontem", "7d": "7 dias" }[dashPeriod];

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

  const { report: viewsReport, loadingMore: viewsLoadingMore, loadMore: loadMoreViews, refreshMetrics: refreshViews } = useInstagramAnalytics(user?.id, section === "dashboard", 300_000);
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
    const next: AccountMetaMap = {
      ...accountMeta,
      [accountId]: {
        ...accountMeta[accountId],
        folder: cleanFolder,
      },
    };
    setAccountMeta(next);
    saveAccountMeta(user.id, next);
    void saveAccountFolder(user.id, accountId, cleanFolder);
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

  function moveSelectedAccountsToFolder(folderName: string) {
    if (!user || !opsSelectedIds.length) return;
    const cleanFolder = folderName.trim();
    const next: AccountMetaMap = { ...accountMeta };
    for (const id of opsSelectedIds) {
      next[id] = {
        ...next[id],
        folder: cleanFolder,
      };
    }
    setAccountMeta(next);
    saveAccountMeta(user.id, next);
    void saveAccountsFolderBatch(user.id, opsSelectedIds, cleanFolder);
    toast.success(
      cleanFolder
        ? `${opsSelectedIds.length} conta(s) movida(s) para "${cleanFolder}".`
        : `${opsSelectedIds.length} conta(s) movida(s) para Sem pasta.`,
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
        <>
          <header className="topbar dash-hero">
            <div className="dash-hero-art" aria-hidden="true" />
            <div>
              <h1 className="page-title">{dashGreeting}</h1>
              <p className="page-subtitle">Sua operação, em um só lugar.</p>
            </div>
            <div className="action-row">
              <Link className="button button-primary" to="/avanca/fluxos">
                <Layers className="h-4 w-4" /> Modo Fluxo
              </Link>

            </div>
          </header>

          {firstConnectionVisit && postsQuery.isSuccess && !posts.length && !accountsQuery.isPending && !accountsQuery.isError && accounts.length === 0 && <Link to="/avanca/meta-developer" className="panel dash-connect">
            <span className="dash-connect-icon"><Instagram aria-hidden="true" /></span>
            <div><strong>Primeiro acesso? Conecte seu Instagram</strong><p className="panel-copy">Abra o guia Meta Developer e siga um passo de cada vez.</p></div>
            <span className="dash-connect-arrow"><ArrowRight aria-hidden="true" /></span>
          </Link>}

          {/* 1. MÉTRICAS NO TOPO */}
          <div className="dash-metrics-head">
            <div className="dash-metrics-label">
              <BarChart3 className="h-3.5 w-3.5" /> Métricas
              <span className="font-normal opacity-70">· {dashPeriodLabel}</span>
            </div>
            <div className="period-tabs" role="tablist" aria-label="Período do resumo e do fluxo de publicação">
              {([["today", "Hoje"], ["yesterday", "Ontem"], ["7d", "7 dias"]] as const).map(([k, l]) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  aria-selected={dashPeriod === k}
                  className={dashPeriod === k ? "is-active" : ""}
                  onClick={() => setDashPeriod(k)}
                >
                  {l}
                </button>
              ))}
            </div>
          </div>

          <section className="grid stats-grid">
            <Link to="/avanca/instagram" className="stat-card tone-purple">
              <span className="stat-icon"><Instagram className="h-4 w-4" /></span>
              <div className="label">Contas conectadas</div>
              <div className="value">{stats.connected}</div>
            </Link>
            <Link to="/avanca/scheduled" className="stat-card tone-blue">
              <span className="stat-icon"><CalendarClock className="h-4 w-4" /></span>
              <div className="label">Publicações na fila</div>
              <div className="value">{stats.scheduled}</div>
            </Link>
            <div className="stat-card tone-purple">
              <span className="stat-icon"><Play className="h-4 w-4" /></span>
              <div className="label">Visualizações de Reels</div>
              <div className="value" aria-label="Visualizações de Reels" title="Total dos Reels consultados. Publicações recentes atualizadas a cada 5 minutos; use Atualizar métricas para consultar o histórico.">
                {viewsReport.isPending ? "…" : reels.views.value?.toLocaleString("pt-BR") ?? "—"}
              </div>
              <span className="col-span-2 text-xs text-muted-foreground">{viewsReport.isError ? "Falha ao atualizar" : viewsReport.isPending ? "Consultando Instagram…" : reels.views.value === null ? "Métrica indisponível" : reels.views.partial ? "Total parcial · consulta incompleta" : "Atualiza a cada 5 min"}</span>
            </div>
            <div className="stat-card tone-blue">
              <span className="stat-icon"><Heart className="h-4 w-4" /></span>
              <div className="label">Curtidas de Reels</div>
              <div className="value" aria-label="Curtidas de Reels" title="Total dos Reels consultados. Publicações recentes atualizadas a cada 5 minutos; use Atualizar métricas para consultar o histórico.">
                {viewsReport.isPending ? "…" : reels.likes.value?.toLocaleString("pt-BR") ?? "—"}
              </div>
              <span className="col-span-2 text-xs text-muted-foreground">{viewsReport.isError ? "Falha ao atualizar" : viewsReport.isPending ? "Consultando Instagram…" : reels.likes.value === null ? "Métrica indisponível" : reels.likes.partial ? "Total parcial · consulta incompleta" : "Atualiza a cada 5 min"}</span>
            </div>
            <div className="stat-card tone-green">
              <span className="stat-icon"><CheckCircle2 className="h-4 w-4" /></span>
              <div className="label">Publicados hoje</div>
              <div className="value" aria-label="Reels publicados hoje" title={`Reels publicados em todas as contas do Instagram, de 00:00 a 00:00 no fuso ${settings.timezone}`}>
                {publishedToday.isPending ? "…" : publishedToday.data?.count == null ? "—" : `${publishedToday.data.count.toLocaleString("pt-BR")}${publishedToday.data.partial ? "+" : ""}`}
              </div>
              <span className="col-span-2 text-xs text-muted-foreground">{publishedToday.isError ? "Falha ao atualizar" : publishedToday.isPending ? "Consultando Instagram…" : publishedToday.data?.count == null ? "Consulta indisponível" : publishedToday.data.partial ? "Total parcial · consulta incompleta" : "Reels · 00h até 00h"}</span>
            </div>
            <Link to="/avanca/alertas" className="stat-card tone-red">
              <span className="stat-icon"><AlertTriangle className="h-4 w-4" /></span>
              <div className="label">Alertas de contas</div>
              <div className={`value ${(activeAlerts.length || degradedAccounts.length) > 0 ? "text-rose-400 font-semibold" : ""}`}>
                {Math.max(activeAlerts.length, degradedAccounts.length)}
              </div>
            </Link>
          </section>

          {/* 2. RANKING DE CONTAS POR VISUALIZAÇÃO TOTAL DE REELS */}
          <div className="dash-main-grid">
          <section className="panel performance-panel analytics-ranking">
            <div className="panel-header performance-header">
              <div>
                <div className="eyebrow">
                  <Trophy className="h-3.5 w-3.5 text-amber-400" /> Ranking de Contas
                </div>
                <h2 className="performance-title">Ranking por visualizações de vídeos</h2>
                <p className="panel-copy">
                  Totais acumulados dos vídeos consultados na Meta, incluindo Reels.
                </p>
              </div>
              <div className="performance-summary-group">
                <div className="performance-total" title="Visualizações dos vídeos consultados">
                  <Play className="h-3.5 w-3.5 text-emerald-400" />
                  <strong>{accountViewsMetrics.totalViews?.toLocaleString("pt-BR") ?? "—"}</strong>
                  <span>visualizações consultadas</span>
                </div>
              </div>
            </div>

            <InsightsPermissionNotice report={viewsReport.data} accounts={dashboardAccounts} />
            <div className="dash-ranking-data">
            <DashboardViewsChart report={viewsReport.data} accountIds={accountViewsMetrics.accountIds} />
            <div className="dash-ranking-detail">
            <h3 className="dash-top-accounts">Top contas <span>(visualizações)</span></h3>
            {dashboardAccounts.length === 0 ? (
              <div className="empty">
                Conecte uma conta do Instagram para consultar as visualizações dos seus vídeos.
              </div>
            ) : accountViewsMetrics.rows.length === 0 ? (
              <div className="empty">
                Nenhuma conta vinculada à modelo <strong>{selectedModelLabel}</strong> ainda.
                <p className="text-xs text-muted-foreground mt-1">
                  Confira a classificação das contas ou selecione Todas as contas.
                </p>
              </div>
            ) : (
              <div
                className="performance-list"
                role="list"
                aria-label="Ranking de contas por visualizações de vídeos"
                tabIndex={0}
              >
                {accountViewsMetrics.rows.map((row, index) => (
                  <div
                    key={row.id}
                    className="performance-row"
                    role="listitem"
                  >
                    <div className="performance-account">
                      <div className="flex items-center gap-2 min-w-0">
                        {row.views !== null ? getRankBadge(index + 1) : <span className="text-xs text-muted-foreground">—</span>}
                        <Instagram className="h-3.5 w-3.5 shrink-0" aria-hidden="true" /><span className="truncate" title={`@${row.username}`}>@{row.username}</span>
                        {row.shared && (
                          <span className="shrink-0 rounded-full border border-border px-1.5 py-0.2 text-[10px] text-muted-foreground">
                            Compartilhada
                          </span>
                        )}
                      </div>
                      <strong>
                        {row.views?.toLocaleString("pt-BR") ?? (viewsReport.isPending ? "Aguardando" : "Indisponível")}{" "}
                        <span className="text-[10px] font-normal text-muted-foreground">{row.views !== null ? (row.partial ? "visualizações · parcial" : "visualizações") : ""}</span>
                      </strong>
                    </div>
                    <div className="performance-track" aria-hidden="true">
                      <span
                        style={{
                          width: `${
                            row.views !== null && row.views > 0
                              ? Math.max(5, Math.round(
                                  (row.views / accountViewsMetrics.maxViews) * 100,
                                ))
                              : 0
                          }%`,
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}

            <Link className="dash-ranking-link" to="/avanca/visualizacoes">Ver ranking completo <ArrowRight /></Link>
            </div>
            </div>
            <details className="dash-ranking-tools">
              <summary>Filtros e métricas</summary>
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button type="button" className="button button-secondary" disabled={viewsReport.isFetching || viewsLoadingMore || dashboardAccounts.length === 0} onClick={() => void refreshViews()}>{viewsReport.isFetching ? "Atualizando métricas…" : "Atualizar métricas"}</button>
              {accountViewsMetrics.hasMore && <button type="button" className="button button-secondary" disabled={viewsReport.isFetching || viewsLoadingMore} onClick={() => void loadMoreViews()}>{viewsLoadingMore ? "Carregando vídeos…" : "Carregar mais vídeos"}</button>}
              <Link to="/avanca/visualizacoes" className="underline">Ver métricas</Link>
            </div>
            {viewsReport.isFetching && <p role="status" className="text-xs text-muted-foreground">Consultando visualizações na Meta…</p>}
            {viewsReport.isError && <p role="alert" className="text-xs text-rose-300">Não foi possível atualizar as métricas. Tente novamente; os dados já consultados são mantidos.</p>}
            {viewsReport.data && accountViewsMetrics.partial && <p className="text-xs text-muted-foreground">Consulta parcial: há mais vídeos ou métricas indisponíveis. Carregue mais vídeos; se o acesso estiver indisponível, confira a permissão de insights e reconecte a conta.</p>}
            {viewsReport.data && <p className="text-xs text-muted-foreground">Última consulta: {new Date(viewsReport.data.checked_at).toLocaleString("pt-BR")}. O ranking mostra totais acumulados.</p>}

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

            <div className="performance-footer">
              <span>
                <CheckCircle2 className="h-3.5 w-3.5" /> Ordenação pelas visualizações disponíveis na consulta
              </span>
              <span>
                {accountViewsMetrics.rows.length} conta(s) no ranking · Filtro: {selectedModelLabel}
              </span>
            </div>
            </details>

          </section>
          <DashboardSchedule posts={stats.nextPosts} accounts={accountNames} pending={postsQuery.isPending} error={postsQuery.isError} />
          </div>

          <DashboardOverview posts={posts} alerts={activeAlerts} period={dashPeriod} periodLabel={dashPeriodLabel} pending={postsQuery.isPending} error={postsQuery.isError} />

          {/* 3. AÇÕES RÁPIDAS (Minimalista) */}
          <section className="quick-actions-minimal">
            <span className="quick-actions-minimal-label">Ações rápidas</span>
            <div className="quick-actions-minimal-row">
              <Link className="quick-action-mini-btn" to="/avanca/fluxos">
                <Layers className="h-4 w-4 text-emerald-400" />
                <span>Modo Fluxo Automático</span>
                <ArrowRight className="h-3 w-3 opacity-60" />
              </Link>
              <Link className="quick-action-mini-btn" to="/avanca/reels-new">
                <Film className="h-4 w-4 text-blue-400" />
                <span>Publicar Novo Reel</span>
                <ArrowRight className="h-3 w-3 opacity-60" />
              </Link>
              <Link className="quick-action-mini-btn" to="/avanca/conectar">
                <Instagram className="h-4 w-4 text-purple-400" />
                <span>Conectar Instagram</span>
                <ArrowRight className="h-3 w-3 opacity-60" />
              </Link>
            </div>
          </section>

          {/* Fluxos em Andamento widget */}
          {activeFlows.length > 0 && (
            <section className="panel" aria-label="Fluxos em Andamento">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title flex items-center gap-2">
                    <Layers className="h-5 w-5 text-indigo-400" /> Fluxos de Publicação em Execução
                  </h2>
                  <p className="panel-copy">
                    Campanhas automáticas ativas rodando em segundo plano nas suas contas.
                  </p>
                </div>
                <Link className="link" to="/avanca/fluxos">
                  Gerenciar Modo Fluxo <ArrowRight className="h-3.5 w-3.5" />
                </Link>
              </div>

              <div className="grid gap-3">
                {activeFlows.slice(0, 3).map((flow) => {
                  const summary = flowsQuery.data?.report?.flows.find(
                    (item) => item.id === flow.id,
                  );
                  const jobs = posts.filter((p) => p.flow_id === flow.id);
                  const done =
                    summary?.published ??
                    jobs.filter((p) => p.status === "published").length;
                  const pending =
                    summary?.pending ??
                    jobs.filter((p) => p.status === "scheduled").length;
                  const totalJobs = done + pending || 1;
                  const pct = Math.min(100, Math.round((done / totalJobs) * 100));

                  return (
                    <div
                      key={flow.id}
                      className="rounded-2xl border border-white/10 bg-white/[0.02] p-4 flex flex-col md:flex-row md:items-center justify-between gap-4"
                    >
                      <div className="space-y-1.5 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-white text-base">
                            {flow.name || "Fluxo sem nome"}
                          </strong>
                          <span
                            className={`badge ${flow.state === "paused" ? "badge-yellow" : "badge-green"}`}
                          >
                            {flow.state === "paused" ? "Pausada" : "Ativa"}
                          </span>
                          {flow.settings.repeat === "loop" && (
                            <span className="badge badge-gray text-[10px]">
                              Loop · Ciclo {flow.cycle || 1}
                            </span>
                          )}
                          <span className="text-xs text-muted-foreground">
                            {flow.settings.schedule === "slots"
                              ? `${flow.settings.slots?.length || 0} horários/dia`
                              : `GAP: ${flow.settings.gapMinutes || 60}m`}
                          </span>
                        </div>

                        <div className="w-full max-w-lg bg-white/10 rounded-full h-2 overflow-hidden mt-2">
                          <div
                            className="bg-emerald-400 h-2 rounded-full transition-all duration-300"
                            style={{ width: `${pct}%` }}
                          />
                        </div>

                        <div className="flex items-center gap-4 text-xs text-muted-foreground">
                          <span className="text-emerald-400 font-medium">
                            {done} post(s) publicado(s) ({pct}%)
                          </span>
                          <span>{pending} agendado(s) na fila</span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Link
                          to="/avanca/fluxos"
                          className="button button-secondary text-xs py-2 px-3"
                        >
                          Acompanhar Campanha
                        </Link>
                        <button
                          type="button"
                          className="button button-secondary text-xs py-2 px-3 flex items-center gap-1.5 text-amber-400 border-amber-500/30 hover:bg-amber-500/10"
                          onClick={async () => {
                            try {
                              await cancelFlow(flow.id);
                              await refreshAll();
                              await flowsQuery.refetch();
                              toast.success(
                                "Fluxo cancelado e envios pendentes interrompidos.",
                              );
                            } catch (err) {
                              toast.error(
                                err instanceof Error
                                  ? err.message
                                  : "Não foi possível cancelar o fluxo.",
                              );
                            }
                          }}
                        >
                          <Ban className="h-3.5 w-3.5" /> Cancelar fluxo
                        </button>
                        <button
                          type="button"
                          className="button button-secondary text-xs py-2 px-3 flex items-center gap-1.5 text-red-400 border-red-500/30 hover:bg-red-500/10"
                          onClick={async () => {
                            try {
                              await deleteFlow(flow.id);
                              await refreshAll();
                              await flowsQuery.refetch();
                              toast.success("Fluxo apagado com sucesso.");
                            } catch (err) {
                              toast.error(
                                err instanceof Error
                                  ? err.message
                                  : "Não foi possível apagar o fluxo.",
                              );
                            }
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" /> Apagar fluxo
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </>
      )}

      {/* 1.5. MODO FLUXO AUTOMÁTICO */}
      {section === "fluxos" && (
        <>
          <header className="topbar">
            <div>
              <h1 className="page-title">Modo Fluxo</h1>
              <p className="page-subtitle">
                Selecione mídias da biblioteca, escolha as contas e programe o envio contínuo.
              </p>
            </div>
          </header>

          <div className="agonia-flows-wrapper">
            <Flows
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
              <div className="eyebrow">Comece por aqui</div>
              <h1 className="page-title">Conectar Instagram</h1>
              <p className="page-subtitle">
                Você não precisa informar senha do Instagram. A conexão acontece
                na tela oficial do Instagram.
              </p>
            </div>
            <ConnectAccount onConnected={refreshAll} />
          </header>

          <Suspense fallback={<p role="status">Consultando limite de contas…</p>}><ConnectionAccessSummary /></Suspense>
          <Link to="/avanca/integracao" className="panel flex items-center justify-between gap-4 p-5"><div><strong>Verificar a mesma conta e integrar ao fluxo</strong><p className="panel-copy">Confira o @ na Meta e confirme a associação a um fluxo ativo existente.</p></div><ArrowRight size={16} aria-hidden="true" /></Link>

          <Link to="/avanca/meta-developer" className="panel" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 16, padding: "17px 21px" }}>
            <div><strong>Precisa de ajuda com a Meta?</strong><p className="panel-copy">Guia com exemplos para conectar sua conta ou configurar um app.</p></div>
            <ArrowRight className="h-4 w-4 shrink-0" aria-hidden="true" />
          </Link>

          <section className="panel" aria-label="Aviso sobre API e autorização da conta">
            <h2 className="panel-title">API própria é opcional</h2>
            <p className="panel-copy mt-2">
              Use a conexão da plataforma. Se seu perfil precisar de liberação, peça ao responsável pelo aplicativo que envie o convite. Para ter autonomia, você pode cadastrar sua própria API em <Link to="/avanca/meta-developer" className="underline">Meta Developer</Link>.
            </p>
            <p className="panel-copy mt-2">Convites gerados por outra pessoa vinculam o perfil ao usuário que enviou o link.</p>
          </section>

          <section className="panel">
            <div className="panel-header"><h2 className="panel-title">Como conectar sua conta</h2></div>
            <div className="wizard-grid">
              <div className="wizard-step">
                <span className="step-number">1</span>
                <div><h3>Use uma conta profissional</h3><p>No Instagram, mude o perfil para <strong>Criador de Conteúdo ou Empresa</strong>.</p></div>
              </div>
              <div className="wizard-step">
                <span className="step-number">2</span>
                <div>
                  <h3>Aceite o convite, se solicitado</h3>
                  <p>Depois que o responsável enviar, aceite pelo <strong>computador ou navegador em modo desktop</strong>: Instagram → Configurações → Apps e sites → Convites. O app do celular pode não mostrar esse convite.</p>
                </div>
              </div>
              <div className="wizard-step">
                <span className="step-number">3</span>
                <div>
                  <h3>Conecte no Avança</h3>
                  <p>Volte aqui, clique em <strong>Conectar conta</strong> e escolha navegador, link ou QR Code. Autorize na Meta e volte ao Avança para confirmar a conexão.</p>
                </div>
              </div>
            </div>
          </section>
        </>
      )}

      {/* 3. INSTAGRAM (GERENCIAMENTO DE CONTAS) */}
      {section === "instagram" && (
        <section className="ig-accounts-page" aria-label="Contas do Instagram">
          <header className="ig-accounts-header">
            <div>
              <h1 className="page-title">Instagram</h1>
              <p className="page-subtitle">{accounts.length} {accounts.length === 1 ? "conta conectada" : "contas conectadas"} · Organize e publique em um só lugar.</p>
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
                  <DropdownMenuItem disabled={opsBusy || !accounts.length} onSelect={() => void verifyAllAccounts()}><ShieldCheck className="mr-2 h-4 w-4" /> Verificar saúde das contas</DropdownMenuItem>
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

          <div className="ig-accounts-filters">
            <label className="ig-accounts-search">
              <Search size={16} aria-hidden="true" />
              <input aria-label="Buscar conta" placeholder="Buscar conta" value={opsSearch} onChange={(e) => setOpsSearch(e.target.value)} />
            </label>
            <select aria-label="Filtrar por pasta" className="ops-filter" value={selectedAccountFolder} onChange={(e) => setSelectedAccountFolder(e.target.value)}>
              <option value="*">Pastas: todas</option>
              <option value="">Sem pasta</option>
              {allKnownFolders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
            </select>
            <select aria-label="Filtrar por status" className="ops-filter" value={opsFilter} onChange={(e) => setOpsFilter(e.target.value)}>
              <option value="ALL">Status: todos</option>
              <option value="CONNECTED">Conectadas</option>
              <option value="REAUTH_REQUIRED">Reconexão necessária</option>
              <option value="ATTENTION">Com problemas de acesso</option>
              <option value="PAUSED">Pausadas</option>
            </select>
            <button type="button" className="ig-accounts-text-button" onClick={() => setAddingAccountFolder((value) => !value)}><FolderPlus size={15} /> Nova pasta</button>
          </div>

          {addingAccountFolder && (
            <form className="ig-accounts-folder-form" onSubmit={(e) => {
              e.preventDefault();
              const trimmed = newAccountFolderName.trim();
              if (!user || !trimmed) return;
              const next = [...new Set([...accountFolders, trimmed])];
              setAccountFolders(next);
              saveAccountFolders(user.id, next);
              void saveRemoteAccountFolders(user.id, next);
              setSelectedAccountFolder(trimmed);
              setNewAccountFolderName("");
              setAddingAccountFolder(false);
              toast.success(`Pasta "${trimmed}" criada!`);
            }}>
              <input autoFocus aria-label="Nome da nova pasta de contas" placeholder="Nome da pasta" value={newAccountFolderName} maxLength={60} onChange={(e) => setNewAccountFolderName(e.target.value)} onKeyDown={(e) => {
                if (e.key === "Escape") { setAddingAccountFolder(false); setNewAccountFolderName(""); }
              }} className="ops-filter" />
              <button type="submit" disabled={!newAccountFolderName.trim()} className="button button-secondary">Criar pasta</button>
              <button type="button" className="ig-accounts-icon-button" aria-label="Cancelar nova pasta" onClick={() => { setAddingAccountFolder(false); setNewAccountFolderName(""); }}><X size={16} /></button>
            </form>
          )}

          <div className="ig-accounts-list-toolbar">
            <label className="ig-accounts-select-all">
              <input type="checkbox" aria-label="Selecionar contas visíveis" disabled={!filteredOpsAccounts.length} checked={filteredOpsAccounts.length > 0 && filteredOpsAccounts.every((a) => opsSelectedIds.includes(a.id))} onChange={(e) => setOpsSelectedIds((current) => e.target.checked ? [...new Set([...current, ...filteredOpsAccounts.map((a) => a.id)])] : current.filter((id) => !filteredOpsAccounts.some((a) => a.id === id)))} />
              Selecionar todas
            </label>
            <span className="ig-accounts-result-count">{filteredOpsAccounts.length} {filteredOpsAccounts.length === 1 ? "conta" : "contas"}</span>
            {selectedAccountFolder !== "*" && selectedAccountFolder !== "" && user && (
              <button type="button" className="ig-accounts-text-button ig-accounts-delete-folder" onClick={() => {
                const folderToRemove = selectedAccountFolder;
                const nextFolders = accountFolders.filter((item) => item !== folderToRemove);
                setAccountFolders(nextFolders);
                saveAccountFolders(user.id, nextFolders);
                void saveRemoteAccountFolders(user.id, nextFolders);
                const nextMeta: AccountMetaMap = { ...accountMeta };
                for (const id of Object.keys(nextMeta)) {
                  if (nextMeta[id]?.folder === folderToRemove) nextMeta[id] = { ...nextMeta[id], folder: "" };
                }
                setAccountMeta(nextMeta);
                saveAccountMeta(user.id, nextMeta);
                void clearFolderFromAccounts(user.id, folderToRemove);
                setSelectedAccountFolder("*");
                toast.success(`Pasta "${folderToRemove}" excluída.`);
              }}><Trash2 size={13} /> Excluir pasta</button>
            )}
          </div>

          {opsSelectedIds.length > 0 && (
            <div className="ig-accounts-bulk" aria-label="Ações das contas selecionadas">
              <span>{opsSelectedIds.length} {opsSelectedIds.length === 1 ? "selecionada" : "selecionadas"}</span>
              <select aria-label="Mover contas selecionadas para pasta" className="ops-filter" value="__placeholder__" onChange={(e) => { if (e.target.value !== "__placeholder__") moveSelectedAccountsToFolder(e.target.value); }}>
                <option value="__placeholder__" disabled>Mover para pasta…</option>
                <option value="">Sem pasta</option>
                {allKnownFolders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
              </select>
              <button type="button" className="button button-primary" onClick={() => { setReelAccountIds(opsSelectedIds); navigate("/avanca/reels-new"); }}><Film size={14} /> Publicar nas selecionadas</button>
              <button type="button" className="ig-accounts-text-button" onClick={() => setOpsSelectedIds([])}>Limpar seleção</button>
            </div>
          )}

          {accountsQuery.isPending ? (
            <p role="status" className="ig-accounts-empty">Carregando contas…</p>
          ) : accountsQuery.isError ? (
            <div role="alert" className="ig-accounts-empty">Não foi possível carregar suas contas. <button type="button" className="ig-accounts-text-button" onClick={() => void accountsQuery.refetch()}>Tentar novamente</button></div>
          ) : accounts.length === 0 ? (
            <div className="ig-accounts-empty"><Instagram size={24} aria-hidden="true" /><h2>Sua primeira conta começa aqui</h2><p>Use “Conectar conta” para adicionar seu perfil do Instagram.</p></div>
          ) : filteredOpsAccounts.length === 0 ? (
            <div className="ig-accounts-empty"><p>Nenhuma conta encontrada com esses filtros.</p><button type="button" className="ig-accounts-text-button" onClick={() => { setOpsSearch(""); setOpsFilter("ALL"); setSelectedAccountFolder("*"); }}>Limpar filtros</button></div>
          ) : (
            <div className="ig-account-list space-y-4">
              {filteredOpsFolderGroups.map((group) => {
                const groupIds = group.accounts.map((a) => a.id);
                const selectedInGroup = groupIds.filter((id) => opsSelectedIds.includes(id)).length;
                const allSelectedInGroup = groupIds.length > 0 && selectedInGroup === groupIds.length;
                return (
                  <div key={group.folder || "__no_folder__"} className="rounded-xl border border-white/10 bg-white/[0.015] p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 px-1 pb-1 border-b border-white/10">
                      <div className="flex items-center gap-2 text-xs font-medium text-white/90">
                        <Folder size={14} className="text-emerald-400" />
                        <span>{group.label}</span>
                        <span className="text-muted-foreground">({selectedInGroup}/{group.accounts.length})</span>
                      </div>
                      <button
                        type="button"
                        className="ig-accounts-text-button text-xs"
                        aria-label={`${allSelectedInGroup ? "Desmarcar pasta" : "Selecionar pasta"} ${group.label}`}
                        onClick={() =>
                          setOpsSelectedIds((current) =>
                            allSelectedInGroup
                              ? current.filter((id) => !groupIds.includes(id))
                              : [...new Set([...current, ...groupIds])],
                          )
                        }
                      >
                        {allSelectedInGroup ? "Desmarcar pasta" : "Selecionar pasta"}
                      </button>
                    </div>
                    <div className="space-y-2">
                      {group.accounts.map((acc) => {
                        const link = linkMap.get(acc.id);
                        const isSelected = opsSelectedIds.includes(acc.id);
                        const expanded = opsExpandedAccountId === acc.id;
                        const accPosts = posts.filter((p) => p.account_id === acc.id);
                        const todayCount = accPosts.filter((p) => p.status === "published" && isToday(p.published_at || p.created_at)).length;
                        const queueCount = accPosts.filter((p) => p.status === "scheduled" || p.status === "processing").length;
                        const days30Count = accPosts.filter((p) => p.status === "published" && isWithinDays(p.published_at || p.created_at, 30)).length;
                        const failedCount = accPosts.filter((p) => p.status === "failed" || p.status === "uncertain").length;
                        const lastPublished = accPosts.find((p) => p.status === "published");
                        const customName = nameDrafts[acc.id] ?? accountMeta[acc.id]?.customName ?? "";
                        const savedCustomName = accountMeta[acc.id]?.customName?.trim();
                        const currentFolder = accountMeta[acc.id]?.folder || "";
                        const activeDays = getAccountActiveDays(acc);
                        const health = healthMap.get(acc.id);
                        const healthState = accountHealthState(health, link?.reconnect_required);
                        const needsAttention = !["healthy", "unknown"].includes(healthState);
                        const checkedAt = health?.checked_at || accountMeta[acc.id]?.lastCheckedAt;
                        return (
                          <article key={acc.id} className={`ig-account-item ${isSelected ? "is-selected" : ""}`}>
                            <div className="ig-account-main">
                              <input type="checkbox" aria-label={`Selecionar @${acc.username}`} checked={isSelected} onChange={(e) => setOpsSelectedIds((current) => e.target.checked ? [...new Set([...current, acc.id])] : current.filter((id) => id !== acc.id))} />
                              <div className="ig-account-identity">
                                <InstagramAccountAvatar username={acc.username} name={savedCustomName} url={photoMap.get(acc.id) || acc.avatar_url} />
                                <div><strong>{savedCustomName || `@${acc.username}`}</strong><small>{savedCustomName ? `@${acc.username}` : currentFolder || "Sem pasta"}</small></div>
                              </div>
                              <div className="ig-account-state">
                                <span className={`ig-account-status ${needsAttention ? "needs-attention" : ""}`}>{link?.reconnect_required || healthState === "reconnect" || healthState === "permissions" ? "Reconectar" : needsAttention ? healthLabels[healthState] : link?.paused ? "Pausada" : "Conectada"}</span>
                                <span className="ig-account-queue">{queueCount} na fila</span>
                              </div>
                              <div className="ig-account-actions">
                                <button type="button" className="ig-accounts-text-button" onClick={() => { setReelAccountIds([acc.id]); navigate("/avanca/reels-new"); }}>Publicar</button>
                                <button type="button" className="ig-accounts-manage" aria-label={`Gerenciar @${acc.username}`} aria-expanded={expanded} aria-controls={`ig-account-${acc.id}`} onClick={() => setOpsExpandedAccountId(expanded ? null : acc.id)}>Gerenciar <ChevronDown size={14} className={expanded ? "is-expanded" : ""} /></button>
                              </div>
                            </div>
                            {expanded && (
                              <div id={`ig-account-${acc.id}`} role="region" aria-label={`Gerenciar @${acc.username}`} className="ig-account-details">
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
                                  <span>Última publicação: {lastPublished?.published_at ? new Date(lastPublished.published_at).toLocaleDateString("pt-BR") : "nenhuma"}{checkedAt ? ` · Verificação: ${new Date(checkedAt).toLocaleString("pt-BR")}` : ""}</span>
                                  <button type="button" className="ig-accounts-text-button" onClick={async () => {
                                    try {
                                      await publisherRequest("pause", { account_id: acc.id, paused: !link?.paused });
                                      await refreshAll();
                                      toast.success(link?.paused ? `Conta @${acc.username} retomada.` : `Conta @${acc.username} pausada.`);
                                    } catch (error) { toast.error(error instanceof Error ? error.message : "Erro ao alterar pausa."); }
                                  }}>{link?.paused ? "Retomar publicações" : "Pausar publicações"}</button>
                                  <RemoveInstagramAccount account={acc} onRemoved={async (id) => {
                                    setOpsSelectedIds((current) => current.filter((value) => value !== id));
                                    setReelAccountIds((current) => current.filter((value) => value !== id));
                                    setStoryAccountIds((current) => current.filter((value) => value !== id));
                                    setDiagAccountId((current) => current === id ? "" : current);
                                    setOpsExpandedAccountId(null);
                                    queryClient.setQueryData<PublisherAccount[]>(["instagram-publisher-accounts", user?.id], (current) => current?.filter((item) => item.id !== id));
                                    await refreshAll();
                                    toast.success("Conta removida da Avança.");
                                  }} />
                                </div>
                                {link?.reconnect_required && <Link className="ig-accounts-text-button" to="/avanca/conectar">Reconectar esta conta <ArrowRight size={14} /></Link>}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* 4. NOVO REEL */}
      {section === "reels-new" && (
        <>
          <header className="topbar">
            <div>
              <Link className="link" to="/avanca/reels">
                <ArrowLeft className="h-3.5 w-3.5" /> Voltar para Reels
              </Link>
              <h1 className="page-title" style={{ marginTop: 12 }}>
                Novo Reel
              </h1>
              <p className="page-subtitle">
                Envie seu vídeo, adicione uma legenda opcional e escolha o
                momento certo.
              </p>
            </div>
            <div className="action-row">
              <Link className="button button-secondary" to="/avanca/fluxos">
                <Layers className="h-4 w-4" /> Usar Modo Fluxo (Biblioteca e Loop)
              </Link>
            </div>
          </header>

          <form onSubmit={handlePublishReels} className="reel-composer">
            <div
              className="panel reel-composer-summary"
              aria-label="Resumo da publicação"
            >
              <div className="reel-summary-item">
                <small>Mídia</small>
                <strong>
                  {reelVideos.length === 0
                    ? "Nenhum vídeo"
                    : `${reelVideos.length} vídeo(s)`}
                </strong>
              </div>
              <div className="reel-summary-item">
                <small>Legenda</small>
                <strong>
                  {reelCaption.trim() || reelVariants.trim()
                    ? `${parseCaptionVariants(reelCaption, reelVariants).length} variação(ões)`
                    : "Sem legenda"}
                </strong>
              </div>
              <div className="reel-summary-item">
                <small>
                  {reelMode === "sequence"
                    ? "Sequência de vídeos"
                    : reelMode === "schedule"
                      ? "Agendamento"
                      : reelMode === "repeat"
                        ? "Repetir vídeo"
                        : "Publicação imediata"}
                </small>
                <strong>
                  {reelMode === "sequence"
                    ? `1º agora, depois a cada ${reelInterval} min`
                    : reelMode === "schedule"
                      ? reelScheduledAt.replace("T", " ")
                      : reelMode === "repeat"
                        ? `${reelRepeatCount}x a cada ${reelInterval} min`
                        : "Assim que enviado"}
                </strong>
              </div>
              <div className="reel-summary-item">
                <small>Contas</small>
                <strong>
                  {reelAccountIds.length} de {accounts.length}
                </strong>
              </div>
            </div>

            <div className="reel-composer-layout">
              <div className="reel-composer-main">
                <section className="panel" aria-labelledby="reel-media-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-media-title">
                        <span className="reel-step">1</span> Mídia
                      </h2>
                      <p className="panel-copy">
                        Vídeo obrigatório e capa opcional.
                      </p>
                    </div>
                    <Film className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="reel-media-grid">
                    <div className="reel-media-card">
                      <label htmlFor="agonia-video" className="reel-media-label">
                        Vídeos <b className="muted">obrigatório</b>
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
                            : "Escolha os vídeos na ordem da sequência"}
                        </strong>
                        <span className="muted">
                          Até 50 vídeos · o primeiro será publicado agora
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
                        Capa do Reel <span className="muted">(opcional)</span>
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
                            : "Escolha uma imagem para a capa"}
                        </strong>
                        <span className="muted">JPG ou JPEG · até 8 MB</span>
                      </label>
                    </div>
                  </div>
                </section>

                <section className="panel" aria-labelledby="reel-caption-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-caption-title">
                        <span className="reel-step">2</span> Legenda
                      </h2>
                      <p className="panel-copy">
                        Opcional. Se a Meta não aplicar a legenda, o Reel
                        aparece como “Publicado sem legenda” no histórico.
                      </p>
                    </div>
                  </div>
                  <div className="reel-caption-fields">
                    <div className="field">
                      <label htmlFor="agonia-caption">
                        Legenda principal{" "}
                        <span className="muted">
                          (opcional · {reelCaption.length}/2200)
                        </span>
                      </label>
                      <textarea
                        id="agonia-caption"
                        maxLength={2200}
                        value={reelCaption}
                        onChange={(e) => setReelCaption(e.target.value)}
                        placeholder="Escreva a legenda do Reel (opcional)"
                      />
                      <span className="field-help">
                        Se preenchida, será enviada para a Meta. Deixe em branco
                        para publicar sem legenda.
                      </span>
                    </div>
                    <div className="field reel-variants">
                      <label htmlFor="agonia-caption-variants">
                        Variações de legenda{" "}
                        <span className="muted">(opcional)</span>
                      </label>
                      <textarea
                        id="agonia-caption-variants"
                        maxLength={44000}
                        value={reelVariants}
                        onChange={(e) => setReelVariants(e.target.value)}
                        placeholder="Escreva uma variação e separe a próxima com uma linha contendo apenas ---"
                      />
                      <span className="field-help">
                        Separe cada alternativa com <strong>---</strong>. O
                        sistema alterna as variações entre contas e vídeos, sem
                        alterar o texto automaticamente.
                      </span>
                    </div>
                  </div>
                </section>

                <section className="panel" aria-labelledby="reel-publish-title">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title" id="reel-publish-title">
                        <span className="reel-step">3</span> Publicação
                      </h2>
                      <p className="panel-copy">
                        Publique agora, agende um Reel, inicie uma sequência ou
                        repita um vídeo.
                      </p>
                    </div>
                    <CalendarClock className="h-4 w-4 text-muted-foreground" />
                  </div>
                  <div className="form-grid">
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
                      <div className="field form-full">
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
                      <div className="field form-full">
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
                    <div className="field form-full">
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
                      <span className="field-help">
                        O primeiro vídeo entra na fila agora. Os seguintes serão
                        agendados a cada {reelInterval} minuto(s).
                      </span>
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
                        <span className="reel-step">4</span> Destino
                      </h2>
                      <p className="panel-copy">
                        App Meta e contas que vão receber o Reel.
                      </p>
                    </div>
                  </div>

                  <div className="reel-destination-app">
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
                    <span className="field-help">
                      Somente as contas vinculadas ao app escolhido aparecem
                      abaixo.
                    </span>
                  </div>

                  <div className="field">
                    <div className="reel-accounts-head">
                      <label>Contas do Instagram (organizadas por pastas)</label>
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
                    <p className="muted reel-accounts-count">
                      {reelAccountIds.length} de {accounts.length} conta(s)
                      selecionadas
                    </p>
                    {accounts.length === 0 ? (
                      <div className="empty">Nenhuma conta conectada.</div>
                    ) : (
                      <div className="account-list space-y-3">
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
                              className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-2"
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
                                    ? "Desmarcar pasta"
                                    : "Selecionar pasta"}
                                </button>
                              </div>
                              <div className="space-y-1.5">
                                {group.accounts.map((acc) => {
                                  const checked = reelAccountIds.includes(acc.id);
                                  const model =
                                    accountMeta[acc.id]?.modelName || "MEDIA_CREATOR";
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
                                        <small>{model}</small>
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
                        ? "Para continuar: escolha o vídeo."
                        : `Pronto para enviar para ${reelAccountIds.length} conta(s).`}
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
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => navigate("/avanca")}
                  >
                    Cancelar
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
          <header className="topbar stories-topbar">
            <div>
              <Link className="link" to="/avanca">
                <ArrowLeft className="h-3.5 w-3.5" /> Voltar para Dashboard
              </Link>
              <div className="eyebrow" style={{ marginTop: 14 }}>
                Painel operacional
              </div>
              <h1 className="page-title" style={{ marginTop: 4 }}>
                Stories
              </h1>
              <p className="page-subtitle">
                Publique imagens e vídeos em todas as contas conectadas.
              </p>
            </div>
            <div className="stories-top-status">
              <span>● Instagram conectado</span>
              <Link className="button button-secondary" to="/avanca/instagram">
                Gerenciar contas
              </Link>
            </div>
          </header>

          <div className="stories-layout">
            <main>
              <div className="notice">
                Cada conta conectada aparece aqui e pode ser selecionada para
                publicar. A autorização individual e os limites da Meta
                continuam sendo respeitados.
              </div>
              <form
                onSubmit={handlePublishStories}
                className="grid"
                style={{ gap: 18 }}
              >
                <div className="panel stories-app-filter">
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
                  <span className="field-help">
                    Selecione um app para exibir somente as contas vinculadas a
                    ele.
                  </span>
                </div>

                <div className="panel">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title">Conteúdo do Story</h2>
                      <p className="panel-copy">
                        Publique uma imagem ou vídeo nas contas Business
                        selecionadas.
                      </p>
                    </div>
                  </div>
                  <div className="form-grid">
                    <div className="field form-full">
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 12,
                        }}
                      >
                        <label>Contas do Instagram (organizadas por pastas)</label>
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
                      <p className="muted" style={{ margin: "4px 0 10px" }}>
                        {storyAccountIds.length} de {accounts.length} conta(s)
                        disponíveis
                      </p>
                      <div className="stories-account-panel">
                        <div className="stories-account-heading">
                          <strong>Todas as contas conectadas</strong>
                          <span>{accounts.length} disponível(is)</span>
                        </div>
                        {accounts.length === 0 ? (
                          <div className="empty">Nenhuma conta conectada.</div>
                        ) : (
                          <div
                            className="account-list space-y-3"
                            style={{ padding: 10 }}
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
                                  className="rounded-lg border border-white/10 bg-white/[0.02] p-2.5 space-y-2"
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
                                        ? "Desmarcar pasta"
                                        : "Selecionar pasta"}
                                    </button>
                                  </div>
                                  <div className="space-y-1.5">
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
                                          <small>
                                            MEDIA_CREATOR · pronta para publicar
                                          </small>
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

                    <div className="field form-full">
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
                    </div>
                  </div>
                </div>

                <div className="panel">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title">Publicação</h2>
                      <p className="panel-copy">
                        Publique agora ou agende o Story para as contas
                        selecionadas.
                      </p>
                    </div>
                  </div>
                  <div className="form-grid">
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
                      <div className="field form-full">
                        <label htmlFor="story-schedule-at">Data e hora</label>
                        <input
                          id="story-schedule-at"
                          type="datetime-local"
                          value={storyScheduledAt}
                          onChange={(e) => setStoryScheduledAt(e.target.value)}
                        />
                      </div>
                    )}
                  </div>
                </div>

                <div className="actions">
                  <button
                    type="button"
                    className="button button-secondary"
                    onClick={() => setStoryFile(null)}
                  >
                    Cancelar
                  </button>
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
              </form>
            </main>

            <aside className="stories-sidebar">
              <section className="panel stories-summary">
                <div className="eyebrow">Resumo</div>
                <h2>Stories hoje</h2>
                <div className="stories-stat-grid">
                  <div>
                    <strong>
                      {
                        posts.filter(
                          (p) =>
                            p.format === "Story" &&
                            p.status === "published" &&
                            isToday(p.published_at || p.created_at),
                        ).length
                      }
                    </strong>
                    <span>publicados</span>
                  </div>
                  <div>
                    <strong>{accounts.length}</strong>
                    <span>contas conectadas</span>
                  </div>
                </div>
                <Link
                  className="button button-secondary"
                  style={{ width: "100%" }}
                  to="/avanca/reels"
                >
                  Ver publicações
                </Link>
              </section>

              <section className="panel stories-live">
                <div className="eyebrow">Disponibilidade</div>
                <h2>Pronto para publicar</h2>
                <p className="muted" style={{ fontSize: 12 }}>
                  Escolha um app Meta para exibir somente as contas vinculadas a
                  ele.
                </p>
                <div className="stories-live-ok">
                  <CheckCircle2 className="h-4 w-4" /> {accounts.length} conta(s)
                  disponível(is)
                </div>
              </section>

              <section className="panel stories-history">
                <div className="eyebrow">Histórico</div>
                <h2>Últimos Stories</h2>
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
            <div>
              <div className="eyebrow">Fila persistente</div>
              <h1 className="page-title">Agendamentos</h1>
              <p className="page-subtitle">
                Acompanhe os próximos envios em ordem cronológica por dia, pasta e conta.
              </p>
            </div>
            <div className="actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={postsQuery.isFetching}
                onClick={() => void refreshAll()}
              >
                {postsQuery.isFetching ? "Atualizando…" : "Atualizar"}
              </button>
              <Link className="button button-secondary" to="/avanca/stories">
                Novo Story
              </Link>
              <Link className="button button-primary" to="/avanca/reels-new">
                Novo Reel
              </Link>
              <button
                type="button"
                className="button button-danger"
                disabled={stats.scheduled === 0}
                onClick={async () => {
                  if (!user) return;
                  const pending = posts.filter((p) => p.status === "scheduled");
                  for (const post of pending) {
                    try {
                      await cancelPost(post, user.id);
                    } catch {
                      /* ignore */
                    }
                  }
                  await refreshAll();
                  toast.success("Registros agendados cancelados.");
                }}
              >
                <Trash2 className="h-4 w-4" /> Apagar registros
              </button>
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
                <div className="stats-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", marginBottom: 16 }}>
                  <div className="stat-card">
                    <div className="label">Na fila</div>
                    <div className="value">{postsQuery.isLoading ? "…" : allActive.length}</div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {processingCount > 0 ? `${processingCount} publicando agora` : "Próximos até 300 envios"}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="label">Próximo envio</div>
                    <div className="value" style={{ fontSize: 20 }}>
                      {nextJob?.scheduled_at
                        ? new Date(nextJob.scheduled_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })
                        : "—"}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {nextJob ? `@${accountNames.get(nextJob.account_id) || "conta"} · ${nextJob.format}` : "Fila livre"}
                    </div>
                  </div>
                  <div className="stat-card">
                    <div className="label">Previstos para hoje</div>
                    <div className="value">{postsQuery.isLoading ? "…" : todayCount}</div>
                    <div className="muted" style={{ fontSize: 12 }}>No horário local</div>
                  </div>
                  <div className="stat-card">
                    <div className="label">Contas na fila</div>
                    <div className="value">{postsQuery.isLoading ? "…" : queuedAccounts}</div>
                    <div className="muted" style={{ fontSize: 12 }}>Perfis com envio pendente</div>
                  </div>
                </div>

                <section className="panel">
                  <div className="panel-header">
                    <div>
                      <h2 className="panel-title">Próximos envios</h2>
                      <p className="panel-copy">
                        Ordenados do próximo horário para frente. Filtre por busca, pasta, conta ou formato.
                      </p>
                    </div>
                  </div>

                  <div className="schedule-filters">
                    <div className="field" style={{ minWidth: 200, flex: "1 1 200px" }}>
                      <label htmlFor="scheduled-search">Buscar</label>
                      <input
                        id="scheduled-search"
                        type="text"
                        placeholder="@conta, legenda ou fluxo…"
                        value={schedSearch}
                        onChange={(e) => {
                          setSchedSearch(e.target.value);
                          setSchedPage(1);
                        }}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="scheduled-app-filter">App Meta</label>
                      <select
                        id="scheduled-app-filter"
                        value={schedAppFilter}
                        onChange={(e) => {
                          setSchedAppFilter(e.target.value);
                          setSchedPage(1);
                        }}
                      >
                        <option value="">Todos os apps</option>
                        {metaApps.map((app) => (
                          <option key={app.id} value={app.id}>
                            {app.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="scheduled-folder-filter">Pasta</label>
                      <select
                        id="scheduled-folder-filter"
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
                    </div>
                    <div className="field">
                      <label htmlFor="scheduled-account-filter">Conta</label>
                      <select
                        id="scheduled-account-filter"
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
                    </div>
                    <div className="field">
                      <label htmlFor="scheduled-format-filter">Formato</label>
                      <select
                        id="scheduled-format-filter"
                        value={schedFormatFilter}
                        onChange={(e) => {
                          setSchedFormatFilter(e.target.value);
                          setSchedPage(1);
                        }}
                      >
                        <option value="all">Todos</option>
                        <option value="Reel">Reel</option>
                        <option value="Story">Story</option>
                        <option value="Feed">Feed</option>
                        <option value="Carrossel">Carrossel</option>
                      </select>
                    </div>
                    <div className="schedule-filter-actions">
                      <button
                        type="button"
                        className="button button-secondary"
                        onClick={() => {
                          setSchedAppFilter("");
                          setSchedFolderFilter("*");
                          setSchedAccountFilter("");
                          setSchedFormatFilter("all");
                          setSchedSearch("");
                          setSchedPage(1);
                        }}
                      >
                        Limpar filtros
                      </button>
                    </div>
                  </div>

                  <p className="schedule-filter-summary">
                    Exibindo <strong>{filtered.length}</strong> agendamento(s) na fila
                  </p>

                  {postsQuery.isLoading ? (
                    <div className="empty">Carregando agendamentos…</div>
                  ) : filtered.length === 0 ? (
                    <div className="empty">
                      Nenhum agendamento pendente para os filtros selecionados.
                    </div>
                  ) : (
                    <div className="space-y-5">
                      {[...dayGroups.entries()].map(([dayKey, group]) => (
                        <div key={dayKey} className="space-y-2">
                          <div className="flex items-center justify-between border-b border-border/60 pb-1">
                            <strong className="text-xs uppercase tracking-wide text-muted-foreground">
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
                                  <div
                                    style={{
                                      minWidth: 62,
                                      textAlign: "center",
                                      padding: "6px 8px",
                                      borderRadius: 8,
                                      border: "1px solid hsl(var(--border))",
                                      background: "hsl(var(--background) / 0.5)",
                                    }}
                                  >
                                    <div style={{ fontWeight: 700, fontSize: 14, fontVariantNumeric: "tabular-nums" }}>
                                      {timeStr}
                                    </div>
                                    <div className="muted" style={{ fontSize: 10 }}>
                                      {post.format}
                                    </div>
                                  </div>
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
                                      {statusBadge(post.status)}
                                      <span
                                        style={{
                                          fontSize: 10,
                                          padding: "1px 7px",
                                          borderRadius: 999,
                                          border: "1px solid hsl(var(--border))",
                                          color: "hsl(var(--muted-foreground))",
                                        }}
                                      >
                                        {flowName ? `Fluxo: ${flowName}` : post.flow_id ? "Fluxo" : "Manual"}
                                      </span>
                                    </div>
                                    <span className="text-xs">{mediaLabel(post)}</span>
                                    <span className="text-xs text-muted-foreground">{waitingMessage(post)}</span>
                                  </div>
                                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                                    {post.status === "scheduled" && (
                                      <button
                                        type="button"
                                        className="button button-secondary"
                                        style={{ padding: "7px 11px", fontSize: 12 }}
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
                        Página {safePage} de {totalPages} · {filtered.length} agendamento(s)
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
            <div>
              <div className="eyebrow">Biblioteca</div>
              <h1 className="page-title">Publicações</h1>
              <p className="page-subtitle">
                Visão clara do que já foi publicado, do que está na fila e de eventuais erros.
              </p>
            </div>
            <div className="actions">
              <button
                type="button"
                className="button button-secondary"
                disabled={postsQuery.isFetching}
                onClick={() => void refreshAll()}
              >
                {postsQuery.isFetching ? "Atualizando…" : "Atualizar"}
              </button>
              <details className="avanca-secondary-actions">
                <summary>Mais opções</summary>
                <div className="avanca-secondary-menu">
                  <Link className="button button-secondary" to="/avanca/reels-test">
                    Publicar Reel de teste
                  </Link>
                </div>
              </details>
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
            const todayIso = new Date().toLocaleDateString("sv-SE");
            const activePosts = posts.filter((p) => p.status !== "cancelled");
            const publishedAll = posts.filter((p) => p.status === "published");
            const publishedTodayCount = publishedAll.filter(
              (p) => (p.published_at || p.scheduled_at) && new Date(p.published_at || p.scheduled_at!).toLocaleDateString("sv-SE") === todayIso,
            ).length;
            const scheduledAll = posts.filter((p) => p.status === "scheduled" || p.status === "processing");
            const failedAll = posts.filter((p) => p.status === "failed" || p.status === "uncertain");
            const cancelledAll = posts.filter((p) => p.status === "cancelled");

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
                <div className="stats-grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", marginBottom: 16 }}>
                  <button
                    type="button"
                    className="stat-card"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => {
                      setPubTab("published");
                      setPubPage(1);
                    }}
                  >
                    <div className="label">Publicados recentes</div>
                    <div className="value">{postsQuery.isLoading ? "…" : publishedAll.length}</div>
                    <div className="muted" style={{ fontSize: 12 }}>{publishedTodayCount} hoje</div>
                  </button>
                  <button
                    type="button"
                    className="stat-card"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => {
                      setPubTab("scheduled");
                      setPubPage(1);
                    }}
                  >
                    <div className="label">Na fila</div>
                    <div className="value">{postsQuery.isLoading ? "…" : scheduledAll.length}</div>
                    <div className="muted" style={{ fontSize: 12 }}>Agendados e publicando</div>
                  </button>
                  <button
                    type="button"
                    className="stat-card"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => {
                      setPubTab("failed");
                      setPubPage(1);
                    }}
                  >
                    <div className="label">Falharam / Atenção</div>
                    <div className="value" style={failedAll.length > 0 ? { color: "hsl(var(--destructive))" } : undefined}>
                      {postsQuery.isLoading ? "…" : failedAll.length}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {failedAll.length > 0 ? "Clique para revisar" : "Sem falhas recentes"}
                    </div>
                  </button>
                  <button
                    type="button"
                    className="stat-card"
                    style={{ textAlign: "left", cursor: "pointer" }}
                    onClick={() => {
                      setPubTab("all");
                      setPubPage(1);
                    }}
                  >
                    <div className="label">Ativos e publicados</div>
                    <div className="value">{postsQuery.isLoading ? "…" : activePosts.length}</div>
                    <div className="muted" style={{ fontSize: 12 }}>Sem cancelados</div>
                  </button>
                </div>

                <section className="panel">
                  <div className="toolbar flex flex-wrap items-center justify-between gap-3">
                    <div className="filter-tabs">
                      {(
                        [
                          ["all", "Todos", activePosts.length],
                          ["published", "Publicados", publishedAll.length],
                          ["scheduled", "Agendados", scheduledAll.length],
                          ["failed", "Falharam", failedAll.length],
                          ["cancelled", "Cancelados", cancelledAll.length],
                        ] as const
                      ).map(([key, label, count]) => (
                        <button
                          key={key}
                          type="button"
                          className={`filter-tab ${pubTab === key ? "active" : ""}`}
                          onClick={() => {
                            setPubTab(key);
                            setPubPage(1);
                          }}
                        >
                          {label} ({count})
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        aria-label="Buscar publicações"
                        className="ops-filter"
                        style={{ minWidth: 190 }}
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
                        <option value="*">Pastas: todas</option>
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
                        <option value="all">Formatos: todos</option>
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
                            <th>Agendado</th>
                            <th>Publicado</th>
                            <th>Status</th>
                            <th>Resultado</th>
                            <th>Ação</th>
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
                                        {post.format} · {flowName ? `Fluxo: ${flowName}` : post.flow_id ? "Fluxo" : "Manual"}
                                      </span>
                                    </div>
                                  </div>
                                </td>
                                <td className={knownUsername ? undefined : "muted"}>{accountDisplay}</td>
                                <td style={{ fontVariantNumeric: "tabular-nums" }}>
                                  {post.scheduled_at
                                    ? new Date(post.scheduled_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
                                    : "—"}
                                </td>
                                <td style={{ fontVariantNumeric: "tabular-nums" }}>
                                  {post.published_at
                                    ? new Date(post.published_at).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })
                                    : "—"}
                                </td>
                                <td>{statusBadge(post.status)}</td>
                                <td className={isFailure ? "text-destructive" : "muted"}>
                                  {waitingMessage(post)}
                                  {post.status === "scheduled" &&
                                    post.flow_id &&
                                    flowById.get(post.flow_id)?.state === "paused" && (
                                      <Link to="/avanca/fluxos" className="block mt-1 underline underline-offset-4">
                                        Revisar fluxo
                                      </Link>
                                    )}
                                </td>
                                <td>
                                  {post.status === "scheduled" ? (
                                    <button
                                      type="button"
                                      className="button button-secondary"
                                      style={{ padding: "6px 10px", fontSize: 11 }}
                                      onClick={async () => {
                                        if (!user) return;
                                        await cancelPost(post, user.id);
                                        await refreshAll();
                                        toast.success("Cancelado.");
                                      }}
                                    >
                                      Cancelar
                                    </button>
                                  ) : (
                                    <span className="muted">—</span>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}

                  <div className="pagination">
                    <span className="muted">
                      Página {safePage} de {totalPages} · {filtered.length} registro(s)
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
                  </div>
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
              <Link className="link" to="/avanca/reels">
                <ArrowLeft className="h-3.5 w-3.5" /> Voltar para Publicações
              </Link>
              <h1 className="page-title" style={{ marginTop: 12 }}>
                Diagnóstico de publicação
              </h1>
              <p className="page-subtitle">
                Verifique upload, container, publicação e confirmação da legenda
                em uma conta por vez.
              </p>
            </div>
          </header>

          <div className="notice">
            Este modo mantém o fluxo oficial e a forma atual de conexão das
            contas. Não altera credenciais e não publica em lote.
          </div>

          <form
            onSubmit={handleRunDiagnostic}
            className="grid"
            style={{ gap: 18 }}
          >
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Teste isolado de publicação</h2>
                  <p className="panel-copy">
                    O teste cria uma publicação real em apenas uma conta e
                    registra cada etapa da Meta.
                  </p>
                </div>
              </div>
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
                            @{acc.username} · MEDIA_CREATOR · Instagram Login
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
            <div>
              <div className="eyebrow">Conta</div>
              <h1 className="page-title">Configurações</h1>
              <p className="page-subtitle">
                Controle seu timezone e mantenha sua rotina de publicação
                consistente.
              </p>
            </div>
          </header>

          <div className="settings-stack">
            <div className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Preferências de publicação</h2>
                  <p className="panel-copy">
                    Defina o comportamento padrão da sua fila.
                  </p>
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
                  <span className="field-help">
                    Usado para interpretar os horários agendados.
                  </span>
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
                  <span className="field-help">
                    O intervalo mínimo continua sujeito aos limites da Meta.
                  </span>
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
                  <span className="field-help">
                    Use 0 para deixar sem limite.
                  </span>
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
                  <span className="field-help">
                    Falhas temporárias serão tentadas novamente.
                  </span>
                </div>
              </div>
            </div>

            <div className="panel">
              <div className="panel-header">
                <div>
                  <h2 className="panel-title">Legenda padrão e proteção</h2>
                  <p className="panel-copy">
                    Essas opções ajudam a manter a operação consistente.
                  </p>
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
                  placeholder="Digite uma legenda que será preenchida automaticamente nos novos Reels"
                />
                <span className="field-help">
                  Você ainda poderá editar a legenda antes de publicar.
                </span>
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
                  <small>
                    Evita continuar enviando para uma conta que precisa de
                    atenção.
                  </small>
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
            <div>
              <div className="eyebrow">Conta</div>
              <h1 className="page-title">Meu Perfil</h1>
              <p className="page-subtitle">
                Personalize seu nome e sua foto na Avança.
              </p>
            </div>
          </header>

          <div className="panel profile-form">
            <div className="profile-preview-wrap">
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
              <span className="profile-preview-label">Pré-visualização</span>
            </div>

            <div className="profile-fields">
              <div className="profile-form-heading">
                <div>
                  <h2>Dados do perfil</h2>
                  <p>Atualize como seu perfil aparece na plataforma.</p>
                </div>
              </div>

              <label className="profile-field">
                <span className="profile-field-label">
                  Nome de usuário <em>editável</em>
                </span>
                <small>
                  Você pode alterar esse nome quando quiser. Ele será exibido no
                  menu e no cabeçalho.
                </small>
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
                <small>
                  Escolha uma imagem PNG, JPG ou WebP de até 1,5 MB.
                </small>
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
                <button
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
                </button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
