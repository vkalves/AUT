import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FlowHealthPanel } from "./FlowHealthPanel";
import { expectedAgain, flowHealth, flowMoment, type FlowAccountHealth } from "./flow-health";
import type { Flow } from "./flows-api";

const at = (clock: string) => `2026-12-23T${clock}:00.000-03:00`;
const flow = (settings: Partial<Flow["settings"]> = {}, state: Flow["state"] = "active", last_error: string | null = null): Flow => ({
  id: "f", name: "Principal", created_at: "2026-12-01T12:00:00Z", state, last_error,
  settings: {
    id: "f", name: "Principal", accountIds: [], mediaIds: [], gapMinutes: 60, random: true, distribution: "all", format: "auto",
    kind: "posts", caption: "", variations: [], startAt: null, coverId: null, repeat: "loop",
    schedule: "slots", slots: ["18:00", "06:00", "12:00"], timeZone: "America/Sao_Paulo", ...settings,
  },
});
const row = (id: string, change: Partial<FlowAccountHealth> = {}): FlowAccountHealth => ({
  account_id: id, shared: false, username: null, state: "ready", until: null, pending: 200, posted_day: 3, failed_day: 0,
  last_at: at("18:07"), last_base: at("18:00"), next_base: "2026-12-24T06:00:00.000-03:00", ...change,
});
const names = new Map([["a", "ana"], ["b", "bia"], ["c", "caio"]]);
const read = (f: Flow, rows: FlowAccountHealth[], now = at("20:00")) => flowHealth(f, rows, names, Date.parse(now));
const kinds = (f: Flow, rows: FlowAccountHealth[], now?: string) => read(f, rows, now).problems.map((problem) => problem.kind);

afterEach(() => vi.useRealTimers());

