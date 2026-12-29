import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlowRequests } from "./FlowRequests";

const request = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ publisherRequest: request }));
const ask = (flow_id: string, person: string, account_id: string) => ({
  flow_id, flow_name: `Fluxo ${flow_id}`, person_id: person, person, account_id, username: account_id, followers: 1200, created_at: "",
});
let received: ReturnType<typeof ask>[] = [];
let answer: (values: Record<string, unknown>) => unknown;
beforeEach(() => {
  received = [ask("1", "Ana", "alfa"), ask("1", "Ana", "beta"), ask("2", "Bia", "gama")];
  request.mockReset().mockImplementation(async (action: string, values: { account_ids: string[] }) => {
    if (action === "list_flow_requests") return { received, sent: [] };
    received = received.filter((item) => !values.account_ids.includes(item.account_id));
    return answer(values);
  });
});
function mount(flowId?: string) {
  const changed = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <FlowRequests userId="u" flowId={flowId} onChanged={changed} /></QueryClientProvider>);
  return changed;
}

describe("requests to enter a flow", () => {
  it("shows who asks, which accounts, and accepts only the marked ones", async () => {
    answer = () => ({ added: 1, queued: 30, refused: [] });
    const changed = mount();
    expect(await screen.findAllByRole("article")).toHaveLength(2);
    expect(screen.getByText("Ana")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/@beta/));
    fireEvent.click(screen.getByRole("button", { name: "Aceitar 1 conta" }));
    expect(await screen.findByRole("status")).toHaveTextContent("1 conta no fluxo Fluxo 1, com 30 posts na fila.");
    expect(request).toHaveBeenCalledWith("accept_flow_request", { id: "1", person_id: "Ana", account_ids: ["alfa"] });
    expect(changed).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.queryByLabelText(/@alfa/)).not.toBeInTheDocument());
    expect(screen.getByLabelText(/@beta/)).toBeInTheDocument();
  });
  it("refuses without touching the flow", async () => {
    answer = () => ({ ok: true });
    const changed = mount("2");
    expect(await screen.findAllByRole("article")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Recusar" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Pedido recusado");
    expect(request).toHaveBeenCalledWith("drop_flow_requests", { id: "2", account_ids: ["gama"] });
    expect(changed).not.toHaveBeenCalled();
  });
  it("explains an account that cannot enter yet, and a refusal of the server", async () => {
    answer = () => ({ added: 0, queued: 0, refused: [{ id: "gama", username: "gama" }] });
    mount("2");
    fireEvent.click(await screen.findByRole("button", { name: "Aceitar" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Ainda não dá para entrar: @gama");
  });
  it("takes no space without requests or while the server is older than the page", async () => {
    request.mockReset().mockRejectedValue(new Error("unknown_action"));
    mount();
    await waitFor(() => expect(request).toHaveBeenCalled());
    expect(screen.queryByRole("region")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
