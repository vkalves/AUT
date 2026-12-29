import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { adminRequest, type ManagedUser } from "./api";

type ApprovalAccount = Pick<ManagedUser, "id" | "email" | "display_name" | "account_status" | "is_admin">;
const labels = { pending: "Aguardando aprovação", approved: "Aprovado", rejected: "Rejeitado", suspended: "Acesso suspenso" };
const plural = (n: number, one: string, many: string) => `${n.toLocaleString("pt-BR")} ${n === 1 ? one : many}`;
export function AccountDecision({ user, onSaved }: { user: ApprovalAccount; onSaved: () => void }) {
  const [confirmation, setConfirmation] = useState(false);
  const decision = useMutation({
    mutationFn: (status: "approved" | "rejected") => adminRequest("approve_account", { user_id: user.id, status }),
    onSuccess: () => { setConfirmation(false); onSaved(); },
  });
  return <section aria-label={`Aprovação de ${user.email || user.display_name}`}>
    {user.account_status !== "approved" && <p>Cadastro: <strong>{labels[user.account_status] || "Status indisponível"}</strong></p>}
    {!user.is_admin && ["pending", "rejected"].includes(user.account_status) && <div className="admin-permissions">
      <button className="button button-primary" disabled={decision.isPending} onClick={() => decision.mutate("approved")}>Aprovar conta</button>
      {user.account_status === "pending" && (confirmation ? <><span>Rejeitar o cadastro de {user.email || user.display_name}?</span><button className="button button-secondary" disabled={decision.isPending} onClick={() => decision.mutate("rejected")}>Confirmar rejeição</button><button className="button button-secondary" disabled={decision.isPending} onClick={() => setConfirmation(false)}>Cancelar</button></> : <button className="button button-secondary" disabled={decision.isPending} onClick={() => setConfirmation(true)}>Rejeitar conta</button>)}
    </div>}
    {decision.isError && <p role="alert">{decision.error.message}</p>}
    {decision.isSuccess && <p role="status">Decisão salva.</p>}
  </section>;
}

/** Blocks someone already approved, and gives the access back. */
export function AccountSuspension({ user, onSaved }: { user: ApprovalAccount; onSaved: () => void }) {
  const [confirmation, setConfirmation] = useState(false);
  const change = useMutation({
    mutationFn: (suspended: boolean) => adminRequest<{ flows?: number; posts?: number }>("suspend_account", { user_id: user.id, suspended }),
    onSuccess: () => { setConfirmation(false); onSaved(); },
  });
  const suspended = user.account_status === "suspended";
  if (user.is_admin || !suspended && user.account_status !== "approved") return null;
  const name = user.display_name || user.email;
  const flows = change.data?.flows ?? 0, posts = change.data?.posts ?? 0;
  return <section className="admin-suspension" aria-label={`Acesso de ${name}`}>
    {suspended ? <div className="admin-permissions">
      <button className="button button-primary" disabled={change.isPending} onClick={() => change.mutate(false)}>{change.isPending ? "Salvando…" : "Devolver acesso"}</button>
    </div> : confirmation ? <>
      <p>Suspender <strong>{name}</strong>? A pessoa sai do site agora, os fluxos dela param e os posts agendados ficam segurados. As contas dela também param nos fluxos de outras pessoas. Nada é apagado, e você pode devolver o acesso depois.</p>
      <div className="admin-permissions">
        <button className="button button-danger" disabled={change.isPending} onClick={() => change.mutate(true)}>{change.isPending ? "Suspendendo…" : "Confirmar suspensão"}</button>
        <button className="button button-secondary" disabled={change.isPending} onClick={() => setConfirmation(false)}>Cancelar</button>
      </div>
    </> : <button className="link" onClick={() => setConfirmation(true)}>Suspender acesso</button>}
    {change.isError && <p role="alert">{change.error.message}</p>}
    {change.isSuccess && <p role="status">{change.variables
      ? `Acesso suspenso. ${plural(flows, "fluxo parado", "fluxos parados")} e ${plural(posts, "post segurado", "posts segurados")}.`
      : `Acesso devolvido. ${flows ? `${plural(flows, "fluxo continua parado", "fluxos continuam parados")} até a pessoa retomar.` : "Nenhum fluxo estava parado."}`}</p>}
  </section>;
}

export function AccountApprovals({ onSaved }: { onSaved: () => void }) {
  const [page, setPage] = useState(1);
  const queue = useQuery({
    queryKey: ["avanca-pending-accounts", page],
    queryFn: () => adminRequest<{ users: ApprovalAccount[]; total: number }>("pending_accounts", { page }),
    retry: false,
    refetchInterval: 30_000,
  });
  return <section className="panel admin-approvals" aria-label="Aprovação de novos cadastros">
    <h2>Novos cadastros {queue.data && <span>{queue.data.total > 0 ? `${queue.data.total} aguardando` : "nenhum aguardando"}</span>}</h2>
    {queue.isPending && <p role="status">Carregando cadastros pendentes…</p>}
    {queue.isError && <><p role="alert">{queue.error.message}</p><button className="button button-secondary" onClick={() => void queue.refetch()}>Tentar novamente</button></>}
    {queue.data && <>{queue.data.users?.map(user => <article className="admin-user" key={user.id}><h3>{user.display_name || user.email}</h3><p>{user.email}</p><AccountDecision user={user} onSaved={onSaved} /></article>)}
      {queue.data.total > 50 && <nav className="admin-pagination" aria-label="Páginas de cadastros pendentes"><button className="button button-secondary" disabled={page === 1 || queue.isFetching} onClick={() => setPage(p => p - 1)}>Anteriores</button><span>Página {page}</span><button className="button button-secondary" disabled={page * 50 >= queue.data.total || queue.isFetching} onClick={() => setPage(p => p + 1)}>Próximos</button></nav>}
    </>}
  </section>;
}
