// @vitest-environment node
import { createECDH } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { handleRestRequest } from "../../../infra/aws/lambda/api-gateway";
import { createAwsClient } from "../../integrations/aws/client";
import { composeDay, composeNotice, createPhoneAlerts, type PhoneEvent } from "../../../supabase/functions/instagram-monitor/phone-alerts";
import { createMonitorRepository } from "../../../supabase/functions/instagram-monitor/repository";
import { toBase64Url } from "../../../supabase/functions/_shared/web-push";

// From the problem recorded in the database to the notice leaving for the phone.
const root = new URL("../../../", import.meta.url);
const id = (group: string, n: number) => `${group}0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
const [owner, friend] = [id("1", 1), id("1", 2)];
const [ana, bia, theirs] = [id("2", 1), id("2", 2), id("2", 9)];
const flow = id("3", 1);
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
let status = 201;
const transport = vi.fn(async (_url: unknown, _init?: unknown) => new Response(null, { status }));
let phone: ReturnType<typeof createPhoneAlerts>, client: Parameters<typeof createPhoneAlerts>[0];
function device(n: number) {
  const ecdh = createECDH("prime256v1");
  return { endpoint: `https://fcm.googleapis.com/fcm/send/${n}`, p256dh: toBase64Url(ecdh.generateKeys()), auth: toBase64Url(new Uint8Array(16)) };
}
const later = (minutes: number) => rows("update avanca_push_devices set tried_at=tried_at-make_interval(mins=>$1),created_at=created_at-make_interval(mins=>$1)", [minutes]);
const stop = (account: string, state = "reconnect") =>
  rows("insert into ig_account_alerts(account_id,user_id,state) values($1,(select user_id from instagram_accounts where id=$1),$2)", [account, state]);
const due = async () => (await rows<{ due: { user_id: string; events: PhoneEvent[] }[] }>("select avanca_push_due() due"))[0].due;

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort()) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const name of ["20270101000004_phone_alerts.sql", "20270101000006_day_summary.sql"]) await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  for (const [account, user, name] of [[ana, owner, "ana"], [bia, owner, "bia"], [theirs, friend, "amiga"]]) {
    await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,$3,$3)", [account, user, name]);
    await rows("insert into vault.secrets(id,secret) values($1,'token')", [account]);
    await rows("insert into ig_publisher_connections(account_id,user_id,graph_id,secret_id,provider) values($1,$2,$3,$1,'facebook')", [account, user, account.slice(-6)]);
  }
  await rows("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,'Loja','{\"accountIds\":[]}','active')", [flow, owner]);
  let pending = Promise.resolve();
  client = createAwsClient({ apiUrl: "https://api.example.test", clientKey: "test", fetch: async (target, init) => {
    const result = pending.then(() => handleRestRequest(new Request(target, init), {
      async query<T>(sql: string, args: unknown[] = []) { const r = await db.query<T>(sql, args); return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length }; },
    }, { role: "service_role", userId: null }));
    pending = result.then(() => {}, () => {});
    return result;
  } }) as unknown as typeof client;
  phone = createPhoneAlerts(client, "https://site.test", transport as unknown as typeof fetch);
}, 90_000);
beforeEach(async () => {
  status = 201;
  transport.mockClear();
  await db.exec(`delete from avanca_push_devices; delete from avanca_push_told; delete from avanca_push_summary; delete from ig_account_alerts; delete from ig_flow_join_requests; delete from ig_publication_jobs;
    update ig_publisher_connections set paused=false,restricted_at=null,publish_retry_at='-infinity'; update avanca_account_approvals set status='approved';`);
});
afterAll(async () => { await db.close(); });

