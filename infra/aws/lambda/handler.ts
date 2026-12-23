import {
  API_URL,
  authenticateRequest,
  CLIENT_ID,
  createInternalServiceDb,
  REGION,
  S3_BUCKET,
  SERVICE_KEY,
  servedHandlers,
  setInternalHttpRouter,
  USER_POOL_ID,
  withDbClient,
} from "./deno-setup";

// Import all 11 production Edge Function entrypoints in exact registration order:
import "../../../supabase/functions/app-admin/index";
import "../../../supabase/functions/google-calendar/index";
import "../../../supabase/functions/instagram-accounts/index";
import "../../../supabase/functions/instagram-login/index";
import "../../../supabase/functions/instagram-media/index";
import "../../../supabase/functions/instagram-monitor/index";
import "../../../supabase/functions/instagram-publisher/index";
import "../../../supabase/functions/instagram-reel-import/index";
import "../../../supabase/functions/reset-daily-tasks/index";
import "../../../supabase/functions/tiktok-publisher/index";
import "../../../supabase/functions/x-publisher/index";

import { addAbortSignal, Readable } from "node:stream";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { createPresignedPost } from "@aws-sdk/s3-presigned-post";
import {
  type ApiGatewayV2Event,
  type ApiGatewayV2Result,
  eventToFetchRequest,
  fetchResponseToResult,
  handleRestRequest,
} from "./api-gateway";
import { createCognitoAuthHandler } from "./cognito-auth";
import { runScheduledWorkers } from "./scheduled-workers";
import { workerPartition } from "../../../supabase/functions/_shared/publisher-workers";
import { verifyCognitoJwt } from "../../../supabase/functions/_shared/cognito-jwt";
import {
  createMediaDelivery,
  deliveryFailure,
  cleanExpiredDeliveries,
  DELIVERY_PREFIX,
} from "./media-delivery";
import { verifyMediaUrl } from "../../../supabase/functions/instagram-media/token";
import {
  buckets,
  ownsPath,
  uploadAllowed,
  validBucket,
  validPath,
  validServerCopy,
} from "../../../supabase/functions/s3-storage/policy";
import { type QuotaDatabase, reserveStorage, syncStorageInventory } from "../../../supabase/functions/s3-storage/quota";

const FUNCTION_ORDER = [
  "app-admin",
  "google-calendar",
  "instagram-accounts",
  "instagram-login",
  "instagram-media",
  "instagram-monitor",
  "instagram-publisher",
  "instagram-reel-import",
  "reset-daily-tasks",
  "tiktok-publisher",
  "x-publisher",
] as const;

const functionRegistry = new Map<string, (req: Request) => Promise<Response> | Response>();
FUNCTION_ORDER.forEach((name, idx) => {
  if (servedHandlers[idx]) {
    functionRegistry.set(name, servedHandlers[idx]);
  }
});

const s3Client = new S3Client({ region: REGION });

async function s3Head(bucket: string, key: string, abortSignal?: AbortSignal) {
  try {
    return await s3Client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), { abortSignal });
  } catch (err) {
    const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e?.$metadata?.httpStatusCode === 404 || ["NotFound", "NoSuchKey"].includes(e?.name ?? "")) {
      return null;
    }
    throw err;
  }
}

const materializeCleanDelivery = createMediaDelivery({
  exists: async (key, signal) => Boolean(await s3Head(S3_BUCKET, key, signal)),
  async read(key, abortSignal) {
    const src = await s3Client.send(
      new GetObjectCommand({ Bucket: S3_BUCKET, Key: key }),
      { abortSignal },
    );
    if (!src.Body) throw new Error("storage_error");
    const source = src.Body instanceof Readable
      ? Readable.toWeb(addAbortSignal(abortSignal, src.Body), { strategy: { highWaterMark: 1 } })
      : src.Body.transformToWebStream();
    return { source: source as ReadableStream<Uint8Array>, length: Number(src.ContentLength) };
  },
  async write(key, bytes, type, abortSignal) {
    await s3Client.send(new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: key,
      Body: bytes,
      ContentLength: bytes.byteLength,
      ContentType: type,
      CacheControl: "private,no-store",
    }), { abortSignal });
  },
  sign: (key, type, expiresIn) => getSignedUrl(s3Client, new GetObjectCommand({
    Bucket: S3_BUCKET,
    Key: key,
    ResponseContentDisposition: "inline",
    ResponseContentType: type,
    ResponseCacheControl: "private,no-store",
  }), { expiresIn }),
});

