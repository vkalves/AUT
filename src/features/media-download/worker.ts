// Adapted for Workers from the public web data formats in yt-dlp's TikTok
// extractor. See docs/tiktok-downloads.md for the source and supported scope.
import { MAX_VIDEO_BYTES, mediaURL, parseTikTokLink } from "./tiktok";

import { providerURL, providerVideo, providerMediaURL } from "./tikwm";

const privateHeaders = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff" };
const fail = (error: string, status = 400) => Response.json({ error }, { status, headers: privateHeaders });
const redirects = new Set([301, 302, 303, 307, 308]);

async function limitedText(source: Request | Response, limit: number) {
  if (!source.body || Number(source.headers.get("content-length")) > limit) {
    await source.body?.cancel();
    throw new Error("too_long");
  }
  const reader = source.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.length;
      if (bytes > limit) throw new Error("too_long");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function flag(value: unknown): boolean | undefined {
  if (value === true || value === 1 || value === "1" || value === "true") return true;
  if (value === false || value === 0 || value === "0" || value === "false") return false;
  return undefined;
}

function extractMedia(html: string, id: string) {
  const scripts = html.matchAll(/<script\b[^>]*\bid=["'](__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|sigi-persisted-data)["'][^>]*>([\s\S]*?)<\/script>/gi);
  for (const [, name, raw] of scripts) {
    let data;
    try { data = JSON.parse(raw); } catch { continue; }
    const detail = data?.__DEFAULT_SCOPE__?.["webapp.video-detail"];
    if (detail?.statusCode && Number(detail.statusCode) !== 0) throw new Error("unavailable");
    const item = name === "__UNIVERSAL_DATA_FOR_REHYDRATION__"
      ? detail?.itemInfo?.itemStruct : data?.ItemModule?.[id];
    if (!item) continue;
    if (String(item.id) !== id || item.privateItem || item.secret || item.author?.privateAccount ||
        item.forFriend || item.isProhibited || item.isReviewing || item.isContentClassified || item.imagePost || item.isAd) throw new Error("unavailable");
    if (item.authorStats?.privateAccount) throw new Error("unavailable");
    // author.downloadSetting describes the profile. Even a value of 3 can
    // accompany a dedicated downloadAddr for this specific public item.
    const video = item.video;
    const allowed = [flag(item.allowDownload), flag(item.item_control?.can_download)];
    const setting = item.downloadSetting;
    if (flag(video?.download?.forbidden) === true || allowed.includes(false) ||
        setting === 3 || setting === "3") {
      throw new Error("disabled");
    }
    // Public pages can expose only player sources, without a separate
    // downloadAddr. Keep each candidate bound to this verified item.
    const urls = new Set<string>();
    function add(raw: unknown) {
      if (typeof raw !== "string" || !raw || urls.size >= 6) return;
      try { urls.add(mediaURL(raw).href); } catch { /* Skip untrusted sources. */ }
    }
    add(video?.downloadAddr);
    add(video?.download?.url);
    const playback = video?.playAddr;
    if (Array.isArray(playback)) {
      for (const entry of playback) add(entry?.src ?? entry);
    } else add(playback);

    // Prefer AVC variants for browser preview and Instagram compatibility.
    const variants = Array.isArray(video?.bitrateInfo) ? video.bitrateInfo : [];
    for (const avc of [true, false]) {
      for (const variant of variants) {
        if (urls.size >= 6) break;
        if (/^(h264|avc)/i.test(variant?.CodecType ?? "") !== avc) continue;
        const address = variant?.PlayAddr;
        if (Number(address?.DataSize) > MAX_VIDEO_BYTES || !Array.isArray(address?.UrlList)) continue;
        for (const url of address.UrlList.slice(0, 4)) add(url);
      }
    }
    if (urls.size) return [...urls];
    throw new Error("unavailable");
  }
  throw new Error("page_format");
}

async function resolvePage(input: ReturnType<typeof parseTikTokLink>, signal: AbortSignal) {
  let link = input;
  for (let index = 0; index <= 4; index++) {
    const page = await fetch(link.url, { redirect: "manual", signal, headers: {
      Accept: "text/html", "Accept-Language": "pt-BR,pt;q=0.9,en;q=0.8",
    } });
    if (redirects.has(page.status)) {
      await page.body?.cancel();
      const location = page.headers.get("location");
      if (!location) break;
      const next = parseTikTokLink(new URL(location, link.url).href);
      if (link.id && next.id !== link.id) break;
      link = next;
      continue;
    }
    if (!page.ok || !link.id) {
      await page.body?.cancel();
      if (page.status === 429) throw new Error("busy");
      if (page.status === 403 || page.status === 401) throw new Error("page_denied");
      break;
    }
    const html = await limitedText(page, 4 * 1024 * 1024);
    return { id: link.id, referer: link.url, urls: extractMedia(html, link.id) };
  }
  throw new Error("unavailable");
}

async function resolveProvider(link: ReturnType<typeof parseTikTokLink>, signal: AbortSignal) {
  const res = await fetch(providerURL(link), { signal, redirect:"manual", headers:{Accept:"application/json"} });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error("provider_unavailable");
  }
  return providerVideo(JSON.parse(await limitedText(res, 512 * 1024)), link);
}

async function streamVideo(url: string, id: string, referer: string, signal: AbortSignal, provider: boolean) {
  for (let index = 0; index <= 3; index++) {
    const response = await fetch(url, { redirect: "manual", signal, headers: {
      Referer: referer, Accept: "video/mp4,application/octet-stream", "Accept-Encoding": "identity",
    } });
    if (redirects.has(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) break;
      const target = new URL(location, url).href;
      url = provider ? providerMediaURL(target) : mediaURL(target).href;
      continue;
    }
    const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (response.status !== 200 || !response.body || !["video/mp4", "application/octet-stream"].includes(type ?? "")) {
      await response.body?.cancel();
      if (response.status === 429) throw new Error("busy");
      break;
    }
    const length = Number(response.headers.get("content-length"));
    if (length > MAX_VIDEO_BYTES) {
      await response.body.cancel();
      return fail("too_large", 413);
    }
    // Never buffer an entire video in a Worker isolate. A failing stream
    // also rejects the browser's read, so truncated data cannot be saved.
    let bytes = 0;
    const stream = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_VIDEO_BYTES) throw new Error("too_large");
        controller.enqueue(chunk);
      },
      flush() {
        if (!bytes || (length && bytes !== length)) throw new Error("incomplete");
      },
    }));
    return new Response(stream, { headers: {
      ...privateHeaders, "Content-Type": "video/mp4", "X-Video-Id": id,
      "Content-Disposition": `attachment; filename="tiktok-${id}.mp4"`,
      ...(length > 0 ? { "X-Video-Bytes": String(length) } : {}),
    } });
  }
  return null;
}

