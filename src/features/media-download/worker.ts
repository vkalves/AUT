import { MAX_VIDEO_BYTES, parseTikTokLink } from "./tiktok";
import { providerURL, providerVideo, providerMediaURL, type Version } from "./tikwm";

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

async function resolveProvider(link: ReturnType<typeof parseTikTokLink>, signal: AbortSignal) {
  const res = await fetch(providerURL(link), { signal, redirect:"manual", headers:{Accept:"application/json"} });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 429) throw new Error("busy");
    throw new Error("provider_unavailable");
  }
  return providerVideo(JSON.parse(await limitedText(res, 512 * 1024)), link);
}

async function streamVideo(url: string, id: string, version: Version | "smaller", referer: string, signal: AbortSignal) {
  for (let index = 0; index <= 3; index++) {
    const response = await fetch(url, { redirect: "manual", signal, headers: {
      Referer: referer, Accept: "video/mp4,application/octet-stream", "Accept-Encoding": "identity",
    } });
    if (redirects.has(response.status)) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) break;
      const target = new URL(location, url).href;
      url = providerMediaURL(target);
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
      ...privateHeaders, "Content-Type": "video/mp4", "X-Video-Id": id, "X-Video-Version": version,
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

  try {
    const page = await resolveProvider(link, AbortSignal.timeout(20000));
    const signal = AbortSignal.timeout(90000);
    let oversized = false;
    // Com "?hd=1", uma HD que falha não é trocada pela versão menor: quem pediu decide.
    const hdOnly = page.version === "hd" && new URL(request.url).searchParams.get("hd") === "1";
    for (const [index, url] of (hdOnly ? page.urls.slice(0, 1) : page.urls).entries()) {
      try {
        const video = await streamVideo(url, page.id, index ? "smaller" : page.version, page.referer, signal);
        if (video?.status === 413) oversized = true;
        else if (video) return video;
      } catch (error) {
        if (signal.aborted || (error instanceof Error && error.message === "busy")) throw error;
        // A broken CDN host should not prevent trying the next verified URL.
      }
    }
    if (oversized) return fail("too_large", 413);
    if (hdOnly) return fail("hd_unavailable", 422);
  } catch (error) {
    if (error instanceof Error && error.message === "busy") return fail("busy", 429);
    if (error instanceof Error && error.name === "TimeoutError") return fail("timeout", 504);
  }
  return fail("provider_unavailable", 422);
}
