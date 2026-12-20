import { runRateLimited } from "@/lib/rate-limit-queue";

export type ContentFeedSource = {
  id: string;
  label: string;
  url: string;
};

export type FeedEntry = {
  id: string;
  title: string;
  link: string;
  publishedAt: string;
  summary: string;
  sourceLabel: string;
  isTikTok: boolean;
};

const FEEDS_STORAGE_KEY = (userId: string) => `avanca:content-feeds:${userId}`;
const MAX_FEEDS = 20;
const MAX_ITEMS_PER_FEED = 20;

const PRIVATE_HOST_RE =
  /^(localhost|.*\.local|.*\.internal|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|169\.254\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|\[?::1\]?|\[?fe80:.*|\[?fc.*|\[?fd.*)$/i;

export function isTikTokUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      /(^|\.)tiktok\.com$/i.test(parsed.hostname)
    );
  } catch {
    return false;
  }
}

export function normalizeFeedUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) {
    throw new Error("Informe uma URL de feed RSS ou RSSHub válida.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL de feed inválida. Use um endereço completo começando com https://.");
  }
  if (parsed.protocol !== "https:") {
    throw new Error("Por segurança, apenas feeds HTTPS são aceitos.");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Não inclua usuário ou senha na URL do feed.");
  }
  if (!parsed.hostname || PRIVATE_HOST_RE.test(parsed.hostname)) {
    throw new Error("Este endereço não pode ser consultado.");
  }
  return parsed.toString();
}

export function loadSavedFeeds(userId: string | undefined): ContentFeedSource[] {
  if (!userId || typeof localStorage === "undefined") return [];
  try {
    const raw = JSON.parse(localStorage.getItem(FEEDS_STORAGE_KEY(userId)) || "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (item): item is ContentFeedSource =>
          Boolean(item) &&
          typeof item.id === "string" &&
          typeof item.label === "string" &&
          typeof item.url === "string",
      )
      .slice(0, MAX_FEEDS);
  } catch {
    return [];
  }
}

export function saveSavedFeeds(userId: string, feeds: ContentFeedSource[]) {
  if (!userId || typeof localStorage === "undefined") return;
  localStorage.setItem(
    FEEDS_STORAGE_KEY(userId),
    JSON.stringify(feeds.slice(0, MAX_FEEDS)),
  );
}

function stripHtml(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function safeExternalUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return "";
    if (parsed.username || parsed.password) return "";
    return parsed.toString();
  } catch {
    return "";
  }
}

function firstTagText(node: Element, names: string[]): string {
  for (const name of names) {
    const el = node.getElementsByTagName(name)[0];
    if (el?.textContent?.trim()) return el.textContent.trim();
  }
  return "";
}

function parseAtomLink(entry: Element): string {
  const links = Array.from(entry.getElementsByTagName("link"));
  const alternate = links.find(
    (link) => (link.getAttribute("rel") || "alternate") === "alternate" && link.getAttribute("href"),
  );
  const href = alternate?.getAttribute("href") || links[0]?.getAttribute("href") || "";
  return safeExternalUrl(href);
}

/**
 * Parses RSS 2.0 and Atom XML feeds (including RSSHub, YouTube channel feeds, blogs, etc.).
 */
export function parseFeedXml(xml: string, sourceLabel: string): FeedEntry[] {
  if (!xml || typeof xml !== "string") return [];
  if (typeof DOMParser === "undefined") return [];

  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error("O endereço não retornou um feed RSS/Atom válido.");
  }

  const rssItems = Array.from(doc.getElementsByTagName("item"));
  const entries: FeedEntry[] = [];

  if (rssItems.length > 0) {
    for (const [index, item] of rssItems.slice(0, MAX_ITEMS_PER_FEED).entries()) {
      const title = stripHtml(firstTagText(item, ["title"]));
      const link = safeExternalUrl(firstTagText(item, ["link", "guid"]));
      const summary = stripHtml(firstTagText(item, ["description", "content:encoded"])).slice(0, 220);
      const publishedAt = firstTagText(item, ["pubDate", "dc:date", "updated"]);
      if (!title && !link) continue;
      entries.push({
        id: `${sourceLabel}:${link || title}:${index}`,
        title: title || link,
        link,
        publishedAt,
        summary,
        sourceLabel,
        isTikTok: isTikTokUrl(link),
      });
    }
    return entries;
  }

  const atomEntries = Array.from(doc.getElementsByTagName("entry"));
  for (const [index, entry] of atomEntries.slice(0, MAX_ITEMS_PER_FEED).entries()) {
    const title = stripHtml(firstTagText(entry, ["title"]));
    const link = parseAtomLink(entry);
    const summary = stripHtml(firstTagText(entry, ["summary", "content", "media:description"])).slice(0, 220);
    const publishedAt = firstTagText(entry, ["published", "updated"]);
    if (!title && !link) continue;
    entries.push({
      id: `${sourceLabel}:${link || title}:${index}`,
      title: title || link,
      link,
      publishedAt,
      summary,
      sourceLabel,
      isTikTok: isTikTokUrl(link),
    });
  }
  return entries;
}

export async function fetchFeedEntries(
  source: ContentFeedSource,
  signal?: AbortSignal,
): Promise<FeedEntry[]> {
  const safeUrl = normalizeFeedUrl(source.url);
  const proxyUrl = `/api/rss-feed?${new URLSearchParams({ url: safeUrl })}`;
  let response = await fetch(proxyUrl, { signal });
  if (response.status === 404) {
    response = await fetch(safeUrl, { signal });
  }
  if (!response.ok) {
    throw new Error(`Não foi possível carregar "${source.label}" (HTTP ${response.status}).`);
  }
  const xml = await response.text();
  return parseFeedXml(xml, source.label);
}

export async function fetchAllFeeds(
  sources: ContentFeedSource[],
  signal?: AbortSignal,
): Promise<{ entries: FeedEntry[]; errors: string[] }> {
  const errors: string[] = [];
  const lists = await runRateLimited(
    sources,
    async (source) => {
      try {
        return await fetchFeedEntries(source, signal);
      } catch (err) {
        if (signal?.aborted) throw err;
        errors.push(
          err instanceof Error
            ? err.message
            : `Falha ao atualizar "${source.label}".`,
        );
        return [] as FeedEntry[];
      }
    },
    { concurrency: 3, signal },
  );

  const flat = lists.flat();
  flat.sort((a, b) => {
    const ta = Date.parse(a.publishedAt);
    const tb = Date.parse(b.publishedAt);
    if (Number.isFinite(tb) && Number.isFinite(ta)) return tb - ta;
    if (Number.isFinite(tb)) return 1;
    if (Number.isFinite(ta)) return -1;
    return 0;
  });
  return { entries: flat, errors };
}
