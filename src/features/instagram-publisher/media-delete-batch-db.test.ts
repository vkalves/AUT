// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// Deleting many items through the real client and gateway, on the same schema as production.
const wire = vi.hoisted(() => ({ client: null as unknown as { from: (table: string) => unknown }, remove: vi.fn() }));
vi.mock("./api", () => ({ publisherRequest: vi.fn(), uploadMedia: vi.fn() }));
vi.mock("@/lib/storage", () => ({ storage: { from: () => ({ remove: wire.remove }) } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: (table: string) => wire.client.from(table) } }));
import { createAwsClient } from "../../integrations/aws/client";
import { handleRestRequest, type SqlExecutor } from "../../../infra/aws/lambda/api-gateway";
import { deleteMedia, deleteMediaBatch } from "./flows-api";

const root = new URL("../../../", import.meta.url);
const uuid = (group: string, n: number) => `${group}0000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [owner, friend, account] = [uuid("1", 1), uuid("1", 2), uuid("2", 1)];
const db = new PGlite();
const rows = async <T = Record<string, unknown>>(sql: string, args: unknown[] = []) => (await db.query<T>(sql, args)).rows;
const media = (n: number, user = owner) => ({ id: uuid("5", n), url: `storage://${user}/${uuid("6", n)}.mp4` });
const many = (count: number) => Array.from({ length: count }, (_, n) => media(n + 1));
const left = async () => turn.then(() => rows<{ id: string }>("select id from ig_flow_library order by id")).then((found) => found.map((row) => row.id));
let requests: string[] = [];
let broken = "";
// PGlite has one connection: requests sent together take turns.
let turn: Promise<unknown> = Promise.resolve();

const flow = (n: number, settings: object, state = "active") =>
  rows("insert into ig_flows(id,user_id,name,settings,state) values($1,$2,$3,$4,$5)", [uuid("3", n), owner, `Fluxo ${n}`, settings, state]);
const job = (url: string, status: string, cover: string | null = null) =>
  rows(`insert into ig_publication_jobs(id,user_id,account_id,caption,format,media_urls,cover_url,scheduled_at,status)
    values(gen_random_uuid(),$1,$2,'','Reel',$3,$4,now(),$5)`, [owner, account, [url], cover, status]);

beforeAll(async () => {
  await db.exec(readFileSync(new URL("infra/aws/rds-bootstrap.sql", root), "utf8"));
  const folder = new URL("supabase/migrations/", root);
  for (const name of readdirSync(folder).filter((file) => file.endsWith(".sql")).sort())
    await db.exec(readFileSync(new URL(name, folder), "utf8"));
  for (const user of [owner, friend]) {
    await rows("insert into auth.users(id,email) values($1,$2)", [user, `${user}@test`]);
    await rows("insert into avanca_account_approvals(user_id,status) values($1,'approved') on conflict (user_id) do update set status='approved'", [user]);
  }
  await rows("insert into instagram_accounts(id,user_id,username,name) values($1,$2,'ana','ana')", [account, owner]);
  // Only the rows matter here, not the rules for creating posts and flows.
  await db.exec("alter table ig_publication_jobs disable trigger user; alter table ig_flows disable trigger user");
  wire.client = createAwsClient({
    apiUrl: "https://api.test", clientKey: "key",
    fetch: (input, init) => {
      const request = new Request(String(input), init);
      requests.push(`${request.method} ${request.url}`);
      const answer = turn.then(() => broken && request.url.includes(broken)
        ? new Response("{}", { status: 500 })
        : handleRestRequest(request, db as unknown as SqlExecutor, { role: "authenticated", userId: owner }));
      turn = answer.catch(() => null);
      return answer;
    },
  }) as never;
}, 120_000);
afterAll(() => db.close());
beforeEach(async () => {
  await turn;
  await db.exec("delete from ig_publication_jobs; delete from ig_flows; delete from instagram_publication_drafts; delete from ig_flow_library");
  requests = []; broken = "";
  wire.remove.mockReset().mockResolvedValue({ data: [], error: null });
});
async function library(items: { id: string; url: string }[], user = owner) {
  for (const item of items) await rows("insert into ig_flow_library(id,user_id,url,kind,folder) values($1,$2,$3,'posts','')", [item.id, user, item.url]);
}