describe("phone alerts", () => {
  it("keeps one identity for the site and tells the page only the public half", async () => {
    const [first, second] = [await phone.status(owner), await phone.status(friend)];
    expect(first).toEqual({ key: expect.stringMatching(/^B[\w-]{86}$/), devices: 0, here: false, summary: { on: true, hour: 21, time_zone: "America/Sao_Paulo" } });
    expect(second.key).toBe(first.key);
    expect(await rows("select count(*)::int n from vault.secrets where name='avanca_push_key'")).toEqual([{ n: 1 }]);
    const [{ secret }] = await rows<{ secret: string }>("select secret from vault.secrets where name='avanca_push_key'");
    expect(JSON.stringify([first, second])).not.toContain(JSON.parse(secret).d);
  });
  it("tells once, in one notice, what stopped after the phone was turned on", async () => {
    await stop(theirs);
    await stop(bia);
    await rows("update ig_account_alerts set created_at=now()-interval '1 day'");
    await phone.register(owner, device(1));
    expect(await phone.notify()).toMatchObject({ people: 0, sent: 0 });
    await rows("delete from ig_account_alerts");
    await stop(ana); await stop(bia, "unavailable"); await stop(theirs);
    expect((await due())[0]).toMatchObject({ user_id: owner, events: [{ username: "ana", state: "reconnect" }, { username: "bia", state: "unavailable" }] });
    await later(11);
    expect(await phone.notify()).toEqual({ people: 1, sent: 1, removed: 0, undelivered: 0 });
    expect(transport).toHaveBeenCalledOnce();
    await later(11);
    expect(await phone.notify()).toMatchObject({ people: 0 });
    // Reconnected and stopped again right after: waits. Hours later, still stopped: tells.
    await rows("update ig_account_alerts set resolved_at=now()");
    await stop(ana);
    expect(await due()).toEqual([]);
    await rows("update avanca_push_told set told_at=now()-interval '4 hours'");
    expect(await due()).toHaveLength(1);
  });
  it("spaces the notices and does not lose what a phone did not get", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await phone.register(owner, device(1));
    await stop(ana);
    status = 500;
    expect(await phone.notify()).toMatchObject({ people: 1, sent: 0, undelivered: 1 });
    status = 201;
    expect(await phone.notify()).toMatchObject({ people: 0 });
    await later(11);
    expect(await phone.notify()).toMatchObject({ sent: 1 });
    vi.restoreAllMocks();
  });
  it("forgets a device that no longer exists and keeps the others", async () => {
    await phone.register(owner, device(1));
    await phone.register(owner, device(2));
    await stop(ana);
    transport.mockImplementationOnce(async () => new Response(null, { status: 410 }));
    expect(await phone.notify()).toMatchObject({ sent: 1, removed: 1 });
    expect(await rows("select count(*)::int n from avanca_push_devices")).toEqual([{ n: 1 }]);
  });
  it("tells when Instagram restricts an account, once until it posts again", async () => {
    await phone.register(owner, device(1));
    const refuse = () => rows("select ig_account_restricted($1,now()+interval '1 hour')", [ana]);
    await refuse();
    expect(await phone.notify()).toMatchObject({ sent: 1 });
    const repository = createMonitorRepository(client);
    expect(await repository.status(owner)).toMatchObject({ requests: 0, restricted: [{ account_id: ana, username: "ana" }] });
    expect(await repository.status(friend)).toMatchObject({ restricted: [] });
    // The robot tries every hour and hears the same: it is still the same problem.
    await later(61); await refuse();
    expect(await due()).toEqual([]);
    await rows("update avanca_push_told set told_at=now()-interval '1 day'");
    await rows("update ig_publisher_connections set restricted_at=now()-interval '2 days' where account_id=$1", [ana]);
    await rows("insert into ig_publication_jobs(id,user_id,account_id,format,caption,media_urls,scheduled_at,status,published_at) values(gen_random_uuid(),$1,$2,'Reel','x',array['https://x.test/1.mp4'],now(),'published',now()-interval '1 hour')", [owner, ana]);
    expect(await rows("select * from ig_restricted_accounts($1)", [owner])).toEqual([]);
    await refuse();
    expect(await due()).toMatchObject([{ events: [{ kind: "restricted", username: "ana" }] }]);
  });
  it("tells the owner of a flow who wants to enter, only once", async () => {
    await phone.register(owner, device(1));
    await rows("insert into ig_flow_join_requests(flow_id,account_id,account_owner) values($1,$2,$3)", [flow, theirs, friend]);
    expect(await phone.notify()).toMatchObject({ people: 1, sent: 1 });
    await later(11);
    expect(await due()).toEqual([]);
  });
  it("stays quiet for paused accounts and for people without access", async () => {
    await phone.register(owner, device(1));
    await stop(ana);
    await rows("update ig_publisher_connections set paused=true where account_id=$1", [ana]);
    expect(await due()).toEqual([]);
    await rows("update ig_publisher_connections set paused=false");
    await rows("update avanca_account_approvals set status='suspended' where user_id=$1", [owner]);
    expect(await due()).toEqual([]);
  });
  it("belongs to who turned it on last, and nobody else can use or remove it", async () => {
    const mine = device(1);
    await phone.register(owner, mine);
    expect(await phone.status(owner, mine.endpoint)).toMatchObject({ devices: 1, here: true });
    expect(await phone.test(friend, mine.endpoint)).toBe("not_found");
    await phone.remove(friend, mine.endpoint);
    expect(await phone.test(owner, mine.endpoint)).toBe("sent");
    await phone.register(friend, mine);
    expect(await phone.status(owner, mine.endpoint)).toMatchObject({ devices: 0, here: false });
    await phone.remove(friend, mine.endpoint);
    expect(await phone.status(friend)).toMatchObject({ devices: 0 });
    await expect(phone.register(owner, { ...mine, endpoint: "https://169.254.169.254/x" })).rejects.toThrow("invalid_device");
    for (let n = 0; n < 12; n++) await phone.register(owner, device(n));
    expect(await phone.status(owner)).toMatchObject({ devices: 10 });
  });
  it("is closed to the browser", async () => {
    for (const fn of ["avanca_push_key(text)", "avanca_push_register(uuid,text,text,text)", "avanca_push_due(integer)", "avanca_push_done(uuid,jsonb)", "ig_account_restricted(uuid,timestamptz)", "ig_restricted_accounts(uuid)", "ig_posted_since(uuid,timestamptz)"])
      for (const role of ["anon", "authenticated"]) expect((await rows<{ ok: boolean }>("select has_function_privilege($1,$2,'execute') ok", [role, `public.${fn}`]))[0].ok, `${role} ${fn}`).toBe(false);
    for (const table of ["avanca_push_devices", "avanca_push_told"])
      expect((await rows<{ ok: boolean }>("select has_table_privilege('authenticated',$1,'select') ok", [`public.${table}`]))[0].ok).toBe(false);
  });
});

