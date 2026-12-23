export type GraphDetails = {
  code: number | null;
  subcode: number | null;
  http_status: number;
  transient: boolean;
  trace_id: string | null;
  message: string;
  stage: "publish" | "create_media" | "quota" | "read";
};
const integer = (value: unknown) => typeof value === "number" && Number.isInteger(value) ? value : null;

export class GraphFailure extends Error {
  readonly details: GraphDetails;
  constructor(status: number, error: Record<string, unknown>, token: string, path: string) {
    const code = integer(error.code);
    super(`meta_${code !== null && code > 0 ? code : status}`);
    let message = typeof error.message === "string" ? error.message : "";
    if (token) message = message.split(token).join("[redacted]");
    message = message.replace(/https?:\/\/[^\s"<>]+/gi, "[url]")
      .replace(/(?:access_token|authorization)\s*[=:]\s*\S+/gi, "[redacted]")
      .replace(/[\r\n\t]/g, " ").slice(0, 500);
    this.details = {
      code, subcode: integer(error.error_subcode), http_status: status,
      transient: error.is_transient === true || code === -1,
      trace_id: typeof error.fbtrace_id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(error.fbtrace_id) ? error.fbtrace_id : null,
      message,
      stage: path.endsWith("/media_publish") ? "publish" : path.endsWith("/media") ? "create_media" : path.endsWith("/content_publishing_limit") ? "quota" : "read",
    };
  }
}

// Authentication, permissions and quota belong to the account, not the
// media. Keep its position until the connection can publish again.
const retryable = new Set([
  "credential_missing", "meta_102", "meta_190", "meta_10", "meta_9",
  "container_EXPIRED", "invalid_container", "incomplete_container_status", "worker_deadline",
  "network_error", "database_error", "storage_error", "meta_500", "meta_502", "meta_503", "meta_504", "meta_1", "meta_2", "meta_4", "meta_17", "meta_32", "meta_613", "meta_429",
]);
// A temporary upstream response may also contain an auth/permission code.
// Do not turn that response into a persistent block on every post.
export function temporaryGraphFailure(error: unknown) {
  if (!(error instanceof GraphFailure)) return false;
  const { transient, http_status } = error.details;
  return transient || http_status === 408 || http_status === 429 || http_status >= 500;
}

// Meta refuses the account, not the video: restricted or pending a check (25),
// blocked by policy (368), one account suspected of spam (4 with this subcode, not
// the app limit), or a profile this token no longer reaches. Trying the next video
// would only lose it too, and no other account is affected.
export function accountBlocked(error: unknown) {
  if (!(error instanceof GraphFailure)) return false;
  const { code, subcode, stage } = error.details;
  return code === 25 || code === 368 || (code === 4 && subcode === 2207051) ||
    (code === 100 && subcode === 33 && stage === "create_media");
}

export function canRetryBeforePublication(error: unknown, code: string, publishStarted: boolean) {
  // Never infer that a failed response means media_publish was not accepted.
  // Safe retries before that boundary do not permanently discard media after 30 calls.
  if (publishStarted) return false;
  if (retryable.has(code) || /^meta_2\d\d$/.test(code) || accountBlocked(error)) return true;
  return temporaryGraphFailure(error);
}

/** Use the provider's returned quota instead of hardcoding a daily allowance. */
export function quotaExhausted(report: { data?: { quota_usage?: number; config?: { quota_total?: number } }[] }) {
  const quota = report.data?.[0];
  return Number.isFinite(quota?.quota_usage) && Number.isFinite(quota?.config?.quota_total) &&
    quota!.config!.quota_total! > 0 && quota!.quota_usage! >= quota!.config!.quota_total!;
}