async function cleanupExpiredDeliveries() {
  const options = { abortSignal: AbortSignal.timeout(10_000) };
  await cleanExpiredDeliveries(
    token => s3Client.send(new ListObjectsV2Command({
      Bucket: S3_BUCKET, Prefix: DELIVERY_PREFIX, MaxKeys: 1000, ContinuationToken: token,
    }), options),
    async keys => {
      const result = await s3Client.send(new DeleteObjectsCommand({
        Bucket: S3_BUCKET,
        Delete: { Objects: keys.map(Key => ({ Key })) },
      }), options);
      if (result.Errors?.length) console.warn("delivery_cleanup_incomplete", result.Errors.length);
    },
  );
}

const inFlightInventorySyncs = new Map<string, Promise<void>>();

async function handleS3Storage(req: Request, db: QuotaDatabase): Promise<Response> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  };
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers });

  const url = new URL(req.url);
  const isPublic = req.method === "GET" || req.method === "HEAD";
  const body = isPublic
    ? {
        action: "public",
        bucket: url.searchParams.get("bucket"),
        path: url.searchParams.get("path"),
      }
    : await req.json().catch(() => ({}));

  if (!validBucket(body.bucket)) return reply({ error: "invalid_bucket" }, 400);
  const bucket = body.bucket as keyof typeof buckets;
  if (isPublic && !buckets[bucket].public) return reply({ error: "not_found" }, 404);

  let admin = false;
  let user = "";
  if (!isPublic) {
    const { session } = await authenticateRequest(req);
    admin = session.role === "service_role";
    if (!admin) {
      if (!session.userId) return reply({ error: "unauthorized" }, 401);
      user = session.userId;
    }
  }

  const paths = body.action === "remove" ? body.paths : [body.path];
  if (
    body.action !== "list" &&
    (!Array.isArray(paths) || !paths.length || paths.some((p: unknown) => !validPath(p)))
  ) {
    return reply({ error: "invalid_path" }, 400);
  }
  if (!admin && !isPublic && body.action !== "list" && paths.some((p: string) => !ownsPath(user, p))) {
    return reply({ error: "forbidden" }, 403);
  }

  const key = `${bucket}/${body.path}`;
  const inventory = (owner: string) => {
    const existing = inFlightInventorySyncs.get(owner);
    if (existing) return existing;
    const task = syncStorageInventory(db, owner, (prefix, continuation) =>
      s3Client.send(
        new ListObjectsV2Command({
          Bucket: S3_BUCKET,
          Prefix: prefix,
          ContinuationToken: continuation,
        }),
      ),
    ).finally(() => {
      inFlightInventorySyncs.delete(owner);
    });
    inFlightInventorySyncs.set(owner, task);
    return task;
  };

  if (body.action === "quota") {
    const owner = body.path.split("/")[0];
    await inventory(owner);
    const result = await db.rpc("avanca_storage_access", { p_user: owner });
    return reply(result.data || { storage_limit_bytes: 1073741824, storage_used_bytes: 0 });
  }

  if (body.action === "upload") {
    if (!uploadAllowed(bucket, body.contentType, body.size) || body.upsert) {
      return reply({ error: "invalid_upload" }, 400);
    }
    const existing = await s3Head(S3_BUCKET, key);
    if (existing) {
      return reply({ error: "The resource already exists", statusCode: "409" }, 409);
    }
    const owner = body.path.split("/")[0];
    await inventory(owner);
    const quotaError = await reserveStorage(db, owner, bucket, body.path, body.size);
    if (quotaError) {
      return reply({ error: quotaError }, quotaError === "storage_quota_exceeded" ? 413 : 409);
    }
    const post = await createPresignedPost(s3Client, {
      Bucket: S3_BUCKET,
      Key: key,
      Expires: 120,
      Fields: {
        "Content-Type": body.contentType,
        "Cache-Control": bucket === "media" ? "public,max-age=300" : "no-store",
      },
      Conditions: [
        ["content-length-range", body.size, body.size],
        ["eq", "$Content-Type", body.contentType],
      ],
    });
    return reply(post);
  }

  if (body.action === "deliver") {
    if (!admin || bucket !== "instagram-publisher") return reply({ error: "forbidden" }, 403);
    try {
      const signedUrl = await materializeCleanDelivery(String(body.path || ""), String(body.job || ""));
      return reply({ signedUrl });
    } catch (err) {
      const failure = deliveryFailure(err);
      console.warn(JSON.stringify({
        event: "s3_deliver_error",
        name: err instanceof Error ? err.name : "unknown",
        code: failure.error,
      }));
      return reply({ error: failure.error }, failure.status);
    }
  }

  if (body.action === "signed" || body.action === "public") {
    const object = await s3Head(S3_BUCKET, key);
    if (!object) return reply({ error: "not_found" }, 404);
    const expires = Math.max(60, Math.min(3600, Number(body.expiresIn) || 600));
    const inferredContentType = /\.mp4$/i.test(key)
      ? "video/mp4"
      : /\.png$/i.test(key)
        ? "image/png"
        : /\.jpe?g$/i.test(key)
          ? "image/jpeg"
          : undefined;
    const signedUrl = await getSignedUrl(
      s3Client,
      new GetObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        ResponseContentDisposition: "inline",
        ...(inferredContentType ? { ResponseContentType: inferredContentType } : {}),
        ResponseCacheControl: buckets[bucket].public ? "public,max-age=60" : "private,no-store",
      }),
      { expiresIn: expires },
    );
    if (isPublic) {
      return new Response(null, { status: 307, headers: { ...headers, Location: signedUrl } });
    }
    return reply({ signedUrl });
  }

  if (body.action === "copy") {
    if (!validServerCopy(admin, body.source, body.path)) return reply({ error: "forbidden" }, 403);
    const sourceObj = await s3Head(S3_BUCKET, `${bucket}/${body.source}`);
    if (!sourceObj) return reply({ error: "not_found" }, 404);
    await s3Client.send(
      new CopyObjectCommand({
        Bucket: S3_BUCKET,
        Key: key,
        CopySource: `${S3_BUCKET}/${`${bucket}/${body.source}`.split("/").map(encodeURIComponent).join("/")}`,
      }),
    );
    return reply({ path: body.path });
  }

  if (body.action === "list") {
    const prefix = `${bucket}/${body.path}/`;
    const page = await s3Client.send(
      new ListObjectsV2Command({ Bucket: S3_BUCKET, Prefix: prefix, Delimiter: "/" }),
    );
    const items = (page.Contents || []).map((obj) => ({
      name: obj.Key!.slice(prefix.length),
      id: obj.Key,
      updated_at: obj.LastModified?.toISOString(),
      created_at: obj.LastModified?.toISOString(),
      metadata: { size: obj.Size },
    }));
    return reply(items);
  }

  if (body.action === "remove") {
    if (!admin && !buckets[bucket].delete) return reply({ error: "forbidden" }, 403);
    await s3Client.send(
      new DeleteObjectsCommand({
        Bucket: S3_BUCKET,
        Delete: { Objects: body.paths.map((p: string) => ({ Key: `${bucket}/${p}` })) },
      }),
    );
    await db.rpc("avanca_storage_removed", { p_bucket: bucket, p_paths: body.paths });
    return reply(body.paths.map((name: string) => ({ name })));
  }

  return reply({ error: "invalid_action" }, 400);
}

