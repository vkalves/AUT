import { publicationWait } from "./publication-wait";
import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clapperboard,
  Clock,
  FileEdit,
  Image as ImageIcon,
  Images,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  XCircle,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { Format, Post } from "./model";

import type { SharedFlowProgress } from "../../../supabase/functions/instagram-publisher/shared-flow-progress";

type AccountOption = { id: string; username: string };
type QueueEntry = Post & {
  sharedFlowName?: string;
  sharedUsername?: string;
  readOnly?: boolean;
};

type StatusTab =
  | "all"
  | "active"
  | "published"
  | "attention"
  | "drafts"
  | "cancelled";

const STATUS_LABELS: Record<Post["status"], string> = {
  draft: "Rascunho",
  waiting_integration: "Revisar e agendar",
  cancelled: "Cancelado",
  scheduled: "Agendado",
  processing: "Publicando",
  published: "Publicado",
  failed: "Falhou",
  uncertain: "Conferir no Instagram",
};

const STATUS_STYLES: Record<Post["status"], string> = {
  scheduled: "border-sky-500/40 bg-sky-500/10 text-sky-300",
  processing: "border-amber-500/40 bg-amber-500/10 text-amber-300",
  published: "border-emerald-500/40 bg-emerald-500/10 text-emerald-300",
  failed: "border-destructive/50 bg-destructive/10 text-destructive",
  uncertain: "border-amber-500/50 bg-amber-500/15 text-amber-200",
  draft: "border-border bg-muted/40 text-muted-foreground",
  waiting_integration: "border-border bg-muted/40 text-muted-foreground",
  cancelled: "border-border/60 bg-background/40 text-muted-foreground/80",
};

const FORMAT_ICONS: Record<Format, typeof ImageIcon> = {
  Reel: Clapperboard,
  Feed: ImageIcon,
  Story: Smartphone,
  Carrossel: Images,
};

const selectClass =
  "h-9 rounded-lg border border-border bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function localDayKey(iso: string | null | undefined): string {
  if (!iso) return "no-date";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "no-date";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")}`;
}

function dayLabel(key: string): string {
  if (key === "no-date") return "Sem horário definido";
  const now = new Date();
  const todayKey = localDayKey(now.toISOString());
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  const tomorrowKey = localDayKey(tomorrow.toISOString());
  const yesterday = new Date(now);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = localDayKey(yesterday.toISOString());

  const [y, m, d] = key.split("-").map(Number);
  const formatted = new Date(y, m - 1, d).toLocaleDateString("pt-BR", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
  });
  if (key === todayKey) return `Hoje · ${formatted}`;
  if (key === tomorrowKey) return `Amanhã · ${formatted}`;
  if (key === yesterdayKey) return `Ontem · ${formatted}`;
  return formatted;
}

