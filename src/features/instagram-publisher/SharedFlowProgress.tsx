import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ChevronRight, LogOut, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { publisherRequest } from "./api";
import type { SharedFlowProgress as Progress } from "../../../supabase/functions/instagram-publisher/shared-flow-progress";

type LeaveTarget = {
  flowId: string;
  flowName: string;
  accountId: string;
  username: string;
  accountIds: string[];
};

const labels: Record<string, string> = {
  active: "Ativo", paused: "Pausado", stopped: "Cancelado", completed: "Concluído",
  scheduled: "Na fila", processing: "Publicando", published: "Publicado",
  failed: "Falhou", uncertain: "Precisa de revisão", cancelled: "Cancelado",
};

function date(value: string) {
  return new Date(value).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

export function SharedFlowProgress({
  userId,
  onChanged,
}: {
  userId: string;
  onChanged?: () => void;
}) {
  const queryClient = useQueryClient();
  const [expandedOverride, setExpandedOverride] = useState<boolean | null>(null);
  const [filter, setFilter] = useState("");
  const [leaveTarget, setLeaveTarget] = useState<LeaveTarget | null>(null);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState("");
  const [notice, setNotice] = useState("");
  const query = useQuery({
    queryKey: ["ig-shared-flow-progress", userId],
    queryFn: () => publisherRequest<Progress[]>("shared_flow_progress"),
    refetchInterval: 30000,
  });

  const items = query.data ?? [];

  function openLeaveDialog(item: Progress) {
    const accountIds = items
      .filter((entry) => entry.flow_id === item.flow_id)
      .map((entry) => entry.account_id);
    setLeaveError("");
    setLeaveTarget({
      flowId: item.flow_id,
      flowName: item.flow_name,
      accountId: item.account_id,
      username: item.username,
      accountIds: accountIds.length ? accountIds : [item.account_id],
    });
  }

  async function confirmLeave(accountIds: string[], singleUsername?: string) {
    if (!leaveTarget || !accountIds.length) return;
    const { flowId, flowName } = leaveTarget;
    setLeaving(true);
    setLeaveError("");
    setNotice("");
    let removed = 0;
    try {
      for (const accountId of accountIds) {
        await publisherRequest("revoke_shared_flow_account", {
          id: flowId,
          account_id: accountId,
        });
        removed += 1;
      }
      setLeaveTarget(null);
      setNotice(
        singleUsername
          ? `@${singleUsername} saiu do fluxo "${flowName}".`
          : `Você saiu do fluxo "${flowName}" (${removed} conta(s) removida(s)).`,
      );
    } catch (failure) {
      setLeaveError(
        failure instanceof Error
          ? failure.message
          : "Não foi possível sair do fluxo compartilhado.",
      );
    } finally {
      setLeaving(false);
      if (removed > 0) {
        void queryClient.invalidateQueries({
          queryKey: ["ig-shared-flow-progress", userId],
        });
        void queryClient.invalidateQueries({
          queryKey: ["ig-shared-flow-accounts", userId],
        });
        onChanged?.();
      }
    }
  }
  const summary = useMemo(() => {
    let published = 0;
    let scheduled = 0;
    let processing = 0;
    let review = 0;
    let nextAt: string | null = null;
    let nextAtMs = Infinity;
    const flowIds = new Set<string>();
    for (const item of items) {
      flowIds.add(item.flow_id);
      published += item.counts.published ?? 0;
      scheduled += item.counts.scheduled ?? 0;
      processing += item.counts.processing ?? 0;
      review += (item.counts.failed ?? 0) + (item.counts.uncertain ?? 0);
      if (item.next_at) {
        const ts = Date.parse(item.next_at);
        if (!nextAt || (Number.isFinite(ts) && ts < nextAtMs)) {
          nextAt = item.next_at;
          nextAtMs = ts;
        }
      }
    }
    return { flows: flowIds.size, accounts: items.length, published, scheduled, processing, review, nextAt };
  }, [items]);

  const filtered = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return items;
    return items.filter(
      (item) =>
        item.username.toLowerCase().includes(term) ||
        item.flow_name.toLowerCase().includes(term),
    );
  }, [items, filter]);

  if (query.isSuccess && !items.length) return null;

  const isExpanded = expandedOverride ?? items.length <= 3;

  return (
    <section
      className="operation-panel ig-panel space-y-2 !p-3"
      aria-label="Acompanhamento de fluxos compartilhados"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1">
          {items.length > 0 ? (
            <button
              type="button"
              className="flex items-center gap-1.5 text-left text-xs font-semibold text-foreground hover:opacity-80"
              aria-expanded={isExpanded}
              onClick={() => setExpandedOverride(!isExpanded)}
            >
              {isExpanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
              <span>Fluxos compartilhados comigo</span>
            </button>
          ) : (
            <h2 className="text-xs font-semibold">Fluxos compartilhados comigo</h2>
          )}
          {!query.isError && items.length > 0 && (!isExpanded || items.length > 1) && (
            <span className="text-[11px] tabular-nums text-muted-foreground">
              {summary.accounts} conta(s) · {summary.published} publicado(s) · {summary.scheduled} na fila
              {summary.processing > 0 ? ` · ${summary.processing} publicando` : ""}
              {summary.review > 0 ? ` · ${summary.review} revisão` : ""}
              {summary.nextAt ? ` · Próx: ${date(summary.nextAt)}` : ""}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {!query.isError && items.length > 3 && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              onClick={() => setExpandedOverride(!isExpanded)}
            >
              {isExpanded ? "Recolher" : `Ver contas (${items.length})`}
            </Button>
          )}
          <Button
            size="sm"
            variant="outline"
            className="h-7 px-2 text-xs"
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            <RefreshCw size={12} className="mr-1" aria-hidden="true" />
            Atualizar acompanhamento
          </Button>
        </div>
      </div>

      {query.isLoading && <p role="status" className="text-xs text-muted-foreground">Carregando acompanhamento…</p>}
      {query.isError && (
        <p role="alert" className="text-xs text-destructive">
          Não foi possível atualizar o acompanhamento. Tente novamente.
        </p>
      )}
      {notice && (
        <p role="status" className="text-xs text-muted-foreground">
          {notice}
        </p>
      )}

      {!query.isError && items.length > 0 && isExpanded && (
        <div className="space-y-2 pt-1">
          {items.length > 6 && (
            <Input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filtrar por @conta ou nome do fluxo…"
              aria-label="Filtrar contas compartilhadas"
              className="h-7 max-w-xs text-xs"
            />
          )}
          <div className="grid max-h-72 gap-1.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((item) => (
              <article
                key={item.flow_id + item.account_id}
                className="space-y-1 rounded-md border border-border/80 bg-background/40 px-2.5 py-2"
              >
                <div className="flex items-center justify-between gap-1.5">
                  <h3 className="truncate text-xs font-medium" title={`${item.flow_name} · @${item.username}`}>
                    {item.flow_name} · @{item.username}
                  </h3>
                  <span className="shrink-0 rounded-full border border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                    {labels[item.state] ?? item.state}
                  </span>
                </div>
                <p className="text-[11px] tabular-nums text-muted-foreground">
                  {item.counts.published ?? 0} publicado(s) · {item.counts.scheduled ?? 0} na fila
                  {(item.counts.processing ?? 0) > 0 ? ` · ${item.counts.processing} publicando` : ""}
                  {(item.counts.failed ?? 0) + (item.counts.uncertain ?? 0) > 0
                    ? ` · ${(item.counts.failed ?? 0) + (item.counts.uncertain ?? 0)} revisão`
                    : ""}
                  {(item.counts.cancelled ?? 0) > 0 ? ` · ${item.counts.cancelled} cancelado(s)` : ""}
                </p>
                {item.next_at && (
                  <p className="text-[11px] text-muted-foreground">
                    Próx: {date(item.next_at)}
                    {item.state !== "active" && " · aguardando retomada do fluxo"}
                  </p>
                )}
                <details className="pt-0.5">
                  <summary className="cursor-pointer text-[11px] text-muted-foreground hover:text-foreground">
                    Ver últimas publicações e agendamentos
                  </summary>
                  <ul className="mt-1.5 max-h-36 space-y-1 overflow-y-auto text-[11px]">
                    {item.recent.map((job) => (
                      <li
                        key={job.id}
                        className="flex flex-wrap justify-between gap-1 border-t border-border/60 pt-1"
                      >
                        <span>
                          {job.format} · {labels[job.status] ?? job.status}
                        </span>
                        <span className="tabular-nums text-muted-foreground">
                          {job.published_at
                            ? `Publicado em ${date(job.published_at)}`
                            : `Previsto para ${date(job.scheduled_at)}`}
                        </span>
                      </li>
                    ))}
                  </ul>
                  {!item.recent.length && (
                    <p className="mt-1.5 text-[11px] text-muted-foreground">
                      Nenhuma publicação registrada para esta conta neste fluxo.
                    </p>
                  )}
                </details>
                <div className="flex justify-end border-t border-border/50 pt-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 px-2 text-[11px] text-destructive hover:bg-destructive/10 hover:text-destructive"
                    disabled={leaving}
                    aria-label={`Sair do fluxo ${item.flow_name} com @${item.username}`}
                    onClick={() => openLeaveDialog(item)}
                  >
                    <LogOut size={12} className="mr-1" aria-hidden="true" />
                    Sair do fluxo
                  </Button>
                </div>
              </article>
            ))}
          </div>
          {!filtered.length && (
            <p className="text-xs text-muted-foreground">Nenhuma conta encontrada para "{filter}".</p>
          )}
        </div>
      )}

      <Dialog
        open={Boolean(leaveTarget)}
        onOpenChange={(open) => {
          if (!open && !leaving) {
            setLeaveTarget(null);
            setLeaveError("");
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Sair do fluxo compartilhado</DialogTitle>
            <DialogDescription>
              {leaveTarget && leaveTarget.accountIds.length > 1
                ? `Você tem ${leaveTarget.accountIds.length} contas participando de "${leaveTarget.flowName}". As postagens ainda agendadas para as contas removidas serão canceladas.`
                : leaveTarget
                  ? `A conta @${leaveTarget.username} deixará o fluxo "${leaveTarget.flowName}". As postagens ainda agendadas para ela neste fluxo serão canceladas.`
                  : ""}
            </DialogDescription>
          </DialogHeader>
          {leaveError && (
            <p role="alert" className="text-xs text-destructive">
              {leaveError}
            </p>
          )}
          <DialogFooter className="flex-wrap gap-2 sm:space-x-0">
            <Button
              type="button"
              variant="outline"
              disabled={leaving}
              onClick={() => {
                setLeaveTarget(null);
                setLeaveError("");
              }}
            >
              Cancelar
            </Button>
            {leaveTarget && leaveTarget.accountIds.length > 1 ? (
              <>
                <Button
                  type="button"
                  variant="outline"
                  disabled={leaving}
                  onClick={() =>
                    void confirmLeave([leaveTarget.accountId], leaveTarget.username)
                  }
                >
                  Remover apenas @{leaveTarget.username}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={leaving}
                  onClick={() => void confirmLeave(leaveTarget.accountIds)}
                >
                  {leaving
                    ? "Saindo…"
                    : `Sair com todas (${leaveTarget.accountIds.length})`}
                </Button>
              </>
            ) : (
              leaveTarget && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={leaving}
                  onClick={() =>
                    void confirmLeave([leaveTarget.accountId], leaveTarget.username)
                  }
                >
                  {leaving ? "Saindo…" : "Sair do fluxo"}
                </Button>
              )
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
