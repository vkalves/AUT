import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import {
  collectAllKnownAccountFolders,
  groupAccountsByFolder,
  loadAccountFolders,
  loadAccountMeta,
  type AccountMetaMap,
} from "@/features/agonia/schedule";
import { useSavedSettings } from "@/features/agonia/preferences";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { listAccounts } from "./api";
import { InsightsPermissionNotice } from "./InsightsPermissionNotice";
import { useAccountOrganization } from "./useAccountOrganization";
import { useInstagramAnalytics } from "./useInstagramAnalytics";
import { AccountDialog } from "./metrics/AccountDialog";
import { AccountsTab, type FolderControls } from "./metrics/AccountsTab";
import { summarizeAccount, type Period } from "./metrics/calc";
import { ContentTab } from "./metrics/ContentTab";
import { OverviewTab } from "./metrics/OverviewTab";
import { TimingTab } from "./metrics/TimingTab";
import "./metrics/metrics.css";

const TABS = [
  ["geral", "Visão geral"],
  ["contas", "Contas"],
  ["conteudo", "Conteúdo"],
  ["horarios", "Horários"],
] as const;
type Tab = (typeof TABS)[number][0];
const PERIODS: Period[] = ["all", "7", "30", "90"];

// Aba e período ficam guardados neste navegador, por usuário.
const viewKey = (userId: string) => `avanca:metrics-view:${userId}`;

function loadView(userId: string | undefined): { tab: Tab; period: Period } {
  try {
    const raw = JSON.parse((userId && localStorage.getItem(viewKey(userId))) || "{}");
    return {
      tab: TABS.some(([id]) => id === raw.tab) ? raw.tab : "geral",
      period: PERIODS.includes(raw.period) ? raw.period : "all",
    };
  } catch {
    return { tab: "geral", period: "all" };
  }
}

