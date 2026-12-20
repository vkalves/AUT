import { beforeEach, describe, expect, it } from "vitest";
import {
  isTikTokUrl,
  loadSavedFeeds,
  normalizeFeedUrl,
  parseFeedXml,
  saveSavedFeeds,
} from "./content-feeds";

beforeEach(() => {
  localStorage.clear();
});

describe("content-feeds (RSS / RSSHub discovery)", () => {
  it("validates feed URLs and blocks insecure or private hosts", () => {
    expect(normalizeFeedUrl("https://rsshub.app/youtube/channel/UC123")).toBe(
      "https://rsshub.app/youtube/channel/UC123",
    );
    expect(() => normalizeFeedUrl("http://rsshub.app/feed")).toThrow(/HTTPS/);
    expect(() => normalizeFeedUrl("https://localhost/feed")).toThrow(/não pode ser consultado/);
    expect(() => normalizeFeedUrl("https://192.168.1.10/feed")).toThrow(/não pode ser consultado/);
    expect(() => normalizeFeedUrl("https://user:pass@rsshub.app/feed")).toThrow(/usuário ou senha/);
  });

  it("parses RSS 2.0 feeds and flags TikTok links", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <rss version="2.0">
        <channel>
          <title>Tendências</title>
          <item>
            <title>Vídeo viral de treino</title>
            <link>https://www.tiktok.com/@fit/video/7400000000000000001</link>
            <description><![CDATA[<p>Rotina <b>rápida</b> para Reels</p>]]></description>
            <pubDate>Sun, 20 Dec 2026 09:00:00 GMT</pubDate>
          </item>
          <item>
            <title>Artigo de marketing</title>
            <link>https://example.com/post-1</link>
            <description>Resumo da estratégia</description>
          </item>
        </channel>
      </rss>`;

    const entries = parseFeedXml(xml, "Nicho Fitness");
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      title: "Vídeo viral de treino",
      link: "https://www.tiktok.com/@fit/video/7400000000000000001",
      summary: "Rotina rápida para Reels",
      sourceLabel: "Nicho Fitness",
      isTikTok: true,
    });
    expect(entries[1].isTikTok).toBe(false);
    expect(isTikTokUrl(entries[0].link)).toBe(true);
  });

  it("parses Atom feeds (e.g. YouTube channels)", () => {
    const atom = `<?xml version="1.0" encoding="UTF-8"?>
      <feed xmlns="http://www.w3.org/2005/Atom">
        <title>Canal Exemplo</title>
        <entry>
          <title>Como crescer no Instagram em 2026</title>
          <link rel="alternate" href="https://www.youtube.com/watch?v=abc123" />
          <published>2026-12-20T08:00:00Z</published>
          <summary>Dicas práticas de Reels.</summary>
        </entry>
      </feed>`;

    const entries = parseFeedXml(atom, "YouTube");
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      title: "Como crescer no Instagram em 2026",
      link: "https://www.youtube.com/watch?v=abc123",
      summary: "Dicas práticas de Reels.",
      isTikTok: false,
    });
  });

  it("persists saved feeds per user in localStorage", () => {
    saveSavedFeeds("user-1", [
      { id: "f1", label: "RSSHub", url: "https://rsshub.app/test" },
    ]);
    expect(loadSavedFeeds("user-1")).toHaveLength(1);
    expect(loadSavedFeeds("user-2")).toHaveLength(0);
  });
});
