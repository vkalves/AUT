import { act, render, screen } from "@testing-library/react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { expect, it, vi } from "vitest";
vi.mock("@/contexts/AuthContext", () => ({ AuthProvider: ({ children }: { children: React.ReactNode }) => children, useAuth: () => ({ user: null, loading: false }) }));
vi.mock("./pages/Auth", () => ({ default: () => <h1>Entrar</h1> }));
import App from "./App";

// The notice of an account reaching 200 followers has a link and used to take the whole site down.
it("um aviso com link não derruba o site", async () => {
  render(<App />);
  expect(await screen.findByRole("heading", { name: "Entrar" }, { timeout: 5000 })).toBeInTheDocument();
  act(() => { toast.custom(() => <Link to="/avanca/alertas">Ver metas</Link>); });
  expect(await screen.findByRole("link", { name: "Ver metas" })).toHaveAttribute("href", "/avanca/alertas");
  expect(screen.getByRole("heading", { name: "Entrar" })).toBeInTheDocument();
});
