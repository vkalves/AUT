import { supabase, type SupabaseClient } from "@/integrations/supabase/client";
import type { VideoMetric } from "../../../supabase/functions/instagram-publisher/analytics";

export type PublishedMediaJob = {
  media_id: string;
  media_urls: string[];
  cover_url?: string | null;
  caption?: string | null;
  account_id: string;
};

export type LibraryMediaMeta = {
  url: string;
  caption: string;
  folder: string;
};

export type AggregatedMediaMetric = {
  mediaUrl: string;
  label: string;
  folder: string;
  thumbnailUrl: string | null;
  coverUrl: string | null;
  totalViews: number;
  totalLikes: number;
  totalComments: number;
  postCount: number;
  measuredCount: number;
  accountCount: number;
  avgViewsPerPost: number | null;
  topPermalink: string | null;
};

type Schema = {
  public: {
    Tables: {
      ig_publication_jobs: {
        Row: PublishedMediaJob & { user_id: string; status: string };
        Insert: never;
        Update: never;
        Relationships: [];
      };
      ig_flow_library: {
        Row: LibraryMediaMeta & { id: string; user_id: string; retired: boolean };
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: Record<string, never>;
    Functions: Record<string, never>;
  };
};

const db = supabase as unknown as SupabaseClient<Schema>;

function validCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function fallbackLabel(mediaUrl: string): string {
  const clean = mediaUrl.split("?")[0].split("#")[0];
  const base = clean.split("/").pop() || mediaUrl;
  const trimmed = base.replace(/\.(mp4|jpe?g|png|webp)$/i, "");
  return trimmed.length > 28 ? `Mídia ${trimmed.slice(-8).toUpperCase()}` : trimmed || "Mídia";
}

/**
 * Fetches published job -> source media URL mappings for the given Instagram
 * `media_id`s, plus library metadata (caption/folder) for display.
 */
export async function loadPublishedMediaLookup(
  userId: string,
  mediaIds: string[],
): Promise<{
  jobsByMediaId: Record<string, PublishedMediaJob>;
  libraryByUrl: Record<string, LibraryMediaMeta>;
}> {
  const uniqueIds = [...new Set(mediaIds.filter(Boolean))];
  if (!uniqueIds.length) {
    return { jobsByMediaId: {}, libraryByUrl: {} };
  }

  const jobsByMediaId: Record<string, PublishedMediaJob> = {};
  const chunkSize = 150;
  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const { data, error } = await db
      .from("ig_publication_jobs")
      .select("media_id,media_urls,cover_url,caption,account_id")
      .eq("user_id", userId)
      .eq("status", "published")
      .in("media_id", chunk);
    if (error) {
      throw new Error("Não foi possível cruzar as mídias publicadas.");
    }
    for (const row of (data ?? []) as PublishedMediaJob[]) {
      if (row.media_id && Array.isArray(row.media_urls) && row.media_urls[0]) {
        jobsByMediaId[row.media_id] = row;
      }
    }
  }

  const mediaUrls = [
    ...new Set(
      Object.values(jobsByMediaId)
        .map((job) => job.media_urls[0])
        .filter(Boolean),
    ),
  ];

  const libraryByUrl: Record<string, LibraryMediaMeta> = {};
  for (let i = 0; i < mediaUrls.length; i += chunkSize) {
    const chunk = mediaUrls.slice(i, i + chunkSize);
    const { data } = await db
      .from("ig_flow_library")
      .select("url,caption,folder")
      .eq("user_id", userId)
      .in("url", chunk);
    for (const row of (data ?? []) as LibraryMediaMeta[]) {
      if (row.url) {
        libraryByUrl[row.url] = row;
      }
    }
  }

  return { jobsByMediaId, libraryByUrl };
}

/**
 * Aggregates video metrics across all accounts by the underlying source media URL.
 */
export function aggregateMediaMetrics(
  videos: VideoMetric[],
  jobsByMediaId: Record<string, PublishedMediaJob>,
  libraryByUrl: Record<string, LibraryMediaMeta> = {},
): AggregatedMediaMetric[] {
  const seenVideoIds = new Set<string>();
  const groups = new Map<
    string,
    {
      mediaUrl: string;
      label: string;
      folder: string;
      thumbnailUrl: string | null;
      coverUrl: string | null;
      totalViews: number;
      totalLikes: number;
      totalComments: number;
      postCount: number;
      measuredCount: number;
      accounts: Set<string>;
      bestViews: number;
      topPermalink: string | null;
    }
  >();

  for (const video of videos) {
    if (!video.id || seenVideoIds.has(video.id)) continue;
    seenVideoIds.add(video.id);

    const job = jobsByMediaId[video.id];
    const mediaUrl = job?.media_urls?.[0];
    if (!mediaUrl) continue;

    const lib = libraryByUrl[mediaUrl];
    let entry = groups.get(mediaUrl);
    if (!entry) {
      const label =
        lib?.caption?.trim() ||
        job.caption?.trim() ||
        (video.caption && video.caption !== "Sem legenda" ? video.caption.trim() : "") ||
        fallbackLabel(mediaUrl);
      entry = {
        mediaUrl,
        label,
        folder: lib?.folder?.trim() || "",
        thumbnailUrl: video.thumbnail_url || null,
        coverUrl: job.cover_url || null,
        totalViews: 0,
        totalLikes: 0,
        totalComments: 0,
        postCount: 0,
        measuredCount: 0,
        accounts: new Set<string>(),
        bestViews: -1,
        topPermalink: video.permalink || null,
      };
      groups.set(mediaUrl, entry);
    }

    entry.postCount += 1;
    entry.accounts.add(video.account_id);
    if (!entry.thumbnailUrl && video.thumbnail_url) {
      entry.thumbnailUrl = video.thumbnail_url;
    }
    if (!entry.coverUrl && job.cover_url) {
      entry.coverUrl = job.cover_url;
    }
    if (validCount(video.views)) {
      entry.totalViews += video.views;
      entry.measuredCount += 1;
      if (video.views > entry.bestViews) {
        entry.bestViews = video.views;
        if (video.permalink) entry.topPermalink = video.permalink;
      }
    }
    if (validCount(video.likes)) {
      entry.totalLikes += video.likes;
    }
    if (validCount(video.comments)) {
      entry.totalComments += video.comments;
    }
  }

  return [...groups.values()]
    .map((g) => ({
      mediaUrl: g.mediaUrl,
      label: g.label,
      folder: g.folder,
      thumbnailUrl: g.thumbnailUrl,
      coverUrl: g.coverUrl,
      totalViews: g.totalViews,
      totalLikes: g.totalLikes,
      totalComments: g.totalComments,
      postCount: g.postCount,
      measuredCount: g.measuredCount,
      accountCount: g.accounts.size,
      avgViewsPerPost:
        g.measuredCount > 0 ? Math.round(g.totalViews / g.measuredCount) : null,
      topPermalink: g.topPermalink,
    }))
    .sort(
      (a, b) =>
        b.totalViews - a.totalViews ||
        b.totalLikes - a.totalLikes ||
        b.postCount - a.postCount ||
        a.mediaUrl.localeCompare(b.mediaUrl),
    );
}
