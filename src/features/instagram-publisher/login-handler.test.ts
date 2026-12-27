// @vitest-environment node
// Runs the real instagram-login function; only Meta and the database are simulated.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
const fake = vi.hoisted(() => ({ tables: {} as Record<string, Record<string, unknown>[]>, rpc: vi.fn() }));
vi.mock("../../../supabase/functions/_shared/account-approval.ts", () => ({ requireApprovedAccount: () => {} }));
vi.mock("../../../supabase/functions/_shared/aws-backend.ts", () => ({
  createBackendClient: () => ({
    rpc: fake.rpc,
    from(name: string) {
      const tests: ((row: Row) => boolean)[] = [];
      let patch: Row | null = null;
      const run = () => {
        const rows = (fake.tables[name] ??= []).filter((row) => tests.every((test) => test(row)));
        if (patch) for (const row of rows) Object.assign(row, patch);
        return rows.map((row) => ({ ...row }));
      };
      const query = {
        select: () => query,
        update: (values: Row) => { patch = values; return query; },
        eq: (key: string, value: unknown) => { tests.push((row) => row[key] === value); return query; },
        is: (key: string, value: unknown) => { tests.push((row) => (row[key] ?? null) === value); return query; },
        not: (key: string) => { tests.push((row) => row[key] != null); return query; },
        gt: (key: string, value: string) => { tests.push((row) => String(row[key]) > value); return query; },
        maybeSingle: async () => ({ data: run()[0] ?? null, error: null }),
        then: (resolve: (value: unknown) => void) => resolve({ data: run(), error: null }),
      };
      return query;
    },
  }),
}));

const USER = "00000000-0000-4000-8000-000000000001";
const verifier = "a".repeat(64);
const sha = async (value: string) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))), (byte) => byte.toString(16).padStart(2, "0")).join("");
let handler: (request: Request) => Promise<Response>;
let assigned: { id: string; username: string }[];
let noPublishing: string[];

async function call(action: string, values: Row = {}) {
  const response = await handler(new Request("https://api.example.com/functions/v1/instagram-login", { method: "POST", body: JSON.stringify({ action, ...values }) }));
  return { status: response.status, body: await response.json() };
}
const login = () => fake.tables.ig_login_states[0];
const finish = () => call("finish", { code: "code", state: "state", verifier, allow_selection: true });

beforeAll(async () => {
  vi.stubGlobal("Deno", {
    env: { get: (name: string) => ({ AWS_API_URL: "https://api.example.com", AWS_SERVICE_ROLE_KEY: "server-key" } as Record<string, string>)[name] },
    serve: (serve: typeof handler) => { handler = serve; },
  });
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL) => {
    const url = new URL(String(input));
    const reply = (data: unknown) => new Response(JSON.stringify(data));
    if (url.pathname.endsWith("/oauth/access_token")) return reply({ access_token: "meta-token" });
    if (url.pathname.endsWith("/debug_token")) return reply({ data: { is_valid: true, app_id: "12345", type: "SYSTEM_USER", expires_at: 0, scopes: ["instagram_basic", "instagram_content_publish"] } });
    if (url.pathname.endsWith("/me")) return reply({ client_business_id: "777" });
    if (url.pathname.endsWith("/me/assigned_instagram_accounts")) return reply({ data: assigned });
    if (url.pathname.endsWith("/content_publishing_limit")) return reply(noPublishing.some((id) => url.pathname.includes(id)) ? { error: { code: 10 } } : { data: [{ quota_usage: 0 }] });
    throw new Error("unexpected " + url.pathname);
  }));
  await import("../../../supabase/functions/instagram-login/index.ts");
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(async () => {
  assigned = [{ id: "10001", username: "antiga" }, { id: "10002", username: "nova.a" }, { id: "10003", username: "nova.b" }];
  noPublishing = [];
  fake.tables = {
    ig_login_states: [{
      state_hash: await sha("state"), verifier_hash: await sha(verifier), user_id: USER, meta_app_id: null,
      expires_at: new Date(Date.now() + 60_000).toISOString(), pending_grant: null, expected_username: null, expected_graph_id: null,
      operation_status: "pending", operation_updated_at: new Date().toISOString(), operation_result: null, selection_hash: null, selected_graph_id: null,
    }],
    ig_publisher_connections: [{ user_id: USER, graph_id: "10001" }, { user_id: "another-user", graph_id: "10002" }],
    instagram_accounts: [{ id: "acc-10001", user_id: USER, username: "antiga", folder: "Loja" }],
    ig_account_folders: [{ user_id: USER, folders: ["Loja", "Moda"] }],
  };
  fake.rpc.mockReset().mockImplementation(async (name: string, values: Row) => {
    if (name === "ig_login_config") return { data: { meta_app_id: "12345", meta_app_secret: "secret", meta_config_id: "54321" }, error: null };
    if (name === "ig_connect_chosen_account") {
      fake.tables.instagram_accounts.push({ id: `acc-${values.p_graph}`, user_id: USER, username: values.p_username, folder: "" });
      return { data: `acc-${values.p_graph}`, error: null };
    }
    if (name === "ig_complete_login") {
      const result = { username: values.p_username };
      Object.assign(login(), { operation_status: "completed", operation_result: result, pending_grant: null });
      return { data: result, error: null };
    }
    throw new Error("unexpected rpc " + name);
  });
});

