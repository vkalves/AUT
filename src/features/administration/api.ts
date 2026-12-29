import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";

export interface UserAccess {
  account_status: "pending" | "approved" | "rejected" | "suspended";
  is_admin: boolean;
  connected_accounts: number;
  connection_allowed: boolean;
  max_accounts: number | null;
  storage_limit_bytes: number | null;
  storage_used_bytes: number;
}
export interface ManagedUser extends UserAccess {
  id: string;
  email: string | null;
  display_name: string;
  created_at: string;
  updated_at: string | null;
}
export interface UserDirectory {
  users: ManagedUser[];
  total: number;
  summary: { users: number; accounts: number; blocked: number };
}
const messages: Record<string, string> = {
  account_not_pending: "Este cadastro já foi analisado. Atualize a lista.",
  cannot_suspend_admin: "Um administrador não pode ser suspenso.",
  invalid_request: "O servidor ainda está recebendo esta novidade. Tente de novo em alguns minutos.",
  invalid_approval: "Escolha aprovar ou rejeitar a conta.",
  unauthorized: "Entre novamente para continuar.",
  forbidden: "Esta área é exclusiva de administradores.",
  invalid_limit: "Informe um limite inteiro entre 0 e 10.000 ou escolha Sem limite.",
  invalid_storage_limit: "Informe um espaço entre 0 e 10.000 GB.",
  admin_storage_unlimited: "Administradores têm armazenamento sem limite.",
  user_not_found: "Este usuário não está mais cadastrado.",
};
export async function adminRequest<T>(action: string, values: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke("app-admin", { body: { action, ...values } });
  if (error) {
    let code = "";
    try { code = (await error.context?.json())?.error; } catch { /* connection failure */ }
    throw new Error(messages[code] || "Não foi possível carregar ou salvar as permissões. Tente novamente.");
  }
  if (data?.error) throw new Error(messages[data.error] || "Não foi possível concluir a solicitação.");
  return data;
}
/** The check got no answer. It says nothing about the account. */
class TemporaryAccessError extends Error { readonly temporary = true; }

// Keep retries local to this read. Administrative mutations must never be replayed.
async function checkAccess(): Promise<UserAccess> {
  const { data, error } = await supabase.functions.invoke<UserAccess & { error?: string }>("app-admin", {
    body: { action: "access" },
    timeout: 10_000,
  });
  const status = error?.context?.status ?? error?.status;
  let code = data?.error;
  if (error?.context) {
    try { code = (await error.context.json())?.error; } catch { /* Gateway responses may be plain text. */ }
  }
  if (status === 401 || code === "unauthorized") {
    throw new Error("Sua sessão não foi aceita. Saia e entre novamente.");
  }
  if (status === 403 || code === "forbidden") {
    throw new Error("Acesso negado. Verifique sua conta com a administração.");
  }
  if (error || code) {
    if (status === 429) throw new TemporaryAccessError("Muitas verificações de acesso. Aguarde alguns segundos.");
    if (status === 408 || status >= 500 || error?.name === "FunctionsFetchError") {
      throw new TemporaryAccessError("O serviço de acesso está temporariamente indisponível. Verifique sua conexão e tente novamente.");
    }
    throw new Error("Não foi possível consultar as permissões desta conta.");
  }
  if (!data || !["approved", "pending", "rejected", "suspended"].includes(data.account_status)) {
    throw new Error("O servidor não confirmou a situação da conta. Tente novamente.");
  }
  return data;
}

export function useAdministrationAccess({ poll = false } = {}) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["avanca-access", user?.id],
    queryFn: checkAccess,
    enabled: !!user,
    staleTime: 20_000,
    gcTime: 0,
    // Only the gate owns the timer. Layout and page consumers share its result.
    refetchInterval: poll ? 30_000 : false,
    networkMode: "always",
    refetchOnReconnect: true,
    retry: (failures, error) => error instanceof TemporaryAccessError && failures < 3,
    retryDelay: attempt => 1_000 * 2 ** attempt,
  });
}
