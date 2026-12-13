import { describe, expect, it } from "vitest";
import { aggregateMediaMetrics } from "./top-media-metrics";
import type { VideoMetric } from "../../../supabase/functions/instagram-publisher/analytics";

const makeVideo = (
  id: string,
  account_id: string,
  views: number | null,
  likes: number | null = 0,
  comments: number | null = 0,
): VideoMetric => ({
  id,
  account_id,
  caption: `Post ${id}`,
  timestamp: "2026-12-10T12:00:00Z",
  permalink: `https://instagram.com/p/${id}`,
  thumbnail_url: `https://cdn.example/${id}.jpg`,
  views,
  likes,
  comments,
  media_product_type: "REELS",
});

describe("aggregateMediaMetrics", () => {
  it("sums views, likes, comments and counts accounts across all publications of the same source media", () => {
    const videos: VideoMetric[] = [
      makeVideo("ig-1", "acc-a", 1200, 80, 5),
      makeVideo("ig-2", "acc-b", 3800, 220, 15),
      makeVideo("ig-3", "acc-c", 500, 30, 2),
      makeVideo("ig-4", "acc-a", 9000, 600, 40),
      // Duplicate video ID should not be double-counted
      makeVideo("ig-1", "acc-a", 1200, 80, 5),
      // External video not in ig_publication_jobs should be ignored
      makeVideo("ig-external", "acc-a", 50000, 1000, 50),
    ];

    const jobsByMediaId = {
      "ig-1": {
        media_id: "ig-1",
        media_urls: ["storage://owner/video-a.mp4"],
        account_id: "acc-a",
        caption: "Gancho A",
      },
      "ig-2": {
        media_id: "ig-2",
        media_urls: ["storage://owner/video-a.mp4"],
        account_id: "acc-b",
        caption: "Gancho A",
      },
      "ig-3": {
        media_id: "ig-3",
        media_urls: ["storage://owner/video-a.mp4"],
        account_id: "acc-c",
        caption: "Gancho A",
      },
      "ig-4": {
        media_id: "ig-4",
        media_urls: ["storage://owner/video-b.mp4"],
        account_id: "acc-a",
        caption: "Gancho B",
      },
    };

    const libraryByUrl = {
      "storage://owner/video-a.mp4": {
        url: "storage://owner/video-a.mp4",
        caption: "Vídeo Viral A",
        folder: "Campanha Principal",
      },
      "storage://owner/video-b.mp4": {
        url: "storage://owner/video-b.mp4",
        caption: "Vídeo B",
        folder: "Testes",
      },
    };

    const result = aggregateMediaMetrics(videos, jobsByMediaId, libraryByUrl);

    expect(result).toHaveLength(2);
    // Ranked by total views descending: video-b (9,000) > video-a (1,200+3,800+500 = 5,500)
    expect(result[0]).toMatchObject({
      mediaUrl: "storage://owner/video-b.mp4",
      label: "Vídeo B",
      folder: "Testes",
      totalViews: 9000,
      totalLikes: 600,
      totalComments: 40,
      postCount: 1,
      accountCount: 1,
      avgViewsPerPost: 9000,
    });
    expect(result[1]).toMatchObject({
      mediaUrl: "storage://owner/video-a.mp4",
      label: "Vídeo Viral A",
      folder: "Campanha Principal",
      totalViews: 5500,
      totalLikes: 330,
      totalComments: 22,
      postCount: 3,
      accountCount: 3,
      avgViewsPerPost: 1833,
      topPermalink: "https://instagram.com/p/ig-2",
    });
  });
});