describe("the summary of the day", () => {
  const nights = async () => (await rows<{ due: Record<string, unknown>[] }>("select avanca_summary_due() due"))[0].due;
  /** Puts the clock of the person at `hour` and a half now, in a zone of its own. */
  async function clock(hour: number, user = owner) {
    const [{ zone }] = await rows<{ zone: string }>(`select name as zone from pg_timezone_names where name like 'Etc/GMT%'
      and extract(hour from now() at time zone name)=$1 limit 1`, [hour]);
    await rows("select avanca_summary_set($1,null,null,$2)", [user, zone]);
    return zone;
  }
  const old = () => rows("update avanca_push_devices set created_at=now()-interval '5 days'");
  const post = (status: string, minutes: number, account = ana, user = owner) => rows(
    `insert into ig_publication_jobs(id,user_id,account_id,format,caption,media_urls,scheduled_at,status,published_at)
     values(gen_random_uuid(),$1,$2,'Reel','x',array['https://x.test/1.mp4'],now()-make_interval(mins=>$4::int),$3::text,case when $3::text='published' then now()-make_interval(mins=>$4::int) end)`, [user, account, status, minutes]);

  it("tells once at night what went out, what failed and who stopped", async () => {
    await phone.register(owner, device(1)); await old();
    await clock(20);
    await post("published", 30); await post("published", 60); await post("failed", 40); await post("uncertain", 50);
    await post("published", 60 * 26); await post("failed", 60 * 26); await post("published", 30, theirs, friend); await post("scheduled", -30);
    await rows("update ig_publisher_connections set reconnect_required=(account_id=$1)", [bia]);
    expect(await phone.notifyDay()).toEqual({ people: 0, sent: 0 });
    await clock(21);
    const [night] = await nights();
    expect(night).toMatchObject({ user_id: owner, published: 2, failed: 1, uncertain: 1, stopped: ["bia"] });
    await rows("update avanca_push_summary set tried_at=null");
    expect(await phone.notifyDay()).toEqual({ people: 1, sent: 1 });
    await rows("update avanca_push_summary set tried_at=null");
    expect(await phone.notifyDay()).toEqual({ people: 0, sent: 0 });
    await rows("update avanca_push_summary set told_on=told_on-1");
    expect(await nights()).toHaveLength(1);
    await rows("update ig_publisher_connections set reconnect_required=false");
  });
  it("tries again when the phone was not reached, for three hours", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await phone.register(owner, device(1)); await old(); await post("published", 1);
    await clock(21);
    status = 500;
    expect(await phone.notifyDay()).toEqual({ people: 1, sent: 0 });
    status = 201;
    expect(await phone.notifyDay()).toEqual({ people: 0, sent: 0 });
    await rows("update avanca_push_summary set tried_at=now()-interval '11 minutes'");
    expect(await phone.notifyDay()).toEqual({ people: 1, sent: 1 });
    await rows("update avanca_push_summary set tried_at=null,told_on=null");
    await clock(0);
    expect(await nights()).toEqual([]);
    vi.restoreAllMocks();
  });
  it("says nothing about an empty day, and does not count it again", async () => {
    await phone.register(owner, device(1)); await old();
    await clock(21);
    expect(await phone.notifyDay()).toEqual({ people: 1, sent: 0 });
    expect(transport).not.toHaveBeenCalled();
    await rows("update avanca_push_summary set tried_at=null");
    expect(await phone.notifyDay()).toEqual({ people: 0, sent: 0 });
  });
  it("respects who turned it off, changed the time, just arrived or lost access", async () => {
    await phone.register(owner, device(1)); await post("published", 1);
    await clock(21);
    // Turned on at 21h30: the first summary comes tomorrow.
    expect(await nights()).toEqual([]);
    await old();
    await phone.summary(owner, { on: false });
    expect(await nights()).toEqual([]);
    await phone.summary(owner, { on: true, hour: 22 });
    expect(await nights()).toEqual([]);
    expect((await phone.status(owner)).summary).toMatchObject({ on: true, hour: 22 });
    await phone.summary(owner, { hour: 21 });
    await rows("update avanca_account_approvals set status='suspended' where user_id=$1", [owner]);
    expect(await nights()).toEqual([]);
    await rows("update avanca_account_approvals set status='approved'");
    expect(await nights()).toHaveLength(1);
  });
  it("is on at 21h in Brazil for who never chose, and refuses a zone that does not exist", async () => {
    expect((await phone.status(friend)).summary).toEqual({ on: true, hour: 21, time_zone: "America/Sao_Paulo" });
    await expect(phone.summary(owner, { time_zone: "Lua/Norte" })).rejects.toThrow("database_error");
    expect(await rows("select 1 from avanca_push_summary")).toEqual([]);
    for (const fn of ["avanca_summary_set(uuid,boolean,integer,text)", "avanca_summary_due(integer)"])
      expect((await rows<{ ok: boolean }>("select has_function_privilege('authenticated',$1,'execute') ok", [`public.${fn}`]))[0].ok).toBe(false);
  });
});

