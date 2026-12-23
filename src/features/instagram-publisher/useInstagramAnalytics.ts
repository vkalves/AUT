import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { publisherRequest } from "./api";
import {
  mergeVideoMetrics,
  type AccountInsights,
  type AccountProfile,
  type VideoMetric,
} from "../../../supabase/functions/instagram-publisher/analytics";

export type FollowerHistoryPoint = {
  day: string;
  followers_count: number;
};

export type AnalyticsReport = {
  accounts: {
    account_id: string;
    shared?: boolean;
    videos: VideoMetric[];
    complete: boolean;
    nextCursor?: string | null;
    unavailable: boolean;
    insights_error?: "permission_required" | "temporarily_unavailable" | null;
    profile?: AccountProfile | null;
    overview?: AccountInsights | null;
    followers_history?: FollowerHistoryPoint[];
    /** Só no aparelho: a conta ainda não respondeu nesta primeira consulta. */
    loading?: boolean;
  }[];
  checked_at: string;
};

export async function fetchAnalyticsReport(
  allPages = false,
  onProgress?: (partial: AnalyticsReport) => void,
): Promise<AnalyticsReport> {
  const report = await publisherRequest<
    AnalyticsReport & { metadata_only?: boolean }
  >("analytics", { list_only: true });
  if (report.metadata_only) {
    const pending = new Set(report.accounts.map((account) => account.account_id));
    for (let start = 0; start < report.accounts.length; start += 3) {
      await Promise.all(
        report.accounts.slice(start, start + 3).map(async (account, index) => {
          try {
            const next = await publisherRequest<AnalyticsReport>("analytics", {
              account_id: account.account_id,
              ...(allPages ? { force: true } : {}),
            });
            const result = next.accounts.find((item) =>
              item.account_id === account.account_id
            );
            if (!result) throw new Error("missing_account_metrics");
            report.accounts[start + index] = result;
          } catch {
            report.accounts[start + index] = {
              ...account,
              unavailable: true,
              complete: false,
            };
          }
          pending.delete(account.account_id);
          onProgress?.({
            ...report,
            accounts: report.accounts.map((item) =>
              pending.has(item.account_id) ? { ...item, loading: true } : item
            ),
          });
        }),
      );
    }
  }
  if (!allPages) return report;
  // Bound API work for large histories and preserve a cursor for manual continuation.
  for (const account of report.accounts) {
    const seen = new Set<string>();
    for (let page = 0; page < 10 && account.nextCursor; page++) {
      const cursor = account.nextCursor;
      if (seen.has(cursor)) break;
      seen.add(cursor);
      try {
        const next = await publisherRequest<AnalyticsReport>("analytics", {
          account_id: account.account_id,
          after: cursor,
          force: true,
        });
        const data = next.accounts.find((a) =>
          a.account_id === account.account_id
        );
        if (!data || data.unavailable) break;
        account.videos = mergeVideoMetrics(account.videos, data.videos);
        account.complete = data.complete;
        account.nextCursor = data.nextCursor;
      } catch {
        break;
      } // Keep the successful pages and report an incomplete total.
    }
  }
  return report;
}

export function useInstagramAnalytics(
  userId: string | undefined,
  enabled = true,
  refreshInterval?: number,
  { progressive = false }: { progressive?: boolean } = {},
) {
  const cache = useQueryClient();
  const [loadingMore, setLoadingMore] = useState(false);
  const fullRefresh = useRef(false);
  const report = useQuery({
    queryKey: ["ig-analytics", userId],
    queryFn: async () => {
      const allPages = fullRefresh.current;
      fullRefresh.current = false;
      const key = ["ig-analytics", userId];
      const previous = cache.getQueryData<AnalyticsReport>(key);
      // Na primeira carga, cada conta aparece assim que responde.
      const publish = progressive && (!previous || previous.accounts.some((account) => account.loading))
        ? (partial: AnalyticsReport) => {
          cache.setQueryData<AnalyticsReport>(key, {
            ...partial,
            accounts: partial.accounts.map((account) =>
              (account.loading &&
                previous?.accounts.find((item) => item.account_id === account.account_id && !item.loading)) ||
              account
            ),
          });
        }
        : undefined;
      const fresh = await fetchAnalyticsReport(allPages, publish);
      if (!previous) return fresh;
      return {
        ...fresh,
        accounts: fresh.accounts.map((account) => {
          const old = previous.accounts.find((item) =>
            item.account_id === account.account_id
          );
          if (!old || old.loading) return account;
          // Preserve previously loaded metrics if a poll or refresh hits a transient error/rate limit.
          if (account.unavailable && !old.unavailable) return old;
          const preservedMeta = {
            profile: account.profile ?? old.profile,
            overview: account.overview ?? old.overview,
            followers_history: account.followers_history?.length
              ? account.followers_history
              : old.followers_history,
          };
          if (allPages) {
            return {
              ...account,
              ...preservedMeta,
            };
          }
          if (account.unavailable || account.complete) {
            return {
              ...account,
              ...preservedMeta,
              videos: mergeVideoMetrics(old.videos, account.videos),
            };
          }
          const overlaps = account.videos.some((video) =>
            old.videos.some((existing) => existing.id === video.id)
          );
          if (!overlaps) {
            return {
              ...account,
              ...preservedMeta,
            };
          }
          return {
            ...account,
            ...preservedMeta,
            complete: old.complete,
            nextCursor: old.nextCursor,
            videos: mergeVideoMetrics(old.videos, account.videos),
          };
        }),
      };
    },
    enabled: !!userId && enabled,
    staleTime: refreshInterval ?? 120_000,
    refetchInterval: enabled ? refreshInterval : false,
    refetchOnWindowFocus: false,
    retry: false,
  });
  async function loadMore() {
    if (!report.data || loadingMore || !userId) return;
    setLoadingMore(true);
    let failedCount = 0;
    try {
      for (const current of report.data.accounts.filter((a) => a.nextCursor)) {
        try {
          const next = await publisherRequest<AnalyticsReport>("analytics", {
            account_id: current.account_id,
            after: current.nextCursor,
          });
          const page = next.accounts.find(
            (a) => a.account_id === current.account_id,
          );
          if (!page || page.unavailable) {
            failedCount += 1;
            continue;
          }
          cache.setQueryData<AnalyticsReport>(
            ["ig-analytics", userId],
            (previous) =>
              previous
                ? {
                  ...previous,
                  checked_at: next.checked_at,
                  accounts: previous.accounts.map((a) =>
                    a.account_id === current.account_id
                      ? {
                        ...a,
                        ...page,
                        profile: page.profile ?? a.profile,
                        overview: page.overview ?? a.overview,
                        followers_history: page.followers_history?.length
                          ? page.followers_history
                          : a.followers_history,
                        videos: mergeVideoMetrics(a.videos, page.videos),
                      }
                      : a
                  ),
                }
                : previous,
          );
        } catch {
          failedCount += 1;
        }
      }
      if (failedCount > 0) {
        toast.error(
          failedCount === 1
            ? "Não foi possível carregar mais vídeos de uma conta. Tente novamente."
            : `Não foi possível carregar mais vídeos de ${failedCount} contas. Tente novamente.`,
        );
      }
    } finally {
      setLoadingMore(false);
    }
  }
  function refreshMetrics() {
    fullRefresh.current = true;
    return report.refetch();
  }
  return { report, loadingMore, loadMore, refreshMetrics };
}
