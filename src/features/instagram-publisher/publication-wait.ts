import type { Post } from "./model";
import type { Flow } from "./flows-api";
import type { Connection } from "./api";
/** What a publication says when nothing is in its way. */
export const ON_TIME = "Pronto para o horário agendado.";
const FAILURES: Record<string, string> = {
  meta_25: "O Instagram restringiu esta conta. Abra o app nela e resolva o aviso.",
  account_restricted: "O Instagram restringiu esta conta. Abra o app nela e resolva o aviso.",
  container_ERROR: "O Instagram não conseguiu processar este vídeo.",
  media_processing_timeout: "O Instagram demorou demais para processar este vídeo.",
  meta_10: "Falta permissão para publicar nesta conta. Reconecte a conta.",
  meta_200: "Falta permissão para publicar nesta conta. Reconecte a conta.",
  meta_190: "O acesso desta conta venceu. Reconecte a conta.",
  not_on_profile: "O Instagram não confirmou, e o post não está no perfil. Pode enviar de novo.",
  media_unavailable: "O arquivo deste post não está mais guardado.",
  meta_100: "O Instagram não aceitou este post ou não encontrou a conta.",
};

export function publicationWait(post: Post, flow?: Pick<Flow, "state" | "last_error">, connection?: Connection, now = Date.now()): string {
  if (post.status === "published") return `${post.format} publicado pela Meta.`;
  if (post.status === "uncertain") return FAILURES[post.error_code ?? ""] ?? "O Instagram não confirmou se este post saiu.";
  if (post.status === "processing") return "Preparando mídia e aguardando a Meta.";
  if (post.status === "scheduled") {
    if (connection?.reconnect_required) return "Reconecte a conta para continuar a publicação.";
    if (connection?.paused) return "Conta pausada. Retome a conta para continuar.";
    if (flow?.state === "paused") return flow.last_error === "no_available_accounts" ? "Fluxo aguardando uma conta disponível." : "Fluxo pausado. Retome o fluxo para publicar.";
    if (flow?.state === "stopped") return "Fluxo encerrado.";
    if (post.error_code === "account_restricted") return "A Meta não está aceitando postagens desta conta. Abra o Instagram nela e resolva o aviso; o vídeo continua na fila.";
    if (post.error_code === "publishing_quota_wait") return "Limite temporário da Meta. Nova tentativa automática.";
    // Before its time, next_attempt_at is only the first attempt: nothing failed yet.
    const due = !post.scheduled_at || Date.parse(post.scheduled_at) <= now;
    if (due && post.next_attempt_at && Date.parse(post.next_attempt_at) > now) return "Aguardando nova tentativa automática.";
    if (post.error_code) return "Falha temporária. Aguardando nova tentativa automática.";
    if (post.scheduled_at && Date.parse(post.scheduled_at) < now - 120_000) return "Horário atingido. Aguardando a fila e o intervalo da conta.";
    return ON_TIME;
  }
  if (post.status === "cancelled") {
    if (post.error_code === "account_disconnected") return "Cancelado: conta desconectada.";
    if (post.error_code === "flow_access_revoked") return "Cancelado: acesso ao fluxo removido.";
    if (post.error_code === "removed_from_flow") return "Cancelada: a conta foi retirada do fluxo.";
    if (post.error_code === "account_suspended") return "Cancelada: o horário passou com o acesso suspenso.";
    if (post.error_code === "flow_entry_skipped") return "Pulada ao entrar no fluxo.";
    if (post.error_code === "sent_again") return "Repetida: o mesmo vídeo foi reenviado em outro post.";
    if (post.error_code === "media_skipped_after_error") return "Pulada após falha anterior nesta mídia.";
    return "Publicação cancelada.";
  }
  if (post.error_code) return FAILURES[post.error_code] ?? `O Instagram recusou este post (código ${post.error_code}).`;
  return "Rascunho ainda não agendado.";
}
