import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  checkAccount,
  type CheckRepository,
  type HealthRow,
} from "../../../supabase/functions/instagram-monitor/check";
beforeAll(() => {
  if (!("timeout" in AbortSignal)) {
    Object.defineProperty(AbortSignal, "timeout", {
      value: () => new AbortController().signal,
    });
  }
});
const row: HealthRow = {
  account_id: "a",
  user_id: "owner",
  state: "healthy",
  candidate: "healthy",
  failures: 0,
  lease: "lease",
  checked_at: null,
  next_check_at: new Date().toISOString(),
};
function setup() {
  const repo: CheckRepository = {
    connection: vi.fn(async () => ({
      graph_id: "123",
      secret_id: "secret",
      provider: "instagram",
    })),
    token: vi.fn(async () => "private-token"),
    save: vi.fn(async () => {}),
    recordFollowers: vi.fn(async () => {}),
  };
  const graph = vi.fn(async () =>
    new Response(JSON.stringify({ id: "123" }), { status: 200 })
  );
  return { repo, graph };
}
describe("Meta health checks", () => {
  it("checks the owning connection and sends credentials only in Authorization", async () => {
    const { repo, graph } = setup();
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.connection).toHaveBeenCalledWith("a", "owner");
    const [url, init] = graph.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.hostname).toBe("graph.instagram.com");
    expect(url.searchParams.has("access_token")).toBe(false);
    expect(init.headers).toEqual({ Authorization: "Bearer private-token" });
    expect(repo.save).toHaveBeenCalledWith(
      row,
      expect.objectContaining({
        state: "healthy",
        failures: 0,
        error_code: null,
        last_healthy_at: expect.any(String),
      }),
    );
  });
  it("does not manufacture account alerts when Vault fails or a connection is deleted", async () => {
    const { repo, graph } = setup();
    vi.mocked(repo.token).mockRejectedValue(new Error("vault"));
    await expect(checkAccount(repo, row, graph as typeof fetch)).rejects
      .toThrow("vault");
    expect(repo.save).not.toHaveBeenCalled();
    expect(graph).not.toHaveBeenCalled();
    vi.mocked(repo.connection).mockResolvedValue(null);
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.save).not.toHaveBeenCalled();
  });
  it("requires reconnection for a missing token but no graph call", async () => {
    const { repo, graph } = setup();
    vi.mocked(repo.token).mockResolvedValue(null);
    await checkAccount(repo, row, graph as typeof fetch);
    expect(graph).not.toHaveBeenCalled();
    expect(repo.save).toHaveBeenCalledWith(
      row,
      expect.objectContaining({
        state: "reconnect",
        error_code: "credential_missing",
      }),
    );
  });
  it("does not misdiagnose a mismatched identity or unknown API error as an inaccessible profile", async () => {
    const { repo, graph } = setup();
    graph.mockResolvedValue(new Response(JSON.stringify({ id: "other" })));
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.save).toHaveBeenLastCalledWith(
      row,
      expect.objectContaining({
        state: "healthy",
        candidate: "temporary",
        error_code: "identity_mismatch",
      }),
    );
    graph.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 999 } }), { status: 400 }),
    );
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.save).toHaveBeenLastCalledWith(
      row,
      expect.objectContaining({ candidate: "temporary" }),
    );
  });
  it("confirms repeated unavailable errors and recovers on a valid response", async () => {
    const { repo, graph } = setup();
    graph.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }),
    );
    await checkAccount(
      repo,
      { ...row, candidate: "unavailable", failures: 1 },
      graph as typeof fetch,
    );
    expect(repo.save).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ state: "unavailable", failures: 2 }),
    );
    graph.mockResolvedValue(new Response(JSON.stringify({ id: "123" })));
    await checkAccount(
      repo,
      { ...row, state: "unavailable" },
      graph as typeof fetch,
    );
    expect(repo.save).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        state: "healthy",
        candidate: "healthy",
        failures: 0,
      }),
    );
  });
  it("records the follower snapshot on healthy checks so the 200-follower alert can fire", async () => {
    const { repo, graph } = setup();
    graph.mockResolvedValue(
      new Response(
        JSON.stringify({ id: "123", followers_count: 250.9 }),
        { status: 200 },
      ),
    );
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.recordFollowers).toHaveBeenCalledWith("a", "owner", 250);
    const [url] = graph.mock.calls[0] as unknown as [URL, RequestInit];
    expect(url.searchParams.get("fields")).toContain("followers_count");
  });
  it("does not record a follower snapshot when the profile check fails", async () => {
    const { repo, graph } = setup();
    graph.mockResolvedValue(
      new Response(JSON.stringify({ error: { code: 100 } }), { status: 400 }),
    );
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.recordFollowers).not.toHaveBeenCalled();
  });
  it("synchronizes the real Instagram @username from Meta and accepts user_id identity on Instagram Login", async () => {
    const { repo, graph } = setup();
    const syncAccount = vi.fn(async () => {});
    repo.syncAccount = syncAccount;
    graph.mockResolvedValue(
      new Response(
        JSON.stringify({ id: "app-scoped-999", user_id: "123", username: "novo.handle_real" }),
        { status: 200 },
      ),
    );
    await checkAccount(repo, row, graph as typeof fetch);
    expect(repo.save).toHaveBeenCalledWith(
      row,
      expect.objectContaining({
        state: "healthy",
        failures: 0,
        error_code: null,
      }),
    );
    expect(syncAccount).toHaveBeenCalledWith("a", "owner", {
      username: "novo.handle_real",
    });
  });
  it.each([429,503,200])("does not treat an inconclusive quota response (%s) as restored permission", async status => {
    const { repo, graph } = setup();
    graph.mockResolvedValueOnce(Response.json({ id: "123", username: "loja_real" }))
      .mockResolvedValueOnce(Response.json({}, { status }));
    await checkAccount(repo, { ...row, state:"permissions",candidate:"permissions",failures:1 },graph as typeof fetch);
    expect(repo.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({state:"permissions"}));
  });
  it("preserves a permissions alert when basic profile read succeeds but content_publishing_limit still fails", async () => {
    const { repo, graph } = setup();
    graph
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "123", username: "loja_real" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 200 } }), { status: 403 }),
      );
    await checkAccount(
      repo,
      { ...row, state: "permissions", candidate: "permissions", failures: 1 },
      graph as typeof fetch,
    );
    expect(graph).toHaveBeenCalledTimes(2);
    expect(repo.save).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        state: "permissions",
        candidate: "permissions",
        error_code: "meta_200",
      }),
    );

    graph
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "123", username: "loja_real" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [{ quota_usage: 0 }] }), { status: 200 }),
      );
    await checkAccount(
      repo,
      { ...row, state: "permissions", candidate: "permissions", failures: 1 },
      graph as typeof fetch,
    );
    expect(repo.save).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({
        state: "healthy",
        candidate: "healthy",
        failures: 0,
        error_code: null,
      }),
    );
  });
});
