/** Rules for organizing connected accounts: folders, filters, order and sync. */
import type { AccountMetaMap } from "@/features/agonia/schedule";

export const FOLDER_NAME_MAX = 60;

export interface OrganizerAccount {
  id: string;
  username: string;
  /** Custom name given by the user; empty when there is none. */
  name: string;
  folder: string;
  reconnect: boolean;
  /** A health check or an open alert reports an access problem. */
  problem: boolean;
  paused: boolean;
  statusLabel: string;
  queue: number;
  /** When the account was connected, in milliseconds; 0 when unknown. */
  connectedAt: number;
  avatarUrl?: string | null;
}

export type StatusFilter = "ALL" | "CONNECTED" | "REAUTH_REQUIRED" | "ATTENTION" | "PAUSED";

export const STATUS_FILTERS: Array<{ id: StatusFilter; label: string }> = [
  { id: "ALL", label: "Todas" },
  { id: "CONNECTED", label: "Conectadas" },
  { id: "REAUTH_REQUIRED", label: "Reconectar" },
  { id: "ATTENTION", label: "Com problemas" },
  { id: "PAUSED", label: "Pausadas" },
];

export function matchesStatus(account: OrganizerAccount, filter: StatusFilter): boolean {
  switch (filter) {
    case "CONNECTED":
      return !account.paused && !account.reconnect;
    case "REAUTH_REQUIRED":
      return account.reconnect;
    case "ATTENTION":
      return account.reconnect || account.problem;
    case "PAUSED":
      return account.paused;
    default:
      return true;
  }
}

export function needsAttention(account: OrganizerAccount): boolean {
  return account.reconnect || account.problem;
}

export function matchesSearch(account: OrganizerAccount, search: string): boolean {
  const term = search.trim().replace(/^@/, "").toLocaleLowerCase("pt-BR");
  return !term || `${account.username} ${account.name}`.toLocaleLowerCase("pt-BR").includes(term);
}

export type SortKey = "name" | "attention" | "recent";

export const SORT_OPTIONS: Array<{ id: SortKey; label: string }> = [
  { id: "name", label: "Nome" },
  { id: "attention", label: "Problemas primeiro" },
  { id: "recent", label: "Conectadas recentemente" },
];

function byName(a: OrganizerAccount, b: OrganizerAccount): number {
  return (a.name || a.username).localeCompare(b.name || b.username, "pt-BR", { numeric: true, sensitivity: "base" });
}

function urgency(account: OrganizerAccount): number {
  if (account.reconnect) return 3;
  if (account.problem) return 2;
  return account.paused ? 1 : 0;
}

export function sortAccounts(accounts: OrganizerAccount[], sort: SortKey): OrganizerAccount[] {
  return [...accounts].sort((a, b) => {
    if (sort === "attention") return urgency(b) - urgency(a) || byName(a, b);
    if (sort === "recent") return b.connectedAt - a.connectedAt || byName(a, b);
    return byName(a, b);
  });
}

/** Returns why a folder name cannot be used, or null when it can. */
export function folderNameError(name: string, folders: string[], current?: string): string | null {
  const clean = name.trim();
  if (!clean) return "Dê um nome para a pasta.";
  if (clean.length > FOLDER_NAME_MAX) return `Use no máximo ${FOLDER_NAME_MAX} caracteres.`;
  const lower = clean.toLocaleLowerCase("pt-BR");
  if (lower === "sem pasta") return "Esse nome é reservado.";
  const taken = folders.some((folder) => folder !== current && folder.toLocaleLowerCase("pt-BR") === lower);
  return taken ? "Já existe uma pasta com esse nome." : null;
}

export function moveFolderPosition(folders: string[], name: string, delta: number): string[] {
  const from = folders.indexOf(name);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= folders.length) return folders;
  const next = [...folders];
  next.splice(from, 1);
  next.splice(to, 0, name);
  return next;
}

export interface RemoteFolders {
  /** False until the first time this user's folders are saved on the server. */
  exists: boolean;
  folders: string[];
}

export interface Reconciliation {
  folders: string[];
  meta: AccountMetaMap;
  /** The folder list on the server has to be written. */
  saveFolders: boolean;
  /** Assignments that only this browser knows about, to be sent once. */
  pushAccounts: Array<{ id: string; folder: string }>;
  /** Names given to accounts that only this browser knows about, to be sent once. */
  pushNames: Array<{ id: string; name: string }>;
}

const unique = (values: string[]) => [...new Set(values.map((value) => value.trim()).filter(Boolean))];

/**
 * Merges what this browser remembers with what the server says. Once the server
 * has a folder list it is the only source of truth: otherwise a browser with an
 * old copy brings deleted folders and old assignments back.
 */
export function reconcileOrganization({ remote, localFolders, localMeta, accounts }: {
  remote: RemoteFolders | null;
  localFolders: string[];
  localMeta: AccountMetaMap;
  accounts: Array<{ id: string; folder?: string | null; custom_name?: string | null }>;
}): Reconciliation {
  const meta: AccountMetaMap = { ...localMeta };
  const pushAccounts: Reconciliation["pushAccounts"] = [];
  const pushNames: Reconciliation["pushNames"] = [];
  const assigned: string[] = [];
  const firstSync = remote !== null && !remote.exists;

  for (const account of accounts) {
    // Undefined means the server did not send the column: keep what we have.
    const server = typeof account.folder === "string" ? account.folder.trim() : undefined;
    const local = localMeta[account.id]?.folder?.trim() || "";
    let folder = local;
    if (server) folder = server;
    else if (server === "" && remote?.exists) folder = "";
    else if (server === "" && firstSync && local) pushAccounts.push({ id: account.id, folder: local });
    if (folder !== local) meta[account.id] = { ...meta[account.id], folder };
    // Null is "never saved": an empty text means the name was removed on purpose.
    const localName = localMeta[account.id]?.customName?.trim() || "";
    if (typeof account.custom_name === "string") {
      if (account.custom_name !== localName) meta[account.id] = { ...meta[account.id], customName: account.custom_name };
    } else if (account.custom_name === null && localName) pushNames.push({ id: account.id, name: localName });
    if (folder) assigned.push(folder);
  }

  if (remote?.exists) {
    const folders = unique([...remote.folders, ...assigned]);
    // Accounts no longer listed must not keep a deleted folder alive elsewhere.
    const listed = new Set(accounts.map((account) => account.id));
    for (const [id, entry] of Object.entries(meta)) {
      if (!listed.has(id) && entry?.folder && !folders.includes(entry.folder)) meta[id] = { ...entry, folder: "" };
    }
    return { folders, meta, saveFolders: folders.length !== remote.folders.length, pushAccounts, pushNames };
  }

  const folders = unique([...(remote?.folders ?? []), ...localFolders, ...assigned]);
  return { folders, meta, saveFolders: firstSync && folders.length > 0, pushAccounts, pushNames };
}
