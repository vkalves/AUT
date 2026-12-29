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
import { FlowRequests, useFlowRequests } from "./FlowRequests";

type SharedAccount = { flow_id: string; flow_name: string; account_id: string; username: string };
type FlowParticipant = { account_id: string; username: string };
type Invitation = {
  name: string;
  trial_reels?: boolean;
  accounts: { id: string; username: string }[];
};
type AcceptResult = { added: number; queued: number; requested?: number; refused?: { username: string | null }[] };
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
  const [preview, setPreview] = useState<{ code: string; flow: Invitation } | null>(null);
  const invitation = preview?.code === code.trim() ? preview.flow : null;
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
  const requests = useFlowRequests(userId);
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
    if (busy) return;
    const trimmed = code.trim();
    if (!trimmed) {
      setError("Informe o código do fluxo.");
      return;
    }
    void perform(async () => {
      setSelected([]);
      setPreview(null);
      const flow = await publisherRequest<Invitation>("preview_flow_invite", { code: trimmed });
      setPreview({ code: trimmed, flow });
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{target ? "Compartilhar fluxo" : "Participar de um fluxo"}</DialogTitle>
          <DialogDescription>
            {target
              ? "Envie o código para a pessoa escolher quais perfis o fluxo pode usar. Nada entra sem você aceitar."
              : "Use um código de convite para pedir a entrada das suas contas em outro fluxo."}
          </DialogDescription>
        </DialogHeader>
        {target ? (
          <>
            <p className="text-sm font-medium">{target.name}</p>
            <FlowRequests userId={userId} flowId={target.id} onChanged={() => { void participants.refetch(); onChanged(); }} />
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
                setPreview(null);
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
                {invitation.accounts.length ? (
                  <>
                    <p className="text-sm text-muted-foreground">
                      O dono do fluxo vê o seu nome (ou e-mail) e as contas, e decide se aceita. Depois disso, o fluxo publica nesses perfis nos horários dele.
                    </p>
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
                    <Button disabled={busy || !selected.length} onClick={() => void perform(async () => {
                      if (!preview || preview.code !== code.trim()) return;
                      const result = await publisherRequest<AcceptResult>("accept_flow_invite", {
                        code: preview.code,
                        account_ids: selected,
                      });
                      if (!Number.isInteger(result?.added) || !Number.isInteger(result?.queued))
                        throw new Error("Não foi possível confirmar a sincronização. Confira as contas compartilhadas antes de tentar novamente.");
                      const { added, queued, requested = 0, refused = [] } = result;
                      setSelected([]);
                      setPreview(null);
                      setCode("");
                      // One account with a problem no longer holds back the others.
                      if (refused.length) setError(`Ficaram de fora: ${refused.map((account) => `@${account.username ?? "conta removida"}`).join(", ")}. Verifique a conexão dessas contas e use o código de novo.`);
                      setMessage(
                        requested
                          ? `Pedido enviado com ${requested} conta(s). Elas entram quando o dono do fluxo aceitar.`
                          : !added
                          ? refused.length ? "" : "As contas selecionadas já estavam no fluxo."
                          : queued > 0
                          ? `${added} conta(s) sincronizada(s) com o fluxo (${queued} postagem(ns) na fila).`
                          : `${added} conta(s) sincronizada(s) com o fluxo. Nenhuma postagem entrou na fila agora.`,
                      );
                      void shares.refetch();
                      void requests.refetch();
                      onChanged();
                    })}>Pedir para entrar</Button>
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
            {!!requests.data?.sent.length && (
              <div className="max-h-44 space-y-2 overflow-y-auto">
                <h3 className="text-sm font-medium">Esperando o dono aceitar</h3>
                {requests.data.sent.map((sent) => (
                  <div key={sent.flow_id + sent.account_id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="break-all">{sent.flow_name} · @{sent.username}</span>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => void perform(async () => {
                      await publisherRequest("drop_flow_requests", { id: sent.flow_id, account_ids: [sent.account_id] });
                      setMessage("Pedido retirado.");
                      void requests.refetch();
                    })}>Desistir</Button>
                  </div>
                ))}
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
