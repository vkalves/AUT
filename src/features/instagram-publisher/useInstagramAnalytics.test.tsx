import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
const request = vi.hoisted(() => vi.fn());
vi.mock("./api", () => ({ publisherRequest: request }));
import {
  fetchAnalyticsReport,
  useInstagramAnalytics,
} from "./useInstagramAnalytics";
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});
const page = (views: number, cursor?: string) => ({
  checked_at: "2026-11-12",
  accounts: [{
    account_id: "a",
    unavailable: false,
    complete: !cursor,
    nextCursor: cursor,
    videos: [{
      id: "r",
      account_id: "a",
      media_product_type: "REELS",
      views,
      likes: 3,
    }],
  }],
});
it("collects pagination without double-counting and preserves partial pages when Meta fails", async () => {
  request.mockResolvedValueOnce(page(10, "next")).mockResolvedValueOnce(
    page(20),
  );
  expect((await fetchAnalyticsReport(true)).accounts[0]).toMatchObject({
    complete: true,
    videos: [{ id: "r", views: 20 }],
  });
  expect(request).toHaveBeenLastCalledWith("analytics", {
    account_id: "a",
    after: "next",
    force: true,
  });
  request.mockResolvedValueOnce(page(10, "next")).mockRejectedValueOnce(
    new Error("Meta offline"),
  );
  expect((await fetchAnalyticsReport(true)).accounts[0]).toMatchObject({
    complete: false,
    nextCursor: "next",
    videos: [{ views: 10 }],
  });
});
it("refreshes dashboard metrics on the interval and stops when the dashboard is disabled", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  request.mockResolvedValue(page(10));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(
    ({ enabled }) => useInstagramAnalytics("owner", enabled, 60_000),
    { wrapper, initialProps: { enabled: true } },
  );
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(hook.result.current.report.isSuccess).toBe(true);
  request.mockResolvedValue(page(50));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(request).toHaveBeenCalledTimes(2);
  expect(client.getQueryData(["ig-analytics", "owner"])).toMatchObject({
    accounts: [{ videos: [{ views: 50 }] }],
  });
  hook.rerender({ enabled: false });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(120_000);
  });
  expect(request).toHaveBeenCalledTimes(2);
  hook.unmount();
  client.clear();
});
it("loads accounts separately with bounded concurrency and isolates a failing account", async () => {
  let active = 0, max = 0;
  request.mockImplementation(
    async (
      action: string,
      values?: { list_only?: boolean; account_id?: string },
    ) => {
      if (values?.list_only) {
        return {
          metadata_only: true,
          checked_at: "now",
          accounts: Array.from(
            { length: 8 },
            (_, i) => ({
              account_id: String(i),
              videos: [],
              complete: false,
              unavailable: false,
            }),
          ),
        };
      }
      active++;
      max = Math.max(max, active);
      await new Promise((resolve) => setTimeout(resolve, 1));
      active--;
      if (values?.account_id === "2") throw new Error("offline");
      return {
        checked_at: "now",
        accounts: [{
          account_id: values?.account_id,
          videos: [],
          complete: true,
          unavailable: false,
        }],
      };
    },
  );
  const result = await fetchAnalyticsReport();
  expect(max).toBe(3);
  expect(
    result.accounts.filter((account) => account.unavailable).map((account) =>
      account.account_id
    ),
  ).toEqual(["2"]);
  expect(result.accounts).toHaveLength(8);
});
it("refreshes recent metrics without rescanning or discarding manually loaded history", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const old = page(5);
  old.accounts[0].videos.push({
    ...old.accounts[0].videos[0],
    id: "older",
    views: 40,
  });
  client.setQueryData(["ig-analytics", "owner"], old, {
    updatedAt: Date.now() - 120000,
  });
  request.mockResolvedValue(page(10, "first-page-cursor"));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useInstagramAnalytics("owner", true, 60_000), {
    wrapper,
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(
    hook.result.current.report.data?.accounts[0].videos.map(
      (video) => [video.id, video.views],
    ),
  ).toEqual([["r", 10], ["older", 40]]);
  expect(hook.result.current.report.data?.accounts[0].complete).toBe(true);
  expect(request).toHaveBeenCalledTimes(1);
  hook.unmount();
  client.clear();
});
it("explicit refresh consults older pages while interval refresh stays bounded", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  request.mockResolvedValue(page(10));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useInstagramAnalytics("owner", true, 60_000), {
    wrapper,
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(hook.result.current.report.data?.accounts[0].videos[0].views).toBe(10);
  request.mockResolvedValueOnce(page(20, "older")).mockResolvedValueOnce(
    page(30),
  );
  await act(async () => {
    await hook.result.current.refreshMetrics();
  });
  expect(request).toHaveBeenLastCalledWith("analytics", {
    account_id: "a",
    after: "older",
    force: true,
  });
  await waitFor(() => expect(hook.result.current.report.data?.accounts[0]).toMatchObject({
    complete: true,
    videos: [{ views: 30 }],
  }));
  hook.unmount();
  client.clear();
});

