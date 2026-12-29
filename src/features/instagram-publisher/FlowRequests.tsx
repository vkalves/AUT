import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { publisherRequest } from "./api";

type Sent = { flow_id: string; flow_name: string; account_id: string; username: string; created_at: string };
type Received = Sent & { person_id: string; person: string | null; followers: number | null };
type Entry = { added: number; queued: number; refused?: { id: string; username: string | null }[] };
const accountsLabel = (n: number) => `${n.toLocaleString("pt-BR")} ${n === 1 ? "conta" : "contas"}`;

/** Who asked to enter this person's flows, and what this person asked. */
export function useFlowRequests(userId: string) {
  return useQuery({
    queryKey: ["ig-flow-requests", userId],
    queryFn: async () => {
      const data = await publisherRequest<{ received?: Received[]; sent?: Sent[] }>("list_flow_requests");
      return { received: data?.received ?? [], sent: data?.sent ?? [] };
    },
    refetchInterval: 60_000,
    // A server that does not know the question yet has no request to show either.
    retry: false,
  });
}

/** The owner's answer. Shows nothing while nobody asked. */
export function FlowRequests({ userId, flowId, onChanged }: { userId: string; flowId?: string; onChanged: () => void }) {
  const cache = useQueryClient();
  const requests = useFlowRequests(userId);
  const [left, setLeft] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const groups = new Map<string, Received[]>();
  for (const request of requests.data?.received ?? []) {
    if (flowId && request.flow_id !== flowId) continue;
    const key = `${request.flow_id}:${request.person_id}`;
    groups.set(key, [...(groups.get(key) ?? []), request]);
  }

  async function answer(key: string, chosen: Received[], accept: boolean) {
    const [{ flow_id, flow_name, person_id }] = chosen;
    const account_ids = chosen.map((request) => request.account_id);
    setBusy(key); setMessage(""); setError("");
    try {
      if (accept) {
        const { added, queued, refused = [] } = await publisherRequest<Entry>("accept_flow_request", { id: flow_id, person_id, account_ids });
        if (added) setMessage(`${accountsLabel(added)} no fluxo ${flow_name}, com ${queued.toLocaleString("pt-BR")} ${queued === 1 ? "post" : "posts"} na fila.`);
        if (refused.length) setError(`Ainda não dá para entrar: ${refused.map((account) => `@${account.username ?? "conta removida"}`).join(", ")}. A pessoa precisa conferir a conexão dessas contas; o pedido continua aqui.`);
        onChanged();
      } else {
        await publisherRequest("drop_flow_requests", { id: flow_id, account_ids });
        setMessage("Pedido recusado. Nenhuma conta entrou.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Não foi possível responder ao pedido.");
    } finally {
      setBusy(null);
    }
    await requests.refetch();
    // The number on the menu comes with the alerts.
    void cache.invalidateQueries({ queryKey: ["instagram-monitor"] });
  }

  if (!groups.size && !message && !error) return null;
  return (
    <section aria-label="Pedidos para entrar no fluxo" className="space-y-3 rounded-lg border border-border bg-card p-4">
      {groups.size > 0 && <h2 className="flex items-center gap-2 text-sm font-semibold"><UserPlus size={15} aria-hidden="true" /> Querem entrar no seu fluxo</h2>}
      {[...groups].map(([key, group]) => {
        const chosen = group.filter((request) => !left.includes(`${request.flow_id}:${request.account_id}`));
        const [{ person, flow_name }] = group;
        return (
          <article key={key} className="space-y-2 border-t border-border pt-3 first-of-type:border-t-0 first-of-type:pt-0">
            <p className="text-sm"><strong className="break-words">{person ?? "Uma pessoa"}</strong> quer colocar {accountsLabel(group.length)} no fluxo <strong className="break-words">{flow_name}</strong>.</p>
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {group.map((request) => {
                const id = `${request.flow_id}:${request.account_id}`;
                return (
                  <li key={id}>
                    <label className="flex items-center gap-2 text-sm">
                      <input type="checkbox" disabled={busy !== null} checked={!left.includes(id)}
                        onChange={(event) => setLeft((previous) => event.target.checked ? previous.filter((item) => item !== id) : [...previous, id])} />
                      <span className="break-all">@{request.username}</span>
                      {request.followers !== null && <span className="shrink-0 text-xs text-muted-foreground">{request.followers.toLocaleString("pt-BR")} seguidores</span>}
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" disabled={busy !== null || !chosen.length} onClick={() => void answer(key, chosen, true)}>
                {busy === key ? "Aguarde…" : `Aceitar${group.length > 1 ? ` ${accountsLabel(chosen.length)}` : ""}`}
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null || !chosen.length} onClick={() => void answer(key, chosen, false)}>Recusar</Button>
            </div>
          </article>
        );
      })}
      {message && <p role="status" className="text-sm">{message}</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
