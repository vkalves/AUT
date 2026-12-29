// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleRestRequest } from "../../../infra/aws/lambda/api-gateway";
import { flowWorkerHarness } from "@/features/instagram-publisher/flow-worker-harness";

const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [owner, other] = [id("1", 1), id("1", 2)];
const [near, far, foreign] = [id("2", 1), id("2", 2), id("2", 9)];
const flow = id("3", 1);
const db = new PGlite();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = Record<string, any>;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  const files = readdirSync(folder).filter((file) => file.endsWith(".sql")).sort();
  for (const name of files) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  // Every deploy replays the recent migrations.
  for (const name of files.filter((file) => file >= "20261230")) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const user of [owner, other]) {
    await db.query("insert into auth.users(id,email) values($1::uuid,$1::text||'@test')", [user]);
    await db.query("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user, name] of [[near, owner, "loja_centro"], [far, owner, "loja_praia"], [foreign, other, "loja_alheia"]]) {
    await db.query("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,'x')", [account, user, name]);
    await db.query("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await db.query("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1::uuid,$2,'77'||right($1::text,2),$1::uuid,'facebook')", [account, user]);
  }
  await db.query("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,'Praia de manhã',$3,'active')",
    [flow, owner, JSON.stringify({ schedule: "slots", slots: ["06:00"], gapMinutes: 3, repeat: "loop", accountIds: [far], mediaIds: [] })]);
  // 400 posts of one account come before the 40 of the other.
  await db.query(`insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,flow_id,status,published_at,error_code)
    select gen_random_uuid(),$1::uuid,a,cap,'Reel',array['storage://'||$1::text||'/v.mp4'],at,f,st,case when st='published' then at end,err from (
      select $2::uuid as a,'Oferta 100% nova' as cap,now()+n*interval '1 minute' as at,null::uuid as f,'scheduled' as st,null as err from generate_series(1,400) n
      union all select $3::uuid,'',now()+interval '10 hours'+n*interval '1 minute',$4::uuid,'scheduled',null from generate_series(1,40) n
      union all select $3::uuid,'',now()-n*interval '1 hour',null,'published',null from generate_series(1,38) n
      union all select $2::uuid,'',now()-n*interval '1 minute',null,'failed','meta_25' from generate_series(1,3) n) x`, [owner, near, far, flow]);
  await db.query("insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,scheduled_at,status) values(gen_random_uuid(),$1::uuid,$2,'alheio','Reel',array['storage://'||$1::text||'/v.mp4'],now()+interval '1 minute','scheduled')", [other, foreign]);
}, 60_000);
afterAll(() => db.close());

