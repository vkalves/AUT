// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { handleRestRequest } from "../../../infra/aws/lambda/api-gateway";

const root = new URL("../../../", import.meta.url);
const [owner, other, waiting] = [1, 2, 3].map((n) => `10000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const db = new PGlite();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = any;
const executor = { query: async <T,>(sql: string, args: unknown[] = []) => { const r = await db.query<T>(sql, args); return { rows: r.rows, rowCount: r.rows.length }; } };
async function rest(user: string | null, method: string, path: string, body?: unknown) {
  const response = await handleRestRequest(new Request(`https://api.example.test/rest/v1/${path}`, {
    method, ...(body ? { body: JSON.stringify(body) } : {}),
  }), executor, { role: user ? "authenticated" : "anon", userId: user });
  return { status: response.status, body: await response.json() as Reply };
}
const rpc = (user: string | null, name: string, args: Record<string, unknown>) => rest(user, "POST", `rpc/${name}`, args);
const add = (names: string[], tags: string[] = [], user = owner) => rpc(user, "mine_add", { p_usernames: names, p_tags: tags });
const save = (name: string, result: unknown, user = owner) => rpc(user, "mine_save", { p_username: name, p_result: result });
const seconds = (daysAgo: number) => Math.floor(Date.now() / 1000 - daysAgo * 86400);
const post = (code: string, values: Reply = {}) => ({
  code, kind: "reel", taken_at: seconds(1), views: 1000, likes: 50, comments: 5, seconds: 12, slides: null,
  caption: "oi", thumb: "https://img.example/a.jpg", music_id: "9", music: "Som", artist: "Banda", partners: [], ...values,
});

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort();
  for (const name of files) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  for (const name of files.filter((file) => file >= "20270102")) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const [user, status] of [[owner, "approved"], [other, "approved"], [waiting, "pending"]]) {
    await db.query("insert into auth.users(id,email) values($1::uuid,$1::text||'@test')", [user]);
    await db.query("insert into avanca_account_approvals(user_id,status) values($1,$2) on conflict (user_id) do update set status=$2", [user, status]);
  }
}, 60_000);
afterAll(() => db.close());
beforeEach(async () => { await db.query("delete from mined_profiles"); });

describe("perfis acompanhados", () => {
  it("adiciona sem repetir, guarda as etiquetas e respeita o limite de 100", async () => {
    expect((await add(["Loja.Um", "loja.um", "duas_"], ["Loira"])).body).toBe(2);
    expect((await add(["loja.um"])).body).toBe(0);
    const rows = (await rest(owner, "GET", "mined_profiles?select=username,tags&order=username.asc")).body;
    expect(rows).toEqual([{ username: "duas_", tags: ["Loira"] }, { username: "loja.um", tags: ["Loira"] }]);
    const many = await add(Array.from({ length: 99 }, (_, n) => `perfil${n}`));
    expect(many.body.message).toContain("profile_limit");
    expect((await rest(owner, "GET", "mined_profiles?select=username")).body).toHaveLength(2);
  });

  it("recusa nome inválido, conta sem aprovação e quem não entrou", async () => {
    expect((await add(["não é perfil"])).status).toBe(400);
    expect((await add(["loja"], [], waiting)).body.message).toContain("account_not_approved");
    expect((await rpc(null, "mine_add", { p_usernames: ["loja"], p_tags: [] })).status).not.toBe(200);
  });

  it("remover apaga o que foi lido, e adicionar de novo traz o perfil de volta vazio", async () => {
    await add(["loja"]);
    await save("loja", { profile: { followers: 10 }, posts: [post("AAAAA1")] });
    await rpc(owner, "mine_hide", { p_username: "Loja" });
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([]);
    expect((await rest(owner, "GET", "mined_profiles?select=username,hidden,followers")).body).toEqual([{ username: "loja", hidden: true, followers: null }]);
    expect((await save("loja", { profile: {}, posts: [] })).body.message).toContain("profile_not_followed");
    expect((await add(["loja"])).body).toBe(1);
  });
});