describe("saúde do fluxo", () => {
  it("diz que está tudo certo, com a última rodada e a próxima", () => {
    expect(read(flow(), [row("a"), row("b")])).toMatchObject({
      tone: "ok", title: "Tudo certo", ready: 2, total: 2, postedDay: 6, failedDay: 0, problems: [],
      round: { at: at("18:00"), posted: 2, expected: 2, running: false }, next: "2026-12-24T06:00:00.000-03:00",
    });
  });
  it("aponta a conta que perdeu a rodada pelo próximo horário do fluxo, não pelo maior intervalo", () => {
    const missed = row("b", { last_at: at("12:05"), last_base: at("12:00") });
    // The window of 18:00 is still open, and Meta may take a while.
    expect(kinds(flow(), [row("a"), missed], at("18:40"))).toEqual([]);
    const later = read(flow(), [row("a"), missed], at("18:50"));
    expect(later).toMatchObject({ tone: "attention", title: "Atenção: 1 conta deixou passar o horário", round: { posted: 1, expected: 2 } });
    expect(later.problems[0].accounts).toEqual([{ id: "b", name: "@bia" }]);
    // The night has no slot: nobody is late at 5 in the morning.
    expect(kinds(flow(), [row("a")], "2026-12-24T05:00:00.000-03:00")).toEqual([]);
  });
  it("respeita o descanso e o intervalo ao procurar atrasos", () => {
    const last = { last_at: at("12:00"), last_base: at("12:00") };
    expect(expectedAgain(flow({ restMinutes: 120 }).settings, last)).toBe(Date.parse(at("20:00")));
    expect(expectedAgain(flow({ schedule: "gap", gapMinutes: 90 }).settings, last)).toBe(Date.parse(at("13:30")));
    expect(expectedAgain(flow({ slots: ["12:00"] }).settings, last)).toBe(Date.parse(at("12:00")) + 86_400_000);
  });
  it("não trata conta nova, espera da Meta nem fluxo de ciclo único terminado como problema", () => {
    expect(read(flow(), [row("a"), row("b", { last_at: null, last_base: null, posted_day: 0 })])).toMatchObject({ tone: "ok", fresh: 1, round: { expected: 1 } });
    expect(read(flow(), [row("a"), row("b", { state: "waiting" })])).toMatchObject({ tone: "ok", ready: 1, problems: [{ kind: "waiting", automatic: true }] });
    expect(kinds(flow({ repeat: "once" }), [row("a", { pending: 0, last_at: at("06:05"), last_base: at("06:00") })])).toEqual([]);
    expect(kinds(flow(), [row("a", { pending: 0 })], at("18:10"))).toEqual([]);
    expect(kinds(flow(), [row("a", { pending: 0 })], at("18:30"))).toEqual(["empty"]);
  });
  it("junta as contas paradas pelo motivo e só promete próxima postagem de quem pode postar", () => {
    const health = read(flow(), [
      row("a", { state: "reconnect", next_base: at("20:30") }), row("b", { state: "reconnect" }), row("c", { state: "restricted" }),
      row("d", { state: "shared_blocked", shared: true, username: "dora" }), row("e"),
    ]);
    expect(health).toMatchObject({ tone: "attention", title: "Atenção: 4 contas com problema", ready: 1, next: "2026-12-24T06:00:00.000-03:00" });
    expect(health.problems.map((problem) => [problem.kind, problem.accounts.map((account) => account.name)])).toEqual([
      ["reconnect", ["@ana", "@bia"]], ["restricted", ["@caio"]], ["shared_blocked", ["@dora"]]]);
  });
  it("não diz tudo certo quando está pausado, parado, com erro ou com falha recente", () => {
    expect(read(flow({}, "paused"), [row("a", { last_base: at("06:00"), last_at: at("06:04") })])).toMatchObject({ tone: "paused", next: null, problems: [] });
    expect(read(flow(), [])).toMatchObject({ tone: "stopped" });
    expect(read(flow(), [row("a", { state: "paused" })])).toMatchObject({ tone: "stopped", next: null });
    expect(read(flow({}, "active", "no_available_media"), [row("a")])).toMatchObject({ tone: "attention" });
    expect(read(flow(), [row("a", { failed_day: 2 })])).toMatchObject({ tone: "attention", failedDay: 2 });
  });
  it("mostra a rodada em andamento e o horário no fuso do fluxo", () => {
    expect(read(flow(), [row("a"), row("b", { last_at: at("12:05"), last_base: at("12:00") })], at("18:10")).round)
      .toEqual({ at: at("18:00"), posted: 1, expected: 2, running: true });
    const now = Date.parse(at("23:30"));
    expect(flowMoment(at("18:00"), "America/Sao_Paulo", now)).toBe("hoje, 18:00");
    expect(flowMoment("2026-12-24T09:00:00Z", "America/Sao_Paulo", now)).toBe("amanhã, 06:00");
    expect(flowMoment("2026-12-20T09:00:00Z", "America/Sao_Paulo", now)).toBe("20/12, 06:00");
  });
  it("mostra na tela o motivo, os perfis e o que fazer", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at("20:00")) });
    const many = Array.from({ length: 8 }, (_, i) => row(`x${i}`, { state: "reconnect" }));
    render(<MemoryRouter><FlowHealthPanel flow={flow()} rows={[...many, row("a")]} accounts={many.map((item) => ({ id: item.account_id, username: item.account_id }))} /></MemoryRouter>);
    const panel = within(screen.getByRole("region", { name: "Saúde do fluxo Principal" }));
    expect(panel.getByText("Atenção: 8 contas precisam reconectar")).toBeInTheDocument();
    expect(panel.getByRole("link", { name: "Reconectar" })).toHaveAttribute("href", "/avanca/conectar");
    expect(panel.queryByText(/@x7/)).not.toBeInTheDocument();
    fireEvent.click(panel.getByRole("button", { name: "e mais 2" }));
    expect(panel.getByText(/@x7/)).toBeInTheDocument();
  });
  it("não inventa um resultado quando a verificação falha", () => {
    render(<MemoryRouter><FlowHealthPanel flow={flow()} accounts={[]} failed /></MemoryRouter>);
    expect(screen.getByRole("status")).toHaveTextContent("Não foi possível verificar");
    expect(screen.queryByText("Tudo certo")).not.toBeInTheDocument();
  });
});
