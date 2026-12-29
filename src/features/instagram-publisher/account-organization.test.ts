import { describe, expect, it } from "vitest";
import {
  folderNameError,
  matchesSearch,
  matchesStatus,
  moveFolderPosition,
  reconcileOrganization,
  sortAccounts,
  type OrganizerAccount,
} from "./account-organization";

const account = (values: Partial<OrganizerAccount> & { id: string }): OrganizerAccount => ({
  username: values.id, name: "", folder: "", reconnect: false, problem: false, paused: false,
  statusLabel: "Conectada", queue: 0, connectedAt: 0, ...values,
});

describe("reconcileOrganization", () => {
  it("does not bring back a folder deleted or an assignment removed on another device", () => {
    const result = reconcileOrganization({
      remote: { exists: true, folders: ["Moda"] },
      localFolders: ["Antiga", "Moda"],
      localMeta: { a: { folder: "Antiga", customName: "Loja" }, gone: { folder: "Antiga" }, other: { folder: "Moda" } },
      accounts: [{ id: "a", folder: "" }],
    });
    expect(result.folders).toEqual(["Moda"]);
    expect(result.meta.a).toEqual({ folder: "", customName: "Loja" });
    expect(result.meta.gone.folder).toBe("");
    expect(result.meta.other.folder).toBe("Moda");
    expect(result.saveFolders).toBe(false);
    expect(result.pushAccounts).toEqual([]);
  });

  it("sends what only this browser knows the first time, and only then", () => {
    const result = reconcileOrganization({
      remote: { exists: false, folders: [] },
      localFolders: ["Clientes"],
      localMeta: { a: { folder: "Fitness" }, b: { folder: "Clientes" } },
      accounts: [{ id: "a", folder: "" }, { id: "b", folder: "Moda" }],
    });
    expect(result.folders).toEqual(["Clientes", "Fitness", "Moda"]);
    expect(result.saveFolders).toBe(true);
    expect(result.pushAccounts).toEqual([{ id: "a", folder: "Fitness" }]);
    expect(result.meta.b.folder).toBe("Moda");
  });

  it("does not create an empty server record that would hide another browser's folders", () => {
    const result = reconcileOrganization({
      remote: { exists: false, folders: [] }, localFolders: [], localMeta: {}, accounts: [{ id: "a", folder: "" }],
    });
    expect(result.saveFolders).toBe(false);
  });

  it("adds to the list a folder that an account already uses", () => {
    const result = reconcileOrganization({
      remote: { exists: true, folders: [] }, localFolders: [], localMeta: {}, accounts: [{ id: "a", folder: "VIP" }],
    });
    expect(result.folders).toEqual(["VIP"]);
    expect(result.saveFolders).toBe(true);
    expect(result.meta.a.folder).toBe("VIP");
  });

  it("keeps the browser copy when the server cannot be read or omits the column", () => {
    const unread = reconcileOrganization({
      remote: null, localFolders: ["Moda"], localMeta: { a: { folder: "Moda" } }, accounts: [{ id: "a", folder: "" }],
    });
    expect(unread).toMatchObject({ folders: ["Moda"], saveFolders: false, pushAccounts: [] });
    expect(unread.meta.a.folder).toBe("Moda");
    const noColumn = reconcileOrganization({
      remote: { exists: true, folders: ["Moda"] }, localFolders: [], localMeta: { a: { folder: "Moda" } }, accounts: [{ id: "a" }],
    });
    expect(noColumn.meta.a.folder).toBe("Moda");
  });

  it("follows the account names of the server and sends once the ones it never had", () => {
    const result = reconcileOrganization({
      remote: { exists: true, folders: [] }, localFolders: [],
      localMeta: { a: { customName: "Antigo" }, b: { customName: "Só aqui" }, c: { customName: "Tirado" }, d: { customName: "Sem coluna" } },
      accounts: [{ id: "a", custom_name: "Novo" }, { id: "b", custom_name: null }, { id: "c", custom_name: "" }, { id: "d" }],
    });
    expect(result.meta).toMatchObject({ a: { customName: "Novo" }, b: { customName: "Só aqui" }, c: { customName: "" }, d: { customName: "Sem coluna" } });
    expect(result.pushNames).toEqual([{ id: "b", name: "Só aqui" }]);
  });
});

describe("filters and order", () => {
  const accounts = [
    account({ id: "10_loja", connectedAt: 3 }),
    account({ id: "2_loja", paused: true, connectedAt: 1 }),
    account({ id: "zeta", name: "Ana", reconnect: true, connectedAt: 2 }),
    account({ id: "beta", problem: true }),
  ];
  const ids = (list: OrganizerAccount[]) => list.map((item) => item.id);

  it("filters by status", () => {
    expect(ids(accounts.filter((item) => matchesStatus(item, "CONNECTED")))).toEqual(["10_loja", "beta"]);
    expect(ids(accounts.filter((item) => matchesStatus(item, "REAUTH_REQUIRED")))).toEqual(["zeta"]);
    expect(ids(accounts.filter((item) => matchesStatus(item, "ATTENTION")))).toEqual(["zeta", "beta"]);
    expect(ids(accounts.filter((item) => matchesStatus(item, "PAUSED")))).toEqual(["2_loja"]);
  });

  it("finds by @ or custom name", () => {
    expect(ids(accounts.filter((item) => matchesSearch(item, " @ZET ")))).toEqual(["zeta"]);
    expect(ids(accounts.filter((item) => matchesSearch(item, "ana")))).toEqual(["zeta"]);
  });

  it("sorts by name, by problems and by connection date", () => {
    expect(ids(sortAccounts(accounts, "name"))).toEqual(["2_loja", "10_loja", "zeta", "beta"]);
    expect(ids(sortAccounts(accounts, "attention"))).toEqual(["zeta", "beta", "2_loja", "10_loja"]);
    expect(ids(sortAccounts(accounts, "recent"))).toEqual(["10_loja", "zeta", "2_loja", "beta"]);
  });
});

describe("folder names and order", () => {
  it("rejects empty, repeated, reserved and long names", () => {
    expect(folderNameError("  ", [])).toBeTruthy();
    expect(folderNameError("moda", ["Moda"])).toBeTruthy();
    expect(folderNameError("Sem Pasta", [])).toBeTruthy();
    expect(folderNameError("x".repeat(61), [])).toBeTruthy();
    expect(folderNameError("MODA", ["Moda"], "Moda")).toBeNull();
  });

  it("moves a folder without leaving the list", () => {
    expect(moveFolderPosition(["a", "b", "c"], "c", -1)).toEqual(["a", "c", "b"]);
    const folders = ["a", "b"];
    expect(moveFolderPosition(folders, "a", -1)).toBe(folders);
  });
});