describe("instagram-login function", () => {
  it("connects several accounts of one authorization and then discards the credential", async () => {
    const choice = (await finish()).body;
    expect(choice.accounts).toEqual([{ id: "10001", username: "antiga", connected: true }, { id: "10002", username: "nova.a" }, { id: "10003", username: "nova.b" }]);
    expect(choice.folders).toEqual(["Loja", "Moda"]);
    expect(JSON.stringify(choice)).not.toContain("meta-token");
    for (const id of ["10002", "10003"]) {
      expect(await call("connect_account", { selection: choice.selection, verifier, account_id: id, folder: "Moda" }))
        .toEqual({ status: 200, body: { ok: true, account_id: `acc-${id}`, username: id === "10002" ? "nova.a" : "nova.b" } });
    }
    expect(fake.rpc).toHaveBeenCalledWith("ig_connect_chosen_account", expect.objectContaining({ p_graph: "10002", p_username: "nova.a", p_token: "meta-token", p_business: "777" }));
    expect(fake.tables.instagram_accounts.map((row) => [row.id, row.folder])).toEqual([["acc-10001", "Loja"], ["acc-10002", "Moda"], ["acc-10003", "Moda"]]);
    expect((await call("finish_selection", { selection: choice.selection, verifier })).body).toEqual({ ok: true });
    expect(login()).toMatchObject({ operation_status: "restart_required", pending_grant: null });
    expect(await call("connect_account", { selection: choice.selection, verifier, account_id: "10002" })).toEqual({ status: 400, body: { error: "authorization_restart_required" } });
  });

  it("refuses one account without closing the choice for the others", async () => {
    const { selection } = (await finish()).body;
    noPublishing = ["10002"];
    expect((await call("connect_account", { selection, verifier, account_id: "10002" })).body).toEqual({ error: "meta_authorization_failed" });
    expect((await call("connect_account", { selection, verifier, account_id: "99999" })).body).toEqual({ error: "invalid_selection" });
    expect((await call("connect_account", { selection, verifier: "f".repeat(64), account_id: "10003" })).status).toBe(400);
    expect((await call("connect_account", { selection, verifier, account_id: "10003" })).body.ok).toBe(true);
    expect(fake.rpc.mock.calls.filter(([name]) => name === "ig_connect_chosen_account")).toHaveLength(1);
  });

  it("still connects a single account the way it always did", async () => {
    const { selection } = (await finish()).body;
    expect((await call("select_account", { selection, verifier, account_id: "10003" })).body).toMatchObject({ username: "nova.b" });
    expect(login()).toMatchObject({ operation_status: "completed", selected_graph_id: "10003", pending_grant: null });
    expect(fake.rpc).not.toHaveBeenCalledWith("ig_connect_chosen_account", expect.anything());
  });

  it("connects right away when Meta returns only one account", async () => {
    assigned = [{ id: "10002", username: "nova.a" }];
    expect((await finish()).body).toMatchObject({ username: "nova.a" });
    expect(fake.rpc).toHaveBeenCalledWith("ig_complete_login", expect.objectContaining({ p_graph: "10002" }));
  });

  it("offers the choice again after a reload, without the accounts already connected as new", async () => {
    const { selection } = (await finish()).body;
    fake.tables.ig_publisher_connections.push({ user_id: USER, graph_id: "10002" });
    const again = (await call("recovery_status", { selection, verifier })).body;
    expect(again.status).toBe("selection_required");
    expect(again.result.accounts.filter((account: Row) => account.connected).map((account: Row) => account.id)).toEqual(["10001", "10002"]);
  });
});
