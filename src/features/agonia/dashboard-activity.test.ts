import { describe, expect, it } from "vitest";
import type { Post } from "@/features/instagram-publisher/model";
import { agoText, nextRounds, periodDays, periodTotals, publicationBars, scaleTop, untilText, type DashboardActivity } from "./dashboard-activity";

const now = Date.parse("2026-12-27T09:40:00Z"); // 06:40 in São Paulo
const zone = "America/Sao_Paulo";
const data = (change: Partial<DashboardActivity> = {}): DashboardActivity => ({
  checked_at: "2026-12-27T09:40:00Z", today: "2026-12-27", before: { today: 80, yesterday: 0, "7d": 900 }, next: [],
  days: [
    { day: "2026-12-20", published: 999, stories: 0, failed: 9, scheduled: 0 },
    { day: "2026-12-21", published: 300, stories: 2, failed: 1, scheduled: 0 },
    { day: "2026-12-26", published: 400, stories: 0, failed: 0, scheduled: 0 },
    { day: "2026-12-27", published: 78, stories: 0, failed: 5, scheduled: 415 },
  ],
  hours: [{ day: "2026-12-26", hour: 6, published: 83, failed: 0, scheduled: 0 }, { day: "2026-12-27", hour: 6, published: 78, failed: 5, scheduled: 0 }],
  ...change,
});
const post = (change: Partial<Post>): Post => ({
  id: "p", user_id: "u", account_id: "a", caption: "", format: "Reel", media_urls: [], status: "scheduled", scheduled_at: "2026-12-27T10:00:00Z",
  created_at: "2026-12-26T10:00:00Z", updated_at: "2026-12-26T10:00:00Z", source: "job", ...change,
});

describe("números do Dashboard", () => {
  it("soma só os dias do período e compara com o mesmo trecho do anterior", () => {
    expect(periodDays("2026-03-02", "7d")).toEqual(["2026-02-24", "2026-02-25", "2026-02-26", "2026-02-27", "2026-02-28", "2026-03-01", "2026-03-02"]);
    expect(periodTotals(data(), "today")).toEqual({ published: 78, failed: 5, scheduled: 415, stories: 0, change: -2 });
    expect(periodTotals(data(), "yesterday")).toMatchObject({ published: 400, failed: 0, change: null });
    expect(periodTotals(data(), "7d")).toMatchObject({ published: 778, failed: 6, stories: 2, change: -122 });
  });
  it("desenha uma barra por hora ou por dia, sem pular as vazias, e marca a atual no fuso certo", () => {
    const today = publicationBars(data(), "today", zone, now);
    expect(today).toHaveLength(24);
    expect(today.filter((bar) => bar.now).map((bar) => bar.label)).toEqual(["06h"]);
    expect(today[6]).toMatchObject({ published: 78, failed: 5 });
    expect(publicationBars(data(), "yesterday", zone, now)[6]).toMatchObject({ published: 83, now: false });
    const week = publicationBars(data(), "7d", zone, now);
    expect(week.map((bar) => bar.published)).toEqual([300, 0, 0, 0, 0, 400, 78]);
    expect([week[0].label, week[6].title, week[6].now]).toEqual(["21/12", "domingo, 27/12", true]);
  });
  it("marca meia-noite como 00h, e não 24h", () => {
    expect(publicationBars(data(), "today", zone, Date.parse("2026-12-27T03:10:00Z")).findIndex((bar) => bar.now)).toBe(0);
  });
  it("junta às rodadas do servidor só o que ele não conhece", () => {
    const round = { at: "2026-12-27T12:00:00Z", starts: "2026-12-27T12:02:00Z", flow_id: "f", posts: 83, accounts: 83, first_id: "j" };
    const list = [post({ id: "j", flow_id: "f" }), post({ id: "d", source: "draft" }), post({ id: "x", source: "draft", status: "cancelled" }), post({ id: "old", source: "draft", scheduled_at: "2026-12-27T08:00:00Z" })];
    expect(nextRounds(data({ next: [round] }), list, now).map((item) => [item.first_id, item.accounts])).toEqual([["d", 1], ["j", 83]]);
    expect(nextRounds(undefined, list, now).map((item) => item.first_id)).toEqual(["j", "d"]);
  });
  it("fala o tempo como gente", () => {
    expect(["2026-12-27T09:39:00Z", "2026-12-27T10:20:00Z", "2026-12-27T12:45:00Z", "2026-12-27T12:40:00Z", "2026-12-29T09:40:00Z"].map((at) => untilText(at, now)))
      .toEqual(["saindo agora", "em 40 min", "em 3 h 05", "em 3 h", "em 2 dias"]);
    expect(["2026-12-27T09:39:40Z", "2026-12-27T09:10:00Z", "2026-12-27T04:00:00Z", "2026-12-26T09:00:00Z"].map((at) => agoText(at, now)))
      .toEqual(["agora", "há 30 min", "há 5 h", "há 1 dia"]);
  });
  it("escolhe uma escala redonda em que a maior barra cabe", () => {
    expect([1, 2, 3, 5, 83, 100, 101, 437, 1498].map(scaleTop)).toEqual([2, 2, 4, 10, 100, 100, 200, 1000, 2000]);
  });
});
