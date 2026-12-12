import { useMemo, useState, type FormEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  groupAccountsByFolder,
  loadAccountFolders,
  loadAccountMeta,
} from "@/features/agonia/schedule";
import { publisherRequest } from "./api";

type SharedAccount = { flow_id: string; flow_name: string; account_id: string; username: string };
type FlowParticipant = { account_id: string; username: string };
type Invitation = {
  name: string;
  trial_reels?: boolean;
  remaining_slots?: number;
  accounts: { id: string; username: string }[];
};
type AcceptResult = { added?: number; queued?: number };
type Target = { id: string; name: string };

async function copyText(value: string) {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall through to legacy selection copy.
    }
  }
  const textarea = document.createElement("textarea");
  textarea.value = value;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand?.("copy") ?? false;
  document.body.removeChild(textarea);
  if (!copied) {
    throw new Error("Não foi possível copiar o código automaticamente. Selecione e copie manualmente.");
  }
}

export function FlowSharingDialog({ target, userId, onClose, onChanged }: {
  target: Target | null;
  userId: string;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [code, setCode] = useState("");
  const [invitation, setInvitation] = useState<Invitation | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const accountMeta = useMemo(() => loadAccountMeta(userId), [userId]);
  const accountFolders = useMemo(() => loadAccountFolders(userId), [userId]);
  const invitationGroups = useMemo(
    () =>
      groupAccountsByFolder(
        invitation?.accounts ?? [],
        accountMeta,
        accountFolders,
      ),
    [invitation?.accounts, accountMeta, accountFolders],
  );
  const shares = useQuery({
    queryKey: ["ig-shared-flow-accounts", userId],
    queryFn: () => publisherRequest<SharedAccount[]>("list_shared_flow_accounts"),
    enabled: !target,
  });
  const participants = useQuery({
    queryKey: ["ig-flow-participants", userId, target?.id],
    queryFn: () => publisherRequest<FlowParticipant[]>("list_flow_participants", { id: target!.id }),
    enabled: Boolean(target),
  });

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível atualizar o compartilhamento.");
    } finally {
      setBusy(false);
    }
  }

  function findFlow(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = code.trim();
    if (!trimmed) {
      setError("Informe o código do fluxo.");
      return;
    }
    void perform(async () => {
      setSelected([]);
      setInvitation(null);
      const flow = await publisherRequest<Invitation>("preview_flow_invite", { code: trimmed });
      setInvitation(flow);
    });
  }

  const remainingSlots = invitation?.remaining_slots;
  const exceedsCapacity =
    typeof remainingSlots === "number" && selected.length > remainingSlots;

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{target ? "Compartilhar fluxo" : "Participar de um fluxo"}</DialogTitle>
          <DialogDescription>
            {target
              ? "Envie o código para a pessoa escolher quais perfis o fluxo pode usar."
              : "Use um código de convite para liberar suas contas de Instagram em outro fluxo."}
          </DialogDescription>
        </DialogHeader>
        {target ? (
          <>
            <p className="text-sm font-medium">{target.name}</p>
            {code ? (
              <div className="space-y-2">
                <Label htmlFor="shared-flow-code">Código do fluxo</Label>
                <Input id="shared-flow-code" readOnly value={code} onFocus={(event) => event.target.select()} />
                <p className="text-xs text-muted-foreground">O código vale por 24 horas. Gerar outro substitui o anterior.</p>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => void perform(async () => {
                    await copyText(code);
                    setMessage("Código copiado.");
                  })}>Copiar código</Button>
                  <Button variant="outline" disabled={busy} onClick={() => void perform(async () => {
                    const result = await publisherRequest<{ code: string }>("create_flow_invite", { id: target.id });
                    setCode(result.code);
                    setMessage("Novo código gerado. O anterior foi invalidado.");
                  })}>Gerar novo código</Button>
                </div>
              </div>
            ) : (
              <Button disabled={busy} onClick={() => void perform(async () => {
                const result = await publisherRequest<{ code: string }>("create_flow_invite", { id: target.id });
                setCode(result.code);
              })}>Gerar código</Button>
            )}
            {!!participants.data?.length && (
              <div className="max-h-44 space-y-2 overflow-y-auto border-t border-border pt-3">
                <h3 className="text-sm font-medium">Contas participantes ({participants.data.length})</h3>
                {participants.data.map((participant) => (
                  <div key={participant.account_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="break-all">@{participant.username}</span>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => {
                      await publisherRequest("revoke_shared_flow_account", {
                        id: target.id,
                        account_id: participant.account_id,
                      });
                      setMessage(`@${participant.username} removida do fluxo.`);
                      void participants.refetch();
                      onChanged();
                    })}>Remover conta</Button>
                  </div>
                ))}
              </div>
            )}
            {participants.isError && (
              <Button size="sm" variant="outline" onClick={() => void participants.refetch()}>
                Tentar carregar participantes novamente
              </Button>
            )}
          </>
        ) : (
          <>
            <form className="space-y-2" onSubmit={findFlow}>
              <Label htmlFor="join-flow-code">Código do fluxo</Label>
              <Input id="join-flow-code" required value={code} autoComplete="off" onChange={(event) => {
                setCode(event.target.value);
                setInvitation(null);
                setSelected([]);
              }} />
              <Button type="submit" disabled={busy}>Buscar fluxo</Button>
            </form>
            {invitation && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="text-sm font-medium">{invitation.name}</p>
                  {invitation.trial_reels && (
                    <span className="rounded-full border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      Reels Teste (+200 seguidores)
                    </span>
                  )}
                </div>
                {typeof remainingSlots === "number" && remainingSlots === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    Este fluxo já atingiu o limite máximo de 50 contas conectadas.
                  </p>
                ) : invitation.accounts.length ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      O fluxo poderá publicar nos perfis selecionados conforme a programação definida pelo dono. As contas novas pulam a próxima postagem e começam na seguinte.
                    </p>
                    {typeof remainingSlots === "number" && remainingSlots < invitation.accounts.length && (
                      <p className="text-xs text-muted-foreground">
                        Este fluxo aceita até {remainingSlots} nova(s) conta(s) no momento.
                      </p>
                    )}
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="text-muted-foreground">
                        {selected.length} de {invitation.accounts.length} selecionada(s)
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        className="underline"
                        onClick={() =>
                          setSelected(
                            selected.length === invitation.accounts.length
                              ? []
                              : invitation.accounts.map((a) => a.id),
                          )
                        }
                      >
                        {selected.length === invitation.accounts.length
                          ? "Desmarcar todas"
                          : "Selecionar todas"}
                      </button>
                    </div>
                    <div className="max-h-48 space-y-2.5 overflow-y-auto">
                      {invitationGroups.map((group) => {
                        const groupIds = group.accounts.map((a) => a.id);
                        const selectedInGroup = groupIds.filter((id) =>
                          selected.includes(id),
                        ).length;
                        const allGroupSelected =
                          groupIds.length > 0 &&
                          selectedInGroup === groupIds.length;
                        return (
                          <div
                            key={group.folder || "__unassigned__"}
                            className="space-y-1.5 rounded-lg border border-border p-2.5"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="flex items-center gap-1.5 font-medium">
                                <Folder size={13} aria-hidden="true" />
                                {group.label} ({selectedInGroup}/{groupIds.length})
                              </span>
                              <button
                                type="button"
                                disabled={busy}
                                className="underline"
                                onClick={() =>
                                  setSelected((prev) =>
                                    allGroupSelected
                                      ? prev.filter((id) => !groupIds.includes(id))
                                      : [...new Set([...prev, ...groupIds])],
                                  )
                                }
                              >
                                {allGroupSelected
                                  ? "Desmarcar pasta"
                                  : "Selecionar pasta"}
                              </button>
                            </div>
                            <div className="space-y-1">
                              {group.accounts.map((account) => (
                                <label key={account.id} className="flex items-center gap-2 text-sm">
                                  <input
                                    type="checkbox"
                                    disabled={busy}
                                    checked={selected.includes(account.id)}
                                    onChange={(event) =>
                                      setSelected((previous) =>
                                        event.target.checked
                                          ? [...previous, account.id]
                                          : previous.filter((id) => id !== account.id),
                                      )
                                    }
                                  />
                                  @{account.username}
                                </label>
                              ))}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    {exceedsCapacity && (
                      <p role="alert" className="text-xs text-destructive">
                        Selecione no máximo {remainingSlots} conta(s) para respeitar o limite do fluxo.
                      </p>
                    )}
                    <Button disabled={busy || !selected.length || exceedsCapacity} onClick={() => void perform(async () => {
                      const result = await publisherRequest<AcceptResult>("accept_flow_invite", {
                        code: code.trim(),
                        account_ids: selected,
                      });
                      const added = result?.added ?? selected.length;
                      const queued = result?.queued ?? 0;
                      setSelected([]);
                      setInvitation(null);
                      setCode("");
                      setMessage(
                        queued > 0
                          ? `${added} conta(s) sincronizada(s) com o fluxo (${queued} postagem(ns) na fila).`
                          : `${added} conta(s) sincronizada(s) com o fluxo. As novas postagens entrarão no próximo ciclo.`,
                      );
                      void shares.refetch();
                      onChanged();
                    })}>Autorizar e sincronizar contas</Button>
                  </>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {invitation.trial_reels
                      ? "Você não tem novas contas elegíveis (conectadas e com mais de 200 seguidores) para este fluxo de Reels Teste."
                      : "Você não tem novas contas de Instagram conectadas e disponíveis para este fluxo."}
                  </p>
                )}
              </div>
            )}
            {!!shares.data?.length && (
              <div className="max-h-44 space-y-2 overflow-y-auto">
                <h3 className="text-sm font-medium">Minhas contas compartilhadas</h3>
                {shares.data.map((share) => (
                  <div key={share.flow_id + share.account_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="break-all">{share.flow_name} · @{share.username}</span>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => {
                      await publisherRequest("revoke_shared_flow_account", { id: share.flow_id, account_id: share.account_id });
                      setMessage("Acesso retirado.");
                      void shares.refetch();
                      onChanged();
                    })}>Retirar acesso</Button>
                  </div>
                ))}
              </div>
            )}
            {shares.isError && <Button size="sm" variant="outline" onClick={() => void shares.refetch()}>Tentar carregar compartilhamentos novamente</Button>}
          </>
        )}
        {busy && <p role="status" className="text-sm text-muted-foreground">Aguarde…</p>}
        {message && <p role="status" className="text-sm">{message}</p>}
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </DialogContent>
    </Dialog>
  );
}
