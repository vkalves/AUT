import { createHmac, randomBytes } from "node:crypto";

/**
 * The key that grants service-role access and signs media links.
 * It must never have a value that anyone can read in this repository. Without
 * AWS_SERVICE_ROLE_KEY it is derived from the database secret, so that every
 * Lambda instance agrees and media links signed by one are accepted by another.
 */
export function resolveServiceKey(env: Record<string, string | undefined>): string {
  if (env.AWS_SERVICE_ROLE_KEY) return env.AWS_SERVICE_ROLE_KEY;
  if (env.DATABASE_URL) return createHmac("sha256", env.DATABASE_URL).update("avanca-service-role").digest("hex");
  return randomBytes(32).toString("hex");
}