export async function downloadTikTok(request: Request, api: string, key: string) {
  if (request.method !== "POST") return fail("method_not_allowed", 405);
  const token = request.headers.get("authorization");
  if (!token || !/^Bearer \S+$/i.test(token)) return fail("unauthorized", 401);
  let link;
  try { link = parseTikTokLink(await limitedText(request, 4096)); }
  catch { return fail("invalid_link"); }

  try {
    const access = await fetch(api + "/functions/v1/app-admin", {
      method: "POST", redirect: "manual", signal: AbortSignal.timeout(12000),
      headers: { Authorization: token, apikey: key, "Content-Type": "application/json" },
      body: JSON.stringify({ action: "access" }),
    });
    if (access.status === 401 || access.status === 403) return fail("unauthorized", 401);
    if (!access.ok) return fail("auth_unavailable", 503);
    const user = await access.json() as { account_status: string };
    if (user.account_status !== "approved") return fail("unauthorized", 403);
  } catch { return fail("auth_unavailable", 503); }

  const provider = request.headers.get("X-Video-Source") === "tikwm";
  try {
    const page = await (provider ? resolveProvider : resolvePage)(link, AbortSignal.timeout(20000));
    const signal = AbortSignal.timeout(90000);
    let oversized = false;
    for (const url of page.urls) {
      try {
        const video = await streamVideo(url, page.id, page.referer, signal, provider);
        if (video?.status === 413) oversized = true;
        else if (video) return video;
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.message === "busy")) throw error;
        // A broken CDN host should not prevent trying the next verified URL.
      }
    }
    if (oversized) return fail("too_large", 413);
    return fail(provider ? "provider_unavailable" : "media_unavailable", 422);
  } catch (error) {
    if (provider) return fail("provider_unavailable", 422);
    if (error instanceof Error && ["page_format","page_denied"].includes(error.message)) return fail(error.message, 422);
    if (error instanceof Error && error.message === "busy") return fail("busy", 429);
    if (error instanceof Error && error.message === "disabled") return fail("disabled", 403);
    if (error instanceof Error && error.name === "TimeoutError") return fail("timeout", 504);
  }
  return fail("unavailable", 422);
}
