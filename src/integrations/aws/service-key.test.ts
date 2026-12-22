// @vitest-environment node
import { describe, expect, it } from "vitest";
import { resolveServiceKey } from "../../../infra/aws/lambda/service-key";

describe("service role key", () => {
  it("uses the configured key", () => {
    expect(resolveServiceKey({ AWS_SERVICE_ROLE_KEY: "configured", DATABASE_URL: "postgres://x" })).toBe("configured");
  });
  it("never falls back to a public value and agrees across instances", () => {
    const derived = resolveServiceKey({ DATABASE_URL: "postgres://user:secret@host/db" });
    expect(derived).toMatch(/^[0-9a-f]{64}$/);
    expect(resolveServiceKey({ DATABASE_URL: "postgres://user:secret@host/db" })).toBe(derived);
    expect(resolveServiceKey({ DATABASE_URL: "postgres://user:other@host/db" })).not.toBe(derived);
    expect(resolveServiceKey({})).not.toBe(resolveServiceKey({}));
    expect(resolveServiceKey({})).not.toBe("aws-service-role");
  });
});
