import { useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { groupAccountsByFolder, type AccountMetaMap } from "@/features/agonia/schedule";
import { AccountFolder } from "./AccountFolder";
import { InstagramAccountAvatar } from "./InstagramAccountAvatar";
import { flowMoment } from "./flow-health";
import { receives } from "./flow-summary";
import { addFlowAccounts, loadFlowEntry, type EntryAccountState, type Flow, type FlowEntry } from "./flows-api";
import { useOpenFolders } from "./use-open-folders";
import "./add-flow-accounts.css";

type Props = {
  flow: Flow;
  userId: string;
  /** Only to show the photos: who can join is decided by the server. */
  accounts: { id: string; username: string; avatar_url?: string | null }[];
  accountMeta: AccountMetaMap;
  accountFolders: string[];
  onClose: () => void;
  onChanged: () => void;
};
type Reason = Exclude<EntryAccountState, "ready" | "in_flow">;

const reasons: Record<Reason, { text: string; action?: { label: string; to: string } }> = {
  reconnect: { text: "Precisa reconectar", action: { label: "Reconectar", to: "/avanca/conectar" } },
  permissions: { text: "Sem permissão para postar", action: { label: "Reconectar", to: "/avanca/conectar" } },
  disconnected: { text: "Desconectada do site", action: { label: "Conectar", to: "/avanca/conectar" } },
  paused: { text: "Pausada", action: { label: "Ver contas", to: "/avanca/instagram" } },
  unavailable: { text: "Fora do ar no Instagram", action: { label: "Ver alertas", to: "/avanca/alertas" } },
  followers: { text: "Reels Teste exige mais de 200 seguidores" },
  no_media: { text: "Já usou os vídeos escolhidos. Adicione mídias novas ao fluxo" },
};
const order = Object.keys(reasons) as Reason[];
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/^@/, "").trim().toLowerCase();
const number = (value: number) => value.toLocaleString("pt-BR");
const count = (value: number, one: string, many: string) => `${number(value)} ${value === 1 ? one : many}`;

function Blocked({ accounts }: { accounts: { id: string; username: string | null; state: EntryAccountState }[] }) {
  return (
    <ul className="fa-reasons">
      {order.map((state) => {
        const affected = accounts.filter((account) => account.state === state);
        if (!affected.length) return null;
        const { text, action } = reasons[state];
        return (
          <li key={state}>
            <p><strong>{text}</strong> {affected.map((account) => account.username ? `@${account.username}` : "conta removida").join(", ")}</p>
            {action && <Link to={action.to}>{action.label}</Link>}
          </li>
        );
      })}
    </ul>
  );
}

