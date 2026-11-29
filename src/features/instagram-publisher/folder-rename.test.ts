// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  libraryUpdate: vi.fn(),
  prefsUpsert: vi.fn(),
  filters: [] as { table: string; method: string; column: string; value: unknown }[],
  updatePayload: null as unknown,
  upsertPayload: null as unknown,
}));

vi.mock("./api", () => ({ publisherRequest: vi.fn(), uploadMedia: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: { from: () => ({ remove: vi.fn() }) } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {
        update: (payload: unknown) => {
          mocks.updatePayload = payload;
          return query;
        },
        upsert: (payload: unknown) => {
          mocks.upsertPayload = payload;
          return Promise.resolve({ data: payload, error: null });
        },
        eq: (column: string, value: unknown) => {
          mocks.filters.push({ table, method: "eq", column, value });
          return query;
        },
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(resolve),
      };
      return query;
    },
  },
}));

import { renameFolder } from "./flows-api";

describe("renameFolder API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.filters = [];
    mocks.updatePayload = null;
    mocks.upsertPayload = null;
  });

  it("updates media items and moves preferences & captions to new folder name", async () => {
    const currentPrefs = {
      user_id: "user-123",
      folders: ["Ofertas", "Reels"],
      captions: ["Legenda geral"],
      folder_captions: {
        Ofertas: ["Desconto especial", "Corre que acaba"],
        Reels: ["Reels viral"],
      },
    };

    const nextPrefs = await renameFolder(
      "user-123",
      "Ofertas",
      "Promos",
      currentPrefs,
    );

    expect(mocks.updatePayload).toEqual({ folder: "Promos" });
    expect(mocks.filters).toContainEqual({
      table: "ig_flow_library",
      method: "eq",
      column: "user_id",
      value: "user-123",
    });
    expect(mocks.filters).toContainEqual({
      table: "ig_flow_library",
      method: "eq",
      column: "folder",
      value: "Ofertas",
    });

    expect(nextPrefs.folders).toEqual(["Promos", "Reels"]);
    expect(nextPrefs.folder_captions).toEqual({
      Promos: ["Desconto especial", "Corre que acaba"],
      Reels: ["Reels viral"],
    });
  });

  it("merges captions if target folder already had captions", async () => {
    const currentPrefs = {
      user_id: "user-123",
      folders: ["Antiga", "Nova"],
      captions: [],
      folder_captions: {
        Antiga: ["Cap 1"],
        Nova: ["Cap 2"],
      },
    };

    const nextPrefs = await renameFolder(
      "user-123",
      "Antiga",
      "Nova",
      currentPrefs,
    );

    expect(nextPrefs.folders).toEqual(["Nova"]);
    expect(nextPrefs.folder_captions?.Nova).toEqual(["Cap 2", "Cap 1"]);
  });

  it("returns unchanged prefs on no-op rename (same name or whitespace)", async () => {
    const currentPrefs = {
      user_id: "user-123",
      folders: ["Ofertas"],
      captions: [],
    };

    const nextPrefs = await renameFolder(
      "user-123",
      "Ofertas",
      " Ofertas ",
      currentPrefs,
    );

    expect(nextPrefs).toBe(currentPrefs);
    expect(mocks.updatePayload).toBeNull();
  });

  it("throws an error if user is not authenticated", async () => {
    await expect(
      renameFolder("", "Ofertas", "Novas", {
        user_id: "",
        folders: ["Ofertas"],
        captions: [],
      }),
    ).rejects.toThrow("Usuário não autenticado.");
  });
});
