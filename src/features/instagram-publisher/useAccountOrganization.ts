import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  loadAccountFolders,
  loadAccountMeta,
  saveAccountFolders,
  saveAccountMeta,
  type AccountMetaMap,
} from "@/features/agonia/schedule";
import {
  loadRemoteAccountFolders,
  renameFolderOnAccounts,
  saveAccountCustomName,
  saveAccountsFolderBatch,
  saveRemoteAccountFolders,
  type PublisherAccount,
} from "./api";
import {
  folderNameError,
  moveFolderPosition,
  reconcileOrganization,
  type RemoteFolders,
} from "./account-organization";

/**
 * Account folders and names of one user. Changes show at once, are written in order and,
 * if the server refuses one, the server copy is loaded again. The browser copy
 * is only a cache for the other screens.
 */
export function useAccountOrganization({ userId, accounts, accountsReady, accountMeta, setAccountMeta }: {
  userId: string | undefined;
  accounts: PublisherAccount[];
  accountsReady: boolean;
  accountMeta: AccountMetaMap;
  setAccountMeta: Dispatch<SetStateAction<AccountMetaMap>>;
}) {
  const queryClient = useQueryClient();
  const [savedFolders, setSavedFolders] = useState<string[]>(() => loadAccountFolders(userId));
  const writes = useRef(Promise.resolve());
  const pending = useRef(0);
  const migrated = useRef(new Set<string>());
  const [settled, setSettled] = useState(0);
  const foldersKey = useMemo(() => ["ig-account-folders", userId], [userId]);

  const remoteQuery = useQuery({
    queryKey: foldersKey,
    queryFn: () => loadRemoteAccountFolders(userId!),
    enabled: !!userId,
    refetchInterval: 30_000,
    retry: false,
  });
  const remote = remoteQuery.data;

  useEffect(() => {
    setSavedFolders(loadAccountFolders(userId));
  }, [userId]);

  const write = useCallback((operation: () => Promise<boolean>) => {
    pending.current += 1;
    writes.current = writes.current.then(async () => {
      const ok = await operation().catch(() => false);
      if (!ok) toast.error("Não foi possível salvar a organização no servidor. Tente novamente.");
      // Reload while still pending, so a half-reloaded screen is never written back.
      if (pending.current === 1) {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: foldersKey }),
          queryClient.invalidateQueries({ queryKey: ["instagram-publisher-accounts", userId] }),
        ]);
      }
      pending.current -= 1;
      if (pending.current === 0) setSettled((count) => count + 1);
    });
  }, [queryClient, foldersKey, userId]);

  const storeFolders = useCallback((folders: string[]) => {
    if (!userId) return;
    setSavedFolders(folders);
    saveAccountFolders(userId, folders);
  }, [userId]);

  const storeMeta = useCallback((meta: AccountMetaMap) => {
    if (!userId) return;
    saveAccountMeta(userId, meta);
    setAccountMeta(meta);
  }, [userId, setAccountMeta]);

  // Bring this browser in line with the server each time either side changes.
  useEffect(() => {
    if (!userId || !accountsReady || remote === undefined || pending.current > 0) return;
    const localFolders = loadAccountFolders(userId);
    const localMeta = loadAccountMeta(userId);
    const next = reconcileOrganization({ remote, localFolders, localMeta, accounts });
    if (JSON.stringify(next.folders) !== JSON.stringify(localFolders)) storeFolders(next.folders);
    else setSavedFolders(next.folders);
    // The screen may be behind the browser copy when another component wrote it.
    if (JSON.stringify(next.meta) !== JSON.stringify(localMeta)) storeMeta(next.meta);
    else setAccountMeta(next.meta);
    const push = next.pushAccounts.filter((item) => !migrated.current.has(item.id));
    for (const item of push) {
      migrated.current.add(item.id);
      write(() => saveAccountsFolderBatch(userId, [item.id], item.folder));
    }
    for (const { id, name } of next.pushNames) {
      if (migrated.current.has(`name:${id}`)) continue;
      migrated.current.add(`name:${id}`);
      write(() => saveAccountCustomName(userId, id, name));
    }
    if (next.saveFolders) write(() => saveRemoteAccountFolders(userId, next.folders));
  }, [userId, accountsReady, remote, accounts, settled, storeFolders, storeMeta, setAccountMeta, write]);

  /** Saved folders plus any folder an account is already in. */
  const folders = useMemo(() => {
    const inUse = accounts.map((account) => accountMeta[account.id]?.folder?.trim() || "").filter(Boolean);
    return [...new Set([...savedFolders, ...inUse])];
  }, [savedFolders, accounts, accountMeta]);

  function publishFolders(next: string[]) {
    storeFolders(next);
    queryClient.setQueryData<RemoteFolders | null>(foldersKey, (current) =>
      current ? { exists: true, folders: next } : current);
  }

  /** Sets the folder of some accounts here and in the cached account list. */
  function assign(ids: string[], folder: string) {
    if (!userId) return;
    const meta = { ...loadAccountMeta(userId) };
    for (const id of ids) meta[id] = { ...accountMeta[id], ...meta[id], folder };
    storeMeta(meta);
    queryClient.setQueryData<PublisherAccount[]>(["instagram-publisher-accounts", userId], (current) =>
      current?.map((account) => ids.includes(account.id) && typeof account.folder === "string"
        ? { ...account, folder }
        : account));
  }

  // Writing the whole list without having read it could erase folders.
  const listLoaded = () => !!queryClient.getQueryData(foldersKey);
  const NOT_LOADED = "Suas pastas ainda não foram carregadas do servidor. Tente de novo em instantes.";

  const inFolder = (name: string) =>
    accounts.filter((account) => (accountMeta[account.id]?.folder?.trim() || "") === name).map((account) => account.id);

  function createFolder(name: string): string | null {
    if (!userId) return null;
    const error = listLoaded() ? folderNameError(name, folders) : NOT_LOADED;
    if (error) return error;
    const next = [...folders, name.trim()];
    publishFolders(next);
    write(() => saveRemoteAccountFolders(userId, next));
    toast.success(`Pasta "${name.trim()}" criada.`);
    return null;
  }

  function renameFolder(from: string, to: string): string | null {
    if (!userId || to.trim() === from) return null;
    const error = listLoaded() ? folderNameError(to, folders, from) : NOT_LOADED;
    if (error) return error;
    const name = to.trim();
    const next = folders.map((folder) => folder === from ? name : folder);
    assign(inFolder(from), name);
    publishFolders(next);
    write(async () => await renameFolderOnAccounts(userId, from, name) && saveRemoteAccountFolders(userId, next));
    toast.success(`Pasta renomeada para "${name}".`);
    return null;
  }

  function deleteFolder(name: string) {
    if (!userId) return;
    if (!listLoaded()) return void toast.error(NOT_LOADED);
    const next = folders.filter((folder) => folder !== name);
    assign(inFolder(name), "");
    publishFolders(next);
    write(async () => await renameFolderOnAccounts(userId, name, "") && saveRemoteAccountFolders(userId, next));
    toast.success(`Pasta "${name}" excluída.`);
  }

  function reorderFolder(name: string, delta: number) {
    if (!userId) return;
    if (!listLoaded()) return void toast.error(NOT_LOADED);
    const next = moveFolderPosition(folders, name, delta);
    if (next === folders) return;
    publishFolders(next);
    write(() => saveRemoteAccountFolders(userId, next));
  }

  function moveAccounts(ids: string[], folder: string) {
    if (!userId || !ids.length) return;
    const name = folder.trim();
    if (name && !folders.includes(name) && listLoaded()) {
      const next = [...folders, name];
      publishFolders(next);
      write(() => saveRemoteAccountFolders(userId, next));
    }
    assign(ids, name);
    write(() => saveAccountsFolderBatch(userId, ids, name));
  }

  /** The name shows at once; if the server refuses it, the saved one comes back. */
  function nameAccount(id: string, name: string) {
    if (!userId) return;
    const clean = name.trim().slice(0, 80);
    const meta = { ...loadAccountMeta(userId) };
    meta[id] = { ...accountMeta[id], ...meta[id], customName: clean };
    storeMeta(meta);
    queryClient.setQueryData<PublisherAccount[]>(["instagram-publisher-accounts", userId], (current) =>
      current?.map((account) => account.id === id && account.custom_name !== undefined ? { ...account, custom_name: clean } : account));
    write(() => saveAccountCustomName(userId, id, clean));
  }

  return { folders, nameAccount, createFolder, renameFolder, deleteFolder, reorderFolder, moveAccounts };
}
