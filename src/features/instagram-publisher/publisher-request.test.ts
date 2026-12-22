// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { publisherRequest } from "./api";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/storage", () => ({ storage: {} }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { functions: { invoke } } }));

const failure = async (context?: unknown) => {
  invoke.mockResolvedValueOnce({ data: null, error: { context } });
  return publisherRequest("create_flow").then(() => null, (error: Error & { unanswered?: boolean }) => error);
};

describe("publisherRequest", () => {
  it("marks a failure without an answer from the publisher", async () => {
    // Gateway timeout: a JSON body without an error code. Network failure: no response at all.
    for (const context of [new Response('{"message":"Service Unavailable"}', { status: 503 }), undefined]) {
      expect(await failure(context)).toMatchObject({ unanswered: true, message: expect.stringContaining("Verifique sua conexão") });
    }
  });

  it("does not mark a refusal answered by the publisher", async () => {
    const refusal = await failure(new Response('{"error":"account_not_connected"}', { status: 409 }));
    expect(refusal?.message).toBe("Reconecte sua conta antes de agendar.");
    expect(refusal?.unanswered).toBeUndefined();
    expect((await failure(new Response('{"error":"database_error"}', { status: 500 })))?.unanswered).toBeUndefined();
  });
});