describe("leituras", () => {
  beforeEach(async () => { await add(["loja"]); });

  it("guarda perfil, posts e seguidores do dia", async () => {
    const saved = await save("loja", {
      profile: { full_name: "Loja", avatar: "https://img.example/p.jpg", followers: 900, verified: true },
      posts: [post("AAAAA1", { partners: ["Parceira", "loja", "não vale"] }), post("AAAAA2", { kind: "carousel", views: null, slides: 4 })],
    });
    expect(saved).toEqual({ status: 200, body: 2 });
    const [profile] = (await rest(owner, "GET", "mined_profiles?select=full_name,followers,verified,problem,checked_at")).body;
    expect(profile).toMatchObject({ full_name: "Loja", followers: 900, verified: true, problem: "" });
    expect(profile.checked_at).toBeTruthy();
    const posts = (await rest(owner, "GET", "mined_posts?select=code,views,slides,partners&order=code.asc")).body;
    expect(posts).toEqual([{ code: "AAAAA1", views: 1000, slides: null, partners: ["parceira"] }, { code: "AAAAA2", views: null, slides: 4, partners: [] }]);
    expect((await rest(owner, "GET", "mined_followers?select=followers")).body).toEqual([{ followers: 900 }]);
  });

  it("uma leitura sem visualizações não apaga as que já existiam, nem a marca de enviado", async () => {
    await save("loja", { profile: { followers: 900 }, posts: [post("AAAAA1")] });
    await rest(owner, "PATCH", "mined_posts?code=eq.AAAAA1", { sent_at: new Date().toISOString() });
    await save("loja", { profile: {}, posts: [post("AAAAA1", { views: null, likes: 70, thumb: "javascript:alert(1)" })] });
    const [row] = (await rest(owner, "GET", "mined_posts?select=views,likes,thumb,sent_at")).body;
    expect(row).toMatchObject({ views: 1000, likes: 70, thumb: "https://img.example/a.jpg" });
    expect(row.sent_at).toBeTruthy();
    expect((await rest(owner, "GET", "mined_profiles?select=followers")).body).toEqual([{ followers: 900 }]);
  });

  it("ignora posts com mais de três meses e esquece os que passaram disso", async () => {
    await save("loja", { profile: {}, posts: [post("AAAAA1"), post("VELHO1", { taken_at: seconds(120) })] });
    await db.query("update mined_posts set taken_at=now()-interval '91 days'");
    await save("loja", { profile: {}, posts: [post("AAAAA2")] });
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([{ code: "AAAAA2" }]);
  });

  it("um perfil que ficou privado perde os posts guardados", async () => {
    await save("loja", { profile: {}, posts: [post("AAAAA1")] });
    await save("loja", { problem: "private" });
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([]);
    expect((await rest(owner, "GET", "mined_profiles?select=problem")).body).toEqual([{ problem: "private" }]);
  });

  it("ninguém vê nem altera o que é de outra pessoa, e os números só entram pela leitura", async () => {
    await save("loja", { profile: {}, posts: [post("AAAAA1")] });
    for (const table of ["mined_profiles", "mined_posts", "mined_followers"]) expect((await rest(other, "GET", table)).body).toEqual([]);
    expect((await save("loja", { profile: {}, posts: [] }, other)).body.message).toContain("profile_not_followed");
    expect((await rest(other, "PATCH", "mined_posts?code=eq.AAAAA1&select=code", { sent_at: new Date().toISOString() })).body).toEqual([]);
    expect((await rest(owner, "PATCH", "mined_posts?code=eq.AAAAA1", { views: 9 })).status).not.toBe(200);
    expect((await rest(owner, "PATCH", "mined_profiles?username=eq.loja&select=tags", { tags: ["Morena"] })).body).toEqual([{ tags: ["Morena"] }]);
  });
});
