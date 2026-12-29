import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AccountApprovalGate } from "./AccountApprovalGate";
import { useAdministrationAccess } from "./api";

const invoke = vi.hoisted(() => vi.fn());
const user = vi.hoisted(() => ({ id: "owner" }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({user}) }));
vi.mock("@/components/layout/AuthLayout", () => ({ default: ({children}: {children: React.ReactNode}) => children }));

const approved = {data:{account_status:"approved"}, error:null};
const network = {data:null,error:{name:"FunctionsFetchError"}};
const http = (status: number) => ({data:null,error:{context:new Response("gateway",{status})}});
function Editor() {
  useAdministrationAccess();
  return <input aria-label="Rascunho" />;
}
function mount() {
  const client = new QueryClient();
  const tree = () => <QueryClientProvider client={client}>
    <AccountApprovalGate><Editor /></AccountApprovalGate>
  </QueryClientProvider>;
  const view = render(tree());
  return () => view.rerender(tree());
}
async function tick(ms = 10) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}
beforeEach(() => { vi.useFakeTimers(); invoke.mockReset(); user.id = "owner"; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

it("preserva o rascunho se a verificação periódica falhar e depois se recuperar", async () => {
  invoke.mockResolvedValueOnce(approved).mockResolvedValueOnce(network)
    .mockResolvedValueOnce(http(503)).mockResolvedValue(approved);
  mount();
  await tick();
  const input = screen.getByLabelText("Rascunho");
  fireEvent.change(input,{target:{value:"Trabalho em andamento"}});
  expect(invoke).toHaveBeenCalledTimes(1);
  await tick(30_000);
  expect(invoke).toHaveBeenCalledTimes(2);
  await tick(1_100);
  expect(screen.getByLabelText("Rascunho")).toBe(input);
  await tick(2_000);
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(input).toHaveValue("Trabalho em andamento");
  expect(screen.getByLabelText("Rascunho")).toBe(input);
});

it("mantém a página de quem já foi aprovado enquanto a verificação não responde", async () => {
  invoke.mockResolvedValueOnce(approved).mockResolvedValue(network);
  mount();
  await tick();
  const input = screen.getByLabelText("Rascunho");
  fireEvent.change(input,{target:{value:"Trabalho em andamento"}});
  await tick(120_000);
  expect(screen.getByLabelText("Rascunho")).toBe(input);
  expect(input).toHaveValue("Trabalho em andamento");
  invoke.mockResolvedValue({data:{account_status:"rejected"}});
  await tick(40_000);
  expect(screen.queryByLabelText("Rascunho")).toBeNull();
});

it("não libera a primeira visita durante as tentativas e permite recuperação manual", async () => {
  invoke.mockResolvedValue(network);
  mount();
  await tick(3_500);
  expect(screen.queryByLabelText("Rascunho")).toBeNull();
  await tick(4_000);
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(screen.getByRole("alert")).toBeVisible();
  invoke.mockResolvedValue(approved);
  fireEvent.click(screen.getByText("Tentar novamente"));
  await tick();
  expect(screen.getByLabelText("Rascunho")).toBeVisible();
});

it.each([401,403])("bloqueia imediatamente após HTTP %i mesmo com aprovação anterior", async status => {
  invoke.mockResolvedValueOnce(approved).mockResolvedValueOnce(http(status));
  mount();
  await tick();
  expect(screen.getByLabelText("Rascunho")).toBeVisible();
  await tick(35_000);
  expect(screen.queryByLabelText("Rascunho")).toBeNull();
  expect(screen.getByRole("alert")).toBeVisible();
  expect(invoke).toHaveBeenCalledTimes(2);
});

it.each(["pending","rejected","invalid"])("respeita mudança de estado para %s", async account_status => {
  invoke.mockResolvedValueOnce(approved).mockResolvedValue({data:{account_status}});
  mount();
  await tick();
  expect(screen.getByLabelText("Rascunho")).toBeVisible();
  await tick(30_100);
  expect(screen.queryByLabelText("Rascunho")).toBeNull();
});

it("não transfere aprovação entre contas", async () => {
  invoke.mockResolvedValueOnce(approved).mockResolvedValue(network);
  const rerender = mount();
  await tick();
  expect(screen.getByLabelText("Rascunho")).toBeVisible();
  user.id = "another";
  rerender();
  await tick();
  expect(screen.queryByLabelText("Rascunho")).toBeNull();
});
