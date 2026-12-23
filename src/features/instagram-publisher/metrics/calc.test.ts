import { describe, expect, it } from "vitest";
import {
  bestSlots,
  canCompare,
  changeBetween,
  DAY_MS,
  engagementRate,
  followerChange,
  followerTimeline,
  postingHeatmap,
  seriesByBucket,
  summarizeAccount,
  timeBuckets,
  totalsOf,
  videosInPeriod,
  videosInPreviousPeriod,
  zonedParts,
  type AccountReport,
} from "./calc";
import { toCsv } from "./export";

const NOW = Date.parse("2026-11-30T15:00:00Z");
const ago = (days: number) => new Date(NOW - days * DAY_MS).toISOString();
const video = (id: string, days: number, extra: Record<string, unknown> = {}) => ({
  id,
  account_id: "a",
  caption: id,
  timestamp: ago(days),
  permalink: null,
  thumbnail_url: null,
  views: 100 as number | null,
  ...extra,
});
const account = (extra: Partial<AccountReport>): AccountReport => ({
  account_id: "a",
  videos: [],
  complete: true,
  unavailable: false,
  ...extra,
});

describe("períodos e comparação", () => {
  const videos = [video("novo", 1), video("antes", 10), video("velho", 40)];

  it("separa a janela atual da anterior sem sobrepor", () => {
    expect(videosInPeriod(videos, "7", NOW).map((item) => item.id)).toEqual(["novo"]);
    expect(videosInPreviousPeriod(videos, "7", NOW).map((item) => item.id)).toEqual(["antes"]);
    expect(videosInPreviousPeriod(videos, "all", NOW)).toEqual([]);
  });

  it("só compara quando o histórico carregado cobre a janela anterior", () => {
    expect(canCompare([account({ complete: false, videos: [video("x", 3)] })], "7", NOW)).toBe(false);
    expect(canCompare([account({ complete: false, videos: [video("x", 20)] })], "7", NOW)).toBe(true);
    expect(canCompare([account({ complete: true })], "7", NOW)).toBe(true);
    expect(canCompare([account({ complete: true })], "all", NOW)).toBe(false);
  });

  it("não inventa porcentagem partindo de zero nem compara dado ausente", () => {
    expect(changeBetween(50, 0)).toEqual({ delta: 50, ratio: null });
    expect(changeBetween(50, 100)).toEqual({ delta: -50, ratio: -0.5 });
    expect(changeBetween(null, 100)).toBeNull();
  });
});

describe("totais e engajamento", () => {
  it("ignora o que a Meta não informou em vez de contar como zero", () => {
    const totals = totalsOf([video("a", 1, { likes: 10, shares: 5 }), video("b", 1, { views: null, likes: 90 })]);
    expect(totals).toMatchObject({ posts: 2, measuredViews: 1, views: 100, likes: 100, shares: 5, saves: null, avgViews: 100 });
    // Só o vídeo com visualizações entra: (10 + 5) / 100.
    expect(totals.engagement).toBeCloseTo(0.15);
  });

  it("fica sem taxa quando faltam curtidas ou visualizações", () => {
    expect(engagementRate([video("a", 1, { comments: 3 })])).toBeNull();
    expect(engagementRate([video("a", 1, { likes: 3, views: 0 })])).toBeNull();
  });

  it("não transforma em zero os Reels de uma conta que ainda está carregando", () => {
    expect(summarizeAccount(account({ loading: true, complete: false }), "all", NOW, "")).toMatchObject({
      reelsCount: null,
      cardViews: null,
    });
  });
});

describe("série e horários no fuso escolhido", () => {
  it("usa a data local, não a de Greenwich", () => {
    // 01:00 UTC de segunda ainda é domingo, 22h, em São Paulo.
    expect(zonedParts(Date.parse("2026-11-30T01:00:00Z"), "America/Sao_Paulo")).toEqual({
      day: "2026-11-29",
      hour: 22,
      weekday: 6,
    });
  });

  it("preenche dias sem publicação com zero e dia sem número com vazio", () => {
    const videos = [video("a", 0), video("b", 2, { views: null })];
    const { buckets, granularity } = timeBuckets(videos, "7", NOW, "UTC");
    expect(granularity).toBe("day");
    expect(buckets).toHaveLength(8);
    expect(seriesByBucket(videos, "views", buckets, granularity, "UTC").slice(-3)).toEqual([null, 0, 100]);
    expect(seriesByBucket(videos, "posts", buckets, granularity, "UTC").slice(-3)).toEqual([1, 0, 1]);
  });

  it("agrupa por semana e por mês quando o período cresce", () => {
    expect(timeBuckets([], "90", NOW, "UTC").granularity).toBe("week");
    expect(timeBuckets([video("a", 400)], "all", NOW, "UTC").granularity).toBe("month");
  });

  it("recomenda horário pela mediana e exige mais de um vídeo", () => {
    const at = (id: string, iso: string, views: number) => ({ ...video(id, 0), timestamp: iso, views });
    const { grid, sample } = postingHeatmap([
      at("viral-unico", "2026-11-24T03:00:00Z", 1_000_000),
      at("1", "2026-11-23T18:00:00Z", 100),
      at("2", "2026-11-16T19:00:00Z", 300),
      at("3", "2026-11-09T18:30:00Z", 200),
    ], "UTC");
    expect(sample).toBe(4);
    expect(bestSlots(grid)).toEqual([{ weekday: 0, block: 9, posts: 3, typical: 200 }]);
  });
});

describe("seguidores", () => {
  const history = (entries: [number, number][]) =>
    entries.map(([days, followers_count]) => ({ day: ago(days).slice(0, 10), followers_count }));

  it("avisa quando o histórico é mais curto que a janela", () => {
    expect(followerChange(150, history([[3, 100], [0, 150]]), 30, NOW)).toEqual({
      delta: 50,
      since: ago(3).slice(0, 10),
      fullWindow: false,
    });
    expect(followerChange(150, history([[0, 150]]), 7, NOW)).toBeNull();
  });

  it("não cria salto quando uma conta começa a ser medida depois", () => {
    const { points, included } = followerTimeline([
      account({ followers_history: history([[20, 100], [10, 110], [0, 120]]) }),
      account({ account_id: "b", followers_history: history([[20, 50], [0, 60]]) }),
      account({ account_id: "c", followers_history: history([[1, 9_000], [0, 9_000]]) }),
    ], 30, NOW);
    expect(included).toBe(2);
    expect(points[0].followers).toBe(150);
    expect(points[points.length - 1].followers).toBe(180);
    expect(points).toHaveLength(21);
  });
});

describe("exportação", () => {
  it("escapa separadores e neutraliza fórmulas vindas de legendas", () => {
    const csv = toCsv([["Legenda", "Taxa"], ["=HYPERLINK(1);\"x\"", 1.5], [null, -2]]);
    expect(csv).toBe('\uFEFFLegenda;Taxa\r\n"\'=HYPERLINK(1);""x""";1,5\r\n;-2');
  });
});
