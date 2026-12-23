// @vitest-environment node
import { gunzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fetchResponseToResult } from "../../../infra/aws/lambda/api-gateway";

const json = (body: string) => new Response(body, { headers: { "Content-Type": "application/json" } });
const big = JSON.stringify({ usage: Array.from({ length: 2000 }, () => ({ account_id: crypto.randomUUID(), published: 1 })) });

describe("large API responses", () => {
  it("goes compressed to a client that accepts gzip", async () => {
    const result = await fetchResponseToResult(json(big), "gzip, deflate, br");
    expect(result.isBase64Encoded).toBe(true);
    expect(result.headers?.["content-encoding"]).toBe("gzip");
    expect(result.body!.length).toBeLessThan(big.length);
    expect(gunzipSync(Buffer.from(result.body!, "base64")).toString()).toBe(big);
  });

  it("stays as text for a small answer or a client without gzip", async () => {
    for (const result of [
      await fetchResponseToResult(json('{"ok":true}'), "gzip"),
      await fetchResponseToResult(json(big)),
    ]) {
      expect(result.isBase64Encoded).toBeUndefined();
      expect(result.headers?.["content-encoding"]).toBeUndefined();
    }
  });
});
