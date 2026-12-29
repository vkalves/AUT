import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlowSharingDialog } from "./FlowSharingDialog";

const request = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ publisherRequest: request }));

function mount(target: { id: string; name: string } | null, onChanged = vi.fn()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return {
    onChanged,
    ...render(
      <QueryClientProvider client={client}>
        <FlowSharingDialog target={target} userId="user-1" onClose={vi.fn()} onChanged={onChanged} />
      </QueryClientProvider>,
    ),
  };
}

describe("FlowSharingDialog", () => {
  beforeEach(() => {
    request.mockReset();
  });

  it("lets the flow owner generate, regenerate, and remove participating shared accounts", async () => {
    request.mockImplementation(async (action: string) => {
      if (action === "list_flow_participants") {
        return [{ account_id: "acc-guest", username: "convidado" }];
      }
      if (action === "create_flow_invite") {
        return { code: "a".repeat(32) };
      }
      if (action === "revoke_shared_flow_account") {
        return { ok: true };
      }
      return [];
    });

    const { onChanged } = mount({ id: "flow-1", name: "Campanha Principal" });

    expect(await screen.findByText("@convidado")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Gerar código" }));
    expect(await screen.findByDisplayValue("a".repeat(32))).toBeInTheDocument();

    // Regenerating replaces the code with a new one.
    request.mockImplementationOnce(async () => ({ code: "b".repeat(32) }));
    fireEvent.click(screen.getByRole("button", { name: "Gerar novo código" }));
    expect(await screen.findByDisplayValue("b".repeat(32))).toBeInTheDocument();

    // Owner removes participating account.
    fireEvent.click(screen.getByRole("button", { name: "Remover conta" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalled());
    expect(request).toHaveBeenCalledWith("revoke_shared_flow_account", {
      id: "flow-1",
      account_id: "acc-guest",
    });
  });

  it("discards a late preview when the invitation code changed", async () => {
    let finish!: (value: unknown) => void;
    request.mockImplementation((action: string) => action === "preview_flow_invite"
      ? new Promise(resolve => { finish = resolve; }) : Promise.resolve([]));
    mount(null);
    const input = screen.getByLabelText("Código do fluxo");
    fireEvent.change(input, {target:{value:"a".repeat(32)}});
    fireEvent.click(screen.getByRole("button",{name:"Buscar fluxo"}));
    fireEvent.change(input, {target:{value:"b".repeat(32)}});
    finish({name:"Fluxo antigo",accounts:[{id:"a",username:"alfa"}]});
    await waitFor(() => expect(screen.getByRole("button",{name:"Buscar fluxo"})).toBeEnabled());
    expect(screen.queryByText("Fluxo antigo")).not.toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Pedir para entrar"})).not.toBeInTheDocument();
  });

  it("tells the guest that the owner still has to accept, and lets them give up", async () => {
    let sent = [{ flow_id: "f", flow_name: "Fluxo", account_id: "a", username: "alfa", created_at: "" }];
    request.mockImplementation(async (action: string) => {
      if (action === "preview_flow_invite") return { name: "Fluxo", accounts: [{ id: "a", username: "alfa" }] };
      if (action === "accept_flow_invite") return { added: 0, queued: 0, requested: 1, refused: [] };
      if (action === "list_flow_requests") return { received: [], sent };
      if (action === "drop_flow_requests") sent = [];
      return [];
    });
    mount(null);
    fireEvent.change(screen.getByLabelText("Código do fluxo"), { target: { value: "a".repeat(32) } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar fluxo" }));
    expect(await screen.findByText(/vê o seu nome \(ou e-mail\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("@alfa"));
    fireEvent.click(screen.getByRole("button", { name: "Pedir para entrar" }));
    expect(await screen.findByText(/Pedido enviado com 1 conta\(s\)/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: "Desistir" }));
    expect(await screen.findByText("Pedido retirado.")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("drop_flow_requests", { id: "f", account_ids: ["a"] });
    await waitFor(() => expect(screen.queryByText("Esperando o dono aceitar")).not.toBeInTheDocument());
  });

  it("tells the guest which accounts stayed out while the others joined", async () => {
    request.mockImplementation(async (action: string) => {
      if (action === "preview_flow_invite") return { name: "Fluxo", accounts: [{ id: "a", username: "alfa" }, { id: "b", username: "beta" }] };
      if (action === "accept_flow_invite") return { added: 1, queued: 4, refused: [{ id: "b", username: "beta", state: "reconnect" }] };
      return [];
    });
    const { onChanged } = mount(null);
    fireEvent.change(screen.getByLabelText("Código do fluxo"), { target: { value: "a".repeat(32) } });
    fireEvent.click(screen.getByRole("button", { name: "Buscar fluxo" }));
    for (const box of await screen.findAllByRole("checkbox")) fireEvent.click(box);
    fireEvent.click(screen.getByRole("button", { name: "Pedir para entrar" }));
    expect(await screen.findByText(/Ficaram de fora: @beta/)).toBeInTheDocument();
    expect(screen.getByText(/1 conta\(s\) sincronizada\(s\)/)).toBeInTheDocument();
    expect(onChanged).toHaveBeenCalled();
  });

  it("lets a guest preview a Reels Teste invite, select accounts, and see sync counts", async () => {
    request.mockImplementation(async (action: string) => {
      if (action === "list_shared_flow_accounts") return [];
      if (action === "preview_flow_invite") {
        return {
          name: "Fluxo Teste",
          trial_reels: true,
          accounts: [{ id: "acc-1", username: "perfil_grande" }],
        };
      }
      if (action === "accept_flow_invite") {
        return { added: 1, queued: 4 };
      }
      return [];
    });

    const { onChanged } = mount(null);

    fireEvent.change(screen.getByLabelText("Código do fluxo"), {
      target: { value: `  ${"c".repeat(32)}  ` },
    });
    fireEvent.click(screen.getByRole("button", { name: "Buscar fluxo" }));

    expect(await screen.findByText("Reels Teste (+200 seguidores)")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("@perfil_grande"));
    fireEvent.click(screen.getByRole("button", { name: "Pedir para entrar" }));

    expect(await screen.findByText("1 conta(s) sincronizada(s) com o fluxo (4 postagem(ns) na fila).")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("accept_flow_invite", {
      code: "c".repeat(32),
      account_ids: ["acc-1"],
    });
    expect(onChanged).toHaveBeenCalled();
  });
});