it("preserves previously loaded metrics when a background poll returns a transiently unavailable account", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  client.setQueryData(["ig-analytics", "owner"], page(420), {
    updatedAt: Date.now() - 120_000,
  });
  request.mockResolvedValueOnce({
    checked_at: "2026-12-11",
    accounts: [{
      account_id: "a",
      unavailable: true,
      complete: false,
      videos: [],
    }],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useInstagramAnalytics("owner", true, 300_000), {
    wrapper,
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  expect(hook.result.current.report.data?.accounts[0]).toMatchObject({
    unavailable: false,
    videos: [{ id: "r", views: 420 }],
  });
  hook.unmount();
  client.clear();
});

it("preserves healthy accounts on explicit refresh errors and isolates per-account failures in loadMore", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  request.mockResolvedValueOnce({
    checked_at: "2026-12-14T00:00:00Z",
    accounts: [
      {
        account_id: "a",
        unavailable: false,
        complete: false,
        nextCursor: "cur-a",
        videos: [{ id: "v-a1", account_id: "a", media_product_type: "REELS", views: 100, likes: 5 }],
      },
      {
        account_id: "b",
        unavailable: false,
        complete: false,
        nextCursor: "cur-b",
        videos: [{ id: "v-b1", account_id: "b", media_product_type: "REELS", views: 200, likes: 8 }],
      },
    ],
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const hook = renderHook(() => useInstagramAnalytics("owner", true, 300_000), {
    wrapper,
  });
  await waitFor(() => expect(hook.result.current.report.isSuccess).toBe(true));

  // loadMore: account "a" fails, account "b" still loads its next page!
  request.mockRejectedValueOnce(new Error("rate_limited")).mockResolvedValueOnce({
    checked_at: "2026-12-14T00:01:00Z",
    accounts: [
      {
        account_id: "b",
        unavailable: false,
        complete: true,
        nextCursor: null,
        videos: [{ id: "v-b2", account_id: "b", media_product_type: "REELS", views: 300, likes: 12 }],
      },
    ],
  });
  await act(async () => {
    await hook.result.current.loadMore();
  });
  expect(hook.result.current.report.data?.accounts[1].videos).toHaveLength(2);
  expect(hook.result.current.report.data?.accounts[1].complete).toBe(true);

  // Explicit refresh where account "a" comes back transiently unavailable -> previous data kept
  request.mockResolvedValueOnce({
    checked_at: "2026-12-14T00:02:00Z",
    accounts: [
      { account_id: "a", unavailable: true, complete: false, videos: [] },
      {
        account_id: "b",
        unavailable: false,
        complete: true,
        nextCursor: null,
        videos: [{ id: "v-b1", account_id: "b", media_product_type: "REELS", views: 250, likes: 9 }],
      },
    ],
  });
  await act(async () => {
    await hook.result.current.refreshMetrics();
  });
  await waitFor(() =>
    expect(hook.result.current.report.data?.accounts[1].videos[0].views).toBe(250),
  );
  expect(hook.result.current.report.data?.accounts[0]).toMatchObject({
    unavailable: false,
    videos: [{ id: "v-a1", views: 100 }],
  });
  hook.unmount();
  client.clear();
});


it("shows what the server keeps, asks Instagram only for the accounts it wants, and downloads nothing twice", async () => {
  const saved = (id: string, views: number, savedAt = "2026-12-29T10:00:00Z") => ({
    account_id: id, saved_at: savedAt, complete: true, unavailable: false, profile: { username: id }, videos: [{ id: `v-${id}`, account_id: id, media_product_type: "REELS", views, likes: 1 }],
  });
  const due: Record<string, boolean> = { a: false, b: true, c: true };
  const asked: Record<string, unknown>[] = [];
  let cSavedAt: string | null = null;
  request.mockImplementation(async (_action: string, values: { list_only?: boolean; saved?: string[]; account_id?: string }) => {
    asked.push(values);
    if (values.list_only) {
      return { metadata_only: true, checked_at: "2026-12-29T10:20:00Z", accounts: ["a", "b", "c"].map((id) => ({ account_id: id, videos: [], complete: false, unavailable: false, saved_at: id === "c" ? cSavedAt : "2026-12-29T10:00:00Z", due: due[id] })) };
    }
    if (values.saved) return { checked_at: "", accounts: values.saved.slice(0, 1).map((id) => saved(id, 10)) };
    // Instagram does not answer for "b": only old videos come, without a new reading.
    if (values.account_id === "b") return { checked_at: "", accounts: [{ ...saved("b", 10), saved_at: undefined, profile: undefined, complete: false, insights_error: "permission_required" }] };
    cSavedAt = "2026-12-29T10:20:00Z";
    return { checked_at: "", accounts: [saved("c", 30, cSavedAt)] };
  });
  const partials: Awaited<ReturnType<typeof fetchAnalyticsReport>>[] = [];
  const first = await fetchAnalyticsReport(false, (partial) => partials.push(partial));
  // Long histories come in parts, and the first ones are on screen before Instagram is asked.
  expect(asked.filter((values) => values.saved).map((values) => values.saved)).toEqual([["a", "b"], ["b"]]);
  expect(asked.filter((values) => values.account_id).map((values) => values.account_id)).toEqual(["b", "c"]);
  expect(partials[1].accounts.map((account) => [account.videos[0]?.views, !!account.loading])).toEqual([[10, false], [10, false], [undefined, true]]);
  expect(first.accounts[1]).toMatchObject({ complete: true, profile: { username: "b" }, insights_error: "permission_required" });
  expect(first.accounts[2].videos[0].views).toBe(30);
  expect(first.checked_at).toBe("2026-12-29T10:00:00.000Z");

  asked.length = 0; due.b = due.c = false;
  const again = await fetchAnalyticsReport(false, undefined, first.accounts);
  expect(asked).toEqual([{ list_only: true }]);
  expect(again.accounts[0].videos[0].views).toBe(10);
});

it("never lists another person's account that has nothing to show", async () => {
  const partials: string[][] = [];
  request.mockImplementation(async (_action: string, values: { list_only?: boolean; account_id?: string }) => {
    if (values.list_only) return { metadata_only: true, checked_at: "2026-12-29T10:00:00Z", accounts: ["own", "gone", "guest"].map((id) => ({ account_id: id, shared: id !== "own", videos: [], complete: false, unavailable: false })) };
    // A server from before the change still sends accounts that left the flow.
    if (values.account_id === "gone") return { checked_at: "", accounts: [{ account_id: "gone", shared: true, profile: { username: "desconhecida" }, videos: [], complete: false, unavailable: true }] };
    if (values.account_id === "own") throw new Error("offline");
    return { checked_at: "", accounts: [{ account_id: "guest", shared: true, profile: { username: "parceira" }, videos: [], complete: true, unavailable: false }] };
  });
  const report = await fetchAnalyticsReport(false, (partial) => partials.push(partial.accounts.map((account) => account.account_id)));
  expect(report.accounts.map((account) => account.account_id)).toEqual(["own", "guest"]);
  expect(report.accounts[0].unavailable).toBe(true);
  expect(partials.flat()).not.toContain("gone");
});