export function AddFlowAccountsDialog({ flow, userId, accounts, accountMeta, accountFolders, onClose, onChanged }: Props) {
  const query = useQuery({
    // Under "ig-flows", so every change to a flow also refreshes it.
    queryKey: ["ig-flows", userId, "entry", flow.id],
    queryFn: () => loadFlowEntry(flow.id),
    staleTime: 0,
    refetchInterval: 60_000,
  });
  const [chosen, setChosen] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [media, setMedia] = useState<"all" | "remaining">("all");
  /** Null until someone picks: the server applies its rule when the accounts join. */
  const [chosenStart, setStart] = useState<"skip" | "next" | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [refused, setRefused] = useState<{ added: number; starts: string; accounts: { id: string; username: string | null; state: EntryAccountState }[] } | null>(null);
  const lock = useRef(false);

  const entry = query.data;
  const start = chosenStart ?? entry?.start ?? "skip";
  const photos = useMemo(() => new Map(accounts.map((account) => [account.id, account.avatar_url])), [accounts]);
  const { ready, inside, blocked } = useMemo(() => {
    const groups: { ready: FlowEntry["accounts"]; inside: FlowEntry["accounts"]; blocked: FlowEntry["accounts"] } = { ready: [], inside: [], blocked: [] };
    for (const account of entry?.accounts ?? []) {
      if (account.state === "in_flow") groups.inside.push(account);
      else if (account.state !== "ready") groups.blocked.push(account);
      else if (!entry!.split && !account[media]) groups.blocked.push({ ...account, state: "no_media" });
      else groups.ready.push(account);
    }
    return groups;
  }, [entry, media]);
  const term = plain(search);
  const found = (account: { username: string }) => !term || plain(account.username).includes(term);
  const visible = ready.filter(found);
  const groups = groupAccountsByFolder(visible, accountMeta, accountFolders);
  const folders = useOpenFolders(groups);
  // An account that stopped being available leaves the selection by itself.
  const selected = ready.filter((account) => chosen.includes(account.id));
  const everyVisible = visible.length > 0 && visible.every((account) => chosen.includes(account.id));
  const toggle = (ids: string[], on: boolean) =>
    setChosen((previous) => on ? [...new Set([...previous, ...ids])] : previous.filter((id) => !ids.includes(id)));

  const open = receives(flow);
  const held = flow.state === "paused" && !flow.last_error;
  const zone = entry?.time_zone ?? undefined;
  const moment = (at: string) => flowMoment(at, zone);
  const members = flow.settings.accountIds.length;
  /** Split flows: what each new account takes over. */
  const share = entry?.split && selected.length ? Math.floor(entry.movable / (members + selected.length)) : 0;
  const nothingToShare = !!entry?.split && !entry.loop && selected.length > 0 && !share;
  const amounts = selected.map((account) => account[media]);
  const [least, most] = [Math.min(...amounts), Math.max(...amounts)];
  const choosesMedia = !!entry && !entry.split && entry.videos.remaining > 0 && entry.videos.remaining < entry.videos.all;
  const choosesStart = !!entry && !entry.split && entry.times.skip !== entry.times.next;

  async function submit() {
    if (lock.current || !selected.length || !open) return;
    lock.current = true;
    setSaving(true);
    setError("");
    setRefused(null);
    try {
      const result = await addFlowAccounts(flow.id, selected.map((account) => account.id), { media, ...(chosenStart && { start: chosenStart }) });
      onChanged();
      setChosen([]);
      const starts = held ? "Começa a postar quando você retomar o fluxo." : result.first_at ? `Primeira postagem: ${moment(result.first_at)}.` : "Começa a postar no próximo ciclo.";
      if (!result.refused.length) {
        if (result.added) toast.success(`${count(result.added, "conta adicionada", "contas adicionadas")}. ${starts}`);
        else toast.info("Essas contas já estavam no fluxo.");
        return onClose();
      }
      setRefused({ added: result.added, starts, accounts: result.refused });
      void query.refetch();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível adicionar as contas.");
      // The answer may have been lost after the accounts joined: show what is true now.
      onChanged();
      void query.refetch();
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const rows = (list: FlowEntry["accounts"]) => (
    <div className="fa-accounts">
      {list.map((account) => (
        <label key={account.id}>
          <input type="checkbox" aria-label={`@${account.username}`} checked={chosen.includes(account.id)} disabled={saving}
            onChange={(event) => toggle([account.id], event.target.checked)} />
          <InstagramAccountAvatar username={account.username} url={photos.get(account.id)} />
          <span>@{account.username}</span>
          {entry && !entry.split && account[media] < entry.videos[media] && (
            <small>recebe {number(account[media])} de {number(entry.videos[media])} vídeos</small>
          )}
        </label>
      ))}
    </div>
  );

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !lock.current) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Adicionar contas ao fluxo</DialogTitle>
          <DialogDescription className="break-words">
            {flow.name || "Campanha sem nome"} · {count(members, "conta no fluxo", "contas no fluxo")}{entry && !entry.split ? ". Quem já está nele continua igual." : ""}
          </DialogDescription>
        </DialogHeader>

        {query.isPending && <p role="status" className="fa-note">Vendo quais contas podem entrar…</p>}
        {query.isError && !entry && (
          <div role="alert" className="fa-note">
            {query.error.message} <button type="button" className="ig-ghost-action" onClick={() => void query.refetch()}>Tentar novamente</button>
          </div>
        )}
        {refused && (
          <div role="alert" className="fa-refused">
            <strong>{refused.added ? `${count(refused.added, "conta entrou", "contas entraram")}, ${count(refused.accounts.length, "ficou de fora", "ficaram de fora")}` : "Nenhuma conta entrou"}</strong>
            {refused.added > 0 && <p>{refused.starts}</p>}
            <Blocked accounts={refused.accounts} />
          </div>
        )}

        {entry && (
          <>
            {entry.accounts.length > 8 && (
              <label className="fa-search">
                <Search size={14} aria-hidden="true" />
                <Input type="search" aria-label="Buscar conta" placeholder="Buscar conta" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
            )}
            {visible.length > 0 && (
              <div className="fa-toolbar">
                <span aria-live="polite">{selected.length} de {ready.length} selecionada(s)</span>
                {!term && groups.length > 1 && (
                  <button type="button" className="ig-ghost-action" aria-expanded={folders.allOpen} onClick={folders.toggleAll}>
                    {folders.allOpen ? "Ocultar contas" : "Mostrar contas"}
                  </button>
                )}
                <button type="button" className="ig-ghost-action" disabled={saving} onClick={() => toggle(visible.map((account) => account.id), !everyVisible)}>
                  {everyVisible ? "Desmarcar" : "Selecionar"} {term ? "encontradas" : "todas"}
                </button>
              </div>
            )}
            <div className="fa-list">
              {groups.length === 1 ? rows(groups[0].accounts) : groups.map((group) => {
                const ids = group.accounts.map((account) => account.id);
                const marked = ids.filter((id) => chosen.includes(id)).length;
                return (
                  <AccountFolder key={group.folder || "__unassigned__"} label={group.label} selected={marked} total={ids.length}
                    open={!!term || folders.isOpen(group.folder)} onToggle={() => folders.toggle(group.folder)}
                    action={
                      <button type="button" disabled={saving} className="ig-ghost-action"
                        aria-label={`${marked === ids.length ? "Desmarcar" : "Selecionar"} pasta ${group.label}`}
                        onClick={() => toggle(ids, marked !== ids.length)}>
                        {marked === ids.length ? "Desmarcar" : "Selecionar"}
                      </button>
                    }>
                    {rows(group.accounts)}
                  </AccountFolder>
                );
              })}
              {!visible.length && (
                <p className="fa-note">
                  {term && ready.length ? "Nenhuma conta disponível com esse nome."
                    : inside.length && !blocked.length ? "Todas as suas contas já estão neste fluxo."
                      : "Nenhuma conta pode entrar agora."}{" "}
                  {!term && <Link to="/avanca/conectar">Conectar outra conta</Link>}
                </p>
              )}
              {blocked.some(found) && (
                <details key={`blocked-${!!term || !ready.length}`} open={!!term || !ready.length} className="fa-more">
                  <summary>Não podem entrar agora ({blocked.filter(found).length})</summary>
                  <Blocked accounts={blocked.filter(found)} />
                </details>
              )}
              {inside.some(found) && (
                <details key={`inside-${!!term}`} open={!!term} className="fa-more">
                  <summary>Já estão no fluxo ({inside.filter(found).length})</summary>
                  <p>{inside.filter(found).map((account) => `@${account.username}`).join(", ")}</p>
                </details>
              )}
            </div>

            {ready.length > 0 && (choosesMedia || choosesStart) && (
              <div className="fa-choices">
                {choosesMedia && (
                  <fieldset disabled={saving}>
                    <legend>Vídeos que elas recebem</legend>
                    <label><input type="radio" name="fa-media" checked={media === "all"} onChange={() => setMedia("all")} />
                      <span>Todos do fluxo<small>{count(entry.videos.all, "vídeo", "vídeos")}</small></span></label>
                    <label><input type="radio" name="fa-media" checked={media === "remaining"} onChange={() => setMedia("remaining")} />
                      <span>Só os que faltam sair<small>{count(entry.videos.remaining, "vídeo", "vídeos")}{entry.loop ? " neste ciclo" : ""}</small></span></label>
                  </fieldset>
                )}
                {choosesStart && (
                  <fieldset disabled={saving}>
                    <legend>Quando começam</legend>
                    <label><input type="radio" name="fa-start" checked={start === "skip"} onChange={() => setStart("skip")} />
                      <span>Depois da próxima postagem<small>{moment(entry.times.skip)}</small></span></label>
                    <label><input type="radio" name="fa-start" checked={start === "next"} onChange={() => setStart("next")} />
                      <span>Junto com a próxima<small>{moment(entry.times.next)}</small></span></label>
                    {!chosenStart && <p>{start === "next"
                      ? "Faltam mais de 2 horas: já posta na próxima."
                      : "Faltam 2 horas ou menos: começa na seguinte."}</p>}
                  </fieldset>
                )}
              </div>
            )}
          </>
        )}
        <div className="fa-footer">
          {entry && selected.length > 0 && (
            <p className="fa-summary" role="status">
              {entry.split
                ? nothingToShare
                  ? "Não há vídeos suficientes na fila para dividir com mais contas. Adicione mídias ao fluxo primeiro."
                  : share
                    ? `Este fluxo divide os vídeos: cada conta nova assume cerca de ${number(share)} dos que ainda não saíram, sem repetir nenhum.`
                    : "Este fluxo divide os vídeos e quase todos deste ciclo já saíram. As contas novas começam no próximo."
                : <>
                  <strong>{count(selected.length, "conta", "contas")}</strong>, {least === most ? count(most, "vídeo", "vídeos") : `de ${number(least)} a ${number(most)} vídeos`}{selected.length > 1 ? " em cada uma" : ""}.
                  {" "}Primeira postagem: <strong>{moment(entry.times[start])}</strong>, com 1 a 15 minutos de sorteio.
                  {" "}{flow.settings.random ? "Cada conta recebe uma ordem própria." : ""}
                </>}
            </p>
          )}
          {!open && <p role="alert" className="fa-note">Este fluxo foi cancelado.</p>}
          {held && <p role="status" className="fa-note">O fluxo está pausado: as contas entram agora e só postam quando você retomar.</p>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="fa-actions">
            <Button variant="outline" disabled={saving} onClick={onClose}>{refused ? "Fechar" : "Cancelar"}</Button>
            <Button disabled={saving || !selected.length || !open || nothingToShare} onClick={() => void submit()}>
              {saving ? "Adicionando…" : selected.length ? `Adicionar ${count(selected.length, "conta", "contas")}` : "Adicionar contas"}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