describe("text of a notice", () => {
  it("sums the day up", () => {
    expect(composeDay({ published: 1310, failed: 4, uncertain: 0, stopped: ["ana", "bia"] })).toEqual({
      title: "Hoje 1.310 posts saíram", body: "4 falharam\n2 contas paradas: @ana, @bia", url: "/avanca/alertas" });
    expect(composeDay({ published: 1, failed: 1, uncertain: 2, stopped: [] })).toEqual({
      title: "Hoje 1 post saiu", body: "1 falhou e 2 ficaram sem confirmação", url: "/avanca/scheduled" });
    expect(composeDay({ published: 8, failed: 0, uncertain: 0, stopped: [] })).toEqual({
      title: "Hoje 8 posts saíram", body: "Nenhuma falha e nenhuma conta parada.", url: "/avanca/dashboard" });
    expect(composeDay({ published: 0, failed: 0, uncertain: 0, stopped: ["ana"] })).toMatchObject({ title: "Hoje nenhum post saiu", body: "1 conta parada: @ana" });
    expect(composeDay({ published: 0, failed: 0, uncertain: 0, stopped: [] })).toBeNull();
  });

  const event = (kind: PhoneEvent["kind"], username: string, extra: Partial<PhoneEvent> = {}): PhoneEvent => ({ kind, username, account_id: username, ...extra });
  it("says what happened and opens the right page", () => {
    expect(composeNotice([event("stopped", "ana", { state: "reconnect" })])).toEqual({
      title: "@ana precisa ser reconectada", body: "O acesso ao Instagram venceu ou foi retirado. Sem isso ela não posta.", url: "/avanca/alertas" });
    expect(composeNotice(["a", "b", "c", "d", "e"].map((name) => event("stopped", name)))).toEqual({
      title: "5 contas pararam e precisam de você", body: "@a, @b, @c e mais 2", url: "/avanca/alertas" });
    const ask = (name: string) => event("request", name, { flow_id: "f", flow_name: "Loja", person: "Ana" });
    expect(composeNotice([ask("x"), ask("y")])).toEqual({ title: "Ana quer entrar no fluxo Loja", body: "2 contas esperam a sua resposta: @x, @y", url: "/avanca/fluxos" });
    expect(composeNotice([event("restricted", "z"), ask("x")])).toMatchObject({ title: "O Instagram restringiu @z", body: expect.stringContaining("\nAna quer entrar no fluxo Loja"), url: "/avanca/alertas" });
  });
});
