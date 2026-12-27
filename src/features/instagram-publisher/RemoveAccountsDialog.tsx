import { useEffect, useRef, useState } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { runRateLimited } from "@/lib/rate-limit-queue";
import { disconnectAccount } from "./account-api";

export interface RemovableAccount { id: string; username: string; queue: number }
interface Failure { account: RemovableAccount; message: string }

const contas = (count: number) => `${count} ${count === 1 ? "conta" : "contas"}`;

/** Disconnects several accounts after one confirmation; `accounts` is null while closed. */
export function RemoveAccountsDialog({ accounts, onClose, onRemoved }: {
  accounts: RemovableAccount[] | null;
  onClose: () => void;
  /** Runs once, at the end, with the accounts the server confirmed. */
  onRemoved: (ids: string[]) => Promise<void>;
}) {
  const [targets, setTargets] = useState<RemovableAccount[]>([]);
  const [failures, setFailures] = useState<Failure[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [stopping, setStopping] = useState(false);
  const stop = useRef(false);
  const busy = progress !== null;

  // Keeps the chosen accounts while the list behind changes, and while the dialog fades out.
  useEffect(() => {
    if (!accounts) return;
    setTargets(accounts);
    setFailures([]);
  }, [accounts]);

  async function remove() {
    stop.current = false;
    setStopping(false);
    setFailures([]);
    setProgress(0);
    const removed: string[] = [];
    const failed: Failure[] = [];
    await runRateLimited(targets, async (account) => {
      if (stop.current) return;
      try {
        await disconnectAccount(account.id);
        removed.push(account.id);
      } catch (reason) {
        failed.push({ account, message: reason instanceof Error ? reason.message : "Não foi possível remover a conta." });
      }
      setProgress(removed.length + failed.length);
    }, { concurrency: 3 });
    // Also after failures: the server may have removed an account whose answer was lost.
    try { await onRemoved(removed); } finally { setProgress(null); }
    if (!failed.length) return onClose();
    setTargets(failed.map((failure) => failure.account));
    setFailures(failed);
  }

  const queued = targets.reduce((sum, account) => sum + account.queue, 0);
  return (
    <AlertDialog open={accounts !== null} onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <AlertDialogContent className="w-[calc(100%_-_2rem)] max-h-[90dvh] overflow-y-auto rounded-xl">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {failures.length ? `${contas(failures.length)} não ${failures.length === 1 ? "pôde ser removida" : "puderam ser removidas"}` : `Remover ${contas(targets.length)} da Avança?`}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {failures.length
              ? failures.length === 1 ? "Ela continua conectada. Você pode tentar de novo só com ela." : "Elas continuam conectadas. Você pode tentar de novo só com estas."
              : `${queued ? `${queued.toLocaleString("pt-BR")} ${queued === 1 ? "agendamento pendente será cancelado" : "agendamentos pendentes serão cancelados"} e as contas sairão dos fluxos.` : "As contas sairão dos fluxos."} O histórico fica e os perfis no Instagram não mudam. Para voltar, cada conta precisa ser conectada de novo.`}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <ul className="ig-remove-list" aria-label="Contas a remover">
          {failures.length
            ? failures.map(({ account, message }) => <li key={account.id} className="has-reason"><strong>@{account.username}</strong> {message}</li>)
            : targets.map((account) => <li key={account.id}>@{account.username}</li>)}
        </ul>
        {busy && (
          <div className="ig-remove-progress">
            <progress aria-label="Andamento da remoção" value={progress} max={targets.length} />
            <span role="status">{stopping ? "Parando…" : `Removendo ${progress} de ${targets.length}…`}</span>
          </div>
        )}
        <AlertDialogFooter>
          {busy
            ? <button type="button" className="ig-accounts-text-button" disabled={stopping} onClick={() => { stop.current = true; setStopping(true); }}>Parar</button>
            : <AlertDialogCancel>{failures.length ? "Fechar" : "Cancelar"}</AlertDialogCancel>}
          <AlertDialogAction
            disabled={busy}
            className="ig-account-remove-confirm bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={(event) => { event.preventDefault(); if (!busy) void remove(); }}
          >
            {busy ? "Removendo…" : failures.length ? "Tentar de novo" : `Remover ${contas(targets.length)}`}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
