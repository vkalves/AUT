import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  load: vi.fn(),
  saveList: vi.fn(),
  saveAccounts: vi.fn(),
  rename: vi.fn(),
}));
vi.mock("./api", () => ({
  loadRemoteAccountFolders: api.load,
  saveRemoteAccountFolders: api.saveList,
  saveAccountsFolderBatch: api.saveAccounts,
  renameFolderOnAccounts: api.rename,
}));
const disconnect = vi.hoisted(() => vi.fn());
vi.mock("./account-api", () => ({ disconnectAccount: disconnect }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { toast } from "sonner";
import { loadAccountMeta, saveAccountFolders, saveAccountMeta, type AccountMetaMap } from "@/features/agonia/schedule";
import { AccountsOrganizer } from "./AccountsOrganizer";
import { useAccountOrganization } from "./useAccountOrganization";
import type { PublisherAccount } from "./api";

// What the server holds; the mocked calls change it like the real ones would.
let server: { exists: boolean; folders: string[] };
let rows: PublisherAccount[];
const onSetPaused = vi.fn().mockResolvedValue(undefined);
const onPublish = vi.fn();
const onRemoved = vi.fn();

const row = (id: string, folder: string): PublisherAccount => ({ id, user_id: "u", username: id, folder });
const NONE: PublisherAccount[] = [];

function Harness() {
  const query = useQuery({
    queryKey: ["instagram-publisher-accounts", "u"],
    queryFn: async () => rows.map((item) => ({ ...item })),
  });
  const accounts = query.data ?? NONE;
  const [meta, setMeta] = useState<AccountMetaMap>(() => loadAccountMeta("u"));
  const organization = useAccountOrganization({
    userId: "u", accounts, accountsReady: query.isSuccess, accountMeta: meta, setAccountMeta: setMeta,
  });
  return (
    <AccountsOrganizer
      userId="u"
      accounts={accounts.map((item) => ({
        id: item.id, username: item.username, name: "", folder: meta[item.id]?.folder || "", reconnect: item.id === "carla",
        problem: false, paused: item.id === "bia", statusLabel: "Conectada", queue: 0, connectedAt: 0,
      }))}
      folders={organization.folders}
      loading={false}
      failed={false}
      onRetry={() => {}}
      onCreateFolder={organization.createFolder}
      onRenameFolder={organization.renameFolder}
      onDeleteFolder={organization.deleteFolder}
      onReorderFolder={organization.reorderFolder}
      onMove={organization.moveAccounts}
      onPublish={onPublish}
      onSetPaused={onSetPaused}
      onRemoved={async (ids) => { onRemoved(ids); await query.refetch(); }}
      renderDetails={(id) => <p>detalhes de {id}</p>}
    />
  );
}

async function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>);
  await waitFor(() => expect(api.load).toHaveBeenCalled());
  await within(sidebar()).findByRole("button", { name: /^Moda/ });
}

const sidebar = () => screen.getByRole("navigation", { name: "Pastas de contas" });
const folderNames = () => within(sidebar()).getAllByRole("button", { name: /^Opções da pasta/ })
  .map((button) => button.getAttribute("aria-label")!.replace("Opções da pasta ", ""));

function openMenu(folder: string, item: string) {
  fireEvent.keyDown(screen.getByRole("button", { name: `Opções da pasta ${folder}` }), { key: "Enter" });
  fireEvent.click(screen.getByRole("menuitem", { name: item }));
}

function transfer() {
  const data = new Map<string, string>();
  return {
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
    get types() { return [...data.keys()]; },
    effectAllowed: "all",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  disconnect.mockImplementation(async (id: string) => { rows = rows.filter((item) => item.id !== id); });
  server = { exists: true, folders: ["Moda", "Fitness"] };
  rows = [row("ana", "Moda"), row("bia", "Moda"), row("carla", "")];
  api.load.mockImplementation(async () => ({ ...server, folders: [...server.folders] }));
  api.saveList.mockImplementation(async (_user: string, folders: string[]) => { server = { exists: true, folders }; return true; });
  api.saveAccounts.mockImplementation(async (_user: string, ids: string[], folder: string) => {
    rows = rows.map((item) => ids.includes(item.id) ? { ...item, folder } : item);
    return true;
  });
  api.rename.mockImplementation(async (_user: string, from: string, to: string) => {
    rows = rows.map((item) => item.folder === from ? { ...item, folder: to } : item);
    return true;
  });
});
afterEach(cleanup);

