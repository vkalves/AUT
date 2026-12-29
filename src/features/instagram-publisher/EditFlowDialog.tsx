import { useMemo, useRef, useState } from "react";
import { Search, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { firstPosts, type FlowEdit } from "../../../supabase/functions/instagram-publisher/flow-edit";
import { flowMoment, useFlowHealth, type FlowAccountState } from "./flow-health";
import { useRhythm } from "./flow-rhythm";
import { count, rhythmOf } from "./flow-summary";
import { editFlow, removeFlowAccounts, type Flow, type Media } from "./flows-api";
import { FlowVideos, type FavorChoice } from "./FlowVideos";
import { InstagramAccountAvatar } from "./InstagramAccountAvatar";
import { RestFields, RhythmFields } from "./RhythmFields";
import "./add-flow-accounts.css";
import "./edit-flow.css";

export type EditTab = "accounts" | "rhythm" | "videos" | "texts";
type Props = {
  flow: Flow;
  userId: string;
  accounts: { id: string; username: string; avatar_url?: string | null }[];
  library: Media[];
  onClose: () => void;
  onChanged: () => void;
  onAddAccounts: () => void;
};

const problems: Record<Exclude<FlowAccountState, "ready">, string> = {
  reconnect: "precisa reconectar",
  permissions: "sem permissão para postar",
  unavailable: "fora do ar no Instagram",
  restricted: "recusada pela Meta",
  disconnected: "desconectada do site",
  paused: "pausada",
  shared_blocked: "compartilhada, parada",
  waiting: "no limite da Meta",
};
const plain = (text: string) => text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/^@/, "").trim().toLowerCase();
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const SEPARATOR = "\n---\n";
const parts = (text: string) => text.split(SEPARATOR).map((part) => part.trim()).filter(Boolean);

