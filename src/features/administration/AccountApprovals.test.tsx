import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccountDecision, AccountSuspension } from "./AccountApprovals";
const mocks = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("./api", () => ({ adminRequest: mocks.request }));
afterEach(() => { cleanup(); vi.resetAllMocks(); });
function mount() {
  const saved = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { mutations: { retry: false } } })}><AccountDecision user={{ id: "fixture", email: "new@example.test", display_name: "Nova pessoa", is_admin: false, account_status: "pending" }} onSaved={saved} /></QueryClientProvider>);
  return saved;
}
describe("account review actions", () => {
  it("saves approval and refreshes the queue", async () => {
    mocks.request.mockResolvedValue({ ok: true }); const saved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar conta" }));
    await waitFor(() => expect(saved).toHaveBeenCalledOnce());
    expect(mocks.request).toHaveBeenCalledWith("approve_account", { user_id: "fixture", status: "approved" });
  });
  it("requires confirmation before rejecting and allows cancellation", async () => {
    mocks.request.mockResolvedValue({ ok: true }); mount();
    fireEvent.click(screen.getByRole("button", { name: "Rejeitar conta" }));
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("button", { name: "Confirmar rejeição" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Rejeitar conta" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar rejeição" }));
    await waitFor(() => expect(mocks.request).toHaveBeenCalledWith("approve_account", { user_id: "fixture", status: "rejected" }));
  });
  it("keeps the decision unsaved when the server rejects it", async () => {
    mocks.request.mockRejectedValue(new Error("Este cadastro já foi analisado.")); const saved = mount();
    fireEvent.click(screen.getByRole("button", { name: "Aprovar conta" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Este cadastro já foi analisado.");
    expect(saved).not.toHaveBeenCalled();
  });
});

describe("suspending someone already approved", () => {
  function person(account_status: "approved" | "suspended" | "pending", is_admin = false) {
    const saved = vi.fn();
    const user = { id: "fixture", email: "ana@example.test", display_name: "Ana", is_admin, account_status };
    render(<QueryClientProvider client={new QueryClient()}><AccountDecision user={user} onSaved={saved} /><AccountSuspension user={user} onSaved={saved} /></QueryClientProvider>);
    return saved;
  }
  it("says what stops, asks first and reports what was stopped", async () => {
    mocks.request.mockResolvedValue({ ok: true, flows: 2, posts: 1 }); const saved = person("approved");
    fireEvent.click(screen.getByRole("button", { name: "Suspender acesso" }));
    expect(screen.getByText(/os fluxos dela param/)).toBeInTheDocument();
    expect(mocks.request).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    fireEvent.click(screen.getByRole("button", { name: "Suspender acesso" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirmar suspensão" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Acesso suspenso. 2 fluxos parados e 1 post segurado.");
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("suspend_account", { user_id: "fixture", suspended: true });
    expect(saved).toHaveBeenCalledOnce();
  });
  it("gives the access back, without offering to approve again", async () => {
    mocks.request.mockResolvedValue({ ok: true, flows: 1, posts: 0 }); person("suspended");
    expect(screen.getByText("Acesso suspenso")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Aprovar conta" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Devolver acesso" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Acesso devolvido. 1 fluxo continua parado até a pessoa retomar.");
    expect(mocks.request).toHaveBeenCalledExactlyOnceWith("suspend_account", { user_id: "fixture", suspended: false });
  });
  it("is not offered for administrators nor for people not approved yet", () => {
    person("approved", true); person("pending");
    expect(screen.queryByRole("button", { name: "Suspender acesso" })).not.toBeInTheDocument();
  });
});
