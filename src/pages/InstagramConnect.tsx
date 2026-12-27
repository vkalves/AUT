import { useEffect, useRef, useState, type MouseEvent } from "react";
import { AVANCA_SITE_ORIGIN } from "../../supabase/functions/_shared/integration-origins";
import { Check, Folder, Instagram, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { collectAllKnownAccountFolders } from "@/features/agonia/schedule";
import { AccountPicker, type AccountChoice } from "@/features/instagram-publisher/AccountPicker";
import { loginRequest } from "@/features/instagram-publisher/login";
import {
  isAuxiliaryPopupWindow,
  notifyOAuthPopupFinished,
  rememberRecentInstagramConnection,
} from "@/features/instagram-publisher/browser-login";
import {
  clearBrowserAuthorization, readBrowserAuthorization, readPendingAuthorization,
  rememberBrowserAuthorization, rememberPendingAuthorization, type BrowserAuthorization,
} from "@/features/instagram-publisher/browser-authorization";

const accountsUrl = `${AVANCA_SITE_ORIGIN}/avanca/instagram`;

type CompletedConnection = {
  username: string;
  account_id?: string;
  folder?: string;
  folders?: string[];
};
type PendingChoice = { selection: string; accounts: AccountChoice[]; folders?: string[] };
type FinishResult = CompletedConnection | PendingChoice;
type RecoveryResult = {
  status: "pending" | "processing" | "selection_required" | "completed" | "restart_required";
  result?: FinishResult;
};
type AssignFolderResult = {
  ok: boolean;
  account_id?: string;
  username?: string;
  folder?: string;
  folders?: string[];
};
type CompletedProof = {
  state: string;
  selection?: string;
  verifier: string;
};

function mergeFolderList(remote?: string[], currentFolder?: string): string[] {
  const local = collectAllKnownAccountFolders();
  return [
    ...new Set(
      [...(remote ?? []), ...local, currentFolder ?? ""]
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  ];
}

async function beginAuthorization(invite: string | null, expectedUsername?: string, popup?: boolean) {
  const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)))
    .map(v => v.toString(16).padStart(2, "0")).join("");
  const result = await loginRequest<{ url: string; state: string }>("start", { invite, verifier });
  rememberBrowserAuthorization(result.state, verifier, expectedUsername, popup);
  window.location.assign(result.url);
}
export default function InstagramConnect() {
  const [params] = useState(() => new URLSearchParams(window.location.hash.slice(1)));
  const [isPopup, setIsPopup] = useState(
    () => params.get("popup") === "1" || isAuxiliaryPopupWindow(),
  );
  const [closeFallback, setCloseFallback] = useState(false);
  const [provider, setProvider] = useState("instagram");
  const [manager, setManager] = useState("");
  const [expectedUsername, setExpectedUsername] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [connectedAccountId, setConnectedAccountId] = useState("");
  const [completedProof, setCompletedProof] = useState<CompletedProof | null>(null);
  const [availableFolders, setAvailableFolders] = useState<string[]>([]);
  const [selectedFolder, setSelectedFolder] = useState("");
  const [savedFolder, setSavedFolder] = useState("");
  const [folderSaved, setFolderSaved] = useState(false);
  const [folderSaving, setFolderSaving] = useState(false);
  const [folderError, setFolderError] = useState("");
  const [busy, setBusy] = useState(true);
  const [recoverable, setRecoverable] = useState(false);
  const [authorization, setAuthorization] = useState<BrowserAuthorization | null>(null);
  const [choice, setChoice] = useState<PendingChoice | null>(null);
  const [connectedCount, setConnectedCount] = useState(0);
  const started = useRef(false);

  const hasUnsavedFolder = Boolean(success) && selectedFolder !== savedFolder;

  function applyResult(result: FinishResult, proof: BrowserAuthorization) {
    setRecoverable(false);
    setError("");
    const popupMode = Boolean(proof.popup) || isPopup || isAuxiliaryPopupWindow();
    if (popupMode) setIsPopup(true);
    if ("selection" in result) {
      rememberPendingAuthorization(proof, result.selection);
      setAuthorization({ ...proof, selection: result.selection });
      setChoice(result);
    } else {
      clearBrowserAuthorization(proof.state);
      const initialFolder = typeof result.folder === "string" ? result.folder.trim() : "";
      const mergedFolders = mergeFolderList(result.folders, initialFolder);
      setSuccess(result.username);
      setConnectedAccountId(typeof result.account_id === "string" ? result.account_id : "");
      setCompletedProof({
        state: proof.state,
        selection: proof.selection,
        verifier: proof.verifier,
      });
      setAvailableFolders(mergedFolders);
      setSelectedFolder(initialFolder);
      setSavedFolder(initialFolder);
      setFolderSaved(false);
      setFolderError("");
      setChoice(null);
      setAuthorization(null);
      if (popupMode) {
        notifyOAuthPopupFinished({
          username: result.username,
          accountId: typeof result.account_id === "string" ? result.account_id : undefined,
          folder: initialFolder,
          folderAssigned: Boolean(initialFolder),
          close: false,
        });
      }
    }
  }

  async function saveAccountFolderSelection(targetFolder: string): Promise<boolean> {
    if (!success || folderSaving) return false;
    const cleanFolder = targetFolder.trim();
    setFolderSaving(true);
    setFolderError("");
    let persistedAccountId = connectedAccountId;
    try {
      if (completedProof) {
        const res = await loginRequest<AssignFolderResult>("assign_folder", {
          ...(completedProof.selection
            ? { selection: completedProof.selection }
            : { state: completedProof.state }),
          verifier: completedProof.verifier,
          folder: cleanFolder,
        });
        if (typeof res?.account_id === "string" && res.account_id) {
          persistedAccountId = res.account_id;
          setConnectedAccountId(res.account_id);
        }
        if (Array.isArray(res?.folders)) {
          setAvailableFolders(mergeFolderList(res.folders, cleanFolder));
        }
      }
      setSavedFolder(cleanFolder);
      setSelectedFolder(cleanFolder);
      setFolderSaved(true);
      rememberRecentInstagramConnection({
        username: success,
        accountId: persistedAccountId || undefined,
        folder: cleanFolder,
        folderAssigned: true,
      });
      if (isPopup || isAuxiliaryPopupWindow()) {
        notifyOAuthPopupFinished({
          username: success,
          accountId: persistedAccountId || undefined,
          folder: cleanFolder,
          folderAssigned: true,
          close: false,
        });
      }
      return true;
    } catch (e) {
      const localFolders = collectAllKnownAccountFolders();
      const canFallbackLocally =
        isPopup || isAuxiliaryPopupWindow() || localFolders.length > 0;
      if (canFallbackLocally) {
        setSavedFolder(cleanFolder);
        setSelectedFolder(cleanFolder);
        setFolderSaved(true);
        rememberRecentInstagramConnection({
          username: success,
          accountId: persistedAccountId || undefined,
          folder: cleanFolder,
          folderAssigned: true,
        });
        if (isPopup || isAuxiliaryPopupWindow()) {
          notifyOAuthPopupFinished({
            username: success,
            accountId: persistedAccountId || undefined,
            folder: cleanFolder,
            folderAssigned: true,
            close: false,
          });
        }
        return true;
      }
      setFolderError(
        e instanceof Error
          ? e.message
          : "Não foi possível salvar a pasta agora. Tente novamente.",
      );
      return false;
    } finally {
      setFolderSaving(false);
    }
  }

  function finishAndReturn(folderToReport: string, assigned: boolean) {
    if (success) {
      rememberRecentInstagramConnection({
        username: success,
        accountId: connectedAccountId || undefined,
        folder: folderToReport,
        folderAssigned: assigned,
      });
    }
    if (isPopup || isAuxiliaryPopupWindow()) {
      notifyOAuthPopupFinished({
        username: success || undefined,
        accountId: connectedAccountId || undefined,
        folder: folderToReport,
        folderAssigned: assigned,
        close: true,
      });
      try {
        window.close();
      } catch {
        /* ignore */
      }
      setCloseFallback(true);
      return;
    }
    window.location.assign(accountsUrl);
  }

  function handleReturnToAvanca(event: MouseEvent<HTMLAnchorElement>) {
    if (hasUnsavedFolder) {
      event.preventDefault();
      void saveAccountFolderSelection(selectedFolder).then((ok) => {
        if (ok) {
          finishAndReturn(selectedFolder.trim(), true);
        }
      });
      return;
    }
    if (success) {
      rememberRecentInstagramConnection({
        username: success,
        accountId: connectedAccountId || undefined,
        folder: savedFolder,
        folderAssigned: folderSaved || Boolean(savedFolder),
      });
    }
    if (!isPopup && !isAuxiliaryPopupWindow()) return;
    event.preventDefault();
    notifyOAuthPopupFinished({
      username: success || undefined,
      accountId: connectedAccountId || undefined,
      folder: savedFolder,
      folderAssigned: folderSaved || Boolean(savedFolder),
      close: true,
    });
    try {
      window.close();
    } catch {
      /* ignore */
    }
    setCloseFallback(true);
  }
  async function recover(proof: BrowserAuthorization, originalError?: string) {
    const values = proof.selection
      ? { selection: proof.selection, verifier: proof.verifier }
      : { state: proof.state, verifier: proof.verifier };
    try {
      const recovery = await loginRequest<RecoveryResult>("recovery_status", values);
      if ((recovery.status === "completed" || recovery.status === "selection_required") && recovery.result) {
        applyResult(recovery.result, proof);
        return;
      }
      if (recovery.status === "restart_required" || recovery.status === "pending") {
        clearBrowserAuthorization(proof.state);
        setAuthorization(null);
        setRecoverable(false);
        setChoice(null);
        setError(originalError || "A autorização não foi concluída. Gere um novo link e autorize novamente; o código anterior não será reenviado.");
        return;
      }
      setRecoverable(true);
      setError("A autorização ainda está sendo processada. Verifique o resultado antes de iniciar outra conexão.");
    } catch {
      setRecoverable(true);
      setError(originalError || "Não foi possível consultar o resultado. A autorização anterior não será repetida. Verifique novamente quando a conexão voltar.");
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const initialPopup = params.get("popup") === "1" || isAuxiliaryPopupWindow();
    if (initialPopup) setIsPopup(true);
    window.history.replaceState(null, "", window.location.pathname);
    async function load() {
      try {
        if (params.has("error")) throw new Error("Autorização cancelada. Solicite um novo link para tentar novamente.");
        if (params.has("code")) {
          const proof = readBrowserAuthorization(params.get("state") || "");
          if (!proof) throw new Error("A validação da conexão expirou ou está em outro navegador. Gere um novo link e conclua a autorização no navegador em que você o abriu.");
          if (proof.popup) setIsPopup(true);
          rememberPendingAuthorization(proof);
          setAuthorization(proof);
          setExpectedUsername(proof.expectedUsername || "");
          try {
            const result = await loginRequest<FinishResult>("finish", {
              code: params.get("code"), state: proof.state, verifier: proof.verifier, allow_selection: true,
            });
            applyResult(result, proof);
          } catch (e) {
            await recover(proof, e instanceof Error ? e.message : undefined);
          }
        } else if (params.has("invite")) {
          const info = await loginRequest<{ manager: string; provider?: string; expected_username?: string }>("invite_info", { invite: params.get("invite") });
          setProvider(info.provider || "instagram");
          setExpectedUsername(info.expected_username || "");
          if (params.get("direct") === "1") await beginAuthorization(params.get("invite"), info.expected_username, initialPopup);
          else setManager(info.manager);
        } else {
          const pending = readPendingAuthorization();
          if (!pending) throw new Error("Abra um link de conexão válido na Avança para começar.");
          if (pending.popup) setIsPopup(true);
          setAuthorization(pending);
          setExpectedUsername(pending.expectedUsername || "");
          await recover(pending);
        }
      } catch (e) { setError(e instanceof Error ? e.message : "Falha na conexão."); }
      finally { setBusy(false); }
    }
    void load();
  // Authorization is intentionally initialized once per page, including StrictMode remounts.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [params]);
  async function authorize() {
    if (busy) return;
    setBusy(true); setError("");
    try { await beginAuthorization(params.get("invite"), expectedUsername || undefined, isPopup); }
    catch (e) { setError(e instanceof Error ? e.message : "Falha na conexão."); setBusy(false); }
  }
  async function confirmAccount(accountId: string) {
    if (!choice || !authorization || busy) return;
    setBusy(true); setError("");
    try {
      const result = await loginRequest<CompletedConnection>("select_account", {
        selection: choice.selection, verifier: authorization.verifier, account_id: accountId,
      });
      applyResult(result, authorization);
    } catch (e) {
      await recover({ ...authorization, selection: choice.selection }, e instanceof Error ? e.message : undefined);
    } finally { setBusy(false); }
  }
  function finishBatch(count: number) {
    if (!choice || !authorization) return;
    // The accounts are already saved; this only discards the authorization sooner than its expiry.
    void loginRequest("finish_selection", { selection: choice.selection, verifier: authorization.verifier }).catch(() => {});
    clearBrowserAuthorization(authorization.state);
    setChoice(null);
    setAuthorization(null);
    setError("");
    setConnectedCount(count);
    if (isPopup || isAuxiliaryPopupWindow()) notifyOAuthPopupFinished({ close: false });
  }
  async function checkResult() {
    if (!authorization || busy) return;
    setBusy(true); setError("");
    try { await recover(authorization); } finally { setBusy(false); }
  }
  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6">
      <section className="panel panel-body w-full max-w-md space-y-4">
        <div className="flex h-10 w-10 items-center justify-center rounded-[10px] border border-border bg-secondary text-foreground"><Instagram className="h-5 w-5" /></div>
        <h1 className="page-title">Conectar Instagram</h1>
        {expectedUsername && <p className="rounded-lg border border-border p-3 text-sm">Conta esperada: <strong className="break-all">@{expectedUsername}</strong>. Use a mesma conta no aplicativo Android e neste navegador.</p>}
        {busy && <p role="status" className="flex gap-2"><Loader2 className="animate-spin" />Aguarde…</p>}
        {choice && !success && !recoverable && (
          <AccountPicker
            accounts={choice.accounts}
            folders={choice.folders ?? []}
            busy={busy}
            onConnectOne={(id) => void confirmAccount(id)}
            connect={(id, folder) => loginRequest("connect_account", {
              selection: choice.selection, verifier: authorization?.verifier, account_id: id, folder,
            })}
            onDone={finishBatch}
          />
        )}
        {connectedCount > 0 && (
          <div role="status" className="space-y-4">
            <div className="space-y-1">
              <h2 className="font-semibold">{connectedCount === 1 ? "1 conta conectada!" : `${connectedCount} contas conectadas!`}</h2>
              <p className="text-sm text-muted-foreground">Elas já aparecem na tela Instagram da Avança.</p>
            </div>
            <Button asChild className="w-full sm:w-auto"><a href={accountsUrl} onClick={handleReturnToAvanca}>Voltar à Avança</a></Button>
            {closeFallback && <p className="text-xs text-muted-foreground">Suas contas já foram atualizadas na aba principal da Avança. Você já pode fechar esta janela.</p>}
          </div>
        )}
        {success ? (
          <div role="status" className="space-y-4">
            <div className="space-y-1">
              <h2 className="font-semibold">@{success} conectado!</h2>
              <p className="text-sm text-muted-foreground">O responsável já pode agendar publicações autorizadas. Use o botão abaixo para voltar às suas contas.</p>
            </div>
            {availableFolders.length > 0 ? (
              <div className="space-y-2.5 rounded-lg border border-border bg-secondary/40 p-3.5">
                <label htmlFor="connect-account-folder" className="flex items-center gap-2 text-sm font-medium text-foreground">
                  <Folder className="h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  Organizar em uma pasta
                </label>
                <p className="text-xs text-muted-foreground">
                  Opcional — adicione @{success} a uma das pastas já criadas na Avança.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <select
                    id="connect-account-folder"
                    aria-label="Pasta para a conta conectada"
                    value={selectedFolder}
                    disabled={folderSaving}
                    onChange={(event) => {
                      setSelectedFolder(event.target.value);
                      setFolderSaved(false);
                      setFolderError("");
                    }}
                    className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
                  >
                    <option value="">Sem pasta</option>
                    {availableFolders.map((folder) => (
                      <option key={folder} value={folder}>
                        {folder}
                      </option>
                    ))}
                  </select>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={folderSaving || !hasUnsavedFolder}
                    onClick={() => void saveAccountFolderSelection(selectedFolder)}
                    className="shrink-0"
                  >
                    {folderSaving ? (
                      <>
                        <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                        Salvando…
                      </>
                    ) : (
                      "Salvar pasta"
                    )}
                  </Button>
                </div>
                {folderSaved && !hasUnsavedFolder && (
                  <p className="flex items-center gap-1.5 text-xs text-emerald-500">
                    <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {savedFolder
                      ? `Conta organizada na pasta "${savedFolder}".`
                      : "Conta mantida em Sem pasta."}
                  </p>
                )}
                {folderError && (
                  <p role="alert" className="text-xs text-destructive">
                    {folderError}
                  </p>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Você pode criar pastas na aba Contas da Avança para organizar seus perfis.
              </p>
            )}
            <Button asChild className="w-full sm:w-auto" disabled={folderSaving}>
              <a href={accountsUrl} onClick={handleReturnToAvanca}>
                {hasUnsavedFolder ? "Salvar pasta e voltar à Avança" : "Voltar à Avança"}
              </a>
            </Button>
            {closeFallback && (
              <p className="text-xs text-muted-foreground">
                Sua conta já foi atualizada na aba principal da Avança. Você já pode fechar esta janela.
              </p>
            )}
          </div>
        ) : manager && (
          <><p>Você está conectando seu Instagram à conta de <strong className="break-all">{manager}</strong> na Avança.</p><p className="text-sm text-muted-foreground">Ao autorizar, esse responsável poderá agendar e publicar conteúdo no perfil escolhido. Use uma conta profissional. Sua senha é informada somente à Meta.</p><Button disabled={busy} onClick={() => void authorize()}>Autorizar no Instagram</Button><p className="text-xs text-muted-foreground">{provider === "facebook" ? "Na tela da Meta, escolha o portfólio correto. Se houver vários perfis, escolha quais conectar ao voltar à Avança." : "Entre no Instagram profissional que deseja conectar e autorize o acesso ao perfil e à publicação. Não é necessário vincular uma Página do Facebook."}</p></>
        )}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        {recoverable && !success && <Button disabled={busy} onClick={() => void checkResult()} className="w-full">Verificar resultado</Button>}
        {!success && (error || choice) && <a href={accountsUrl} onClick={handleReturnToAvanca} className="block text-sm underline">Voltar e gerar um novo link</a>}
        <div className="flex gap-4 text-xs"><a href="/privacidade" className="underline">Privacidade</a><a href="/termos" className="underline">Termos</a></div>
      </section>
    </main>
  );
}
