import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock(
  "@/features/instagram-publisher/metrics-snapshot",
  () => ({ loadAccountMetricsSnapshot: mocks.load }),
);
import { AccountMetricsSnapshotCard } from "./AccountMetricsSnapshotCard";
afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());
const snapshot = {
  day: "2026-11-27",
  followers_count: 1200,
  follows_count: 80,
  media_count: 240,
  views: 1500,
  likes: 90,
  reach: 1000,
  updated_at: "2026-11-27T15:00:00Z",
  insights_updated_at: "2026-11-27T15:00:00Z",
};
it("mostra a última verificação salva de visualizações, seguidores e curtidas", async () => {
  mocks.load.mockResolvedValue(snapshot);
  render(<AccountMetricsSnapshotCard accountId="a" />);
  expect(await screen.findByText("Visualizações (28 dias)")).toBeInTheDocument();
  expect(screen.getByText("1.500")).toBeInTheDocument();
  expect(screen.getByText("1.200")).toBeInTheDocument();
  expect(screen.getByText("90")).toBeInTheDocument();
  expect(screen.getByText(/Visualizações e curtidas verificadas na API em/))
    .toBeInTheDocument();
});
it("explica quando ainda não existe verificação salva", async () => {
  mocks.load.mockResolvedValue(null);
  render(<AccountMetricsSnapshotCard accountId="a" />);
  expect(await screen.findByText(/Ainda não há verificação salva/))
    .toBeInTheDocument();
  expect(screen.getAllByText("—")).toHaveLength(3);
});
it("avisa quando visualizações e curtidas não têm snapshot mas seguidores têm", async () => {
  mocks.load.mockResolvedValue({
    ...snapshot,
    views: null,
    likes: null,
    reach: null,
    insights_updated_at: null,
  });
  render(<AccountMetricsSnapshotCard accountId="a" />);
  expect(
    await screen.findByText(/Visualizações e curtidas ainda não têm uma verificação salva/),
  ).toBeInTheDocument();
  expect(screen.getByText(/Seguidores verificados em/)).toBeInTheDocument();
});