describe("organização das contas conectadas", () => {
  it("shows every folder with its count, including empty ones and accounts with problems", async () => {
    await show();
    expect(within(sidebar()).getByRole("button", { name: /^Todas as contas/ })).toHaveTextContent("3");
    expect(within(sidebar()).getByRole("button", { name: /^Fitness/ })).toHaveTextContent("0");
    expect(within(sidebar()).getByRole("button", { name: /^Sem pasta/ })).toHaveTextContent("1 com problema");
  });

  it("drops the stale browser copy once the server has an organization", async () => {
    saveAccountFolders("u", ["Excluida", "Moda"]);
    saveAccountMeta("u", { carla: { folder: "Excluida" } });
    await show();
    await waitFor(() => expect(loadAccountMeta("u").carla?.folder).toBe(""));
    expect(folderNames()).toEqual(["Moda", "Fitness"]);
    expect(api.saveList).not.toHaveBeenCalled();
    expect(api.saveAccounts).not.toHaveBeenCalled();
  });

  it("renames a folder for its accounts and on the server", async () => {
    await show();
    openMenu("Moda", "Renomear");
    const input = screen.getByLabelText("Novo nome da pasta Moda");
    fireEvent.change(input, { target: { value: "Fitness" } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByRole("alert")).toHaveTextContent("Já existe");
    fireEvent.change(input, { target: { value: "Roupas" } });
    fireEvent.submit(input.closest("form")!);
    expect(folderNames()).toEqual(["Roupas", "Fitness"]);
    expect(within(sidebar()).getByRole("button", { name: /^Roupas/ })).toHaveTextContent("2");
    await waitFor(() => expect(api.saveList).toHaveBeenCalledWith("u", ["Roupas", "Fitness"]));
    expect(api.rename).toHaveBeenCalledWith("u", "Moda", "Roupas");
  });

  it("asks before deleting a folder and moves its accounts out of it", async () => {
    await show();
    openMenu("Moda", "Excluir pasta");
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("2 contas continuam conectadas");
    expect(api.rename).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Excluir pasta" }));
    await waitFor(() => expect(api.saveList).toHaveBeenCalledWith("u", ["Fitness"]));
    expect(api.rename).toHaveBeenCalledWith("u", "Moda", "");
    expect(within(sidebar()).getByRole("button", { name: /^Sem pasta/ })).toHaveTextContent("3");
  });

  it("reorders folders", async () => {
    await show();
    openMenu("Fitness", "Mover para cima");
    expect(folderNames()).toEqual(["Fitness", "Moda"]);
    await waitFor(() => expect(api.saveList).toHaveBeenCalledWith("u", ["Fitness", "Moda"]));
  });

  it("moves accounts by dragging the selection onto a folder", async () => {
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @ana" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @carla" }));
    const dataTransfer = transfer();
    fireEvent.dragStart(screen.getByText("@ana").closest("[draggable]")!, { dataTransfer });
    const target = within(sidebar()).getByRole("button", { name: /^Fitness/ });
    fireEvent.dragOver(target, { dataTransfer });
    fireEvent.drop(target, { dataTransfer });
    await waitFor(() => expect(api.saveAccounts).toHaveBeenCalledWith("u", ["ana", "carla"], "Fitness"));
    expect(target).toHaveTextContent("2");
  });

  it("creates a folder and moves the selection into it in one step", async () => {
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @carla" }));
    fireEvent.change(screen.getByLabelText("Mover contas selecionadas para pasta"), { target: { value: "\u0000new" } });
    const input = screen.getByLabelText("Nome da pasta para as contas selecionadas");
    fireEvent.change(input, { target: { value: "VIP" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(api.saveAccounts).toHaveBeenCalledWith("u", ["carla"], "VIP"));
    expect(server.folders).toContain("VIP");
    expect(folderNames()).toContain("VIP");
  });

  it("pauses only the selected accounts that are not paused yet", async () => {
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar contas visíveis" }));
    fireEvent.click(screen.getByRole("button", { name: "Pausar" }));
    await waitFor(() => expect(onSetPaused).toHaveBeenCalledWith(["ana", "carla"], true));
    await waitFor(() => expect(screen.getByRole("button", { name: "Retomar" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Retomar" }));
    await waitFor(() => expect(onSetPaused).toHaveBeenCalledWith(["bia"], false));
    fireEvent.click(screen.getByRole("button", { name: "Publicar nas selecionadas" }));
    expect(onPublish).toHaveBeenCalledWith(["ana", "bia", "carla"]);
  });

  it("removes the selected accounts after one confirmation", async () => {
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @ana" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @carla" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    const dialog = screen.getByRole("alertdialog", { name: "Remover 2 contas da Avança?" });
    expect(within(dialog).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["@ana", "@carla"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancelar" }));
    expect(disconnect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    fireEvent.click(screen.getByRole("button", { name: "Remover 2 contas" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(disconnect.mock.calls.map(([id]) => id)).toEqual(["ana", "carla"]);
    expect(onRemoved.mock.calls).toEqual([[["ana", "carla"]]]);
    expect(screen.queryByText("@ana")).not.toBeInTheDocument();
    expect(screen.getByText("@bia")).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Ações das contas selecionadas" })).not.toBeInTheDocument();
  });

  it("removes a whole folder and tries again only what failed", async () => {
    disconnect.mockImplementationOnce(async () => { throw new Error("Há uma publicação em andamento nesta conta."); });
    await show();
    openMenu("Moda", "Remover contas da pasta");
    fireEvent.click(screen.getByRole("button", { name: "Remover 2 contas" }));
    const dialog = await screen.findByRole("alertdialog", { name: "1 conta não pôde ser removida" });
    expect(within(dialog).getByRole("listitem")).toHaveTextContent("@ana Há uma publicação em andamento nesta conta.");
    expect(onRemoved).toHaveBeenLastCalledWith(["bia"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Tentar de novo" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(disconnect.mock.calls.map(([id]) => id)).toEqual(["ana", "bia", "ana"]);
    expect(rows.map((item) => item.id)).toEqual(["carla"]);
  });

  it("stops in the middle and keeps the accounts that were not reached", async () => {
    rows = Array.from({ length: 10 }, (_, index) => row(`perfil${index}`, "Moda"));
    const release: Array<() => void> = [];
    disconnect.mockImplementation((id: string) => new Promise<void>((resolve) => release.push(() => { rows = rows.filter((item) => item.id !== id); resolve(); })));
    await show();
    openMenu("Moda", "Remover contas da pasta");
    fireEvent.click(screen.getByRole("button", { name: "Remover 10 contas" }));
    await waitFor(() => expect(release).toHaveLength(3));
    expect(screen.getByRole("status")).toHaveTextContent("Removendo 0 de 10…");
    fireEvent.click(screen.getByRole("button", { name: "Parar" }));
    release.forEach((done) => done());
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
    expect(disconnect).toHaveBeenCalledTimes(3);
    expect(rows).toHaveLength(7);
  });

  it("filters by folder, status and search, and remembers collapsed folders", async () => {
    await show();
    const status = screen.getByRole("group", { name: "Filtrar por status" });
    fireEvent.click(within(status).getByRole("button", { name: /^Reconectar/ }));
    expect(screen.queryByText("@ana")).not.toBeInTheDocument();
    expect(screen.getByText("@carla")).toBeInTheDocument();
    fireEvent.click(within(status).getByRole("button", { name: /^Todas/ }));
    fireEvent.click(within(sidebar()).getByRole("button", { name: /^Fitness/ }));
    expect(screen.getByText(/Pasta vazia/)).toBeInTheDocument();
    fireEvent.click(within(sidebar()).getByRole("button", { name: /^Todas as contas/ }));
    fireEvent.click(screen.getByRole("button", { name: /^Moda/, expanded: true }));
    expect(screen.queryByText("@ana")).not.toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem("agonia:account-view:u")!).collapsed).toEqual(["Moda"]);
    // A search shows matches even inside a collapsed folder.
    fireEvent.change(screen.getByLabelText("Buscar conta"), { target: { value: "ana" } });
    expect(screen.getByText("@ana")).toBeInTheDocument();
  });

  it("reports a failed save and restores what the server has", async () => {
    api.saveAccounts.mockResolvedValue(false);
    await show();
    fireEvent.click(screen.getByRole("checkbox", { name: "Selecionar @carla" }));
    fireEvent.change(screen.getByLabelText("Mover contas selecionadas para pasta"), { target: { value: "Fitness" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(api.load.mock.calls.length).toBeGreaterThan(1));
  });

  it("leaves no extra folder behind when a rename fails", async () => {
    api.rename.mockResolvedValue(false);
    await show();
    openMenu("Moda", "Renomear");
    const input = screen.getByLabelText("Novo nome da pasta Moda");
    fireEvent.change(input, { target: { value: "Roupas" } });
    fireEvent.submit(input.closest("form")!);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await waitFor(() => expect(folderNames()).toEqual(["Moda", "Fitness"]));
    expect(within(sidebar()).getByRole("button", { name: /^Moda/ })).toHaveTextContent("2");
    expect(api.saveList).not.toHaveBeenCalled();
  });

  it("does not overwrite the folder list when it could not be read", async () => {
    saveAccountFolders("u", ["Moda"]);
    api.load.mockResolvedValue(null);
    await show();
    fireEvent.click(within(sidebar()).getByRole("button", { name: "Nova pasta" }));
    const input = screen.getByLabelText("Nome da nova pasta de contas");
    fireEvent.change(input, { target: { value: "VIP" } });
    fireEvent.submit(input.closest("form")!);
    expect(screen.getByRole("alert")).toHaveTextContent("ainda não foram carregadas");
    expect(api.saveList).not.toHaveBeenCalled();
  });
});
