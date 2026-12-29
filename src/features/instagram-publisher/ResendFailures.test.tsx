import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
import { ResendFailures } from "./ResendFailures";

const account = (id: string, extra = {}) => ({ account_id: id, username: `conta_${id}`, ready: 3, posts: 4, doubtful: 0, missing: 0, later: 0, restricted: false, connected: true, paused: false, ...extra });
const refuse = (error: string) => ({ data: null, error: { context: { json: async () => ({ error }) } } });
const calls = (action: string) => invoke.mock.calls.map(([, options]) => options.body).filter((body) => body.action === action);
let answer: (body: Record<string, unknown>) => unknown;
const closed = vi.fn(), changed = vi.fn();
function open(accountId = "") {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retryDelay: 1 } } });
  return render(<QueryClientProvider client={client}><ResendFailures userId="u" accountId={accountId} onClose={closed} onChanged={changed} /></QueryClientProvider>);
}
beforeEach(() => {
  vi.clearAllMocks();
  invoke.mockImplementation(async (_name: string, options: { body: Record<string, unknown> }) => {
    const reply = answer(options.body);
    return reply && typeof reply === "object" && "error" in reply ? reply : { data: reply, error: null };
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const list = { accounts: [account("a", { doubtful: 2 }), account("b", { restricted: true }), account("c", { connected: false }), account("d", { ready: 0, posts: 0, missing: 1, later: 2 })] };

describe("reenviar as falhas de uma conta", () => {
  it("mostra só o que dá para reenviar e diz por que as outras não", async () => {
    answer = () => list;
    open();
    expect(await screen.findByRole("radio", { name: "@conta_a" })).toBeEnabled();
    for (const name of ["b", "c", "d"]) expect(screen.getByRole("radio", { name: `@conta_${name}` })).toBeDisabled();
    expect(screen.getByText("o Instagram ainda recusa os posts dela")).toBeInTheDocument();
    expect(screen.getByText("precisa reconectar")).toBeInTheDocument();
    expect(screen.getByText(/2 já saíram depois · 1 sem arquivo/)).toBeInTheDocument();
    expect(screen.getByText(/3 vídeos para reenviar · 2 dependem de você/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Escolha uma conta" })).toBeDisabled();
  });
  it("reenvia em partes, cada uma depois da anterior, com o intervalo escolhido", async () => {
    const done = vi.spyOn(toast, "success");
    let step = 0;
    answer = (body) => body.action === "failures" ? list : step++ === 0
      ? { sent: 60, missing: 1, last_at: "2026-12-30T10:00:00Z", next_at: "2026-12-30T12:00:00Z", more: true }
      : { sent: 5, missing: 0, last_at: "2026-12-30T20:00:00Z", next_at: "2026-12-30T22:00:00Z", more: false };
    // Opened with the account the page was filtering.
    open("a");
    const send = await screen.findByRole("button", { name: "Reenviar 3 vídeos" });
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "120" } });
    fireEvent.click(send); fireEvent.click(send);
    await waitFor(() => expect(closed).toHaveBeenCalledOnce());
    expect(calls("retry_account")).toEqual([
      { action: "retry_account", account_id: "a", gap_minutes: 120, from: undefined },
      { action: "retry_account", account_id: "a", gap_minutes: 120, from: "2026-12-30T12:00:00Z" },
    ]);
    expect(done).toHaveBeenCalledWith("65 posts voltaram para a fila de @conta_a. 1 ficou de fora: o arquivo não está mais guardado.");
    expect(changed).toHaveBeenCalled();
  });
  it("para e explica quando o Instagram recusa a conta ou o servidor ainda não conhece a função", async () => {
    answer = (body) => body.action === "failures" ? list : refuse("account_restricted");
    open("a");
    fireEvent.click(await screen.findByRole("button", { name: "Reenviar 3 vídeos" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("ainda está recusando os posts desta conta");
    expect(closed).not.toHaveBeenCalled();
    cleanup();
    answer = () => refuse("unknown_action");
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("O servidor ainda está recebendo esta novidade");
  });
});
