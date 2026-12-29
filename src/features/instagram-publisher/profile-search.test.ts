// @vitest-environment node
import { describe, expect, it } from "vitest";
import { matchProfile, type ProfileMedia, type SentPost } from "../../../supabase/functions/instagram-publisher/profile-search";

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 20, 12) + minutes * 60_000).toISOString();
const sent = (id: string, minutes: number, extra: Partial<SentPost> = {}): SentPost => ({ id, caption: "Oi  gente", format: "Reel", sent_at: at(minutes), trial: false, ...extra });
const media = (id: string, minutes: number, extra: Partial<ProfileMedia> = {}): ProfileMedia =>
  ({ id, caption: "Oi gente", timestamp: at(minutes).replace(".000Z", "+0000"), media_product_type: "REELS", ...extra });
const search = (posts: SentPost[], list: ProfileMedia[], extra: Partial<Parameters<typeof matchProfile>[2]> = {}) =>
  matchProfile(posts, list, { known: [], confirmed: [], complete: true, ...extra });
const results = (...args: Parameters<typeof search>) => search(...args).map((answer) => answer.result);

describe("finding unconfirmed posts on the profile", () => {
  it("finds the post by the text and the time it was sent", () => {
    expect(search([sent("a", 0)], [media("m1", 3), media("m0", -600)])).toEqual([{ id: "a", result: "found", media_id: "m1", at: at(3) }]);
  });
  it("says it did not go out only when the profile covers that time and shows nothing", () => {
    expect(results([sent("a", 0)], [media("m0", -600), media("m9", 60)])).toEqual(["absent"]);
    expect(results([sent("a", 0)], [])).toEqual(["absent"]);
    // The list stops after the post: it may be further down.
    expect(results([sent("a", 0)], [media("m9", 60)], { complete: false })).toEqual(["unclear"]);
    expect(results([sent("a", 0)], [], { complete: false })).toEqual(["unclear"]);
    // An empty list from a profile that is known to have posts proves nothing.
    expect(results([sent("a", 0)], [], { known: ["m1"] })).toEqual(["unclear"]);
  });
  it("leaves the doubt when something else came out at that time, or a trial Reel is not shown", () => {
    expect(results([sent("a", 0)], [media("m1", 2, { caption: "Outra" })])).toEqual(["unclear"]);
    expect(results([sent("a", 0, { trial: true })], [])).toEqual(["unclear"]);
    expect(results([sent("a", 0, { trial: true })], [media("m1", 1)])).toEqual(["found"]);
    expect(results([sent("a", 0, { sent_at: "" })], [media("m1", 1)])).toEqual(["unclear"]);
  });
  it("never takes a post that already belongs to another one", () => {
    expect(results([sent("a", 0)], [media("m1", 3)], { known: ["m1"] })).toEqual(["absent"]);
    // Confirmed without its number: the post of 12h10 is that one, with the same text.
    expect(results([sent("a", 0)], [media("m1", 10)], { confirmed: [at(10)] })).toEqual(["absent"]);
    const two = search([sent("b", 6), sent("a", 0)], [media("m1", 1), media("m2", 7)]);
    expect(two.map((answer) => [answer.id, answer.media_id])).toEqual([["b", "m2"], ["a", "m1"]]);
    // One of the two went out: the other one did not.
    expect(results([sent("a", 0), sent("b", 6, { caption: "Outro" })], [media("m2", 7, { caption: "Outro" })])).toEqual(["absent", "found"]);
  });
  it("does not mistake a photo for a Reel", () => {
    expect(results([sent("a", 0)], [media("m1", 2, { media_product_type: "FEED" })])).toEqual(["absent"]);
    expect(results([sent("a", 0, { format: "Feed" })], [media("m1", 2, { media_product_type: "FEED" })])).toEqual(["found"]);
  });
});
