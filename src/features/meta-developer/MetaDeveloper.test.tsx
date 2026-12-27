import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ request: vi.fn(), browser: vi.fn() }));
vi.mock("@/features/instagram-publisher/login", () => ({ loginRequest: mocks.request }));
vi.mock("@/features/instagram-publisher/browser-login", () => ({ openBrowserLogin: mocks.browser }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
import MetaDeveloper from "./MetaDeveloper";
const callback = "https://project.supabase.co/functions/v1/instagram-login";
const app = { id: "app-one", name: "Instagram 01", appId: "123456", configId: "", active: true, createdAt: "", accountCount: 3, secretConfigured: true };
function show() {return render(<MemoryRouter><QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><MetaDeveloper onConnected={vi.fn()} /></QueryClientProvider></MemoryRouter>);}
const fold = (name: RegExp) => fireEvent.click(screen.getByText(name, { selector: "summary, summary *" }));
const choose = async (item: string, name = app.name) => {
 fireEvent.keyDown(screen.getByRole("button", { name: `Mais ações de ${name}` }), { key: "Enter" });
 fireEvent.click(await screen.findByRole("menuitem", { name: item }));
};
beforeEach(() => {
 vi.clearAllMocks(); mocks.request.mockResolvedValue({ apps: [app], ready: true, callback });
 mocks.browser.mockImplementation(async fn => { await fn(); return "popup"; });
});
it("matches the reference layout with private apps, required Config ID, real counts and callbacks", async () => {
 show(); await screen.findByText("App ID:");
 expect(screen.getByRole("heading", { name: "Apps Meta Developer" })).toBeVisible();
 expect(screen.getByText("3 contas")).toBeVisible();
 // With an app already registered, the form and the tutorial wait folded.
 expect(screen.getByLabelText(/Meta App ID/)).not.toBeVisible();
 fold(/Cadastrar um app/);
 expect(screen.getByRole("button", { name: "Adicionar app Meta" })).toBeVisible();
 expect(screen.getByLabelText("Callback do Instagram Login")).toHaveValue(callback);
 expect(screen.getByLabelText(/Config ID/)).toBeRequired();
 fold(/Como cadastrar sua API/);
 expect(screen.getByText("instagram_basic")).toBeVisible();
});
it("connects using the selected app", async () => {
 const fb = { ...app, id: "app-two", name: "Business 02", configId: "987654" };
 mocks.request.mockImplementation(async action => action === "invite" ? { url: "https://example.com/invite" } : { apps: [app, fb], ready: true, callback });
 show(); await screen.findByText("Business 02", { selector: "strong" });
 fireEvent.change(screen.getByLabelText("App para esta conexão"), { target: { value: "app-two" } });
 fireEvent.click(screen.getByRole("button", { name: "Conectar pelo Instagram" }));
 await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("invite", { app_id: "app-two" }));
});
it("uses server state for toggles and offers editing", async () => {
 show(); await screen.findByText("App ID:");
 mocks.request.mockResolvedValue({ apps: [{ ...app, active: false }], ready: false, callback });
 await choose("Desativar");
 expect(await screen.findByText("Desativado")).toBeVisible();
 expect(screen.getByRole("button", { name: "Conectar pelo Instagram" })).toBeDisabled();
 expect(mocks.request).toHaveBeenCalledWith("toggle_app", { id: app.id });
 await choose("Editar Config ID");
 expect(await screen.findByRole("heading", { name: "Editar Instagram 01" })).toBeVisible();
 expect(screen.getByLabelText(/Config ID/)).toBeRequired();
});
it("requires explicit deletion and reports backend protection for linked accounts", async () => {
 show(); await screen.findByText("App ID:");
 await choose("Excluir app");
 expect(mocks.request).not.toHaveBeenCalledWith("delete_app", expect.anything());
 mocks.request.mockRejectedValue(new Error("App tem contas vinculadas"));
 fireEvent.click(await screen.findByRole("button", { name: "Confirmar exclusão" }));
 await screen.findByText("App tem contas vinculadas");
 expect(mocks.request).toHaveBeenCalledWith("delete_app", { id: app.id });
});
it("handles empty and failed lists without inventing credentials", async () => {
 mocks.request.mockRejectedValueOnce(new Error("offline")); show();
 await screen.findByText("Não foi possível consultar seus apps.");
 expect(screen.getByRole("button", { name: "Conectar pelo Instagram" })).toBeDisabled();
 mocks.request.mockResolvedValue({ apps: [], ready: false, callback });
 fireEvent.click(screen.getByRole("button", { name: "Tentar novamente" }));
 await screen.findByText("Seu primeiro app começa aqui");
 expect(screen.getByRole("button", { name: "Adicionar app Meta" })).toBeVisible();
});
it("reports clipboard failure without claiming the callback was copied", async () => {
 Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) } });
 show(); await screen.findByText("App ID:");
 fireEvent.click(screen.getByRole("button", { name: "Copiar Callback do Instagram Login" }));
 await screen.findByText(/Não foi possível copiar/);
 expect(screen.queryByText("Endereço de retorno copiado.")).not.toBeInTheDocument();
});
it("saves a default and selects it for new connections", async () => {
 const second = { ...app, id: "app-two", name: "Segundo app" };
 mocks.request.mockResolvedValue({ apps: [app, second], ready: true, callback });
 show(); await screen.findByText("Segundo app", { selector: "strong" });
 mocks.request.mockResolvedValue({ apps: [app, { ...second, isDefault: true }], ready: true, callback });
 await choose("Definir como padrão", "Segundo app");
 expect(await screen.findByText("Padrão")).toBeVisible();
 expect(mocks.request).toHaveBeenCalledWith("set_default_app", { id: "app-two" });
 expect(screen.getByLabelText("App para esta conexão")).toHaveValue("app-two");
});