async function handleHttpRequest(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname;
  const origin = req.headers.get("origin") || "https://xn--avana-1ra.online";
  const corsHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Headers":
      "authorization,apikey,content-type,prefer,accept,range,range-unit,x-client-info,x-migration-token",
    "Access-Control-Allow-Methods": "GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS",
    "Access-Control-Expose-Headers": "content-range,content-type,content-length",
  };

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders });
  }

  const withCors = (res: Response) => {
    const newHeaders = new Headers(res.headers);
    for (const [k, v] of Object.entries(corsHeaders)) {
      newHeaders.set(k, v);
    }
    return new Response(res.body, { status: res.status, headers: newHeaders });
  };

  if (path.includes("/auth/v1")) {
    return withCors(
      await withDbClient(async (exec) => {
        const handler = createCognitoAuthHandler(exec, {
          region: REGION,
          userPoolId: USER_POOL_ID,
          clientId: CLIENT_ID,
          verifyJwt: (jwt) => verifyCognitoJwt(jwt, { region: REGION, userPoolId: USER_POOL_ID }),
        });
        return handler(req);
      }),
    );
  }

  if (path.includes("/rest/v1/")) {
    const { session } = await authenticateRequest(req);
    return withCors(
      await withDbClient((exec) => handleRestRequest(req, exec, session)),
    );
  }

  if (path.includes("/functions/v1/")) {
    const fnName = path.split("/functions/v1/")[1]?.split("/")[0] || "";
    if (fnName === "s3-storage") {
      return withCors(await handleS3Storage(req, createInternalServiceDb()));
    }
    if (fnName === "instagram-media" && (req.method === "GET" || req.method === "HEAD")) {
      // Avoid API Gateway's 6 MB payload ceiling for large Reels by redirecting
      // verified >4 MB requests to a freshly cleaned ephemeral S3 presigned URL.
      try {
        const verifiedPath = await verifyMediaUrl(url, SERVICE_KEY);
        const head = await s3Head(S3_BUCKET, `instagram-publisher/${verifiedPath}`);
        if (head && Number(head.ContentLength) > 4_000_000) {
          const jobId = url.searchParams.get("job") || "";
          const signedUrl = await materializeCleanDelivery(verifiedPath, jobId);
          return new Response(null, {
            status: 307,
            headers: {
              Location: signedUrl,
              "Cache-Control": "private, no-store",
              "X-Content-Type-Options": "nosniff",
            },
          });
        }
      } catch {
        // Fall through to mediaHandler so invalid tokens/errors return 403/502 as expected.
      }
    }
    const fnHandler = functionRegistry.get(fnName);
    if (fnHandler) {
      return withCors(await fnHandler(req));
    }
    return withCors(
      new Response(JSON.stringify({ error: "function_not_found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }

  return withCors(
    new Response(JSON.stringify({ status: "ok", provider: "aws", endpoint: API_URL }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }),
  );
}

setInternalHttpRouter(handleHttpRequest);

export async function handler(
  event: ApiGatewayV2Event, context?: { getRemainingTimeInMillis: () => number },
): Promise<ApiGatewayV2Result> {
  if (event.source === "aws.events" || event["detail-type"] === "Scheduled Event") {
    const db = createInternalServiceDb();
    return runScheduledWorkers({
      apiUrl: API_URL,
      deadlineMs: Date.now() + (context?.getRemainingTimeInMillis() ?? 120_000),
      readWorkerKey: async () => {
        const { data, error } = await db.rpc("ig_worker_key");
        if (error) throw new Error("worker_key_unavailable");
        return typeof data === "string" ? data : null;
      },
      publisher: functionRegistry.get("instagram-publisher"),
      monitor: functionRegistry.get("instagram-monitor"),
      cleanup: cleanupExpiredDeliveries,
      partition: workerPartition(event as { shard?: unknown; shards?: unknown }),
      dedicated: (event as { robot?: unknown }).robot === "dedicated",
    });
  }
  const req = eventToFetchRequest(event);
  const res = await handleHttpRequest(req);
  return fetchResponseToResult(res, req.headers.get("accept-encoding") ?? "");
}
