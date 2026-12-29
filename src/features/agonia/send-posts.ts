import type { Format } from "@/features/instagram-publisher/model";
import { clampInterval } from "./schedule";

/** One post in one account, with its own id: sending the same one twice never posts twice. */
export interface PlannedPost {
  id: string;
  user_id: string;
  account_id: string;
  format: Format;
  caption: string;
  media_urls: string[];
  cover_url?: string;
  scheduled_at: string;
  status: "scheduled";
}
export interface UnsentPost { post: PlannedPost; reason: string; reconnect: boolean }

const LANES = 3;
/** The server refuses a time that has passed, so "now" keeps a small margin. */
const MARGIN_MS = 15_000;
const GIVE_UP_AFTER = 5;

/** Every account gets the same video at the same time; the interval is between the videos. */
export function planPosts(input: {
  userId: string; format: Format; accountIds: string[]; mediaUrls: string[]; coverUrl?: string | null;
  captions?: string[]; startMs: number; intervalMinutes: number;
}): PlannedPost[] {
  const captions = input.captions?.length ? input.captions : [""];
  const step = clampInterval(input.intervalMinutes) * 60_000;
  return input.mediaUrls.flatMap((url, video) => input.accountIds.map((account, index) => ({
    id: crypto.randomUUID(),
    user_id: input.userId,
    account_id: account,
    format: input.format,
    caption: captions[(video * input.accountIds.length + index) % captions.length],
    media_urls: [url],
    ...(input.coverUrl ? { cover_url: input.coverUrl } : {}),
    scheduled_at: new Date(input.startMs + video * step).toISOString(),
    status: "scheduled" as const,
  })));
}

/**
 * Sends every post it can. An account that cannot receive posts, or a request that fails,
 * is reported and does not stop the others. What is left can be sent again as it is.
 */
export async function sendPosts(
  posts: PlannedPost[],
  save: (post: PlannedPost) => Promise<unknown>,
  { onProgress, retryDelayMs = 1_000 }: { onProgress?: (done: number, total: number) => void; retryDelayMs?: number } = {},
): Promise<{ sent: number; unsent: UnsentPost[] }> {
  const refused = new Map<string, string>();
  const unsent: (UnsentPost & { index: number })[] = [];
  let next = 0, done = 0, sent = 0, failures = 0, lastReason = "";

  async function send(post: PlannedPost) {
    for (let attempt = 0; ; attempt++) {
      try {
        const soonest = Date.now() + MARGIN_MS;
        await save(Date.parse(post.scheduled_at) >= soonest ? post : { ...post, scheduled_at: new Date(soonest).toISOString() });
        return;
      } catch (error) {
        const { code, unanswered } = error as { code?: string; unanswered?: boolean };
        // The first request got there and only its answer was lost.
        if (code === "duplicate_conflict") return;
        if (!unanswered || attempt > 0) throw error;
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(LANES, posts.length) }, async () => {
    while (next < posts.length) {
      const index = next++, post = posts[index];
      const skip = refused.get(post.account_id) ?? (failures >= GIVE_UP_AFTER ? lastReason : null);
      if (skip !== null) unsent.push({ index, post, reason: skip, reconnect: refused.has(post.account_id) });
      else {
        try {
          await send(post);
          sent += 1;
          failures = 0;
        } catch (error) {
          const reason = error instanceof Error ? error.message : "Não foi possível agendar.";
          const reconnect = (error as { code?: string }).code === "account_not_connected";
          if (reconnect) refused.set(post.account_id, reason);
          else { failures += 1; lastReason = reason; }
          unsent.push({ index, post, reason, reconnect });
        }
      }
      onProgress?.(++done, posts.length);
    }
  }));
  return { sent, unsent: unsent.sort((a, b) => a.index - b.index).map(({ index: _index, ...item }) => item) };
}
