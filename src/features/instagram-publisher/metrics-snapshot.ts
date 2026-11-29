import { publisherRequest } from "./api";

export type AccountMetricsSnapshot = {
  day: string | null;
  followers_count: number | string | null;
  follows_count: number | string | null;
  media_count: number | string | null;
  views: number | string | null;
  likes: number | string | null;
  reach: number | string | null;
  updated_at: string | null;
  insights_updated_at: string | null;
};

/**
 * Last saved account snapshot (views/followers/likes). Reads the database only,
 * so it still works after the Meta API becomes unavailable. When no snapshot
 * exists yet, `refresh` asks the backend to capture one live.
 */
export async function loadAccountMetricsSnapshot(
  accountId: string,
  refresh = false,
): Promise<AccountMetricsSnapshot | null> {
  const result = await publisherRequest<
    { snapshot: AccountMetricsSnapshot | null }
  >("metrics_snapshot", {
    account_id: accountId,
    ...(refresh ? { refresh: true } : {}),
  });
  return result.snapshot ?? null;
}