describe("listas de posts", () => {
  let ask: (values: Reply) => Promise<Reply>;
  beforeAll(async () => {
    const publisher = await flowWorkerHarness(db, owner);
    ask = (values) => publisher.request({ action: "list_posts", statuses: ["scheduled", "processing"], upcoming: true, limit: 30, offset: 0, ...values }) as Promise<Reply>;
  });

  it("traz os posts da conta filtrada mesmo quando estão longe na fila", async () => {
    const first = await ask({ accounts: [far] });
    expect(first.total).toBe(40);
    expect(first.posts).toHaveLength(30);
    expect(new Set(first.posts.map((post: Reply) => post.account_id))).toEqual(new Set([far]));
    const last = await ask({ accounts: [far], offset: 30 });
    expect(last.posts).toHaveLength(10);
    const times = [...first.posts, ...last.posts].map((post: Reply) => Date.parse(post.scheduled_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(new Set([...first.posts, ...last.posts].map((post: Reply) => post.id)).size).toBe(40);
  });

  it("pagina a fila inteira, separa por situação e mostra o mais recente primeiro", async () => {
    expect((await ask({})).total).toBe(440);
    const published = await ask({ statuses: ["published"], upcoming: false });
    expect(published.total).toBe(38);
    expect(Date.parse(published.posts[0].published_at)).toBeGreaterThan(Date.parse(published.posts[1].published_at));
    expect((await ask({ statuses: ["failed", "uncertain"], format: "Reel" })).total).toBe(3);
    expect((await ask({ statuses: ["failed"], format: "Story" })).total).toBe(0);
    // "Sem pasta": every account except the ones that have a folder.
    expect((await ask({ except: [near] })).total).toBe(40);
  });

  it("busca por conta, legenda, fluxo e erro, sem tratar % como curinga", async () => {
    expect((await ask({ search: "PRAIA" })).total).toBe(40);
    expect((await ask({ search: "de manhã" })).total).toBe(40);
    expect((await ask({ search: "100%" })).total).toBe(400);
    expect((await ask({ search: "1%0" })).total).toBe(0);
    expect((await ask({ statuses: ["failed"], search: "meta_25" })).total).toBe(3);
  });

  it("nunca mostra os posts de outra pessoa e recusa um filtro inválido", async () => {
    expect((await ask({ accounts: [foreign] })).total).toBe(0);
    expect((await ask({ search: "alhei" })).total).toBe(0);
    expect(await ask({ accounts: ["x' or 1=1"] })).toEqual({ error: "invalid_filter" });
    expect(await ask({ statuses: ["draft"] })).toEqual({ error: "invalid_filter" });
  });
});

describe("preferências", () => {
  const executor = { query: async <T,>(sql: string, args: unknown[] = []) => { const r = await db.query<T>(sql, args); return { rows: r.rows, rowCount: r.rows.length }; } };
  const rest = async (user: string, method: string, path: string, body?: unknown) => {
    const response = await handleRestRequest(new Request(`https://api.example.test/rest/v1/${path}`, {
      method, headers: { Prefer: "resolution=merge-duplicates,return=representation" }, ...(body ? { body: JSON.stringify(body) } : {}),
    }), executor, { role: "authenticated", userId: user });
    return { status: response.status, body: await response.json() as Reply };
  };
  const photo = "data:image/png;base64,iVBORw0KGgo=";

  it("cada campo é salvo sozinho, sem apagar os outros, e só o dono lê e escreve", async () => {
    await rest(owner, "POST", "avanca_user_preferences?on_conflict=user_id", { user_id: owner, display_name: "Ana", avatar: photo });
    const saved = await rest(owner, "POST", "avanca_user_preferences?on_conflict=user_id", { user_id: owner, settings: { timezone: "UTC", intervalMinutes: 7, defaultCaption: "" } });
    expect(saved.body[0]).toMatchObject({ display_name: "Ana", avatar: photo, settings: { intervalMinutes: 7 } });
    expect((await rest(other, "GET", `avanca_user_preferences?user_id=eq.${owner}`)).body).toEqual([]);
    expect((await rest(other, "POST", "avanca_user_preferences?on_conflict=user_id", { user_id: owner, display_name: "Outra" })).status).toBe(400);
    expect((await rest(owner, "GET", "avanca_user_preferences?select=display_name")).body).toEqual([{ display_name: "Ana" }]);
  });

  it("recusa uma foto que não é imagem", async () => {
    const refused = await rest(owner, "PATCH", `avanca_user_preferences?user_id=eq.${owner}`, { avatar: "data:text/html;base64,PGI+" });
    expect(refused.status).toBe(400);
  });

  it("o nome da conta fica no servidor, só para o dono", async () => {
    expect((await rest(owner, "GET", `instagram_accounts?select=custom_name&id=eq.${near}`)).body).toEqual([{ custom_name: null }]);
    expect((await rest(owner, "PATCH", `instagram_accounts?id=eq.${near}`, { custom_name: "Loja" })).body).toHaveLength(1);
    expect((await rest(other, "PATCH", `instagram_accounts?id=eq.${near}`, { custom_name: "Minha" })).body).toEqual([]);
  });
});

describe("métricas guardadas", () => {
  let online = true;
  const reel = (n: number, views: number) => ({ id: `m${n}`, media_type: "VIDEO", media_product_type: "REELS", timestamp: new Date(Date.now() - 60_000 * n).toISOString(), like_count: 1,
    insights: { data: [{ name: "views", values: [{ value: views }] }] } });
  let views = 100;
  /** A new instance, like another server or the same one after a restart: nothing in memory. */
  async function server(user = owner) {
    vi.resetModules();
    const publisher = await flowWorkerHarness(db, user);
    publisher.graph.mockImplementation(async (target: URL) => {
      if (!online) return Response.json({ error: { code: 2, message: "offline" } }, { status: 500 });
      if (target.pathname.endsWith("/media")) return Response.json({ data: [reel(1, views), reel(2, views)] });
      if (target.pathname.endsWith("/insights")) return Response.json({ data: [] });
      return Response.json({ id: "77", username: "loja", followers_count: 300, follows_count: 1, media_count: 2 });
    });
    return { publisher, ask: (values: Reply) => publisher.request({ action: "analytics", ...values }) as Promise<Reply>, calls: () => publisher.graph.mock.calls.length };
  }
  const age = (minutes: number) => db.query("update ig_account_readings set checked_at=now()-make_interval(mins=>$1)", [minutes]);
  beforeEach(() => { online = true; });

  it("consulta o Instagram uma vez e depois responde do banco, também para outra aba ou servidor", async () => {
    const first = await server();
    expect((await first.ask({ list_only: true })).accounts).toEqual(expect.arrayContaining([expect.objectContaining({ account_id: near, saved_at: null, due: true })]));
    const live = (await first.ask({ account_id: near })).accounts[0];
    expect(live.videos[0]).toMatchObject({ id: "m1", views: 100 });
    expect(live.saved_at).toBeTruthy();
    expect(first.calls()).toBeGreaterThan(0);

    const second = await server();
    const listed = (await second.ask({ list_only: true })).accounts.find((item: Reply) => item.account_id === near);
    expect(listed).toMatchObject({ due: false, saved_at: live.saved_at });
    const again = (await second.ask({ account_id: near })).accounts[0];
    const saved = (await second.ask({ saved: [near, far] })).accounts;
    expect(second.calls()).toBe(0);
    expect(again.videos.map((video: Reply) => video.views)).toEqual([100, 100]);
    expect(saved).toEqual([again]);
    expect(saved[0]).toMatchObject({ profile: { username: "loja", followers_count: 300 }, complete: true, unavailable: false });
    expect(saved[0].followers_history).toHaveLength(1);
  });

  it("volta a consultar depois de 30 minutos ou quando a pessoa pede", async () => {
    await age(31); views = 250;
    const next = await server();
    expect((await next.ask({ list_only: true })).accounts.find((item: Reply) => item.account_id === near).due).toBe(true);
    expect((await next.ask({ account_id: near })).accounts[0].videos[0].views).toBe(250);
    const before = next.calls();
    views = 300;
    expect((await next.ask({ account_id: near, force: true })).accounts[0].videos[0].views).toBe(300);
    expect(next.calls()).toBeGreaterThan(before);
  });

  it("não troca o que está guardado por uma consulta que falhou", async () => {
    await age(31); online = false;
    const down = await server();
    const answer = (await down.ask({ account_id: near })).accounts[0];
    expect(answer.saved_at).toBeUndefined();
    expect(answer.videos[0].views).toBe(300);
    const saved = (await down.ask({ saved: [near] })).accounts[0];
    expect(saved).toMatchObject({ complete: true, profile: { followers_count: 300 } });
  });

  it("não entrega os números de uma conta a quem não é dono", async () => {
    const stranger = await server(other);
    expect((await stranger.ask({ saved: [near] })).accounts).toEqual([]);
    expect((await stranger.ask({ account_id: near })).accounts).toEqual([]);
  });

  it("conta os Reels de hoje: a última consulta mais o que o site publicou depois", async () => {
    const today = { action: "published_today", timezone: "UTC" };
    // Tomorrow afternoon: after every post of the seed and far from midnight.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date(new Date(Date.now() + 86_400_000).setUTCHours(15, 0, 0, 0)) });
    try {
      const first = await server();
      const read = await first.publisher.request(today) as Reply;
      expect(read.accounts.map((item: Reply) => item.count)).toEqual([2, 2]);
      expect(first.calls()).toBe(2);
      // One Reel leaves after that reading.
      const at = new Date(Date.now() + 60_000).toISOString();
      const sent = await db.query<{ id: string }>("update ig_publication_jobs set status='published',published_at=$1 where id=(select id from ig_publication_jobs where account_id=$2 and status='scheduled' limit 1) returning id", [at, near]);
      expect(sent.rows).toHaveLength(1);
      vi.setSystemTime(Date.now() + 2 * 60_000);
      const second = await server();
      const later = await second.publisher.request(today) as Reply;
      expect(second.calls()).toBe(0);
      expect(later.accounts.find((item: Reply) => item.account_id === near)).toMatchObject({ count: 3, complete: true });
      expect(later.accounts.find((item: Reply) => item.account_id === far).count).toBe(2);
      // Fifteen minutes later Instagram is asked again; if it fails, the saved number stays.
      vi.setSystemTime(Date.now() + 16 * 60_000);
      online = false;
      const down = await (await server()).publisher.request(today) as Reply;
      expect(down.accounts.find((item: Reply) => item.account_id === near)).toMatchObject({ count: 3, unavailable: false });
    } finally { vi.useRealTimers(); }
  });
});

describe("contas de outras pessoas", () => {
  const list = async (user = owner) => {
    vi.resetModules();
    const publisher = await flowWorkerHarness(db, user);
    const metrics = await publisher.request({ action: "analytics", list_only: true }) as Reply;
    const today = await publisher.request({ action: "published_today", timezone: "UTC" }) as Reply;
    const ids = metrics.accounts.map((item: Reply) => item.account_id).sort();
    expect(today.accounts.map((item: Reply) => item.account_id).sort()).toEqual(ids);
    return { ids, shared: metrics.accounts.filter((item: Reply) => item.shared).map((item: Reply) => item.account_id), publisher };
  };
  const state = (value: string) => db.query("update ig_flows set state=$2 where id=$1", [flow, value]);
  const reconnect = (value: boolean) => db.query("update ig_publisher_connections set reconnect_required=$2 where account_id=$1", [foreign, value]);

  it("só aparecem enquanto estão em um fluxo aberto da pessoa, e somem quando saem", async () => {
    await db.query("insert into ig_flow_shared_accounts(flow_id,account_id,account_owner) values($1,$2,$3)", [flow, foreign, other]);
    await db.query("insert into ig_publication_jobs(id,user_id,account_id,shared_account_owner,caption,format,media_urls,scheduled_at,flow_id,status,published_at,media_id) values(gen_random_uuid(),$1::uuid,$2,$3,'','Reel',array['storage://'||$1::text||'/v.mp4'],now(),$4,'published',now(),'m1')", [owner, foreign, other, flow]);
    expect((await list()).shared).toEqual([foreign]);
    await state("paused");
    expect((await list()).shared).toEqual([foreign]);
    await state("completed");
    expect((await list()).ids).toEqual([near, far]);
    await state("active");
    await reconnect(true);
    expect((await list()).ids).toEqual([near, far]);
    await reconnect(false);
    expect((await list()).shared).toEqual([foreign]);

    // The post they published stays in the history, but the account leaves the dashboard.
    await db.query("delete from ig_flow_shared_accounts where account_id=$1", [foreign]);
    const gone = await list();
    expect(gone.ids).toEqual([near, far]);
    expect((await gone.publisher.request({ action: "analytics", account_id: foreign }) as Reply).accounts).toEqual([]);
    expect((await gone.publisher.request({ action: "analytics", saved: [foreign] }) as Reply).accounts).toEqual([]);
    expect((await db.query("select 1 from ig_publication_jobs where account_id=$1 and status='published'", [foreign])).rows).toHaveLength(1);
    // Whoever owns the account keeps seeing it.
    expect((await list(other)).ids).toEqual([foreign]);
  });
});
