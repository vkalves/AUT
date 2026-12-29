import AuthLayout from "@/components/layout/AuthLayout";
import type { ReactNode } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { useAdministrationAccess } from "./api";

export function AccountApprovalGate({ children }: { children: ReactNode }) {
  const access = useAdministrationAccess({ poll: true });
  const { signOut } = useAuth();
  if (access.isPending) return <p role="status">{access.failureCount
    ? "Tentando verificar seu acesso novamente…"
    : "Verificando aprovação da conta…"}</p>;
  // The server checks the approval again on every request, so a check without an answer
  // must not take the page, and what was typed in it, from someone already approved.
  const unanswered = access.isError && "temporary" in access.error && access.data?.account_status === "approved";
  if (access.isError && !unanswered) {
    return (
      <AuthLayout>
        <h2>Não foi possível verificar seu acesso</h2>
        <p className="auth-card-description" role="alert">{access.error.message}</p>
        <div className="auth-form">
          <button className="auth-submit" disabled={access.isFetching} onClick={() => void access.refetch()}>
            {access.isFetching ? "Verificando…" : "Tentar novamente"}
          </button>
          <button className="auth-text-button" onClick={() => void signOut()}>Sair</button>
        </div>
      </AuthLayout>
    );
  }
  if (access.data?.account_status !== "approved") {
    const [title, text] = {
      rejected: ["Cadastro não aprovado", "Seu cadastro não foi aprovado pela administração. Entre em contato com o responsável pelo site."],
      suspended: ["Acesso suspenso", "A administração suspendeu seu acesso e suas publicações estão paradas. Suas contas, fluxos e mídias continuam guardados. Entre em contato com o responsável pelo site."],
    }[access.data?.account_status as string] ?? ["Aguardando aprovação", "Recebemos seu cadastro. Um administrador precisa aprovar sua conta para liberar o acesso."];
    return (
      <AuthLayout>
        <h2>{title}</h2>
        <p className="auth-card-description">{text}</p>
        <div className="auth-form">
          <button className="auth-submit" disabled={access.isFetching} onClick={() => void access.refetch()}>Verificar novamente</button>
          <button className="auth-text-button" onClick={() => void signOut()}>Sair</button>
        </div>
      </AuthLayout>
    );
  }
  return children;
}