/** Everything that can change in a flow without creating it again. */
export function EditFlowDialog({ flow, userId, accounts, library, onClose, onChanged, onAddAccounts }: Props) {
  // What the person started from: the page reloads the flow while the window is open.
  const [initial] = useState(flow);
  const cfg = initial.settings;
  const [tab, setTab] = useState<EditTab>("accounts");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const lock = useRef(false);
  const health = useFlowHealth(userId, true);
  const rows = health.data?.flows[flow.id];

  // Accounts
  const [chosen, setChosen] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [asking, setAsking] = useState(false);
  const members = useMemo(() => {
    const known = new Map(accounts.map((account) => [account.id, account]));
    const situation = new Map(rows?.map((row) => [row.account_id, row]));
    return flow.settings.accountIds.map((id) => {
      const row = situation.get(id), account = known.get(id);
      const username = (row?.username ?? account?.username ?? "").replace(/^@/, "");
      return { id, username, name: username ? `@${username}` : "conta removida", photo: account?.avatar_url, row };
    }).sort((a, b) => Number((a.row?.state ?? "ready") === "ready") - Number((b.row?.state ?? "ready") === "ready") || a.username.localeCompare(b.username));
  }, [flow.settings.accountIds, accounts, rows]);
  const term = plain(search);
  const visible = members.filter((member) => !term || plain(member.username).includes(term));
  const leaving = members.filter((member) => chosen.includes(member.id));
  const withProblem = members.filter((member) => member.row && !["ready", "waiting"].includes(member.row.state));
  const theirPosts = leaving.reduce((sum, member) => sum + (member.row?.pending ?? 0), 0);
  const nobodyLeft = leaving.length === members.length;
  const split = cfg.distribution === "split";

  // Rhythm
  const rhythm = useRhythm(cfg);
  const [repeat, setRepeat] = useState(cfg.repeat === "loop" ? "loop" as const : "once" as const);
  let next: NonNullable<FlowEdit["rhythm"]> | null = null;
  try { next = rhythm.read(); } catch { /* The field already says what is wrong. */ }
  const newRhythm = !!next && !same(next, rhythmOf(cfg));
  const zone = next?.schedule === "slots" ? next.timeZone : undefined;
  const waiting = rows?.reduce((sum, row) => sum + row.pending, 0) ?? 0;
  const first = newRhythm && next && rows?.some((row) => row.pending) ? firstPosts(next, rows, cfg.startAt)[0] : undefined;

  // Videos that perform
  const [favor, setFavor] = useState<FavorChoice>(() => ({ on: !!cfg.favor, rules: cfg.favorRules ?? {} }));
  const newFavor = favor.on !== !!cfg.favor || !same(Object.entries(favor.rules).sort(), Object.entries(cfg.favorRules ?? {}).sort());
  const allStopped = favor.on && cfg.mediaIds.every((id) => favor.rules[id] === "stop");

  // Name and texts
  const [name, setName] = useState(initial.name);
  const [caption, setCaption] = useState(cfg.caption);
  const [variations, setVariations] = useState(cfg.variations.join(SEPARATOR));
  const newTexts = cfg.kind === "posts" && (caption !== cfg.caption || !same(parts(variations), parts(cfg.variations.join(SEPARATOR))));

  const changes: FlowEdit = {
    ...(name.trim() && name.trim() !== initial.name && { name: name.trim() }),
    ...(newRhythm && { rhythm: next! }),
    ...(repeat !== (cfg.repeat ?? "once") && { repeat }),
    ...(newFavor && { favor }),
    ...(newTexts && { texts: { caption, variations: parts(variations) } }),
  };
  const dirty = Object.keys(changes).length > 0;

  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível salvar. Tente novamente.");
    } finally {
      // The answer may have been lost after the change was saved: show what is true now.
      onChanged();
      lock.current = false;
      setSaving(false);
    }
  }
  const remove = () => run(async () => {
    const result = await removeFlowAccounts(flow.id, leaving.map((member) => member.id));
    setChosen([]);
    setAsking(false);
    toast.success([`${count(result.removed, "conta retirada", "contas retiradas")}.`,
      result.moved ? `${count(result.moved, "vídeo passou", "vídeos passaram")} para as outras contas.` : "",
      result.cancelled ? `${count(result.cancelled, "postagem cancelada", "postagens canceladas")}.` : ""].filter(Boolean).join(" "));
  });
  const save = () => run(async () => {
    const result = await editFlow(flow.id, changes);
    toast.success(["Fluxo atualizado.",
      result.retimed ? `${count(result.retimed, "postagem mudou", "postagens mudaram")} de horário.${result.next_at ? ` Próxima: ${flowMoment(result.next_at, zone)}.` : ""}` : "",
      result.rewritten ? `Legenda trocada em ${count(result.rewritten, "postagem", "postagens")} da fila.` : ""].filter(Boolean).join(" "));
    onClose();
  });

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !lock.current) onClose(); }}>
      <DialogContent className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Editar fluxo</DialogTitle>
          <DialogDescription className="break-words">{initial.name || "Campanha sem nome"}</DialogDescription>
        </DialogHeader>

        <div className="ig-segmented-full ef-tabs" role="group" aria-label="O que editar">
          {([["accounts", `Contas (${members.length})`], ["rhythm", "Horários"], ...(cfg.kind === "posts" ? [["videos", "Vídeos"] as const] : []), ["texts", cfg.kind === "posts" ? "Textos" : "Nome"]] as const).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={tab === id} disabled={saving} onClick={() => { setTab(id); setError(""); }}>{label}</button>
          ))}
        </div>

        {tab === "accounts" && (
          <>
            {members.length > 8 && (
              <label className="fa-search">
                <Search size={14} aria-hidden="true" />
                <Input type="search" aria-label="Buscar conta" placeholder="Buscar conta" value={search} onChange={(event) => setSearch(event.target.value)} />
              </label>
            )}
            <div className="fa-toolbar">
              <span>{health.isError && !rows ? "Não foi possível ver a situação das contas agora." : "Marque quem deve sair do fluxo"}</span>
              {withProblem.length > 0 && withProblem.length < members.length && (
                <button type="button" className="ig-ghost-action" disabled={saving} onClick={() => { setChosen(withProblem.map((member) => member.id)); setAsking(false); }}>
                  Marcar com problema ({withProblem.length})
                </button>
              )}
              <button type="button" className="ig-ghost-action" disabled={saving} onClick={onAddAccounts}><UserPlus size={13} aria-hidden="true" /> Adicionar</button>
            </div>
            <div className="fa-list ef-members">
              <div className="fa-accounts">
                {visible.map(({ id, name: label, username, photo, row }) => (
                  <label key={id}>
                    <input type="checkbox" aria-label={label} checked={chosen.includes(id)} disabled={saving}
                      onChange={(event) => {
                        const { checked } = event.target;
                        setAsking(false);
                        setChosen((previous) => checked ? [...previous, id] : previous.filter((other) => other !== id));
                      }} />
                    <InstagramAccountAvatar username={username || "?"} url={photo} />
                    <span>
                      <b>{label}</b>
                      {row && <small>
                        {row.state !== "ready" && <em>{problems[row.state]}</em>}
                        {row.pending ? `${row.pending.toLocaleString("pt-BR")} na fila` : "nada na fila"}
                        {row.state === "ready" && row.next_base && flow.state !== "paused" && ` · próxima ${flowMoment(row.next_base, cfg.schedule === "slots" ? cfg.timeZone : undefined)}`}
                      </small>}
                    </span>
                  </label>
                ))}
              </div>
              {!visible.length && <p className="fa-note">Nenhuma conta com esse nome.</p>}
            </div>
          </>
        )}

        {tab === "rhythm" && (
          <div className="ef-section">
            <RhythmFields id="edit" rhythm={rhythm} accountIds={flow.settings.accountIds} />
            <fieldset disabled={saving} className="ig-check-list border-0 p-0 m-0">
              <legend className="sr-only">Repetição e descanso</legend>
              <label className="ig-check-row">
                <input type="checkbox" checked={repeat === "loop"} onChange={(event) => setRepeat(event.target.checked ? "loop" : "once")} />
                <span>Repetir campanha em loop</span>
              </label>
              <RestFields id="edit" rhythm={rhythm} />
            </fieldset>
          </div>
        )}

        {tab === "videos" && (
          <FlowVideos flow={initial} library={library} value={favor} loop={repeat === "loop"} disabled={saving} onChange={setFavor} />
        )}

        {tab === "texts" && (
          <div className="ef-section">
            <div>
              <Label htmlFor="edit-name" className="text-xs text-muted-foreground">Nome do fluxo</Label>
              <Input id="edit-name" maxLength={120} value={name} disabled={saving} onChange={(event) => setName(event.target.value)} className="mt-1 text-sm" />
            </div>
            {cfg.kind === "posts" && (
              <>
                <div>
                  <Label htmlFor="edit-caption" className="text-xs text-muted-foreground">Legenda do fluxo</Label>
                  <Textarea id="edit-caption" rows={4} maxLength={2200} value={caption} disabled={saving} onChange={(event) => setCaption(event.target.value)} className="mt-1 text-sm" />
                </div>
                <div>
                  <Label htmlFor="edit-variations" className="text-xs text-muted-foreground">Variações, separadas por uma linha com --- (opcional)</Label>
                  <Textarea id="edit-variations" rows={3} value={variations} disabled={saving} onChange={(event) => setVariations(event.target.value)} className="mt-1 text-sm" />
                </div>
                <p className="fa-note">
                  {parts(variations).length ? "Com variações, elas se alternam no lugar da legenda. " : ""}
                  Vale também para o que já está na fila. Vídeos com legenda própria ou da pasta continuam com a deles.
                </p>
              </>
            )}
          </div>
        )}

        <div className="fa-footer">
          {tab === "accounts" ? (
            <>
              {asking && leaving.length > 0 && (
                <p className="fa-summary" role="alert">
                  <strong>Retirar {count(leaving.length, "conta", "contas")}?</strong>{" "}
                  {theirPosts === 0 ? "Elas não têm nada na fila deste fluxo."
                    : split ? `${count(theirPosts, "vídeo delas passa", "vídeos delas passam")} para o fim da fila das contas que ficam.`
                      : `${count(theirPosts, "postagem que ainda sairia é cancelada", "postagens que ainda sairiam são canceladas")}.`}
                  {" "}O que já foi publicado continua no Instagram, e as contas continuam conectadas ao site.
                </p>
              )}
              {nobodyLeft && leaving.length > 0 && <p className="fa-note" role="status">O fluxo precisa de pelo menos uma conta. Para parar tudo, pause ou cancele o fluxo.</p>}
            </>
          ) : first !== undefined ? (
            <p className="fa-summary" role="status">
              {count(waiting, "postagem da fila passa", "postagens da fila passam")} para o novo ritmo, na mesma ordem.{" "}
              {flow.state === "paused" ? "Elas começam quando você retomar o fluxo."
                : <>Próxima: <strong>{flowMoment(new Date(first).toISOString(), zone)}</strong>, com 1 a 15 minutos de sorteio.</>}
            </p>
          ) : null}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="fa-actions">
            {tab === "accounts" ? (
              asking ? <>
                <Button variant="outline" disabled={saving} onClick={() => setAsking(false)}>Voltar</Button>
                <Button variant="destructive" disabled={saving || !leaving.length || nobodyLeft} onClick={() => void remove()}>{saving ? "Retirando…" : `Retirar ${count(leaving.length, "conta", "contas")}`}</Button>
              </> : <>
                <Button variant="outline" disabled={saving} onClick={onClose}>Fechar</Button>
                <Button disabled={saving || !leaving.length || nobodyLeft} onClick={() => setAsking(true)}>{leaving.length ? `Retirar ${leaving.length} do fluxo` : "Retirar do fluxo"}</Button>
              </>
            ) : <>
              <Button variant="outline" disabled={saving} onClick={onClose}>Cancelar</Button>
              <Button disabled={saving || !dirty || rhythm.invalid || allStopped || !name.trim()} onClick={() => void save()}>{saving ? "Salvando…" : "Salvar"}</Button>
            </>}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
