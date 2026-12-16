// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { addFlowMedia, addFlowAccounts, controlFlow, createFlow, loadFlowData } from "./flows-api";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";

const mocks = vi.hoisted(() => ({ from: vi.fn(), request: vi.fn() }));
vi.mock("./api", () => ({ publisherRequest: mocks.request }));
vi.mock("@/lib/storage", () => ({ storage: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: mocks.from } }));

describe("Fluxo API", () => {
  beforeEach(() => {
    mocks.request.mockReset();
    mocks.from.mockReset();
  });

  it("consults every follower page in stable order for Reels Teste", async () => {
    const accounts = Array.from({length: 1001}, (_, index) => ({
      account_id: String(index), followers_count: String(201 + index),
    }));
    const followerOrder = vi.fn();
    mocks.from.mockImplementation((table: string) => {
      const isFollowers = table === "ig_account_followers_latest";
      const query = {
        data: isFollowers ? accounts.slice(0, 500) : [], error: null,
        select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({data:null,error:null}),
        order: isFollowers ? followerOrder.mockReturnThis() : vi.fn().mockReturnThis(),
        range: (from: number, to: number) => Promise.resolve({
          data: isFollowers ? accounts.slice(from, to+1) : [], error: null,
        }),
      };
      return query;
    });
    mocks.request.mockResolvedValue({flows:[],usage:[]});
    const result = await loadFlowData("owner");
    expect(result.followers?.["1000"]).toBe(1201);
    expect(followerOrder).toHaveBeenCalledWith("account_id");
    expect(followerOrder).toHaveBeenCalledTimes(3);
  });

  it("rejects unconfirmed creation, control and sync responses", async () => {
    mocks.request.mockResolvedValue({});
    await expect(addFlowMedia("flow",["new"])).rejects.toThrow("confirmar");
    await expect(createFlow({id:"flow"} as FlowInput)).rejects.toThrow("confirmar");
    await expect(controlFlow("flow","pause")).rejects.toThrow("confirmar");
    await expect(addFlowAccounts("flow",["account"])).rejects.toThrow("confirmar");
    mocks.request.mockResolvedValue({added:0,queued:0});
    await expect(addFlowAccounts("flow",["account"])).resolves.toEqual({added:0,queued:0});
  });
});
