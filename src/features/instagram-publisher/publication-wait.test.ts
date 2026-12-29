import { describe, it, expect } from "vitest";
import { ON_TIME, publicationWait } from "./publication-wait";
import type { Post } from "./model";
const post = { status: "scheduled", scheduled_at: new Date(0).toISOString() } as Post;
describe("actionable publication waiting states", () => {
  it("explains a paused flow instead of claiming it is ready", () => {
    expect(publicationWait(post, { state: "paused", last_error: null })).toMatch(/Fluxo pausado/);
  });
  it("directs expired connections to reconnect before resuming a flow", () => {
    expect(publicationWait(post, { state: "paused" }, { account_id: "a", paused: false, reconnect_required: true })).toMatch(/Reconecte/);
  });
  it("tells the owner what to do when Meta refuses the account", () => {
    expect(publicationWait({ ...post, error_code: "account_restricted", next_attempt_at: new Date(Date.now() + 3_600_000).toISOString() }))
      .toMatch(/Abra o Instagram/);
  });
  it("does not announce a retry for a post whose time has not come", () => {
    const at = new Date(Date.now() + 3_600_000).toISOString();
    expect(publicationWait({ ...post, scheduled_at: at, next_attempt_at: at })).toBe(ON_TIME);
    expect(publicationWait({ ...post, next_attempt_at: at })).toMatch(/nova tentativa/);
  });
  it("distinguishes an overdue queue, video processing, quota, and ambiguous publication", () => {
    expect(publicationWait(post)).toMatch(/intervalo da conta/);
    expect(publicationWait({ ...post, status: "processing" })).toMatch(/Preparando mídia/);
    expect(publicationWait({ ...post, error_code: "publishing_quota_wait" })).toMatch(/Limite temporário/);
    expect(publicationWait({ ...post, status: "uncertain" })).toMatch(/não confirmou se este post saiu/);
    expect(publicationWait({ ...post, status: "uncertain", error_code: "meta_25" })).toMatch(/restringiu esta conta/);
  });
});
