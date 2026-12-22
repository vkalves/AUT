import { describe, expect, it } from "vitest";
import type { Post } from "@/features/instagram-publisher/model";
import type { AnalyticsReport } from "@/features/instagram-publisher/useInstagramAnalytics";
import { weeklyChange } from "./DashboardOverview";

const now = new Date(2026, 0, 20, 15);
const day = (back: number) => new Date(2026, 0, 20 - back, 12).toISOString();
const video = (id: string, back: number, views: number | null, likes = 10) =>
  ({ id, account_id: "a", media_product_type: "REELS", views, likes, timestamp: day(back) });
const report = (videos: ReturnType<typeof video>[], extra = {}) =>
  ({ checked_at: day(0), accounts: [{ account_id: "a", complete: true, unavailable: false, videos, ...extra }] }) as unknown as AnalyticsReport;
const post = (id: string, back: number) => ({ id, status: "published", published_at: day(back), created_at: day(back) }) as Post;

describe("variação em relação aos 7 dias anteriores", () => {
  it("compara os últimos 7 dias com os 7 antes deles", () => {
    const change = weeklyChange(report([video("novo", 1, 150, 5), video("antigo", 8, 100, 10), video("fora", 20, 9999)]), ["a"],
      [post("1", 0), post("2", 6), post("3", 7)], now);
    expect(change).toEqual({ views: 50, likes: -50, publications: 100 });
  });
  it("não inventa número quando não há semana anterior", () => {
    expect(weeklyChange(report([video("novo", 1, 150)]), ["a"], [post("1", 0)], now))
      .toEqual({ views: null, likes: null, publications: null });
  });
  it("não compara quando a consulta não alcança a semana anterior ou falta uma métrica", () => {
    const partial = report([video("novo", 1, 150), video("antigo", 8, 100)], { complete: false });
    expect(weeklyChange(partial, ["a"], [], now).views).toBeNull();
    expect(weeklyChange(report([video("novo", 1, null), video("antigo", 8, 100)]), ["a"], [], now).views).toBeNull();
    expect(weeklyChange(report([video("antigo", 8, 100)]), ["a", "sem-dados"], [], now).views).toBeNull();
    expect(weeklyChange(undefined, ["a"], [], now).views).toBeNull();
  });
});
