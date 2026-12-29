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

  const unanswered = () => Object.assign(new Error("Sem resposta"), { unanswered: true });
  // The request fails after `seconds`; the flow shows up in the database at the given check.
  const lostRequest = (seconds: number, appearsAt: number, error = unanswered()) => {
    mocks.request.mockImplementation(async () => { vi.advanceTimersByTime(seconds * 1000); throw error; });
    const check = vi.fn();
    for (let n = 1; n < appearsAt && n < 100; n++) check.mockResolvedValueOnce({ data: null, error: null });
    check.mockResolvedValue({ data: appearsAt < 100 ? { id: "flow" } : null, error: null });
    mocks.from.mockReturnValue({ select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), maybeSingle: check });
    return check;
  };

  it("reports success when the gateway gives up but the server finishes saving", async () => {
    vi.useFakeTimers({ now: 0 });
    const check = lostRequest(30, 3);
    const result = createFlow({ id: "flow" } as FlowInput);
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toEqual({ ok: true });
    expect(check).toHaveBeenCalledTimes(3);
    vi.useRealTimers();
  });

  it("stops looking two minutes after the request when nothing was saved", async () => {
    vi.useFakeTimers({ now: 0 });
    const check = lostRequest(30, 100);
    const result = expect(createFlow({ id: "flow" } as FlowInput)).rejects.toThrow("Sem resposta");
    await vi.advanceTimersByTimeAsync(120_000);
    await result;
    expect(check).toHaveBeenCalledTimes(20);
    vi.useRealTimers();
  });

  it("looks only once after a quick failure and never after a refusal", async () => {
    vi.useFakeTimers({ now: 0 });
    const offline = lostRequest(1, 100);
    await expect(createFlow({ id: "flow" } as FlowInput)).rejects.toThrow("Sem resposta");
    expect(offline).toHaveBeenCalledTimes(1);
    const refused = lostRequest(30, 1, new Error("Reconecte sua conta antes de agendar.") as never);
    await expect(createFlow({ id: "flow" } as FlowInput)).rejects.toThrow("Reconecte");
    expect(refused).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("rejects unconfirmed creation, control and sync responses", async () => {
    mocks.request.mockResolvedValue({});
    await expect(addFlowMedia("flow",["new"])).rejects.toThrow("confirmar");
    await expect(createFlow({id:"flow"} as FlowInput)).rejects.toThrow("confirmar");
    await expect(controlFlow("flow","pause")).rejects.toThrow("confirmar");
    await expect(addFlowAccounts("flow",["account"])).rejects.toThrow("confirmar");
    mocks.request.mockResolvedValue({added:0,queued:0});
    await expect(addFlowAccounts("flow",["account"])).resolves.toEqual({added:0,queued:0,refused:[]});
    expect(mocks.request).toHaveBeenLastCalledWith("add_flow_accounts",{id:"flow",account_ids:["account"]});
  });
});
