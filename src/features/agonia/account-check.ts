export type AccountProblem = { id: string; username: string; reason: string; reconnect: boolean };
export type CheckResult = { total: number; problems: AccountProblem[] };

export const REFUSED = "O Instagram está recusando os posts. Abra o app na conta e resolva o aviso.";

/** What to tell about an account that did not pass the check, from the server's answer. */
export function checkReason(error: unknown): Pick<AccountProblem, "reason" | "reconnect"> {
  const code = String((error as { code?: string } | null)?.code ?? "");
  const meta = code.startsWith("meta_") ? Number(code.slice(5)) : NaN;
  if ([190, 102].includes(meta) || code === "credential_missing") return { reason: "O acesso venceu. Reconecte a conta.", reconnect: true };
  if (meta === 10 || (meta >= 200 && meta <= 299)) return { reason: "Falta permissão para publicar. Reconecte a conta.", reconnect: true };
  if (meta === 100) return { reason: "O Instagram não encontrou este perfil. Confira no app se a conta ainda existe.", reconnect: false };
  if ([25, 368].includes(meta)) return { reason: REFUSED, reconnect: false };
  // Network, Meta's own limit: says nothing about the account.
  return { reason: "Não deu para verificar agora. Tente de novo daqui a pouco.", reconnect: false };
}
