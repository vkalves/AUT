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
const niche = (words: string[], user: string | null = owner, adults = true) => rpc(user, "mine_niche", { p_words: words, p_explore: false, p_adults: adults });
const found = (people: unknown, posts: unknown = [], user = owner) => rpc(user, "mine_found", { p_people: people, p_posts: posts });
const add = (names: string[], user = owner) => found(names.map(username => ({ username })), [], user);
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
beforeEach(async () => { await db.exec("delete from mined_profiles; delete from mined_niches"); });

describe("nicho", () => {
  it("guarda as palavras em ordem, sem repetir, e marca o começo de cada busca", async () => {
    expect((await niche(["Modelo  Biquíni", " praia ", "PRAIA", "@loja.um"])).status).toBe(200);
    const read = async () => (await rest(owner, "GET", "mined_niches?select=words,explore,run_at")).body;
    expect(await read()).toEqual([{ words: ["modelo biquíni", "praia", "@loja.um"], explore: false, run_at: null }]);
    await rpc(owner, "mine_start", {});
    expect((await read())[0].run_at).toBeTruthy();
    expect((await rest(other, "GET", "mined_niches")).body).toEqual([]);
    expect((await rest(owner, "PATCH", "mined_niches?explore=eq.false", { words: ["novinha"] })).status).not.toBe(200);
  });

  it("recusa palavra inválida, falta de confirmação e conta sem aprovação", async () => {
    for (const words of [[], ["x"], ["https://site"], ["@não"], Array.from({ length: 13 }, (_, n) => `palavra${n}`)]) {
      expect((await niche(words)).body.message).toContain("invalid_words");
    }
    expect((await niche(["praia"], owner, false)).body.message).toContain("adults_only");
    expect((await niche(["praia"], waiting)).body.message).toContain("account_not_approved");
    expect((await niche(["praia"], null)).status).not.toBe(200);
    expect((await rpc(owner, "mine_start", {})).body.message).toContain("invalid_words");
  });

  it("nada que remeta a menores entra: palavra, legenda, nome ou apresentação", async () => {
    for (const word of ["novinha", "Novinhas 18", "@as_novinhas", "ninfeta", "teen", "17 anos", "garotinha", "adolescente", "high school", "16yo", "xnovinhax"]) {
      expect((await niche([word])).body.message, word).toContain("word_not_allowed");
    }
    for (const word of ["modelo 18 anos", "mulher 25 anos", "biquíni", "ensaio sensual", "coroa 40 anos", "fifteen", "verão 2017"]) {
      expect((await niche([word])).status, word).toBe(200);
    }
    await found([{ username: "certa" }, { username: "teen_girl" }, { username: "b", full_name: "Bia, 17 anos" }], [
      post("AAAAA1", { username: "certa" }), post("AAAAA2", { username: "certa", caption: "minha filha de 9 anos" }), post("AAAAA3", { username: "teen_girl" }),
    ]);
    expect((await rest(owner, "GET", "mined_profiles?select=username")).body).toEqual([{ username: "certa" }]);
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([{ code: "AAAAA1" }]);
    // "No minors" é aviso comum de quem é adulto; "17 y/o" não é.
    await save("certa", { profile: { bio: "18+ only, no minors. Conteúdo proibido para menores de idade" }, posts: [] });
    expect((await rest(owner, "GET", "mined_profiles?select=hidden")).body).toEqual([{ hidden: false }]);
    await save("certa", { profile: { bio: "17 y/o" }, posts: [post("AAAAA4")] });
    expect((await rest(owner, "GET", "mined_profiles?select=hidden")).body).toEqual([{ hidden: true }]);
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([]);
  });
});

describe("o que a busca trouxe", () => {
  it("guarda quem posta e os vídeos, e conta só os novos", async () => {
    const people = [{ username: "Loja.Um", full_name: "Loja", avatar: "https://img.example/p.jpg", verified: true }, { username: "não é perfil" }, { username: "duas_", avatar: "javascript:1" }];
    expect((await found(people, [post("AAAAA1", { username: "loja.um" }), post("AAAAA2", { username: "ninguem" }), post("VELHO1", { username: "duas_", taken_at: seconds(120) })])).body).toBe(1);
    expect((await found(people, [post("AAAAA1", { username: "loja.um", views: 2000 }), post("AAAAA3", { username: "duas_" })])).body).toBe(1);
    expect((await rest(owner, "GET", "mined_profiles?select=username,full_name,avatar,verified,auto&order=username.asc")).body).toEqual([
      { username: "duas_", full_name: "", avatar: "", verified: false, auto: true }, { username: "loja.um", full_name: "Loja", avatar: "https://img.example/p.jpg", verified: true, auto: true },
    ]);
    expect((await rest(owner, "GET", "mined_posts?select=code,views&order=code.asc")).body).toEqual([{ code: "AAAAA1", views: 2000 }, { code: "AAAAA3", views: 1000 }]);
    expect((await found({}, null)).body).toBe(0);
    expect((await found(people, [], waiting)).body.message).toContain("account_not_approved");
  });

  it("descartar some com o post, e ele não volta na busca seguinte", async () => {
    await found([{ username: "loja" }], [post("AAAAA1", { username: "loja" })]);
    await rest(owner, "PATCH", "mined_posts?code=eq.AAAAA1", { dismissed_at: new Date().toISOString() });
    await found([{ username: "loja" }], [post("AAAAA1", { username: "loja" })]);
    expect((await rest(owner, "GET", "mined_posts?select=code&dismissed_at=is.null")).body).toEqual([]);
  });

  it("recusar um criador apaga o que veio dele e não deixa voltar", async () => {
    await found([{ username: "loja" }], [post("AAAAA1", { username: "loja" })]);
    await rpc(owner, "mine_hide", { p_username: "Loja" });
    await found([{ username: "loja" }], [post("AAAAA1", { username: "loja" })]);
    expect((await rest(owner, "GET", "mined_posts?select=code")).body).toEqual([]);
    expect((await rest(owner, "GET", "mined_profiles?select=username,hidden,followers")).body).toEqual([{ username: "loja", hidden: true, followers: null }]);
    expect((await save("loja", { profile: {}, posts: [] })).body.message).toContain("profile_not_followed");
  });

  it("guarda até 800 criadores, sem perder os usados nem os lidos há pouco", async () => {
    await db.query(`insert into mined_profiles(user_id, username, auto, created_at, checked_at)
      select $1, 'perfil' || n, true, now() - interval '20 days', case when n = 1 then now() - interval '1 day' when n = 2 then now() - interval '15 days' end from generate_series(1, 800) n`, [owner]);
    await db.query("insert into mined_profiles(user_id, username, created_at) values ($1, 'escolhido', now() - interval '90 days')", [owner]);
    await db.query("insert into mined_posts(user_id, username, code, kind, taken_at, sent_at) values ($1, 'perfil3', 'USADO1', 'reel', now(), now())", [owner]);
    await add(Array.from({ length: 150 }, (_, n) => `novo${n}`));
    const names = (await rest(owner, "GET", "mined_profiles?select=username")).body.map((row: Reply) => row.username);
    expect(names).toHaveLength(801);
    expect(names).toEqual(expect.arrayContaining(["escolhido", "perfil1", "perfil3", "novo0", "novo149"]));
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
