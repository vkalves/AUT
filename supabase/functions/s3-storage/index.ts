import { requireApprovedAccount } from "../_shared/account-approval.ts";
import { createBackendClient, resolveAwsS3Config } from "../_shared/aws-backend.ts";
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "npm:@aws-sdk/client-s3@3.922.0";
import { getSignedUrl } from "npm:@aws-sdk/s3-request-presigner@3.922.0";
import { createPresignedPost } from "npm:@aws-sdk/s3-presigned-post@3.922.0";
import {
  buckets,
  ownsPath,
  uploadAllowed,
  validBucket,
  validPath,
  validServerCopy,
} from "./policy.ts";
import { reserveStorage, syncStorageInventory } from "./quota.ts";
import { copyStoredObject, recentInventories } from "./copy.ts";
const copyInventory = recentInventories();
const service = Deno.env.get("AWS_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createBackendClient();
requireApprovedAccount(db);
const origins = new Set([
  "https://xn--avana-1ra.online",
  "https://www.xn--avana-1ra.online",
  "https://organizafy.site",
  "https://www.organizafy.site",
]);
let cached: { at: number; value: any } | undefined;
async function config() {
  if (cached && Date.now() - cached.at < 60000) return cached.value;
  const data = await resolveAwsS3Config(db);
  cached = { at: Date.now(), value: data };
  return data;
}
async function equal(a: string, b: string) {
  const hash = async (s: string) =>
    new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)),
    );
  const [x, y] = await Promise.all([hash(a), hash(b)]);
  return x.reduce((n, v, i) => n | (v ^ y[i]), 0) === 0;
}
function missing(e: any) {
  return e?.$metadata?.httpStatusCode === 404 ||
    ["NotFound", "NoSuchKey"].includes(e?.name);
}
async function head(s3: S3Client, bucket: string, key: string) {
  try {
    return await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
  } catch (e) {
    if (missing(e)) return null;
    throw e;
  }
}
Deno.serve(async (req) => {
  const origin = req.headers.get("origin") || "";
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Access-Control-Allow-Origin": origins.has(origin)
      ? origin
      : "https://xn--avana-1ra.online",
    "Access-Control-Allow-Headers":
      "authorization,apikey,content-type,x-client-info,x-migration-token",
    "Access-Control-Allow-Methods": "GET,HEAD,POST,OPTIONS",
    Vary: "Origin",
  };
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers });
  if (origin && !origins.has(origin)) {
    return reply({ error: "origin_not_allowed" }, 403);
  }
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (!["GET", "HEAD", "POST"].includes(req.method)) {
    return reply({ error: "method_not_allowed" }, 405);
  }
  try {
    const url = new URL(req.url);
    const isPublic = req.method === "GET" || req.method === "HEAD";
    const raw = isPublic ? "" : await req.text();
    if (raw.length > 32768) return reply({ error: "request_too_large" }, 413);
    const body = isPublic
      ? {
        action: "public",
        bucket: url.searchParams.get("bucket"),
        path: url.searchParams.get("path"),
      }
      : JSON.parse(raw);
    if (!validBucket(body.bucket)) {
      return reply({ error: "invalid_bucket" }, 400);
    }
    const bucket = body.bucket as keyof typeof buckets;
    if (isPublic && !buckets[bucket].public) {
      return reply({ error: "not_found" }, 404);
    }
    let admin = false, user = "";
    // Authenticate before reading any AWS credentials. Public requests only access public buckets.
    if (!isPublic) {
      const token =
        req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") || "";
      admin = !!token && await equal(token, service);
      if (!admin && body.action !== "migrate") {
        const { data, error } = token
          ? await db.auth.getUser(token)
          : { data: { user: null }, error: true };
        if (error || !data.user) return reply({ error: "unauthorized" }, 401);
        user = data.user.id;
      }
    }
    const cfg = await config();
    if (body.action === "migrate" && !admin) {
      const token = req.headers.get("x-migration-token") || "";
      if (
        !cfg.migrationToken || Date.now() >= cfg.migrationExpires || !token ||
        !await equal(token, cfg.migrationToken)
      ) return reply({ error: "unauthorized" }, 401);
      admin = true;
    }
    if (body.action === "copy" && !validServerCopy(admin, body.source, body.path)) {
      return reply({ error: "forbidden" }, 403);
    }
    const paths = body.action === "remove" ? body.paths : [body.path];
    if (
      body.action !== "list" &&
      (!Array.isArray(paths) || !paths.length || paths.length > 100 ||
        paths.some((p: unknown) => !validPath(p)))
    ) return reply({ error: "invalid_path" }, 400);
    if (
      !admin && !isPublic && body.action !== "list" &&
      paths.some((p: string) => !ownsPath(user, p))
    ) return reply({ error: "forbidden" }, 403);
    if (
      body.action === "list" &&
      (typeof body.path !== "string" ||
        (!admin && body.path !== user && !ownsPath(user, body.path)) ||
        body.path.split("/").some((p: string) =>
          !p || p === "." || p === ".."
        ) || /[\\\x00-\x1f]/.test(body.path))
    ) return reply({ error: "forbidden" }, 403);
    const s3 = new S3Client({
      region: cfg.region,
      ...(cfg.accessKeyId && cfg.secretAccessKey
        ? {
          credentials: {
            accessKeyId: cfg.accessKeyId,
            secretAccessKey: cfg.secretAccessKey,
            ...(cfg.sessionToken ? { sessionToken: cfg.sessionToken } : {}),
          },
        }
        : {}),
    });
    const nativeOnly = Boolean(cfg.nativeOnly);
    const key = `${bucket}/${body.path}`;
    const inventory = (owner: string) => syncStorageInventory(db, owner, (prefix, continuation) => s3.send(new ListObjectsV2Command({
      Bucket: cfg.bucket, Prefix: prefix, ContinuationToken: continuation,
    })));
    if (body.action === "copy") {
      const owner = body.path.split("/")[0];
      await copyStoredObject(bucket, {
        inspect: async () => {
          const object = await head(s3, cfg.bucket, `${bucket}/${body.source}`);
          return object ? { size: object.ContentLength!, type: object.ContentType || "", etag: object.ETag || "" } : null;
        },
        inventory: () => copyInventory(owner, () => inventory(owner)),
        reserve: size => reserveStorage(db, owner, bucket, body.path, size),
        copy: async source => {
          await s3.send(new CopyObjectCommand({
            Bucket: cfg.bucket, Key: key,
            CopySource: `${cfg.bucket}/${`${bucket}/${body.source}`.split("/").map(encodeURIComponent).join("/")}`,
            CopySourceIfMatch: source.etag,
            MetadataDirective: "REPLACE", ContentType: source.type,
            CacheControl: buckets[bucket].public ? "public,max-age=300" : "no-store",
          }));
        },
        legacyCopy: async () => {
          if (nativeOnly) throw new Error("not_found");
          const result = await db.storage.from(bucket).copy(body.source, body.path);
          if (result.error) throw new Error(result.error.message.includes("storage_quota_exceeded") ? "storage_quota_exceeded" : "copy_failed");
        },
        cleanup: async () => {
          const removed = await s3.send(new DeleteObjectsCommand({ Bucket: cfg.bucket, Delete: { Objects: [{ Key: key }] } }));
          if (removed.Errors?.length) throw new Error("delete_failed");
          const released = await db.rpc("avanca_storage_removed", { p_bucket: bucket, p_paths: [body.path] });
          if (released.error) throw new Error("storage_release_failed");
        },
      });
      return reply({ path: body.path });
    }
    if (body.action === "quota") {
      const owner = body.path.split("/")[0];
      await inventory(owner);
      const result = await db.rpc("avanca_storage_access", { p_user: owner });
      if (result.error) throw new Error("storage_usage_failed");
      return reply(result.data);
    }
    if (body.action === "upload") {
      if (!uploadAllowed(bucket, body.contentType, body.size) || body.upsert) {
        return reply({ error: "invalid_upload" }, 400);
      }
      const [existing, legacy] = await Promise.all([
        head(s3, cfg.bucket, key),
        nativeOnly
          ? Promise.resolve({ data: [], error: null })
          : db.storage.from(bucket).list(
              body.path.slice(0, body.path.lastIndexOf("/")),
              { search: body.path.split("/").at(-1), limit: 100 },
            ),
      ]);
      if (legacy.error) throw new Error("legacy_storage_unavailable");
      if (
        existing ||
        legacy.data?.some((x: any) => x.name === body.path.split("/").at(-1))
      ) {
        return reply({
          error: "The resource already exists",
          statusCode: "409",
        }, 409);
      }
      const owner = body.path.split("/")[0];
      await inventory(owner);
      const quotaError = await reserveStorage(db, owner, bucket, body.path, body.size);
      if (quotaError) return reply({ error: quotaError }, quotaError === "storage_quota_exceeded" ? 413 : 409);
      const post = await createPresignedPost(s3, {
        Bucket: cfg.bucket,
        Key: key,
        Expires: 120,
        Fields: {
          "Content-Type": body.contentType,
          "Cache-Control": bucket === "media"
            ? "public,max-age=300"
            : "no-store",
        },
        Conditions: [["content-length-range", body.size, body.size], [
          "eq",
          "$Content-Type",
          body.contentType,
        ]],
      });
      return reply(post);
    }
    if (
      body.action === "signed" || body.action === "public" ||
      body.action === "migrate"
    ) {
      const object = await head(s3, cfg.bucket, key);
      const expires = Math.max(
        60,
        Math.min(3600, Number(body.expiresIn) || 600),
      );
      if (body.action === "migrate") {
        if (nativeOnly) return reply({ error: "source_missing" }, 404);
        const source = await db.storage.from(bucket).createSignedUrl(
          body.path,
          3600,
        );
        if (source.error) return reply({ error: "source_missing" }, 404);
        return reply({
          source: source.data.signedUrl,
          exists: !!object,
          size: object?.ContentLength,
        });
      }
      let signedUrl: string;
      if (object) {
        signedUrl = await getSignedUrl(
          s3,
          new GetObjectCommand({
            Bucket: cfg.bucket,
            Key: key,
            ResponseContentDisposition: "inline",
            ResponseCacheControl: buckets[bucket].public
              ? "public,max-age=60"
              : "private,no-store",
          }),
          { expiresIn: expires },
        );
      } else if (nativeOnly) {
        return reply({ error: "not_found" }, 404);
      } else {
        const legacy = await db.storage.from(bucket).createSignedUrl(
          body.path,
          expires,
        );
        if (legacy.error) return reply({ error: "not_found" }, 404);
        signedUrl = legacy.data.signedUrl;
      }
      if (isPublic) {
        return new Response(null, {
          status: 307,
          headers: { ...headers, Location: signedUrl },
        });
      }
      return reply({ signedUrl });
    }
    if (body.action === "list") {
      const limit = Math.max(
        1,
        Math.min(1000, Math.floor(Number(body.limit) || 100)),
      );
      const offset = Math.max(
        0,
        Math.min(10000, Math.floor(Number(body.offset) || 0)),
      );
      const prefix = `${bucket}/${body.path}/`;
      // Read every S3 page before applying the shared sort/offset to both providers.
      let continuation: string | undefined;
      const objects: any[] = [];
      do {
        const page = await s3.send(
          new ListObjectsV2Command({
            Bucket: cfg.bucket,
            Prefix: prefix,
            Delimiter: "/",
            ContinuationToken: continuation,
          }),
        );
        objects.push(
          ...(page.CommonPrefixes || []).map((p) => ({
            Key: p.Prefix!.slice(0, -1),
            folder: true,
          })),
        );
        objects.push(
          ...(page.Contents || []).filter((x) =>
            !body.search ||
            x.Key!.slice(prefix.length).includes(String(body.search))
          ),
        );
        continuation = page.NextContinuationToken;
        if (objects.length > 10000) throw new Error("listing_too_large");
      } while (continuation);
      const legacy = nativeOnly
        ? { data: [], error: null }
        : await db.storage.from(bucket).list(body.path, {
            limit: Math.min(10000, offset + limit),
            search: typeof body.search === "string" ? body.search : undefined,
            sortBy: body.sortBy,
          });
      if (legacy.error) throw new Error("legacy_storage_unavailable");
      const merged = new Map((legacy.data || []).map((x) => [x.name, x]));
      for (const object of objects) {
        const name = object.Key.slice(prefix.length);
        if (body.search && !name.includes(String(body.search))) continue;
        merged.set(
          name,
          {
            name,
            id: object.folder ? null : object.Key,
            updated_at: object.LastModified?.toISOString(),
            created_at: object.LastModified?.toISOString(),
            last_accessed_at: null,
            metadata: object.folder ? null : { size: object.Size },
            s3Key: object.folder ? null : object.Key,
          } as any,
        );
      }
      const column =
        ["name", "created_at", "updated_at"].includes(body.sortBy?.column)
          ? body.sortBy.column
          : "name";
      const sign = body.sortBy?.order === "desc" ? -1 : 1;
      const selected: any[] = [...merged.values()].sort((a: any, b: any) =>
        String(a[column] || "").localeCompare(String(b[column] || "")) * sign
      ).slice(offset, offset + limit);
      // Bound S3 HEAD concurrency; retrieve MIME metadata only for the requested page.
      const result: any[] = [];
      for (let i = 0; i < selected.length; i += 8) {
        result.push(
          ...await Promise.all(
            selected.slice(i, i + 8).map(async (row) => {
              const { s3Key, ...value } = row;
              if (!s3Key) return value;
              const details = await head(s3, cfg.bucket, s3Key);
              if (!details) {
                return null;
              }
              return {
                ...value,
                metadata: {
                  size: details.ContentLength,
                  mimetype: details.ContentType,
                  eTag: details.ETag,
                },
              };
            }),
          ),
        );
      }
      return reply(result.filter(Boolean));
    }
    if (body.action === "remove") {
      if (!admin && !buckets[bucket].delete) {
        return reply({ error: "forbidden" }, 403);
      }
      const removed = await s3.send(
        new DeleteObjectsCommand({
          Bucket: cfg.bucket,
          Delete: {
            Objects: body.paths.map((p: string) => ({ Key: `${bucket}/${p}` })),
          },
        }),
      );
      if (removed.Errors?.length) throw new Error("delete_failed");
      if (!nativeOnly) {
        const legacy = await db.storage.from(bucket).remove(body.paths);
        if (legacy.error) throw new Error("legacy_delete_failed");
      }
      const released = await db.rpc("avanca_storage_removed", { p_bucket: bucket, p_paths: body.paths });
      if (released.error) throw new Error("storage_release_failed");
      return reply(body.paths.map((name: string) => ({ name })));
    }
    return reply({ error: "invalid_action" }, 400);
  } catch (e) {
    if (e instanceof Error && ["storage_quota_exceeded", "upload_pending", "invalid_upload"].includes(e.message)) {
      return reply({ error: e.message }, e.message === "storage_quota_exceeded" ? 413 : 409);
    }
    console.error(
      "aws_storage_request_failed",
      e instanceof Error ? e.name : "unknown",
    );
    return reply({ error: "storage_unavailable" }, 503);
  }
});
