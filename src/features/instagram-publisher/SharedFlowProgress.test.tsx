import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SharedFlowProgress } from "./SharedFlowProgress";

const request = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ publisherRequest: request }));
function show(onChanged?: () => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <SharedFlowProgress userId="guest" onChanged={onChanged} />
    </QueryClientProvider>,
  );
}
describe("participant progress panel", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("shows the original flow, own account totals and publication history", async () => {
    request.mockResolvedValue([{ flow_id: "flow", flow_name: "Fluxo original", state: "paused", account_id: "mine", username: "meuperfil", counts: { published: 5, scheduled: 2, failed: 1 }, next_at: "2026-11-14T12:00:00Z", recent: [{ id: "job", status: "failed", format: "Reel", scheduled_at: "2026-11-13T12:00:00Z", published_at: null }] }]);
    show();
    expect(await screen.findByText("Fluxo original · @meuperfil")).toBeInTheDocument();
    expect(screen.getByText(/5 publicado\(s\) · 2 na fila/)).toBeInTheDocument();
    expect(screen.getByText(/aguardando retomada/)).toBeInTheDocument();
    fireEvent.click(screen.getByText("Ver últimas publicações e agendamentos"));
    expect(screen.getByText("Reel · Falhou")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Cancelar fluxo/ })).not.toBeInTheDocument();
  });

  it("offers recovery on failure and removes accounts when access is revoked", async () => {
    request.mockRejectedValueOnce(new Error("offline")).mockResolvedValue([]);
    show();
    expect(await screen.findByRole("alert")).toHaveTextContent("Não foi possível atualizar");
    fireEvent.click(screen.getByRole("button", { name: "Atualizar acompanhamento" }));
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Acompanhamento de fluxos compartilhados" })).not.toBeInTheDocument();
  });

  it("starts collapsed in a compact summary bar when more than 3 accounts are shared and expands on click", async () => {
    request.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        flow_id: "flow",
        flow_name: "1 bianca",
        state: "active",
        account_id: `acc-${i}`,
        username: `perfil_${i}`,
        counts: { published: 1, scheduled: 10 },
        next_at: "2026-12-12T15:00:00Z",
        recent: [],
      })),
    );
    show();
    expect(await screen.findByText(/5 conta\(s\) · 5 publicado\(s\) · 50 na fila/)).toBeInTheDocument();
    expect(screen.queryByText("1 bianca · @perfil_0")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Ver contas (5)" }));
    expect(screen.getByText("1 bianca · @perfil_0")).toBeInTheDocument();
  });

  it("lets a participant leave a shared flow with confirmation", async () => {
    const onChanged = vi.fn();
    let remaining = [
      {
        flow_id: "flow-1",
        flow_name: "Fluxo compartilhado",
        state: "active",
        account_id: "acc-1",
        username: "minhaconta",
        counts: { published: 2, scheduled: 3 },
        next_at: "2026-12-14T10:00:00Z",
        recent: [],
      },
    ];
    request.mockImplementation(async (action: string) => {
      if (action === "shared_flow_progress") return remaining;
      if (action === "revoke_shared_flow_account") {
        remaining = [];
        return { ok: true };
      }
      return [];
    });

    show(onChanged);
    expect(await screen.findByText("Fluxo compartilhado · @minhaconta")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Sair do fluxo Fluxo compartilhado com @minhaconta" }),
    );
    expect(screen.getByText("Sair do fluxo compartilhado")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sair do fluxo" }));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("revoke_shared_flow_account", {
        id: "flow-1",
        account_id: "acc-1",
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: "Acompanhamento de fluxos compartilhados" }),
      ).not.toBeInTheDocument(),
    );
  });

  it("lets a participant leave with all accounts in the same shared flow", async () => {
    const onChanged = vi.fn();
    let remaining = [
      {
        flow_id: "flow-multi",
        flow_name: "Campanha X",
        state: "active",
        account_id: "acc-1",
        username: "perfil_a",
        counts: { published: 1, scheduled: 2 },
        next_at: null,
        recent: [],
      },
      {
        flow_id: "flow-multi",
        flow_name: "Campanha X",
        state: "active",
        account_id: "acc-2",
        username: "perfil_b",
        counts: { published: 0, scheduled: 2 },
        next_at: null,
        recent: [],
      },
    ];
    request.mockImplementation(async (action: string, payload?: { account_id?: string }) => {
      if (action === "shared_flow_progress") return remaining;
      if (action === "revoke_shared_flow_account") {
        remaining = remaining.filter((item) => item.account_id !== payload?.account_id);
        return { ok: true };
      }
      return [];
    });

    show(onChanged);
    expect(await screen.findByText("Campanha X · @perfil_a")).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole("button", { name: "Sair do fluxo Campanha X com @perfil_a" }),
    );
    expect(screen.getByRole("button", { name: "Remover apenas @perfil_a" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sair com todas (2)" }));

    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("revoke_shared_flow_account", {
        id: "flow-multi",
        account_id: "acc-1",
      }),
    );
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith("revoke_shared_flow_account", {
        id: "flow-multi",
        account_id: "acc-2",
      }),
    );
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
  });

  it("shows an error alert if leaving the shared flow fails", async () => {
    request.mockImplementation(async (action: string) => {
      if (action === "shared_flow_progress") {
        return [
          {
            flow_id: "flow-err",
            flow_name: "Fluxo erro",
            state: "active",
            account_id: "acc-err",
            username: "perfil_err",
            counts: { published: 0, scheduled: 1 },
            next_at: null,
            recent: [],
          },
        ];
      }
      if (action === "revoke_shared_flow_account") {
        throw new Error("Falha ao remover");
      }
      return [];
    });

    show();
    expect(await screen.findByText("Fluxo erro · @perfil_err")).toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Sair do fluxo Fluxo erro com @perfil_err" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sair do fluxo" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Falha ao remover");
  });
});