function formatHour(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "—";
  return d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

function matchesTab(post: Post, tab: StatusTab): boolean {
  if (tab === "all") return true;
  if (tab === "active")
    return post.status === "scheduled" || post.status === "processing";
  if (tab === "published") return post.status === "published";
  if (tab === "attention")
    return post.status === "failed" || post.status === "uncertain";
  if (tab === "drafts")
    return post.status === "draft" || post.status === "waiting_integration";
  if (tab === "cancelled") return post.status === "cancelled";
  return true;
}

function postTimestamp(post: Post): number {
  const raw =
    post.status === "published"
      ? post.published_at || post.scheduled_at || post.updated_at
      : post.scheduled_at || post.updated_at || post.created_at;
  const ts = raw ? Date.parse(raw) : NaN;
  return Number.isFinite(ts) ? ts : 0;
}

function postDateIso(post: Post): string | null {
  return post.status === "published"
    ? post.published_at || post.scheduled_at || post.updated_at
    : post.scheduled_at || null;
}

function normalizeStatus(status: string): Post["status"] {
  if (
    status === "draft" ||
    status === "waiting_integration" ||
    status === "cancelled" ||
    status === "scheduled" ||
    status === "processing" ||
    status === "published" ||
    status === "failed" ||
    status === "uncertain"
  ) {
    return status;
  }
  return "scheduled";
}

function normalizeFormat(format: string): Format {
  if (
    format === "Reel" ||
    format === "Feed" ||
    format === "Story" ||
    format === "Carrossel"
  ) {
    return format;
  }
  return "Reel";
}

export function ScheduleQueue({
  posts,
  sharedProgress = [],
  accounts,
  loading,
  fetching,
  busy,
  onRefresh,
  onNewPost,
  onEdit,
  onCancel,
}: {
  posts: Post[];
  sharedProgress?: SharedFlowProgress[];
  accounts: AccountOption[];
  loading: boolean;
  fetching: boolean;
  busy: boolean;
  onRefresh: () => void;
  onNewPost: () => void;
  onEdit: (post: Post) => void;
  onCancel: (post: Post) => void;
}) {
  const [tab, setTab] = useState<StatusTab>("active");
  const [accountFilter, setAccountFilter] = useState("all");
  const [formatFilter, setFormatFilter] = useState("all");
  const [originFilter, setOriginFilter] = useState<
    "all" | "flow" | "shared" | "manual"
  >("all");
  const [search, setSearch] = useState("");

  const accountNameById = useMemo(() => {
    const map = new Map(accounts.map((a) => [a.id, a.username]));
    for (const entry of sharedProgress) {
      if (!map.has(entry.account_id)) {
        map.set(entry.account_id, entry.username);
      }
    }
    return map;
  }, [accounts, sharedProgress]);

  const allEntries = useMemo<QueueEntry[]>(() => {
    const seen = new Set(posts.map((p) => p.id));
    const merged: QueueEntry[] = [...posts];
    for (const share of sharedProgress) {
      for (const job of share.recent) {
        if (seen.has(job.id)) continue;
        seen.add(job.id);
        merged.push({
          id: job.id,
          user_id: "",
          account_id: share.account_id,
          caption: "",
          format: normalizeFormat(job.format),
          media_urls: [],
          scheduled_at: job.scheduled_at,
          published_at: job.published_at,
          status: normalizeStatus(job.status),
          flow_id: share.flow_id,
          source: "job",
          created_at: job.scheduled_at,
          updated_at: job.published_at || job.scheduled_at,
          sharedFlowName: share.flow_name,
          sharedUsername: share.username,
          readOnly: true,
        });
      }
    }
    return merged;
  }, [posts, sharedProgress]);

  const counts = useMemo(() => {
    const todayKey = localDayKey(new Date().toISOString());
    let active = 0;
    let processing = 0;
    let published = 0;
    let publishedToday = 0;
    let attention = 0;
    let drafts = 0;
    let cancelled = 0;
    for (const p of allEntries) {
      if (p.status === "scheduled" || p.status === "processing") {
        active += 1;
        if (p.status === "processing") processing += 1;
      } else if (p.status === "published") {
        published += 1;
        if (localDayKey(p.published_at || p.scheduled_at) === todayKey) {
          publishedToday += 1;
        }
      } else if (p.status === "failed" || p.status === "uncertain") {
        attention += 1;
      } else if (p.status === "draft" || p.status === "waiting_integration") {
        drafts += 1;
      } else if (p.status === "cancelled") {
        cancelled += 1;
      }
    }
    return {
      all: allEntries.length,
      active,
      processing,
      published,
      publishedToday,
      attention,
      drafts,
      cancelled,
    };
  }, [allEntries]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = allEntries.filter((post) => {
      if (!matchesTab(post, tab)) return false;
      if (accountFilter !== "all" && post.account_id !== accountFilter)
        return false;
      if (formatFilter !== "all" && post.format !== formatFilter) return false;
      if (originFilter === "flow" && (!post.flow_id || post.sharedFlowName))
        return false;
      if (originFilter === "shared" && !post.sharedFlowName) return false;
      if (originFilter === "manual" && post.flow_id) return false;
      if (term) {
        const username = (
          accountNameById.get(post.account_id) ??
          post.sharedUsername ??
          ""
        ).toLowerCase();
        const haystack =
          `${username} ${post.caption} ${post.sharedFlowName ?? ""} ${post.error_code ?? ""} ${post.media_id ?? ""}`.toLowerCase();
        if (!haystack.includes(term)) return false;
      }
      return true;
    });

    // Upcoming queue is ascending (next to publish first); history is descending.
    const ascending = tab === "active";
    return [...list].sort((a, b) => {
      const diff = postTimestamp(a) - postTimestamp(b);
      return ascending ? diff : -diff;
    });
  }, [
    allEntries,
    tab,
    accountFilter,
    formatFilter,
    originFilter,
    search,
    accountNameById,
  ]);

  const grouped = useMemo(() => {
    const groups = new Map<string, QueueEntry[]>();
    for (const post of filtered) {
      const key = localDayKey(postDateIso(post));
      const existing = groups.get(key);
      if (existing) existing.push(post);
      else groups.set(key, [post]);
    }
    return [...groups.entries()].map(([key, items]) => ({
      key,
      label: dayLabel(key),
      items,
    }));
  }, [filtered]);

  const hasExtraFilters =
    accountFilter !== "all" ||
    formatFilter !== "all" ||
    originFilter !== "all" ||
    search.trim().length > 0;

  const clearFilters = () => {
    setAccountFilter("all");
    setFormatFilter("all");
    setOriginFilter("all");
    setSearch("");
  };

  return (
    <section className="space-y-4" aria-label="Agenda e fila de publicações">
      {/* 4 clickable KPI cards */}
      <div className="ig-pulse" aria-label="Resumo dos agendamentos">
        <button
          type="button"
          className="ig-stat"
          onClick={() => setTab("active")}
        >
          <span>Na fila</span>
          <strong>{counts.active}</strong>
          <small>
            {counts.processing > 0
              ? `${counts.processing} publicando agora`
              : "Aguardando horário"}
          </small>
        </button>
        <button
          type="button"
          className="ig-stat"
          onClick={() => setTab("published")}
        >
          <span>Publicados</span>
          <strong>{counts.published}</strong>
          <small>{counts.publishedToday} hoje</small>
        </button>
        <button
          type="button"
          className="ig-stat"
          onClick={() => setTab("attention")}
        >
          <span>Atenção / Falhas</span>
          <strong className={counts.attention > 0 ? "!text-destructive" : ""}>
            {counts.attention}
          </strong>
          <small>
            {counts.attention > 0
              ? "Clique para revisar"
              : "Tudo funcionando"}
          </small>
        </button>
        <button
          type="button"
          className="ig-stat"
          onClick={() => setTab("drafts")}
        >
          <span>Rascunhos</span>
          <strong>{counts.drafts}</strong>
          <small>Prontos para agendar</small>
        </button>
      </div>

      {/* Main queue container */}
      <div className="operation-panel space-y-4 rounded-2xl p-5">
        {/* Header + primary actions */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold">Fila de publicações</h2>
            <p className="text-xs text-muted-foreground">
              Acompanhe o que está agendado, o que já saiu e eventuais erros.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={fetching}
              onClick={onRefresh}
            >
              <RefreshCw
                className={`mr-1.5 h-3.5 w-3.5 ${fetching ? "animate-spin" : ""}`}
              />
              Atualizar
            </Button>
            <Button type="button" size="sm" onClick={onNewPost}>
              <Plus className="mr-1 h-4 w-4" />
              Nova publicação
            </Button>
          </div>
        </div>

        {/* Status tabs */}
        <div
          role="tablist"
          aria-label="Filtrar fila por status"
          className="flex flex-wrap gap-1.5 border-b border-border/70 pb-3"
        >
          {(
            [
              ["active", "Na fila", counts.active],
              ["published", "Publicados", counts.published],
              ["attention", "Com erro", counts.attention],
              ["drafts", "Rascunhos", counts.drafts],
              ["cancelled", "Cancelados", counts.cancelled],
              ["all", "Todos", counts.all],
            ] as const
          ).map(([value, label, total]) => {
            const selected = tab === value;
            return (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setTab(value)}
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                  selected
                    ? "border-primary bg-primary/15 text-foreground"
                    : "border-border bg-background/40 text-muted-foreground hover:text-foreground"
                }`}
              >
                <span>{label}</span>
                <span className="rounded-full bg-background/70 px-1.5 py-0.2 text-[10px] tabular-nums">
                  {total}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filter bar */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px] flex-1">
            <Search
              className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por @conta, legenda, fluxo ou código de erro…"
              aria-label="Buscar agendamentos"
              className="h-9 pl-8 text-xs"
            />
          </div>
          <select
            aria-label="Filtrar por conta"
            className={selectClass}
            value={accountFilter}
            onChange={(e) => setAccountFilter(e.target.value)}
          >
            <option value="all">Todas as contas</option>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                @{a.username}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por formato"
            className={selectClass}
            value={formatFilter}
            onChange={(e) => setFormatFilter(e.target.value)}
          >
            <option value="all">Todos os formatos</option>
            {(["Reel", "Feed", "Story", "Carrossel"] as const).map((fmt) => (
              <option key={fmt} value={fmt}>
                {fmt}
              </option>
            ))}
          </select>
          <select
            aria-label="Filtrar por origem"
            className={selectClass}
            value={originFilter}
            onChange={(e) =>
              setOriginFilter(
                e.target.value as "all" | "flow" | "shared" | "manual",
              )
            }
          >
            <option value="all">Todas as origens</option>
            <option value="flow">Meus fluxos</option>
            <option value="shared">Fluxos compartilhados</option>
            <option value="manual">Agendamento manual</option>
          </select>
          {hasExtraFilters && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="h-9 px-2.5 text-xs"
              onClick={clearFilters}
            >
              Limpar filtros
            </Button>
          )}
        </div>

        {/* Loading */}
        {loading && (
          <p role="status" className="py-6 text-center text-xs text-muted-foreground">
            Carregando postagens…
          </p>
        )}

        {/* Grouped timeline list */}
        {!loading && grouped.length > 0 && (
          <div className="space-y-5">
            {grouped.map((group) => (
              <div key={group.key} className="space-y-2">
                <div className="flex items-center justify-between border-b border-border/60 pb-1">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    {group.label}
                  </h3>
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {group.items.length} item(ns)
                  </span>
                </div>
                <div className="space-y-2">
                  {group.items.map((post) => {
                    const FormatIcon = FORMAT_ICONS[post.format] ?? ImageIcon;
                    const username =
                      accountNameById.get(post.account_id) ??
                      post.sharedUsername ??
                      "Conta";
                    const timeIso = postDateIso(post);
                    const isShared = Boolean(post.sharedFlowName);
                    const isFlow = Boolean(post.flow_id);
                    const retryAt = post.status === "scheduled" && post.next_attempt_at &&
                      Date.parse(post.next_attempt_at) > Math.max(Date.now(), Date.parse(post.scheduled_at ?? ""))
                      ? new Date(post.next_attempt_at) : null;
                    const isOverdue = !retryAt &&
                      post.status === "scheduled" &&
                      Boolean(post.scheduled_at) &&
                      Date.parse(post.scheduled_at!) < Date.now() - 120_000;

                    return (
                      <article
                        key={post.id}
                        className="flex flex-col gap-3 rounded-xl border border-border/80 bg-background/40 p-3.5 transition-colors hover:bg-background/70 sm:flex-row sm:items-center sm:justify-between"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          {/* Time & Format column */}
                          <div className="flex w-16 shrink-0 flex-col items-center justify-center rounded-lg border border-border/70 bg-card px-1.5 py-2 text-center">
                            <span className="text-sm font-semibold tabular-nums leading-none">
                              {formatHour(timeIso)}
                            </span>
                            <span className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground">
                              <FormatIcon className="h-3 w-3" aria-hidden="true" />
                              {post.format}
                            </span>
                          </div>

                          {/* Main info */}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <strong className="text-xs font-semibold">
                                @{username}
                              </strong>
                              <span
                                className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium ${STATUS_STYLES[post.status]}`}
                              >
                                {post.status === "processing" && (
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                )}
                                {post.status === "published" && (
                                  <CheckCircle2 className="h-2.5 w-2.5" />
                                )}
                                {(post.status === "failed" ||
                                  post.status === "uncertain") && (
                                  <AlertTriangle className="h-2.5 w-2.5" />
                                )}
                                {post.status === "scheduled" && (
                                  <Clock className="h-2.5 w-2.5" />
                                )}
                                {post.status === "cancelled" && (
                                  <XCircle className="h-2.5 w-2.5" />
                                )}
                                {(post.status === "draft" ||
                                  post.status === "waiting_integration") && (
                                  <FileEdit className="h-2.5 w-2.5" />
                                )}
                                {STATUS_LABELS[post.status]}
                              </span>
                              <span className="inline-flex items-center gap-1 rounded-full border border-border/70 px-2 py-0.5 text-[10px] text-muted-foreground">
                                {isShared ? (
                                  <>
                                    <Sparkles className="h-2.5 w-2.5" />
                                    Fluxo compartilhado
                                  </>
                                ) : isFlow ? (
                                  <>
                                    <Sparkles className="h-2.5 w-2.5" />
                                    Fluxo
                                  </>
                                ) : (
                                  <>
                                    <CalendarClock className="h-2.5 w-2.5" />
                                    Manual
                                  </>
                                )}
                              </span>
                              {isOverdue && (
                                <span className="rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-[10px] text-amber-300">
                                  Na fila de envio
                                </span>
                              )}
                            </div>

                            {isShared ? (
                              <p className="text-xs text-foreground/90">
                                Fluxo: <strong>{post.sharedFlowName}</strong>
                              </p>
                            ) : (
                              <p className="line-clamp-2 whitespace-pre-wrap break-words text-xs text-foreground/90">
                                {post.caption || (
                                  <span className="italic text-muted-foreground">
                                    Sem legenda
                                  </span>
                                )}
                              </p>
                            )}

                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-muted-foreground">
                              {!isShared && (
                                <span>{post.media_urls.length} mídia(s)</span>
                              )}
                              {post.status === "published" && post.media_id && (
                                <span>· ID {post.media_id}</span>
                              )}
                              {post.status === "published" && post.published_at && (
                                <span>
                                  {isShared ? "" : "· "}Publicado em{" "}
                                  {new Date(post.published_at).toLocaleString(
                                    "pt-BR",
                                    { dateStyle: "short", timeStyle: "short" },
                                  )}
                                </span>
                              )}
                            </div>

                            {(retryAt || (post.error_code && (post.status === "scheduled" || post.status === "cancelled"))) && (
                              <p role="status" className="text-xs text-muted-foreground">
                                {publicationWait(post)}{retryAt && ` A partir de ${retryAt.toLocaleString("pt-BR", {
                                  dateStyle: "short", timeStyle: "short",
                                })}.`}
                              </p>
                            )}
                            {post.error_code && (post.status === "failed" || post.status === "uncertain") && (
                              <p
                                role="status"
                                className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
                              >
                                {post.status === "uncertain"
                                  ? "O envio pode ter ocorrido. Confira o perfil antes de reagendar."
                                  : "A Meta ou o servidor não concluiu o envio. Revise a mídia e a conexão."}{" "}
                                <span className="font-mono text-[11px]">
                                  ({post.error_code})
                                </span>
                              </p>
                            )}
                          </div>
                        </div>

                        {/* Actions */}
                        {!post.readOnly && (
                          <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                            {post.source !== "job" &&
                              post.status !== "cancelled" && (
                                <>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="outline"
                                    className="h-8 px-2.5 text-xs"
                                    disabled={busy}
                                    onClick={() => onEdit(post)}
                                  >
                                    Editar
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className="h-8 px-2.5 text-xs text-muted-foreground hover:text-destructive"
                                    disabled={busy}
                                    onClick={() => onCancel(post)}
                                  >
                                    Cancelar
                                  </Button>
                                </>
                              )}
                            {post.source === "job" &&
                              post.status === "scheduled" && (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  className="h-8 px-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                                  disabled={busy}
                                  onClick={() => onCancel(post)}
                                >
                                  Cancelar agendamento
                                </Button>
                              )}
                          </div>
                        )}
                      </article>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Empty state */}
        {!loading && grouped.length === 0 && (
          <div className="flex flex-col items-center justify-center gap-2.5 rounded-xl border border-dashed border-border/70 py-10 text-center">
            <CalendarClock className="h-6 w-6 text-muted-foreground/60" />
            <p className="text-sm font-medium">
              Nenhuma postagem encontrada
              {tab === "active" ? " na fila" : " neste filtro"}.
            </p>
            <p className="max-w-sm text-xs text-muted-foreground">
              {hasExtraFilters
                ? "Tente limpar os filtros de busca, conta ou formato."
                : tab === "active" && counts.all > 0
                  ? "Você não tem envios pendentes agora, mas pode consultar o histórico nas outras abas."
                  : "Crie uma nova publicação manual ou inicie um fluxo automático."}
            </p>
            <div className="flex flex-wrap gap-2 pt-1">
              {hasExtraFilters ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={clearFilters}
                >
                  Limpar filtros
                </Button>
              ) : tab !== "all" && counts.all > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setTab("all")}
                >
                  Ver todas ({counts.all})
                </Button>
              ) : (
                <Button type="button" size="sm" onClick={onNewPost}>
                  <Plus className="mr-1 h-4 w-4" />
                  Nova publicação
                </Button>
              )}
            </div>
          </div>
        )}

        <p className="text-[11px] text-muted-foreground">
          Exibindo {filtered.length} de {allEntries.length} registro(s)
          recentes.
        </p>
      </div>
    </section>
  );
}