it("deletes 60 items with a few requests, each within the gateway limit", async () => {
  const items = many(60); await library(items);
  const progress: number[] = [];
  const result = await deleteMediaBatch(items, owner, (completed) => progress.push(completed));
  expect(result.failures).toEqual([]);
  expect(result.deleted).toHaveLength(60);
  expect(await left()).toEqual([]);
  expect(progress.at(-1)).toBe(60);
  expect(wire.remove.mock.calls.flatMap(([paths]) => paths).sort()).toEqual(items.map((item) => item.url.slice("storage://".length)).sort());
  // Three batches: five checks, one file removal and one record removal each. One by one it was 420.
  expect(requests.length + wire.remove.mock.calls.length).toBe(21);
  // The gateway caps the address and the headers, with the login token, at 10 KB.
  expect(Math.max(...requests.map((line) => line.length))).toBeLessThan(6_000);
});

it("keeps exactly what the item by item check keeps, with the same reason", async () => {
  const items = many(12); await library(items);
  const at = (n: number) => items[n - 1];
  await flow(1, { mediaIds: [at(1).id, at(2).id] });
  await flow(2, { mediaIds: [], coverId: at(3).id }, "paused");
  await flow(3, { mediaIds: [at(4).id], coverId: at(4).id }, "stopped");
  await job(at(5).url, "scheduled");
  await job("storage://x/other.mp4", "scheduled", at(6).url);
  await job(at(7).url, "failed");
  await job(at(1).url, "scheduled");
  const draft = (url: string, status: string) => rows("insert into instagram_publication_drafts(user_id,account_id,format,media_urls,status) values($1,$2,'Reel',$3,$4)", [owner, account, [url], status]);
  await draft(at(8).url, "draft"); await draft(at(9).url, "cancelled");

  const kept = [1, 2, 3, 5, 6, 8].map((n) => at(n).id);
  const single = new Map<string, string>();
  for (const id of kept) {
    const item = items.find((entry) => entry.id === id)!;
    await deleteMedia(item.id, item.url, owner).catch((error: Error) => single.set(id, error.message));
  }
  const result = await deleteMediaBatch(items, owner);
  expect(new Map(result.failures.map((failure) => [failure.id, failure.message]))).toEqual(single);
  expect(single.size).toBe(kept.length);
  expect(await left()).toEqual(kept);
  expect(wire.remove.mock.calls.flatMap(([paths]) => paths)).toHaveLength(6);
});

it("finds every item in use when one of them fills the first answer", async () => {
  const items = many(3); await library(items);
  for (let n = 0; n < 205; n++) await job(items[0].url, "scheduled");
  await job(items[1].url, "scheduled");
  for (let n = 1; n <= 11; n++) await flow(n, { mediaIds: [items[0].id] });
  const result = await deleteMediaBatch(items, owner);
  expect(result.deleted).toEqual([items[2].id]);
  expect(await left()).toEqual([items[0].id, items[1].id]);
});

it.each(["ig_flows", "ig_publication_jobs", "instagram_publication_drafts"])("deletes nothing when the check of %s fails", async (table) => {
  const items = many(3); await library(items);
  broken = `/rest/v1/${table}`;
  const result = await deleteMediaBatch(items, owner);
  expect(result.deleted).toEqual([]);
  expect(result.failures).toHaveLength(3);
  expect(wire.remove).not.toHaveBeenCalled();
  expect(await left()).toHaveLength(3);
});

it("keeps the records when the files were not removed, and carries on with other batches", async () => {
  const items = many(30); await library(items);
  wire.remove.mockResolvedValueOnce({ data: null, error: { message: "falhou" } });
  const result = await deleteMediaBatch(items, owner);
  expect(result.deleted).toHaveLength(5);
  expect(result.failures).toHaveLength(25);
  expect(result.failures[0].message).toContain("falhou");
  expect(await left()).toHaveLength(25);
});

it("never touches another person's files", async () => {
  const mine = media(1); const theirs = media(2, friend);
  await library([mine]); await library([theirs], friend);
  const result = await deleteMediaBatch([mine, theirs], owner);
  expect(result.deleted).toEqual([mine.id]);
  expect(result.failures).toEqual([{ id: theirs.id, message: "Não foi possível validar o arquivo desta mídia." }]);
  expect(await left()).toEqual([theirs.id]);
});
