import { MAX_POST_ITEMS, MAX_REEL_BYTES, parsePostUrl, parseReelUrl } from "./url.ts";

type Fetcher = typeof fetch;
const unavailable = () => new Error("reel_unavailable");
const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

async function limitedText(response: Response, max: number): Promise<string> {
  if (!response.ok || !response.body || Number(response.headers.get("content-length")) > max) throw unavailable();
  const reader = response.body.getReader(), chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) throw unavailable();
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  return new TextDecoder().decode(bytes);
}

export function validateMediaUrl(value: unknown): URL {
  if (typeof value !== "string") throw unavailable();
  let url: URL;
  try { url = new URL(value); } catch { throw unavailable(); }
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !["cdninstagram.com", "fbcdn.net"].some(domain => url.hostname === domain || url.hostname.endsWith(`.${domain}`))) throw unavailable();
  return url;
}

/** The fields of Instagram's answer that are read here. */
type Part = {
  media_type?: number;
  video_versions?: { url?: unknown }[];
  image_versions2?: { candidates?: { url?: unknown }[] };
};
type Product = Part & { user?: { is_private?: boolean }; can_viewer_download?: boolean; carousel_media?: Part[] };

/** Public, logged-out Instagram response only: no account cookies or credentials. */
async function publicPost(post: { url: string; shortcode: string }, fetcher: Fetcher, complete: (product: Product) => boolean): Promise<Product> {
  const page = await fetcher(post.url, { redirect: "error", signal: AbortSignal.timeout(20_000) });
  const html = await limitedText(page, 2 * 1024 * 1024);
  const lsd = html.match(/\["LSD",\[\],\{"token":"([a-zA-Z0-9_-]+)"/)?.[1];
  if (!lsd) throw unavailable();
  let id = 0n;
  for (const character of post.shortcode) id = id * 64n + BigInt(alphabet.indexOf(character));
  // This is the same logged-out query used by Instagram's public post page.
  // If Instagram changes it or gates the response, fail without using private data.
  const query = await fetcher("https://www.instagram.com/api/graphql", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded", "X-IG-App-ID": "936619743392459",
      "X-FB-LSD": lsd, "X-FB-Friendly-Name": "PolarisLoggedOutDesktopWWWPostRootContentQuery",
      "X-Requested-With": "XMLHttpRequest", Origin: "https://www.instagram.com", Referer: post.url,
    },
    body: new URLSearchParams({ lsd, fb_api_caller_class: "RelayModern",
      fb_api_req_friendly_name: "PolarisLoggedOutDesktopWWWPostRootContentQuery", server_timestamps: "true",
      variables: JSON.stringify({ media_id: id.toString() }), doc_id: "27130156389949648" }),
  });
  const raw = await limitedText(query, 2 * 1024 * 1024);
  for (const line of raw.split("\n")) {
    let result;
    try { result = JSON.parse(line); } catch { continue; }
    const media = result?.data?.xig_polaris_media;
    const product: Product | undefined = media?.if_not_gated_logged_out;
    if (!product || product.user?.is_private === true || product.can_viewer_download === false ||
        (media.code && media.code !== post.shortcode)) continue;
    if (complete(product)) return product;
  }
  throw unavailable();
}

export async function findPublicReelVideo(input: string, fetcher: Fetcher = fetch): Promise<URL> {
  const product = await publicPost(parseReelUrl(input), fetcher, found => !!found.video_versions?.length);
  return validateMediaUrl(product.video_versions?.[0]?.url);
}

/** Candidates carry no dimensions: cropping and size are in the `stp` parameter of each address. */
function largestImage(candidates: { url?: unknown }[] = []): unknown {
  let best: unknown, bestSize = -1;
  for (const { url } of candidates) {
    if (typeof url !== "string") continue;
    const stp = /[?&]stp=([^&]*)/.exec(url)?.[1] ?? "";
    // "c25.0.1390.1390a_…" is a crop of the photo; "…_s1080x1080_…" is a smaller copy.
    const size = /^c\d/.test(stp) ? 0 : Number(/_[sp](\d+)x\d+/.exec(stp)?.[1] ?? 1e6);
    if (size > bestSize) { best = url; bestSize = size; }
  }
  return best;
}

export type PostMedia = { type: "video" | "image"; url: URL };
function mediaOf(part: Part): PostMedia {
  if (part.video_versions?.length) return { type: "video", url: validateMediaUrl(part.video_versions[0]?.url) };
  // Never hand over the cover of a video as if it were the video.
  if (part.media_type === 2) throw unavailable();
  return { type: "image", url: validateMediaUrl(largestImage(part.image_versions2?.candidates)) };
}

/** Every photo and video of a public post, in the order of the carousel. */
export async function findPublicPostMedia(input: string, fetcher: Fetcher = fetch): Promise<PostMedia[]> {
  const product = await publicPost(parsePostUrl(input), fetcher, found => !!found.carousel_media?.length ||
    (found.media_type !== 8 && !!(found.video_versions?.length || found.image_versions2?.candidates?.length)));
  return (product.carousel_media?.length ? product.carousel_media : [product]).slice(0, MAX_POST_ITEMS).map(mediaOf);
}

/** The video itself, for screens that still ask for it. Lambda can only answer a few MB of it. */
export async function downloadPublicReel(input: string, fetcher: Fetcher = fetch): Promise<ReadableStream<Uint8Array>> {
  let mediaUrl = await findPublicReelVideo(input, fetcher);
  for (let redirects = 0; redirects <= 2; redirects++) {
    const response = await fetcher(mediaUrl.href, { redirect: "manual", signal: AbortSignal.timeout(90_000) });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel();
      if (!location) throw unavailable();
      mediaUrl = validateMediaUrl(new URL(location, mediaUrl).href);
      continue;
    }
    if (!response.ok || !response.body || !["video/mp4", "application/octet-stream"].includes((response.headers.get("content-type") || "").split(";")[0].trim())) {
      await response.body?.cancel(); throw unavailable();
    }
    if (Number(response.headers.get("content-length")) > MAX_REEL_BYTES) {
      await response.body.cancel(); throw new Error("reel_too_large");
    }
    let bytes = 0;
    return response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        bytes += chunk.byteLength;
        if (bytes > MAX_REEL_BYTES) throw new Error("reel_too_large");
        controller.enqueue(chunk);
      },
    }));
  }
  throw unavailable();
}
