import { describe, expect, it, vi } from "vitest";

const calls: string[][] = [];
const accounts = Array.from({ length: 250 }, (_, n) => ({ id: `id-${n}`, username: `conta_${String(249 - n).padStart(3, "0")}` }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    functions: { invoke: async () => ({ data: { accounts: accounts.map((a) => ({ account_id: a.id })) }, error: null }) },
    from: () => {
      let ids: string[] = [];
      const query = {
        select: () => query,
        eq: () => query,
        in: (_column: string, values: string[]) => { ids = values; calls.push(values); return query; },
        order: async () => ({ data: accounts.filter((a) => ids.includes(a.id)), error: null }),
      };
      return query;
    },
  },
}));

import { listAccounts } from "./api";

describe("accounts list with many connections", () => {
  it("asks for the accounts in small groups, because the ids go in the address", async () => {
    const result = await listAccounts("owner");
    expect(calls.map((ids) => ids.length)).toEqual([100, 100, 50]);
    expect(result).toHaveLength(250);
    expect(result[0].username).toBe("conta_000");
    expect(result.at(-1)?.username).toBe("conta_249");
  });
});
