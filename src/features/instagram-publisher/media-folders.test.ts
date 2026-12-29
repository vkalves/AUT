// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  publisher: vi.fn(),
  calls: [] as { table: string; payload?: unknown; ids?: string[]; range?: [number, number] }[],
  respond: (_call: { table: string; payload?: unknown; ids?: string[] }): { data: unknown; error: unknown } => ({ data: [], error: null }),
}));
vi.mock("./api", () => ({ publisherRequest: mocks.publisher, uploadMedia: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: { from: () => ({}) } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const call: (typeof mocks.calls)[number] = { table };
      const query = {
        select: () => query, eq: () => query, neq: () => query, order: () => query, maybeSingle: () => query,
        update: (payload: unknown) => { call.payload = payload; return query; },
        upsert: (payload: unknown) => { call.payload = payload; return query; },
        in: (_column: string, ids: string[]) => { call.ids = ids; return query; },
        range: (from: number, to: number) => { call.range = [from, to]; return query; },
        then: (resolve: (value: unknown) => unknown) => { mocks.calls.push(call); return Promise.resolve(mocks.respond(call)).then(resolve); },
      };
      return query;
    },
  },
}));

import { createFolder, deleteFolder, loadFlowFolders, moveMedia, renameFolder, savePrefs, type Media } from "./flows-api";
import { mediaFolderNameError, mediaFolderNames, summarizeFolders } from "./media-folders";

const video = (id: string, folder: string, changes: Partial<Media> = {}): Media => ({
  id, folder, url: `storage://u/${id}.mp4`, kind: "posts", user_id: "u", caption: "", created_at: "2026-01-01", retired: false, ...changes,
});
beforeEach(() => {
  mocks.calls.length = 0;
  mocks.publisher.mockReset();
  mocks.respond = () => ({ data: [], error: null });
});

describe("folder rules", () => {
  it("lists saved folders and the ones that only exist on videos, in reading order", () => {
    expect(mediaFolderNames(["Trend 10", "ofertas", "Vazia"], [video("a", "Trend 2"), video("b", "Água"), video("c", ""), video("d", "ofertas")]))
      .toEqual(["Água", "ofertas", "Trend 2", "Trend 10", "Vazia"]);
  });
  it("counts what the screen lists, shows the newest as cover and says what is hidden", () => {
    const library = [video("a", "Ofertas"), video("b", "Ofertas"), video("s", "Ofertas", { kind: "stories" }), video("c", ""), video("k", "Ofertas", { kind: "cover" })];
    const { all, none, folders } = summarizeFolders(["Ofertas", "Vazia"], library, (item) => item.kind === "posts");
    expect(folders).toEqual([
      { name: "Ofertas", count: 2, hidden: 1, cover: "storage://u/b.mp4" },
      { name: "Vazia", count: 0, hidden: 0, cover: null },
    ]);
    expect([all.count, all.hidden, none.count]).toEqual([3, 1, 1]);
  });
  it("refuses empty, repeated and reserved names", () => {
    for (const name of ["  ", "PRAIA", "Sem pasta", "*", "__deleted_flows__"]) expect(mediaFolderNameError(name, ["Praia"])).toBeTruthy();
    expect(mediaFolderNameError("praia", ["Praia"], "Praia")).toBeNull();
    expect(mediaFolderNameError("Nova", ["Praia"])).toBeNull();
  });
});

describe("folder requests", () => {
  it("moves many videos in groups and returns only the confirmed ones", async () => {
    const ids = Array.from({ length: 250 }, (_, index) => `id-${index}`);
    mocks.respond = ({ ids: part }) => part!.includes("id-100") ? { data: null, error: { message: "x" } } : { data: part!.map((id) => ({ id })), error: null };
    const moved = await moveMedia(ids, "Praia");
    expect(mocks.calls.map((call) => call.ids?.length)).toEqual([100, 100, 50]);
    expect(mocks.calls[0].payload).toEqual({ folder: "Praia" });
    expect(moved).toHaveLength(150);
    expect(moved).not.toContain("id-150");
  });
  it("adds a folder to the list the server has now, without rewriting the captions", async () => {
    mocks.respond = ({ payload }) => ({ data: payload ? [] : { folders: ["Criada em outra aba"] }, error: null });
    expect(await createFolder("u", "Nova")).toEqual(["Criada em outra aba", "Nova"]);
    expect(mocks.calls.at(-1)?.payload).toEqual({ user_id: "u", folders: ["Criada em outra aba", "Nova"] });
  });
  it("does not create a folder when the current list could not be read", async () => {
    mocks.respond = () => ({ data: null, error: { message: "x" } });
    await expect(createFolder("u", "Nova")).rejects.toThrow("Não foi possível carregar as pastas.");
    expect(mocks.calls).toHaveLength(1);
  });
  it("saves only the preference that changed", async () => {
    await savePrefs("u", { captions: ["Oi"] });
    expect(mocks.calls[0].payload).toEqual({ user_id: "u", captions: ["Oi"] });
  });
  it("renames and removes in one server step and never assumes it worked", async () => {
    mocks.publisher.mockResolvedValue({ folders: [], folder_captions: {}, moved: 0 });
    await renameFolder("A", "B");
    await deleteFolder("B");
    expect(mocks.publisher.mock.calls).toEqual([
      ["replace_media_folder", { from: "A", to: "B" }], ["replace_media_folder", { from: "B", to: "" }],
    ]);
    mocks.publisher.mockResolvedValue(null);
    await expect(renameFolder("A", "B")).rejects.toThrow("Não foi possível confirmar");
  });
  it("offers imported folders to the download screen too", async () => {
    mocks.respond = ({ table }) => ({ data: table === "ig_flow_library" ? [{ folder: "Da Ana" }, { folder: "Loja" }] : { folders: ["Loja"] }, error: null });
    expect(await loadFlowFolders("u")).toEqual(["Da Ana", "Loja"]);
  });
});
