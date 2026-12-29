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
    /** Quando o Instagram respondeu pela última vez; o servidor guarda essa resposta. */
    saved_at?: string | null;
    /** O servidor pede uma nova consulta desta conta. */
    due?: boolean;
    /** Só no aparelho: a conta ainda não respondeu nesta primeira consulta. */
    loading?: boolean;
  }[];
  checked_at: string;
};

type AccountReport = AnalyticsReport["accounts"][number];

/**
 * Another person's account only appears when there is something to show: a line of an
 * unknown profile saying "Indisponível" tells nothing.
 */
const hasPlace = (account: AccountReport) =>
  !account.shared || (!account.unavailable && (!!account.profile || account.videos.length > 0));

/** Runs three at a time: the server also needs room to publish. */
async function threeAtATime<T>(items: T[], work: (item: T) => Promise<void>) {
  const queue = items.values();
  await Promise.all(Array.from({ length: 3 }, async () => {
    for (const item of queue) await work(item);
  }));
}

/**
 * Brings the answers the server keeps, without asking Instagram. What is already on
 * screen and did not change is not downloaded again.
 */
async function readSaved(accounts: AccountReport[], held: AccountReport[], onRead: () => void) {
  const heldById = new Map(held.map((account) => [account.account_id, account]));
  const place = new Map(accounts.map((account, index) => [account.account_id, index]));
  const missing: string[] = [];
  for (const account of accounts) {
    if (!account.saved_at) continue;
    const known = heldById.get(account.account_id);
    if (known?.saved_at === account.saved_at && !known.loading) {
      accounts[place.get(account.account_id)!] = { ...known, due: account.due };
    } else missing.push(account.account_id);
  }
  const groups: string[][] = [];
  for (let start = 0; start < missing.length; start += 8) groups.push(missing.slice(start, start + 8));
  await threeAtATime(groups, async (group) => {
    let left = group;
    while (left.length) {
      const answer = await publisherRequest<AnalyticsReport>("analytics", { saved: left }).catch(() => null);
      const got = new Set<string>();
      for (const entry of answer?.accounts ?? []) {
        const index = place.get(entry.account_id);
        if (index === undefined) continue;
        got.add(entry.account_id);
        accounts[index] = { ...entry, due: accounts[index].due };
      }
      if (!got.size) break;
      onRead();
      // Long histories come in more than one answer.
      left = left.filter((id) => !got.has(id));
    }
  });
}

export async function fetchAnalyticsReport(
  allPages = false,
  onProgress?: (partial: AnalyticsReport) => void,
  held: AccountReport[] = [],
): Promise<AnalyticsReport> {
  const report = await publisherRequest<
    AnalyticsReport & { metadata_only?: boolean }
  >("analytics", { list_only: true });
  if (report.metadata_only) {
    const pending = new Set(report.accounts.map((account) => account.account_id));
    const publish = () => onProgress?.({
      ...report,
      accounts: report.accounts.filter(hasPlace).map((item) =>
        pending.has(item.account_id) && !item.videos.length && !item.profile ? { ...item, loading: true } : item
      ),
    });
    await readSaved(report.accounts, held, publish);
    // A server without saved answers never sends `due`: then every account is asked.
    // One whose saved answer did not arrive is asked too.
    const due = report.accounts.flatMap((account, index) =>
      allPages || account.due !== false || (!account.profile && !account.videos.length) ? [{ account, index }] : []);
    await threeAtATime(due, async ({ account, index }) => {
      try {
        const next = await publisherRequest<AnalyticsReport>("analytics", {
          account_id: account.account_id,
          ...(allPages ? { force: true } : {}),
        });
        const result = next.accounts.find((item) =>
          item.account_id === account.account_id
        );
        if (!result) throw new Error("missing_account_metrics");
        // Instagram did not answer: the saved numbers are better than half of them.
        report.accounts[index] = account.profile && !result.saved_at
          ? { ...account, insights_error: result.insights_error ?? account.insights_error }
          : result;
      } catch {
        report.accounts[index] = account.videos.length || account.profile
          ? account
          : { ...account, unavailable: true, complete: false };
      }
      pending.delete(account.account_id);
      publish();
    });
    report.checked_at = oldestReading(report);
  }
  report.accounts = report.accounts.filter(hasPlace);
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

/** The numbers on screen are at least this recent. An account that stopped answering does not count. */
function oldestReading(report: AnalyticsReport): string {
  const limit = Date.parse(report.checked_at) - 40 * 60_000;
  const times = report.accounts.map((account) => Date.parse(account.saved_at ?? "")).filter((time) => time > limit);
  return times.length ? new Date(Math.min(...times)).toISOString() : report.checked_at;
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
      const fresh = await fetchAnalyticsReport(allPages, publish, previous?.accounts);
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
