import { Link } from "react-router-dom";
import type { UnsentPost } from "./send-posts";

export interface Unsent { sent: number; items: UnsentPost[] }

const SHOWN = 12;

/** What was not scheduled, why, and a retry that sends only that. */
export function UnsentPosts({ unsent, accounts, busy, onRetry, onDismiss }: {
  unsent: Unsent; accounts: Map<string, string>; busy: boolean; onRetry: () => void; onDismiss: () => void;
}) {
  const reasons = new Map<string, Set<string>>();
  for (const { post, reason } of unsent.items) {
    const name = accounts.get(post.account_id);
    reasons.set(reason, (reasons.get(reason) ?? new Set()).add(name ? `@${name}` : "conta removida"));
  }
  const total = unsent.sent + unsent.items.length;
  return (
    <section className="panel unsent-posts" role="alert">
      <h2 className="panel-title">{unsent.items.length} de {total} {total === 1 ? "post" : "posts"} não {unsent.items.length === 1 ? "foi agendado" : "foram agendados"}</h2>
      <p>{unsent.sent > 0 && "Os outros já estão na fila. "}Tentar de novo envia só o que faltou, sem repetir nenhum.</p>
      <ul>
        {[...reasons].map(([reason, names]) => (
          <li key={reason}>
            <strong>{reason}</strong>{" "}
            {[...names].slice(0, SHOWN).join(", ")}{names.size > SHOWN && ` e mais ${names.size - SHOWN}`}
          </li>
        ))}
      </ul>
      <div className="unsent-actions">
        <button type="button" className="button button-primary" disabled={busy} onClick={onRetry}>{busy ? "Enviando…" : "Tentar de novo"}</button>
        {unsent.items.some((item) => item.reconnect) && <Link className="button button-secondary" to="/avanca/conectar">Reconectar conta</Link>}
        <button type="button" className="ig-accounts-text-button" disabled={busy} onClick={onDismiss}>Fechar aviso</button>
      </div>
    </section>
  );
}
