import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent, type ReactNode } from "react";
import {
  ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, Film, Folder, FolderPlus, Inbox, Instagram,
  LayoutGrid, MoreHorizontal, Pause, Play, Search, Send, Trash2, TriangleAlert, X,
} from "lucide-react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InstagramAccountAvatar } from "./InstagramAccountAvatar";
import { RemoveAccountsDialog } from "./RemoveAccountsDialog";
import {
  FOLDER_NAME_MAX,
  SORT_OPTIONS,
  STATUS_FILTERS,
  matchesSearch,
  matchesStatus,
  needsAttention,
  sortAccounts,
  type OrganizerAccount,
  type SortKey,
  type StatusFilter,
} from "./account-organization";

const DRAG_TYPE = "application/x-avanca-accounts";
const NEW_FOLDER = "\u0000new";

interface Preferences { sort: SortKey; collapsed: string[] }

function loadPreferences(key: string): Preferences {
  try {
    const raw = JSON.parse(localStorage.getItem(key) || "{}");
    return {
      sort: SORT_OPTIONS.some((option) => option.id === raw.sort) ? raw.sort : "name",
      collapsed: Array.isArray(raw.collapsed) ? raw.collapsed.filter((item: unknown) => typeof item === "string") : [],
    };
  } catch {
    return { sort: "name", collapsed: [] };
  }
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

export interface AccountsOrganizerProps {
  userId: string | undefined;
  accounts: OrganizerAccount[];
  folders: string[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  /** Return an error message when the name cannot be used. */
  onCreateFolder: (name: string) => string | null;
  onRenameFolder: (from: string, to: string) => string | null;
  onDeleteFolder: (name: string) => void;
  onReorderFolder: (name: string, delta: number) => void;
  onMove: (ids: string[], folder: string) => void;
  onPublish: (ids: string[]) => void;
  onSetPaused: (ids: string[], paused: boolean) => Promise<void>;
  /** The server already removed these accounts. */
  onRemoved: (ids: string[]) => Promise<void>;
  renderDetails: (id: string) => ReactNode;
}

export function AccountsOrganizer({
  userId, accounts, folders, loading, failed, onRetry, onCreateFolder, onRenameFolder,
  onDeleteFolder, onReorderFolder, onMove, onPublish, onSetPaused, onRemoved, renderDetails,
}: AccountsOrganizerProps) {
  const preferencesKey = `agonia:account-view:${userId ?? ""}`;
  const [preferences, setPreferences] = useState<Preferences>(() => loadPreferences(preferencesKey));
  const [view, setView] = useState<string | null>(null); // null: all; "": no folder
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("ALL");
  const [selected, setSelected] = useState<string[]>([]);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [newName, setNewName] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleting, setDeleting] = useState<string | null>(null);
  const [bulkCreating, setBulkCreating] = useState(false);
  const [bulkName, setBulkName] = useState("");
  const [formError, setFormError] = useState("");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [pausing, setPausing] = useState(false);
  const [removing, setRemoving] = useState<OrganizerAccount[] | null>(null);
  const keepMenuFocus = useRef(false);

  useEffect(() => setPreferences(loadPreferences(preferencesKey)), [preferencesKey]);

  function updatePreferences(next: Preferences) {
    setPreferences(next);
    try { localStorage.setItem(preferencesKey, JSON.stringify(next)); } catch { /* Storage may be disabled. */ }
  }

  // A folder removed here or on another device cannot stay selected.
  useEffect(() => {
    if (view && !folders.includes(view)) setView(null);
  }, [view, folders]);

  const selectedAccounts = useMemo(() => accounts.filter((account) => selected.includes(account.id)), [accounts, selected]);
  const selectedIds = selectedAccounts.map((account) => account.id);

  const counts = useMemo(() => {
    const result = new Map<string, { total: number; attention: number }>();
    for (const account of accounts) {
      const entry = result.get(account.folder) ?? { total: 0, attention: 0 };
      entry.total += 1;
      if (needsAttention(account)) entry.attention += 1;
      result.set(account.folder, entry);
    }
    return result;
  }, [accounts]);

  const inView = accounts.filter((account) => (view === null || account.folder === view) && matchesSearch(account, search));
  const visible = sortAccounts(inView.filter((account) => matchesStatus(account, status)), preferences.sort);
  const visibleIds = visible.map((account) => account.id);
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id));
  // Bulk actions also reach selected accounts that a filter is hiding.
  const hiddenSelected = selectedIds.filter((id) => !visibleIds.includes(id)).length;

  const groups = (view === null ? [...folders, ""] : [view])
    .map((folder) => ({
      folder,
      label: folder || "Sem pasta",
      accounts: visible.filter((account) => account.folder === folder),
    }))
    .filter((group) => group.accounts.length > 0);
  // Without any folder a single list needs no group header.
  const showHeaders = folders.length > 0;

  function select(ids: string[], checked: boolean) {
    setSelected((current) => checked ? [...new Set([...current, ...ids])] : current.filter((id) => !ids.includes(id)));
  }

  function clearFilters() {
    setSearch("");
    setStatus("ALL");
    setView(null);
  }

  function startDrag(event: DragEvent, id: string) {
    const ids = selectedIds.includes(id) ? selectedIds : [id];
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
    event.dataTransfer.effectAllowed = "move";
  }

  function dropProps(folder: string) {
    return {
      onDragOver: (event: DragEvent) => {
        if (!Array.from(event.dataTransfer.types).includes(DRAG_TYPE)) return;
        event.preventDefault();
        setDropTarget(folder);
      },
      onDragLeave: () => setDropTarget((current) => current === folder ? null : current),
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        setDropTarget(null);
        let ids: unknown;
        try { ids = JSON.parse(event.dataTransfer.getData(DRAG_TYPE)); } catch { return; }
        if (!Array.isArray(ids)) return;
        const moving = accounts.filter((account) => (ids as unknown[]).includes(account.id) && account.folder !== folder);
        if (moving.length) onMove(moving.map((account) => account.id), folder);
      },
    };
  }

  function closeForms() {
    setCreating(false);
    setRenaming(null);
    setBulkCreating(false);
    setNewName("");
    setBulkName("");
    setFormError("");
  }

  function submitNewFolder(event: FormEvent) {
    event.preventDefault();
    const error = onCreateFolder(newName);
    if (error) return setFormError(error);
    setView(newName.trim());
    closeForms();
  }

  function submitRename(event: FormEvent) {
    event.preventDefault();
    if (renaming === null) return;
    const error = onRenameFolder(renaming, renameValue);
    if (error) return setFormError(error);
    if (view === renaming) setView(renameValue.trim());
    closeForms();
  }

  function submitBulkFolder(event: FormEvent) {
    event.preventDefault();
    const error = onCreateFolder(bulkName);
    if (error) return setFormError(error);
    onMove(selectedIds, bulkName.trim());
    closeForms();
  }

  async function setPaused(paused: boolean) {
    const ids = selectedAccounts.filter((account) => account.paused !== paused).map((account) => account.id);
    setPausing(true);
    try { await onSetPaused(ids, paused); } finally { setPausing(false); }
  }

  const totalAttention = accounts.filter(needsAttention).length;
  const foldersOpen = groups.some((group) => !preferences.collapsed.includes(group.folder));
  const statusFilters = STATUS_FILTERS
    .map((option) => ({ ...option, count: inView.filter((account) => matchesStatus(account, option.id)).length }))
    .filter((option) => option.id === "ALL" || option.id === status || option.count > 0);

  function folderButton(folder: string | null, label: string, icon: ReactNode) {
    const entry = folder === null
      ? { total: accounts.length, attention: totalAttention }
      : counts.get(folder) ?? { total: 0, attention: 0 };
    return (
      <button
        type="button"
        className={`ig-org-folder ${view === folder ? "is-active" : ""} ${folder !== null && dropTarget === folder ? "is-drop-target" : ""}`}
        aria-current={view === folder ? "true" : undefined}
        onClick={() => setView(folder)}
        {...(folder === null ? {} : dropProps(folder))}
      >
        {icon}
        <span className="ig-org-folder-name">{label}</span>
        {entry.attention > 0 && (
          <span className="ig-org-folder-alert" title={plural(entry.attention, "conta com problema", "contas com problema")}>
            <TriangleAlert size={10} aria-hidden="true" />
            {entry.attention}
            <span className="sr-only"> com problema</span>
          </span>
        )}
        <span className="ig-org-folder-count">{entry.total}</span>
      </button>
    );
  }

  const nameForm = (props: {
    label: string; value: string; onChange: (value: string) => void;
    onSubmit: (event: FormEvent) => void; action: string;
  }) => (
    <form className="ig-org-name-form" onSubmit={props.onSubmit}>
      <input
        autoFocus
        aria-label={props.label}
        placeholder="Nome da pasta"
        maxLength={FOLDER_NAME_MAX}
        value={props.value}
        onChange={(event) => { props.onChange(event.target.value); setFormError(""); }}
        onKeyDown={(event) => { if (event.key === "Escape") closeForms(); }}
      />
      <button type="submit" className="button button-secondary" disabled={!props.value.trim()}>{props.action}</button>
      <button type="button" className="ig-accounts-icon-button" aria-label="Cancelar" onClick={closeForms}><X size={15} /></button>
      {formError && <p role="alert">{formError}</p>}
    </form>
  );

  return (
    <div className="ig-org">
      <nav className="ig-org-folders" aria-label="Pastas de contas">
        <ul>
          <li>{folderButton(null, "Todas as contas", <LayoutGrid size={15} aria-hidden="true" />)}</li>
          {folders.map((folder, index) => (
            <li key={folder} className="ig-org-folder-row">
              {renaming === folder ? nameForm({
                label: `Novo nome da pasta ${folder}`, value: renameValue, onChange: setRenameValue,
                onSubmit: submitRename, action: "Salvar",
              }) : (
                <>
                  {folderButton(folder, folder, <Folder size={15} aria-hidden="true" />)}
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" className="ig-org-folder-menu" aria-label={`Opções da pasta ${folder}`}>
                        <MoreHorizontal size={15} />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      onCloseAutoFocus={(event) => {
                        if (keepMenuFocus.current) event.preventDefault();
                        keepMenuFocus.current = false;
                      }}
                    >
                      <DropdownMenuItem onSelect={() => {
                        closeForms();
                        keepMenuFocus.current = true;
                        setRenameValue(folder);
                        setRenaming(folder);
                      }}>Renomear</DropdownMenuItem>
                      <DropdownMenuItem disabled={index === 0} onSelect={() => onReorderFolder(folder, -1)}>Mover para cima</DropdownMenuItem>
                      <DropdownMenuItem disabled={index === folders.length - 1} onSelect={() => onReorderFolder(folder, 1)}>Mover para baixo</DropdownMenuItem>
                      <DropdownMenuItem className="ig-accounts-remove" onSelect={() => { keepMenuFocus.current = true; setDeleting(folder); }}>
                        Excluir pasta
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        className="ig-accounts-remove"
                        disabled={!counts.get(folder)?.total}
                        onSelect={() => { keepMenuFocus.current = true; setRemoving(accounts.filter((account) => account.folder === folder)); }}
                      >
                        Remover contas da pasta
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </>
              )}
            </li>
          ))}
          {folders.length > 0 && <li>{folderButton("", "Sem pasta", <Inbox size={15} aria-hidden="true" />)}</li>}
        </ul>
        {creating ? nameForm({
          label: "Nome da nova pasta de contas", value: newName, onChange: setNewName,
          onSubmit: submitNewFolder, action: "Criar pasta",
        }) : (
          <button type="button" className="ig-accounts-text-button ig-org-new" onClick={() => { closeForms(); setCreating(true); }}>
            <FolderPlus size={15} aria-hidden="true" /> Nova pasta
          </button>
        )}
      </nav>

      <div className="ig-org-main">
        <div className="ig-org-filters">
          <label className="ig-accounts-select-all" title="Selecionar todas">
            <input
              type="checkbox"
              aria-label="Selecionar contas visíveis"
              disabled={!visibleIds.length}
              checked={allVisibleSelected}
              onChange={(event) => select(visibleIds, event.target.checked)}
            />
          </label>
          <label className="ig-accounts-search">
            <Search size={16} aria-hidden="true" />
            <input aria-label="Buscar conta" placeholder="Buscar por @ ou nome" value={search} onChange={(event) => setSearch(event.target.value)} />
          </label>
          <select
            aria-label="Ordenar contas"
            className="ops-filter"
            value={preferences.sort}
            onChange={(event) => updatePreferences({ ...preferences, sort: event.target.value as SortKey })}
          >
            {SORT_OPTIONS.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
          {showHeaders && view === null && groups.length > 1 && !search && (
            <button
              type="button"
              className="ig-accounts-icon-button"
              aria-label={foldersOpen ? "Recolher pastas" : "Expandir pastas"}
              title={foldersOpen ? "Recolher pastas" : "Expandir pastas"}
              onClick={() => updatePreferences({ ...preferences, collapsed: foldersOpen ? groups.map((group) => group.folder) : [] })}
            >
              {foldersOpen ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
            </button>
          )}
        </div>

        {/* Only the situations that exist: with every account fine there is nothing to filter. */}
        {statusFilters.length > 2 && <div className="ig-org-status" role="group" aria-label="Filtrar por status">
          {statusFilters.map((option) => (
            <button
              key={option.id}
              type="button"
              aria-pressed={status === option.id}
              className={option.id === "REAUTH_REQUIRED" || option.id === "ATTENTION" ? "has-problem" : ""}
              onClick={() => setStatus(option.id)}
            >
              {option.label} <span>{option.count}</span>
            </button>
          ))}
        </div>}

        {selectedIds.length > 0 && (
          <div className="ig-accounts-bulk" role="group" aria-label="Ações das contas selecionadas">
            <span>
              {plural(selectedIds.length, "selecionada", "selecionadas")}
              {hiddenSelected > 0 && <small> · {hiddenSelected} fora do filtro</small>}
            </span>
            <select
              aria-label="Mover contas selecionadas para pasta"
              className="ops-filter"
              value="__placeholder__"
              onChange={(event) => {
                const target = event.target.value;
                if (target === NEW_FOLDER) { closeForms(); setBulkCreating(true); return; }
                if (target !== "__placeholder__") onMove(selectedIds, target);
              }}
            >
              <option value="__placeholder__" disabled>Mover para pasta…</option>
              <option value="">Sem pasta</option>
              {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
              <option value={NEW_FOLDER}>+ Nova pasta…</option>
            </select>
            <button type="button" className="button button-primary" onClick={() => onPublish(selectedIds)}>
              <Film size={14} aria-hidden="true" /> Publicar nas selecionadas
            </button>
            <button type="button" className="ig-accounts-text-button" disabled={pausing || selectedAccounts.every((account) => account.paused)} onClick={() => void setPaused(true)}>
              <Pause size={14} aria-hidden="true" /> Pausar
            </button>
            <button type="button" className="ig-accounts-text-button" disabled={pausing || !selectedAccounts.some((account) => account.paused)} onClick={() => void setPaused(false)}>
              <Play size={14} aria-hidden="true" /> Retomar
            </button>
            <button type="button" className="ig-accounts-text-button ig-accounts-remove" onClick={() => setRemoving(selectedAccounts)}>
              <Trash2 size={14} aria-hidden="true" /> Remover
            </button>
            <button type="button" className="ig-accounts-text-button" onClick={() => setSelected([])}>Limpar seleção</button>
            {bulkCreating && nameForm({
              label: "Nome da pasta para as contas selecionadas", value: bulkName, onChange: setBulkName,
              onSubmit: submitBulkFolder, action: "Criar e mover",
            })}
          </div>
        )}

        {loading ? (
          <p role="status" className="ig-accounts-empty">Carregando contas…</p>
        ) : failed ? (
          <div role="alert" className="ig-accounts-empty">
            Não foi possível carregar suas contas.
            <button type="button" className="ig-accounts-text-button" onClick={onRetry}>Tentar novamente</button>
          </div>
        ) : accounts.length === 0 ? (
          <div className="ig-accounts-empty">
            <Instagram size={24} aria-hidden="true" />
            <h2>Sua primeira conta começa aqui</h2>
            <p>Use “Conectar conta” para adicionar seu perfil do Instagram.</p>
          </div>
        ) : visible.length === 0 ? (
          view !== null && !search && status === "ALL" ? (
            <div className="ig-accounts-empty">
              <Folder size={24} aria-hidden="true" />
              <p>Pasta vazia. Arraste contas para ela ou selecione contas e use “Mover para pasta”.</p>
              <button type="button" className="ig-accounts-text-button" onClick={() => setView(null)}>Ver todas as contas</button>
            </div>
          ) : (
            <div className="ig-accounts-empty">
              <p>Nenhuma conta encontrada com esses filtros.</p>
              <button type="button" className="ig-accounts-text-button" onClick={clearFilters}>Limpar filtros</button>
            </div>
          )
        ) : (
          <div className="ig-org-groups">
            {groups.map((group) => {
              const ids = group.accounts.map((account) => account.id);
              const inGroup = ids.filter((id) => selectedIds.includes(id)).length;
              const allInGroup = inGroup === ids.length;
              const collapsed = showHeaders && view === null && !search && preferences.collapsed.includes(group.folder);
              return (
                <section key={group.folder || "__none__"} className={`ig-org-group ${dropTarget === group.folder ? "is-drop-target" : ""}`} aria-label={group.label} {...dropProps(group.folder)}>
                  {showHeaders && (
                    <header>
                      <button
                        type="button"
                        className="ig-org-group-title"
                        aria-expanded={!collapsed}
                        disabled={view !== null || !!search}
                        onClick={() => updatePreferences({
                          ...preferences,
                          collapsed: collapsed
                            ? preferences.collapsed.filter((folder) => folder !== group.folder)
                            : [...preferences.collapsed, group.folder],
                        })}
                      >
                        {collapsed ? <ChevronRight size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                        <span>{group.label}</span>
                        <small>{inGroup > 0 ? `${inGroup}/${ids.length}` : ids.length}</small>
                      </button>
                      <button
                        type="button"
                        className="ig-accounts-text-button"
                        aria-label={`${allInGroup ? "Desmarcar pasta" : "Selecionar pasta"} ${group.label}`}
                        onClick={() => select(ids, !allInGroup)}
                      >
                        {allInGroup ? "Desmarcar" : "Selecionar"}
                      </button>
                    </header>
                  )}
                  {!collapsed && (
                    <div className="ig-account-list">
                      {group.accounts.map((account) => {
                        const isSelected = selectedIds.includes(account.id);
                        const isOpen = expanded === account.id;
                        return (
                          <article key={account.id} className={`ig-account-item ${isSelected ? "is-selected" : ""}`}>
                            <div className="ig-account-main">
                              <input
                                type="checkbox"
                                aria-label={`Selecionar @${account.username}`}
                                checked={isSelected}
                                onChange={(event) => select([account.id], event.target.checked)}
                              />
                              <div
                                className="ig-account-identity"
                                draggable
                                title="Arraste para uma pasta"
                                onDragStart={(event) => startDrag(event, account.id)}
                                onDragEnd={() => setDropTarget(null)}
                              >
                                <InstagramAccountAvatar username={account.username} name={account.name || undefined} url={account.avatarUrl} />
                                <div>
                                  <strong title={account.name || `@${account.username}`}>{account.name || `@${account.username}`}</strong>
                                  <small>
                                    {(needsAttention(account) || account.paused) && <span className={`ig-account-status ${needsAttention(account) ? "needs-attention" : ""}`}>{account.statusLabel}</span>}
                                    {account.name && <span>@{account.username}</span>}
                                    <span className="ig-account-queue">{account.queue} na fila</span>
                                  </small>
                                </div>
                              </div>
                              <div className="ig-account-actions">
                                <button type="button" className="ig-accounts-icon-button" aria-label={`Publicar em @${account.username}`} title="Publicar" onClick={() => onPublish([account.id])}><Send size={15} /></button>
                                <button
                                  type="button"
                                  className="ig-accounts-icon-button"
                                  title="Gerenciar"
                                  aria-label={`Gerenciar @${account.username}`}
                                  aria-expanded={isOpen}
                                  aria-controls={`ig-account-${account.id}`}
                                  onClick={() => setExpanded(isOpen ? null : account.id)}
                                >
                                  <ChevronDown size={16} className={isOpen ? "is-expanded" : ""} />
                                </button>
                              </div>
                            </div>
                            {isOpen && (
                              <div id={`ig-account-${account.id}`} role="region" aria-label={`Gerenciar @${account.username}`} className="ig-account-details">
                                {renderDetails(account.id)}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>

      <RemoveAccountsDialog accounts={removing} onClose={() => setRemoving(null)} onRemoved={onRemoved} />

      <AlertDialog open={deleting !== null} onOpenChange={(open) => { if (!open) setDeleting(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Excluir a pasta “{deleting}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {counts.get(deleting ?? "")?.total
                ? `${plural(counts.get(deleting ?? "")!.total, "conta continua conectada e vai", "contas continuam conectadas e vão")} para “Sem pasta”.`
                : "A pasta está vazia."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
              if (deleting !== null) onDeleteFolder(deleting);
              if (view === deleting) setView(null);
              setDeleting(null);
            }}>Excluir pasta</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
