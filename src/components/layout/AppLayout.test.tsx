import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "qa", email: "qa@example.test" }, signOut: vi.fn() }) }));
vi.mock("@/components/shortcuts/Shortcuts", () => ({ Shortcuts: () => null }));
vi.mock("@/features/agonia/preferences", () => ({ usePreferencesSync: () => undefined }));
vi.mock("@/features/instagram-publisher/PublicationSound", () => ({ PublicationFeedback: () => null }));
vi.mock("@/features/instagram-publisher/InstagramAlerts", () => ({ useInstagramMonitor: () => ({ data: { alerts: [] } }), InstagramAlerts: () => null }));
const adminAccess = vi.hoisted(() => ({ is_admin: false }));
vi.mock("@/features/administration/api", () => ({ useAdministrationAccess: () => ({ data: adminAccess }) }));
import { AppLayout } from "./AppLayout";
function Location() { return <output aria-label="Rota atual">{useLocation().pathname}</output>; }
function show() { render(<MemoryRouter initialEntries={["/avanca"]}><AppLayout><Location /></AppLayout></MemoryRouter>); }
afterEach(() => { cleanup(); localStorage.clear(); adminAccess.is_admin = false; });
const destinations = ["/avanca", "/avanca/fluxos", "/avanca/minerar", "/avanca/baixar-midias", "/avanca/conectar", "/avanca/meta-developer", "/avanca/instagram", "/avanca/scheduled", "/avanca/reels", "/avanca/alertas", "/avanca/visualizacoes", "/avanca/settings", "/avanca/profile"];
describe("Avança — navegação preservada", () => {
  it("mostra a administração apenas quando o servidor reconhece o administrador", () => {
    show();
    expect(screen.queryByRole("link", { name: "Administração" })).not.toBeInTheDocument();
    cleanup(); adminAccess.is_admin = true; show();
    expect(screen.getByRole("link", { name: "Administração" })).toHaveAttribute("href", "/avanca/admin");
  });
  it("prioriza fluxos, agendamentos e publicações na barra móvel, mantendo os demais destinos em Mais", () => {
    show();
    const quickNav = screen.getByRole("navigation", { name: "Navegação rápida" });
    expect(within(quickNav).getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(["/avanca", "/avanca/fluxos", "/avanca/scheduled", "/avanca/reels"]);
    expect(within(quickNav).getByRole("button", { name: "Mais opções" })).toBeInTheDocument();
  });
  it("inicia minimizado, expande ao passar o mouse e minimiza ao retirar o mouse, mantendo todos os destinos acessíveis", () => {
    show();
    const sidebar = screen.getByRole("complementary", { name: "Menu lateral" });
    const nav = screen.getByRole("navigation", { name: "Menu principal" });
    const shell = sidebar.closest(".workspace-shell");

    expect(shell).not.toHaveClass("shell-expanded");
    expect(screen.getByRole("button", { name: "Expandir menu lateral" })).toHaveAttribute("aria-expanded", "false");

    const links = within(nav).getAllByRole("link");
    expect(links.map(a => a.getAttribute("href"))).toEqual(destinations);
    for (const link of links) {
      expect(link).toHaveAccessibleName();
      fireEvent.click(link);
      expect(screen.getByLabelText("Rota atual")).toHaveTextContent(link.getAttribute("href")!);
    }

    fireEvent.mouseEnter(sidebar);
    expect(shell).toHaveClass("shell-expanded");
    expect(screen.getByRole("button", { name: "Recolher menu lateral" })).toHaveAttribute("aria-expanded", "true");
    expect(within(nav).getByText("Agendamentos")).toBeInTheDocument();

    fireEvent.mouseLeave(sidebar);
    expect(shell).not.toHaveClass("shell-expanded");
    expect(screen.getByRole("button", { name: "Expandir menu lateral" })).toHaveAttribute("aria-expanded", "false");
    expect(within(nav).queryByText("Agendamentos")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Expandir menu lateral" }));
    expect(shell).toHaveClass("shell-expanded");
    fireEvent.click(screen.getByRole("button", { name: "Recolher menu lateral" }));
    expect(shell).not.toHaveClass("shell-expanded");
  });
  it("mantém todos os destinos no menu móvel e fecha ao navegar", () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Mais opções" }));
    const dialog = screen.getByRole("dialog", { name: "Menu principal" });
    const nav = within(dialog).getByRole("navigation", { name: "Menu principal" });
    expect(within(nav).getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(destinations);
    fireEvent.click(within(nav).getByRole("link", { name: "Configurações" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Rota atual")).toHaveTextContent("/avanca/settings");
  });
  it("fecha com Escape e restaura o foco ao acionador", () => {
    show();
    const trigger = screen.getByRole("button", { name: "Abrir menu" });
    trigger.focus();
    fireEvent.click(trigger);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });
});