export function InstagramAnalytics() {
  const { user } = useAuth();
  const { report, loadingMore, loadMore, refreshMetrics } = useInstagramAnalytics(
    user?.id,
    true,
    300_000,
    { progressive: true },
  );
  const [initialView] = useState(() => loadView(user?.id));
  const [tab, setTab] = useState<Tab>(initialView.tab);
  const [period, setPeriod] = useState<Period>(initialView.period);
  const [folder, setFolder] = useState("*");
  const [account, setAccount] = useState("all");
  const [selectedIds, setSelectedIds] = useState<string[] | null>(null);
  const [openAccountId, setOpenAccountId] = useState<string | null>(null);
  const [accountMeta, setAccountMeta] = useState<AccountMetaMap>(() => loadAccountMeta(user?.id));
  const [accountFolders, setAccountFolders] = useState<string[]>(() => loadAccountFolders(user?.id));
  const { timezone } = useSavedSettings(user?.id);

  useEffect(() => {
    if (!user?.id) return;
    try {
      localStorage.setItem(viewKey(user.id), JSON.stringify({ tab, period }));
    } catch {
      /* Sem espaço no navegador: a tela funciona sem lembrar a escolha. */
    }
  }, [user?.id, tab, period]);

  useEffect(() => {
    const sync = () => {
      setAccountMeta(loadAccountMeta(user?.id));
      setAccountFolders(loadAccountFolders(user?.id));
    };
    sync();
    window.addEventListener("agonia-account-folders-updated", sync);
    return () => window.removeEventListener("agonia-account-folders-updated", sync);
  }, [user?.id]);

  const names = useQuery({
    queryKey: ["instagram-publisher-accounts", user?.id],
    queryFn: () => listAccounts(user!.id),
    enabled: !!user,
    refetchInterval: 60_000,
  });

  const listedAccounts = useMemo(() => names.data ?? [], [names.data]);
  // Folder changes made here are saved on the server, like on the accounts screen.
  const organization = useAccountOrganization({
    userId: user?.id,
    accounts: listedAccounts,
    accountsReady: names.isSuccess,
    accountMeta,
    setAccountMeta,
  });

  const knownAccounts = useMemo(() => {
    const map = new Map<string, { id: string; username: string }>();
    for (const item of names.data ?? []) map.set(item.id, item);
    for (const item of report.data?.accounts ?? []) {
      if (!map.has(item.account_id)) {
        map.set(item.account_id, { id: item.account_id, username: item.profile?.username || item.account_id });
      }
    }
    return [...map.values()];
  }, [names.data, report.data]);

  const folderGroups = useMemo(
    () => groupAccountsByFolder(knownAccounts, accountMeta, accountFolders),
    [knownAccounts, accountMeta, accountFolders],
  );
  const availableFolders = useMemo(
    () => collectAllKnownAccountFolders(user?.id, accountMeta, accountFolders),
    [user?.id, accountFolders, accountMeta],
  );
  const selectedSet = useMemo(() => (selectedIds === null ? null : new Set(selectedIds)), [selectedIds]);

  const isAccountActive = (id: string) => {
    if (account !== "all" && id !== account) return false;
    if (folder !== "*" && (accountMeta[id]?.folder?.trim() || "") !== folder) return false;
    return !selectedSet || selectedSet.has(id);
  };

  // "Agora" é o momento da consulta: os períodos não andam a cada redesenho.
  const now = report.dataUpdatedAt || Date.now();
  const allSummaries = useMemo(
    () =>
      (report.data?.accounts ?? []).map((item) =>
        summarizeAccount(item, period, now, accountMeta[item.account_id]?.folder?.trim() || "")
      ),
    [report.data, accountMeta, period, now],
  );
  const summaries = allSummaries.filter((item) => isAccountActive(item.account_id));
  const videos = summaries.flatMap((item) => item.periodVideos);

  const allVideoIds = useMemo(() => {
    const ids = (report.data?.accounts ?? []).flatMap((item) => item.videos).map((video) => video.id);
    return [...new Set(ids.filter(Boolean))].sort();
  }, [report.data]);

  const name = (id: string) => {
    const found = names.data?.find((item) => item.id === id)?.username ||
      report.data?.accounts.find((item) => item.account_id === id)?.profile?.username ||
      id;
    return "@" + found.replace(/^@/, "");
  };

  const selectAllAccounts = () => {
    setFolder("*");
    setAccount("all");
    setSelectedIds(null);
  };

  const controls: FolderControls = {
    folders: availableFolders,
    groups: folderGroups,
    accountMeta,
    folder,
    account,
    selectedIds,
    isActive: isAccountActive,
    selectAll: selectAllAccounts,
    clearSelection: () => setSelectedIds([]),
    toggleFolder: (targetFolder, ids) => {
      setAccount("all");
      if (selectedSet) {
        const allSelected = ids.length > 0 && ids.every((id) => selectedSet.has(id));
        const next = new Set(selectedSet);
        for (const id of ids) {
          if (allSelected) next.delete(id);
          else next.add(id);
        }
        setSelectedIds([...next]);
        return;
      }
      setFolder((current) => (current === targetFolder ? "*" : targetFolder));
    },
    toggleAccount: (id) => {
      const allIds = knownAccounts.map((item) => item.id);
      const next = new Set(selectedSet ?? allIds.filter(isAccountActive));
      if (next.has(id)) next.delete(id);
      else next.add(id);
      setFolder("*");
      setAccount("all");
      setSelectedIds(next.size === allIds.length ? null : [...next]);
    },
    move: (accountId, target) => organization.moveAccounts([accountId], target),
    create: (target) => {
      if (organization.folders.includes(target)) return;
      const error = organization.createFolder(target);
      if (error) toast.error(error);
    },
  };

  let folderCaption = folder === "*" ? "Todas as pastas" : `Pasta: ${folder || "Sem pasta"}`;
  if (selectedIds !== null) folderCaption = `${selectedIds.length} selecionada(s)`;

  function moveTab(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const index = TABS.findIndex(([id]) => id === tab);
    const next = TABS[(index + (event.key === "ArrowRight" ? 1 : TABS.length - 1)) % TABS.length][0];
    setTab(next);
    document.getElementById(`mx-tab-${next}`)?.focus();
  }

  const total = report.data?.accounts.length ?? 0;
  const loading = report.data?.accounts.filter((item) => item.loading).length ?? 0;
  const partial = summaries.some((item) => !item.complete || item.unavailable);
  const openAccount = allSummaries.find((item) => item.account_id === openAccountId) ?? null;

  return (
    <section className="mx-root" aria-label="Métricas do Instagram">
      <div className="mx-toolbar">
        <div className="mx-filters">
          <label>
            <span className="sr-only">Vídeos publicados</span>
            <select className="mx-input" value={period} onChange={(event) => setPeriod(event.target.value as Period)}>
              <option value="all">Todo o histórico</option>
              <option value="7">Últimos 7 dias</option>
              <option value="30">Últimos 30 dias</option>
              <option value="90">Últimos 90 dias</option>
            </select>
          </label>
          <label>
            <span className="sr-only">Pasta</span>
            <select
              className="mx-input"
              value={folder}
              onChange={(event) => {
                setFolder(event.target.value);
                setAccount("all");
                setSelectedIds(null);
              }}
            >
              <option value="*">Todas as pastas</option>
              <option value="">Sem pasta</option>
              {availableFolders.map((item) => <option key={item} value={item}>{item}</option>)}
            </select>
          </label>
          <label>
            <span className="sr-only">Conta</span>
            <select
              className="mx-input"
              value={account}
              onChange={(event) => {
                setAccount(event.target.value);
                setSelectedIds(null);
              }}
            >
              <option value="all">Todas as contas</option>
              {folderGroups
                .filter((group) => folder === "*" || group.folder === folder)
                .map((group) => (
                  <optgroup key={group.folder || "__unassigned__"} label={group.label}>
                    {group.accounts.map((item) => <option key={item.id} value={item.id}>{name(item.id)}</option>)}
                  </optgroup>
                ))}
            </select>
          </label>
        </div>

        <div className="mx-toolbar-actions">
          {report.data && (
            <span title="Cada conta é consultada no Instagram a cada 30 minutos; o botão ao lado consulta na hora">
              Atualizado às{" "}
              {new Date(report.data.checked_at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
          {report.data?.accounts.some((item) => item.nextCursor) && (
            <Button size="sm" variant="outline" disabled={loadingMore || report.isFetching} onClick={() => void loadMore()}>
              {loadingMore ? "Consultando…" : "Carregar mais vídeos"}
            </Button>
          )}
          <button
            type="button"
            className="ig-accounts-icon-button"
            aria-label="Atualizar métricas"
            title="Atualizar métricas"
            disabled={report.isFetching || loadingMore}
            onClick={() => {
              void names.refetch();
              void refreshMetrics();
            }}
          >
            <RefreshCw size={16} aria-hidden="true" className={report.isFetching ? "animate-spin" : undefined} />
          </button>
        </div>
      </div>

      {names.isError && (
        <p role="alert" className="text-xs text-destructive">
          Não foi possível carregar os nomes das contas. Atualize as métricas para tentar novamente.
        </p>
      )}
      <InsightsPermissionNotice report={report.data} accounts={knownAccounts} />

      {report.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">Consultando métricas no Instagram…</p>
      ) : report.isError && !report.data ? (
        <p role="alert" className="mx-panel text-sm">Não foi possível carregar as métricas. Tente atualizar novamente.</p>
      ) : !report.data?.accounts.length ? (
        <div className="mx-panel text-sm space-y-2">
          <p>Nenhuma conta do Instagram conectada para analisar.</p>
          <a className="underline text-xs" href="/avanca/conectar">Conectar conta do Instagram</a>
        </div>
      ) : (
        <>
          {report.isError && (
            <p role="alert" className="ig-warning text-xs">Não foi possível atualizar. Mostrando os últimos números consultados.</p>
          )}
          {loading > 0 ? (
            <p role="status" className="mx-progress">
              Carregando métricas: {total - loading} de {total} contas…
              <span aria-hidden="true"><i style={{ width: `${((total - loading) / total) * 100}%` }} /></span>
            </p>
          ) : partial && (
            <p role="status" className="ig-warning text-xs">
              Relatório parcial: há mais publicações para consultar ou contas indisponíveis.
            </p>
          )}

          <div className="mx-tabs" role="tablist" aria-label="Seções das métricas">
            {TABS.map(([id, label]) => (
              <button
                key={id}
                id={`mx-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={tab === id}
                aria-controls="mx-tabpanel"
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
                onKeyDown={moveTab}
              >
                {label}
              </button>
            ))}
          </div>

          <div id="mx-tabpanel" className="mx-tabpanel" role="tabpanel" aria-labelledby={`mx-tab-${tab}`}>
            {tab === "geral" && (
              <OverviewTab
                accounts={summaries}
                videos={videos}
                period={period}
                now={now}
                timezone={timezone}
                folderCaption={folderCaption}
                username={name}
              />
            )}
            {tab === "contas" && (
              <AccountsTab
                accounts={summaries}
                allAccounts={allSummaries}
                known={knownAccounts}
                controls={controls}
                name={name}
                onOpen={setOpenAccountId}
              />
            )}
            {tab === "conteudo" && (
              <ContentTab userId={user?.id} videos={videos} allVideoIds={allVideoIds} timezone={timezone} username={name} />
            )}
            {tab === "horarios" && <TimingTab videos={videos} timezone={timezone} />}
          </div>

          <AccountDialog
            account={openAccount}
            username={openAccount ? name(openAccount.account_id) : ""}
            now={now}
            onClose={() => setOpenAccountId(null)}
          />
        </>
      )}
    </section>
  );
}
