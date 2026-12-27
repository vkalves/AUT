import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { META_API_QUEUE_OPTIONS, runRateLimited } from "@/lib/rate-limit-queue";

/** `connected`: the account is already in Avança. */
export type AccountChoice = { id: string; username: string; connected?: boolean };

/** Chooses which of the profiles authorized at Meta are added: one or many. */
export function AccountPicker({ accounts, folders, busy, onConnectOne, connect, onDone }: {
  accounts: AccountChoice[];
  folders: string[];
  busy: boolean;
  onConnectOne: (id: string) => void;
  /** Connects one account of a batch; rejects with a message to show. */
  connect: (id: string, folder: string) => Promise<unknown>;
  onDone: (connected: number) => void;
}) {
  const [chosen, setChosen] = useState<string[]>([]);
  const [folder, setFolder] = useState("");
  const [progress, setProgress] = useState<number | null>(null);
  const [connected, setConnected] = useState<string[]>([]);
  const [failures, setFailures] = useState<{ username: string; message: string }[]>([]);
  const locked = busy || progress !== null;
  const isConnected = (account: AccountChoice) => account.connected || connected.includes(account.id);
  const fresh = accounts.filter((account) => !isConnected(account));
  const allFresh = fresh.length > 0 && fresh.every((account) => chosen.includes(account.id));
  const batchStarted = connected.length > 0 || failures.length > 0;
  // Accounts that are already in come last: they rarely need another authorization.
  const listed = [...fresh, ...accounts.filter(isConnected)];

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (locked || !chosen.length) return;
    if (chosen.length === 1 && !batchStarted) return onConnectOne(chosen[0]);
    const targets = accounts.filter((account) => chosen.includes(account.id));
    const done: string[] = [];
    const failed: { account: AccountChoice; message: string }[] = [];
    setFailures([]);
    setProgress(0);
    await runRateLimited(targets, async (account) => {
      try {
        await connect(account.id, folder);
        done.push(account.id);
      } catch (reason) {
        failed.push({ account, message: reason instanceof Error ? reason.message : "Não foi possível conectar." });
      }
      setProgress(done.length + failed.length);
    }, META_API_QUEUE_OPTIONS);
    const all = [...new Set([...connected, ...done])];
    setProgress(null);
    if (!failed.length) return onDone(all.length);
    setConnected(all);
    setChosen(failed.map(({ account }) => account.id));
    setFailures(failed.map(({ account, message }) => ({ username: account.username, message })));
  }

  const reasons = [...new Set(failures.map((failure) => failure.message))];
  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-4">
      <fieldset disabled={locked} className="space-y-3">
        <legend className="font-semibold">Quais contas deseja conectar?</legend>
        <p className="text-sm text-muted-foreground">A Meta autorizou {accounts.length} perfis. Marque um ou vários.</p>
        {fresh.length > 1 && (
          <label className="flex cursor-pointer items-center gap-3 px-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={allFresh}
              onChange={(event) => setChosen(event.target.checked ? fresh.map((account) => account.id) : [])}
              className="h-4 w-4 shrink-0 accent-foreground"
            />
            Marcar todas as novas ({fresh.length})
          </label>
        )}
        <div className="max-h-64 space-y-2 overflow-y-auto">{listed.map((account) => (
          <label key={account.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-border p-3 has-[:checked]:bg-secondary">
            <input
              type="checkbox"
              aria-label={`@${account.username}`}
              checked={chosen.includes(account.id)}
              onChange={(event) => setChosen((current) => event.target.checked ? [...current, account.id] : current.filter((id) => id !== account.id))}
              className="h-4 w-4 shrink-0 accent-foreground"
            />
            <span className="min-w-0 flex-1 break-all">@{account.username}</span>
            {isConnected(account) && <small className="shrink-0 text-xs text-muted-foreground">já conectada</small>}
          </label>
        ))}</div>
        {folders.length > 0 && (chosen.length > 1 || batchStarted) && (
          <label className="block space-y-1.5 text-sm">
            <span>Colocar na pasta (opcional)</span>
            <select value={folder} onChange={(event) => setFolder(event.target.value)} className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground">
              <option value="">Não mudar</option>
              {folders.map((name) => <option key={name} value={name}>{name}</option>)}
            </select>
          </label>
        )}
      </fieldset>
      {progress !== null && (
        <p role="status" className="text-sm">Conectando {progress} de {chosen.length}… Não feche esta página.</p>
      )}
      {failures.length > 0 && (
        <div role="alert" className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <strong className="block font-medium">{connected.length} conectada(s), {failures.length} não</strong>
          {reasons.map((reason) => (
            <p key={reason} className="text-muted-foreground">
              <span className="break-words text-foreground">{failures.filter((failure) => failure.message === reason).map((failure) => `@${failure.username}`).join(", ")}</span>: {reason}
            </p>
          ))}
        </div>
      )}
      <Button type="submit" disabled={locked || !chosen.length} className="w-full">
        {failures.length ? "Tentar de novo" : chosen.length > 1 ? `Conectar ${chosen.length} contas` : "Conectar perfil escolhido"}
      </Button>
      {connected.length > 0 && progress === null && (
        <Button type="button" variant="secondary" className="w-full" onClick={() => onDone(connected.length)}>Concluir</Button>
      )}
      <p className="text-xs text-muted-foreground">Somente as contas marcadas serão adicionadas. Esta escolha expira em alguns minutos.</p>
    </form>
  );
}
