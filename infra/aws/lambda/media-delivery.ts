import { createHash } from "node:crypto";
import { cleanMp4Stream, cleanPhoto, MAX_MEDIA_BYTES } from "../../../supabase/functions/instagram-media/clean-stream";
import { validPath } from "../../../supabase/functions/s3-storage/policy";

export const DELIVERY_PREFIX = "instagram-publisher/_delivery/";
const HOUR = 3600_000;

type DeliveryStore = {
  exists(key: string, signal: AbortSignal): Promise<boolean>;
  read(key: string, signal: AbortSignal): Promise<{ source: ReadableStream<Uint8Array>; length: number }>;
  write(key: string, bytes: Uint8Array, contentType: string, signal: AbortSignal): Promise<void>;
  sign(key: string, contentType: string, expiresIn: number): Promise<string>;
};

// Consume the cleaner through EOF, including its final structural checks. Avoid
// Response.arrayBuffer(), which retains all the chunks and then joins them.
async function cleanedVideo(source: ReadableStream<Uint8Array>, length: number) {
  const reader = cleanMp4Stream(source, length).getReader();
  const output = new Uint8Array(length);
  let offset = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      output.set(value, offset);
      offset += value.length;
    }
    if (offset !== length) throw new Error("storage_error");
    return output;
  } finally {
    reader.releaseLock();
  }
}

export function createMediaDelivery(store: DeliveryStore) {
  // Eight workers may start simultaneously in the same 1024 MiB Lambda.
  // Reserve capacity before opening an S3 body and keep it through upload.
  let slots = 2;
  const waiting: Array<() => void> = [];
  return async (path: string, jobId: string): Promise<string> => {
    if (!validPath(path) || !/^[0-9a-f-]{36}$/i.test(jobId) || !/\.(mp4|jpe?g)$/i.test(path)) {
      throw new Error("invalid_media_delivery");
    }
    const video = /\.mp4$/i.test(path);
    const type = video ? "video/mp4" : "image/jpeg";
    const signal = AbortSignal.timeout(55_000);
    if (slots) slots--;
    else await new Promise<void>(resolve => waiting.push(resolve));
    try {
      signal.throwIfAborted();
      // A retry can sign a URL for an hour. Rotate keys every half hour so
      // cleanup of two-hour-old copies can never remove a freshly signed one.
      const period = Math.floor(Date.now() / (HOUR / 2));
      const sourceId = createHash("sha256").update(path).digest("hex");
      const key = `${DELIVERY_PREFIX}v2/${period}/${jobId}-${sourceId}.${video ? "mp4" : "jpg"}`;
      if (!await store.exists(key, signal)) {
        const { source, length } = await store.read(`instagram-publisher/${path}`, signal);
        try {
          if (!Number.isSafeInteger(length)) throw new Error("storage_error");
          if (length <= 0 || length > MAX_MEDIA_BYTES) throw new Error("invalid_media_delivery");
          const bytes = video ? await cleanedVideo(source, length) : await cleanPhoto(source, length);
          await store.write(key, bytes, type, signal);
        } finally {
          if (!source.locked) await source.cancel().catch(() => {});
        }
      }
      signal.throwIfAborted();
      return await store.sign(key, type, HOUR / 1000);
    } finally {
      const next = waiting.shift();
      if (next) next();
      else slots++;
    }
  };
}

export function deliveryFailure(error: unknown) {
  if (error instanceof Error) {
    if (error.name === "NoSuchKey") return { status: 404, error: "media_unavailable" };
    if (["invalid_media_delivery", "media_cleaning_failed"].includes(error.message)) {
      return { status: 422, error: "invalid_media" };
    }
  }
  // An AWS outage, throttling or interrupted transfer must not exclude a file.
  return { status: 503, error: "storage_error" };
}

type DeliveryPage = {
  Contents?: Array<{ Key?: string; LastModified?: Date }>;
  NextContinuationToken?: string;
};

export async function cleanExpiredDeliveries(
  list: (token?: string) => Promise<DeliveryPage>,
  remove: (keys: string[]) => Promise<void>,
) {
  const cutoff = Date.now() - 2 * HOUR;
  let token: string | undefined;
  do {
    const page = await list(token);
    const expired = (page.Contents ?? []).flatMap(({ Key, LastModified }) =>
      Key?.startsWith(DELIVERY_PREFIX) && LastModified && LastModified.getTime() < cutoff ? [Key] : []
    );
    if (expired.length) await remove(expired);
    token = page.NextContinuationToken;
  } while (token);
}
