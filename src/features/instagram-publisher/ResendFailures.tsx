import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { loadFailures, retryAccountPosts, type AccountFailures } from "./api";
import { flowMoment } from "./flow-health";
import { count } from "./flow-summary";
import "./add-flow-accounts.css";
import "./edit-flow.css";

type Props = {
  userId: string;
  /** The account the page is showing, if it is showing only one. */
  accountId?: string;
  onClose: () => void;
  onChanged: () => void;
};
const GAPS = [[30, "30 minutos"], [60, "1 hora"], [120, "2 horas"], [240, "4 horas"], [480, "8 horas"]] as const;
const blocked = (account: AccountFailures) => !account.connected ? "precisa reconectar"
  : account.restricted ? "o Instagram ainda recusa os posts dela" : !account.ready ? "nada para reenviar" : "";

/** Every failure of one account back in the queue, one at a time. */
export function ResendFailures({ userId, accountId, onClose, onChanged }: Props) {
  const query = useQuery({ queryKey: ["ig-failures", userId], queryFn: loadFailures, staleTime: 0, retry: 1 });
  const accounts = query.data ?? [];
  const [picked, setPicked] = useState(accountId ?? "");
  const [gap, setGap] = useState(60);
  const [sent, setSent] = useState<number | null>(null);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const chosen = accounts.find((account) => account.account_id === picked && !blocked(account));
  const last = chosen ? new Date(Date.now() + (chosen.ready - 1) * gap * 60_000).toISOString() : "";

  async function resend() {
    if (!chosen || lock.current) return;
    lock.current = true;
    setError("");
    setSent(0);
    try {
      const result = await retryAccountPosts(chosen.account_id, gap, setSent);
      const lost = result.missing ? ` ${count(result.missing, "ficou de fora: o arquivo não está mais guardado", "ficaram de fora: os arquivos não estão mais guardados")}.` : "";
      if (result.sent) toast.success(`${count(result.sent, "post voltou", "posts voltaram")} para a fila de @${chosen.username}.${lost}`);
      else toast.info(lost.trim() || "Não havia mais nada para reenviar.");
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível reenviar. Tente de novo.");
      // Part of them may have gone back before it stopped.
      void query.refetch();
    } finally {
      lock.current = false;
      setSent(null);
      onChanged();
    }
  }

  const busy = sent !== null;
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !lock.current) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Reenviar falhas de uma conta</DialogTitle>
          <DialogDescription>Os vídeos que falharam voltam para a fila, um de cada vez, começando agora.</DialogDescription>
        </DialogHeader>
        {query.isPending ? <p role="status" className="fa-note">Buscando as falhas…</p>
          : query.isError ? <p role="alert" className="fa-note">{query.error instanceof Error ? query.error.message : "Não foi possível ver as falhas agora."}{" "}
            <button type="button" className="ig-ghost-action" onClick={() => void query.refetch()}>Tentar de novo</button></p>
            : !accounts.length ? <p role="status" className="fa-note">Nenhuma falha nas suas contas.</p>
              : (
                <div className="fa-list ef-members" role="radiogroup" aria-label="Conta">
                  <div className="fa-accounts">
                    {accounts.map((account) => {
                      const why = blocked(account);
                      return (
                        <label key={account.account_id} style={why ? { opacity: 0.6 } : undefined}>
                          <input type="radio" name="resend-account" aria-label={`@${account.username}`} disabled={busy || !!why}
                            checked={picked === account.account_id && !why} onChange={() => { setPicked(account.account_id); setError(""); }} />
                          <span>
                            <b>@{account.username}</b>
                            <small>
                              {why && <em>{why}</em>}
                              {[account.ready ? count(account.ready, "vídeo para reenviar", "vídeos para reenviar") : "",
                                account.doubtful ? `${count(account.doubtful, "depende", "dependem")} de você` : "",
                                account.later ? count(account.later, "já saiu depois", "já saíram depois") : "",
                                account.missing ? count(account.missing, "sem arquivo", "sem arquivo") : ""].filter(Boolean).join(" · ") || "—"}
                            </small>
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
        {accounts.some((account) => account.doubtful) && (
          <p className="fa-note">Os que dependem de você ficam na lista de falhas: o Instagram não disse se eles saíram, e o “Tentar de novo” de cada um pergunta antes de enviar.</p>
        )}
        <div className="fa-footer">
          {chosen && (
            <>
              <label className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-muted-foreground">Um post a cada</span>
                <select className="h-9 rounded-md border bg-background px-2 text-sm" value={gap} disabled={busy} onChange={(event) => setGap(Number(event.target.value))}>
                  {GAPS.map(([minutes, label]) => <option key={minutes} value={minutes}>{label}</option>)}
                </select>
              </label>
              <p className="fa-summary" role="status">
                {chosen.ready === 1 ? "1 vídeo sai agora." : <>{count(chosen.ready, "vídeo", "vídeos")}: o primeiro sai agora e o último {flowMoment(last)}.</>}
                {chosen.paused ? " Esta conta está pausada: eles só saem quando você retomar." : " Se ela estiver em um fluxo, os posts do fluxo continuam saindo também."}
              </p>
            </>
          )}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="fa-actions">
            <Button variant="outline" disabled={busy} onClick={onClose}>Fechar</Button>
            <Button disabled={busy || !chosen} onClick={() => void resend()}>
              {busy ? (sent ? `Reenviando… ${sent}` : "Reenviando…") : chosen ? `Reenviar ${count(chosen.ready, "vídeo", "vídeos")}` : "Escolha uma conta"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
