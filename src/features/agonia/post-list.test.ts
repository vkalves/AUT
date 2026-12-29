import { describe, expect, it } from "vitest";
import type { Post } from "@/features/instagram-publisher/model";
import { accountScope, cleanSearch, matchPosts } from "./post-list";

const post = (id: string, values: Partial<Post> = {}): Post => ({
  id, user_id: "u", account_id: "a", caption: "", format: "Reel", media_urls: [], status: "scheduled",
  scheduled_at: "2026-12-30T10:00:00Z", created_at: "2026-12-01T10:00:00Z", updated_at: "", ...values,
});
const names = { account: (id: string) => ({ a: "Loja", b: "Padaria" })[id], flow: (id: string) => id === "f" ? "Manhã" : undefined };
const ids = (posts: Post[]) => posts.map((item) => item.id);

describe("accountScope", () => {
  const folders: Record<string, string> = { a: "Moda", b: "" };
  const scope = (folder: string, account = "") => accountScope(folder, account, ["a", "b"], (id) => folders[id]);
  it("traduz pasta e conta para o servidor", () => {
    expect(scope("*")).toEqual({});
    expect(scope("Moda")).toEqual({ accounts: ["a"] });
    expect(scope("Vazia")).toEqual({ accounts: [] });
    expect(scope("Moda", "a")).toEqual({ accounts: ["a"] });
    // The posts of an account that is no longer listed also have no folder.
    expect(scope("")).toEqual({ except: ["a"] });
  });
});

describe("matchPosts", () => {
  it("filtra por conta, formato e busca, com ou sem @", () => {
    const posts = [post("1"), post("2", { account_id: "b", flow_id: "f" }), post("3", { format: "Story", caption: "Promoção" }), post("4", { status: "failed", error_code: "meta_25" })];
    const match = (filter: object) => ids(matchPosts(posts, { statuses: ["scheduled"], upcoming: true, ...filter }, names));
    expect(match({})).toEqual(["1", "2", "3"]);
    expect(match({ accounts: ["b"] })).toEqual(["2"]);
    expect(match({ except: ["b"] })).toEqual(["1", "3"]);
    expect(match({ format: "Story" })).toEqual(["3"]);
    expect(match({ search: cleanSearch(" @PADA") })).toEqual(["2"]);
    expect(match({ search: "manhã" })).toEqual(["2"]);
    expect(match({ search: "promo" })).toEqual(["3"]);
    expect(match({ statuses: ["failed"], search: "meta_25" })).toEqual(["4"]);
  });
  it("mostra primeiro o próximo da fila ou o publicado há menos tempo", () => {
    const queue = [post("tarde", { scheduled_at: "2026-12-31T10:00:00Z" }), post("cedo")];
    expect(ids(matchPosts(queue, { statuses: ["scheduled"], upcoming: true }, names))).toEqual(["cedo", "tarde"]);
    const done = [post("velho", { status: "published", published_at: "2026-12-01T10:00:00Z" }), post("novo", { status: "published", published_at: "2026-12-02T10:00:00Z" })];
    expect(ids(matchPosts(done, { statuses: ["published"] }, names))).toEqual(["novo", "velho"]);
  });
});
