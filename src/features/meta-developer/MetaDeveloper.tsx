import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, CheckCircle2, Copy, ExternalLink, Instagram, Loader2, MoreHorizontal, Plus, RefreshCw } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useAuth } from "@/contexts/AuthContext";
import { loginRequest } from "@/features/instagram-publisher/login";
import { openBrowserLogin } from "@/features/instagram-publisher/browser-login";
import { MetaAppConfig } from "./MetaAppConfig";
import type { MetaApp, MetaConfig } from "./meta-apps";
import "./meta-developer.css";
const unifiedScopes = ["instagram_basic", "instagram_content_publish", "instagram_manage_insights"];
export default function MetaDeveloper({ onConnected: _onConnected }: { onConnected: (id: string) => Promise<void> }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const queryKey = ["meta-apps", user?.id];
  const config = useQuery({ queryKey, queryFn: () => loginRequest<MetaConfig>("apps"), enabled: !!user, retry: false });
  const apps = config.data?.apps || [];
  const [selectedId, setSelectedId] = useState("");
  const [editing, setEditing] = useState<MetaApp | undefined>();
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState<MetaApp | undefined>();
  const active = apps.find(app => app.id === selectedId && app.active) || apps.find(app => app.active && app.isDefault) || apps.find(app => app.active);
  const callback = config.data?.callback?.startsWith("https://") ? config.data.callback : "";
  function saved(data: MetaConfig) {
    client.setQueryData(queryKey, data); setEditing(undefined); setError("");
    setMessage("App salvo com segurança. A conexão está disponível.");
  }
  async function mutate(action: "toggle_app" | "delete_app" | "set_default_app", app: MetaApp) {
    setPending(app.id); setError(""); setMessage("");
    try {
      const data = await loginRequest<MetaConfig>(action, { id: app.id });
      client.setQueryData(queryKey, data); setDeleting(undefined);
      if (editing?.id === app.id && action === "delete_app") setEditing(undefined);
      setMessage(action === "delete_app" ? "App excluído." : action === "set_default_app" ? "App padrão atualizado. Ele será selecionado ao conectar novas contas." : "Status do app atualizado.");
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível atualizar o app."); }
    finally { setPending(""); }
  }
  async function connect() {
    if (!active) return;
    setPending("connect"); setError(""); setMessage("");
    try {
      await openBrowserLogin(async () => {
        const data = await loginRequest<{ url: string }>("invite", { app_id: active.id });
        const url = new URL(data.url);
        const params = new URLSearchParams(url.hash.slice(1)); params.set("direct", "1");
        url.hash = params.toString(); return url.toString();
      });
    } catch (e) { setError(e instanceof Error ? e.message : "Não foi possível iniciar a conexão."); }
    finally { setPending(""); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(callback); setMessage("Endereço de retorno copiado."); }
    catch { setError("Não foi possível copiar. Selecione o endereço e copie manualmente."); }
  }
  return <section className="meta-connect-page" aria-label="Meta Developer">
    <header className="topbar"><h1 className="page-title">Meta Developer</h1></header>
    {config.isError && <div className="meta-feedback meta-error" role="alert"><span>Não foi possível consultar seus apps.</span><button type="button" className="button button-secondary" onClick={() => void config.refetch()}><RefreshCw size={14} />Tentar novamente</button></div>}
    {error && <p role="alert" className="meta-feedback meta-error">{error}</p>}
    {message && <p role="status" className="meta-feedback meta-success"><CheckCircle2 size={17} />{message}</p>}
    <div className="meta-connect-top">
      <section className="panel meta-connect-hero"><h2>Conectar Instagram</h2>
        <div className="meta-connect-start"><label htmlFor="meta-active-app">App para esta conexão</label>
          <select id="meta-active-app" value={active?.id || ""} onChange={e => setSelectedId(e.target.value)} disabled={!apps.some(a => a.active) || !!pending}>
            {!active && <option value="">Cadastre um app para começar</option>}
            {apps.filter(a => a.active).map(app => <option key={app.id} value={app.id}>{app.name} · {app.configId ? "Login Unificado" : "Instagram Login"}</option>)}
          </select>
          <button type="button" className="button button-primary" disabled={!active || !!pending || config.isFetching} onClick={() => void connect()}>{pending === "connect" ? <Loader2 size={17} className="animate-spin" /> : <Instagram size={17} />}Conectar pelo Instagram</button>
        </div>
        <p className="meta-hint">Exige uma conta profissional. A autorização acontece na tela oficial da Meta.</p>
      </section>
      <section className="panel meta-apps-panel"><div className="panel-header"><h2 className="panel-title">Apps Meta Developer</h2><button type="button" className="icon-button" aria-label="Atualizar apps" title="Atualizar apps" disabled={config.isFetching} onClick={() => void config.refetch()}><RefreshCw size={16} /></button></div>
        {config.isPending && <p role="status" className="meta-hint">Consultando seus apps…</p>}
        <div className="meta-app-list">{apps.map(app => <article key={app.id} className={`meta-app-card ${app.active ? "" : "meta-app-card-disabled"}`}>
          <div className="meta-app-card-main"><strong>{app.name}</strong><span><span>App ID:</span> <code>{app.appId}</code> · {app.configId ? "Login Unificado" : "Instagram Login"}</span></div>
          <div className="meta-app-card-actions">{app.isDefault && <span className="setup-status">Padrão</span>}{!app.active && <span className="setup-status setup-pending">Desativado</span>}<span className="meta-app-account-count">{app.accountCount} {app.accountCount === 1 ? "conta" : "contas"}</span>
            <DropdownMenu>
              <DropdownMenuTrigger asChild><button type="button" className="icon-button" aria-label={`Mais ações de ${app.name}`} title="Mais ações" disabled={!!pending}><MoreHorizontal size={16} /></button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {!app.isDefault && <DropdownMenuItem disabled={!app.active} onSelect={() => void mutate("set_default_app", app)}>Definir como padrão</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => void mutate("toggle_app", app)}>{app.active ? "Desativar" : "Ativar"}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => { setEditing(app); setMessage(""); }}>Editar Config ID</DropdownMenuItem>
                <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => setDeleting(app)}>Excluir app</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </article>)}</div>
        {!config.isPending && !config.isError && !apps.length && <div className="meta-empty"><strong>Seu primeiro app começa aqui</strong><p>Cadastre as credenciais abaixo.</p></div>}
        {deleting && <div className="notice meta-delete-confirm" role="alert"><p>Excluir <strong>{deleting.name}</strong>? As credenciais deste app serão removidas. Apps com contas vinculadas devem ser desativados.</p><button type="button" className="button button-danger" disabled={!!pending} onClick={() => void mutate("delete_app", deleting)}>Confirmar exclusão</button><button type="button" className="button button-secondary" disabled={!!pending} onClick={() => setDeleting(undefined)}>Cancelar</button></div>}
      </section>
    </div>
    {config.data && <details key={editing?.id || (apps.length ? "add" : "first")} className="panel meta-fold" open={!!editing || !apps.length}>
      <summary><Plus size={16} aria-hidden="true" /> {editing ? "Editar app" : "Cadastrar um app"}</summary>
      <div className="meta-callbacks">{["Callback do Login Unificado", "Callback do Instagram Login"].map(label => <div className="meta-callback" key={label}><label htmlFor={label.endsWith("Instagram Login") ? "ig-callback" : "fb-callback"}>{label}</label><div><input id={label.endsWith("Instagram Login") ? "ig-callback" : "fb-callback"} readOnly value={callback} placeholder="Aguardando o endereço do servidor" onFocus={e => e.currentTarget.select()} /><button type="button" className="icon-button" disabled={!callback} aria-label={`Copiar ${label}`} onClick={() => void copy()}><Copy size={15} /></button></div></div>)}</div>
      <MetaAppConfig key={editing?.id || "new"} app={editing} onSaved={saved} onCancel={editing ? () => setEditing(undefined) : undefined} />
    </details>}
    <details className="panel meta-fold meta-steps" aria-label="Tutorial de cadastro da API">
      <summary><BookOpen size={16} aria-hidden="true" /> Como cadastrar sua API</summary>
      <div className="meta-steps-grid"><div className="meta-step"><span>1</span><div><h3>Crie o app na Meta</h3><p>Em <strong>Meus apps → Criar app</strong>, escolha <strong>Gerenciar mensagens e conteúdo no Instagram</strong> e vincule um portfólio empresarial. Abra <strong>Casos de uso → Personalizar → API setup with Unified login</strong>.</p></div></div>
        <div className="meta-step"><span>2</span><div><h3>Configure o login e o retorno</h3><p>Em <strong>Configure your app</strong>, crie uma configuração com acesso ao perfil, publicação e métricas. Em <strong>Redirect URL</strong>, cole exatamente o <strong>Callback do Login Unificado</strong> exibido acima e salve.</p></div></div>
        <div className="meta-step"><span>3</span><div><h3>Cadastre as credenciais no Avança</h3><p>Copie <strong>Meta App ID</strong> e <strong>App Secret</strong> de <strong>Configurações do app → Básico</strong>, e o <strong>Config ID</strong> da configuração criada. Preencha esses três campos e o nome no formulário acima; clique em <strong>Adicionar app Meta</strong>.</p></div></div>
      <div className="meta-step"><span>4</span><div><h3>Libere o perfil e conecte</h3><p>Na Meta, use <strong>Generate access tokens → Add account</strong> para adicionar seu Instagram profissional. Se receber convite, aceite pelo Instagram no computador ou navegador em modo desktop. No Avança, selecione o app salvo e clique em <strong>Conectar pelo Instagram</strong>.</p></div></div></div>
      <div className="meta-guide-footer">
        <div className="meta-permissions"><h3>Permissões do Login Unificado</h3><div>{unifiedScopes.map(scope => <code key={scope}>{scope}</code>)}</div></div>
        <p>Para conectar contas de terceiros, conclua antes as aprovações de <strong>App Review</strong> e <strong>Business Verification</strong> da Meta. Não cole token de acesso nem ID do perfil nos campos de credenciais.</p>
        <a href="https://developers.facebook.com/apps/" target="_blank" rel="noopener noreferrer" className="button button-secondary">Abrir Meta Developer <ExternalLink size={14} /></a>
        <a href="https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started/" target="_blank" rel="noopener noreferrer" className="meta-guide-source">Documentação oficial da Meta</a>
      </div>
    </details>
  </section>;
}
