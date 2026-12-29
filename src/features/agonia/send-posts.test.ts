import { describe, expect, it, vi } from "vitest";
import { planPosts, sendPosts, type PlannedPost } from "./send-posts";

const START = Date.parse("2030-01-10T12:00:00Z");
const plan = (accountIds: string[], mediaUrls = ["v1"], extra = {}) =>
  planPosts({ userId: "u", format: "Reel", accountIds, mediaUrls, startMs: START, intervalMinutes: 10, ...extra });
const refusal = (code: string) => Object.assign(new Error(code), { code });
const lost = () => Object.assign(new Error("sem resposta"), { unanswered: true });
const accounts = (posts: { account_id: string }[]) => posts.map((post) => post.account_id);

describe("horário dos posts", () => {
  it("sai no mesmo horário em todas as contas; o intervalo é entre os vídeos", () => {
    const posts = plan(["a", "b", "c"], ["v1", "v2"]);
    expect(posts.map((post) => [post.account_id, post.media_urls[0], post.scheduled_at.slice(11, 16)])).toEqual([
      ["a", "v1", "12:00"], ["b", "v1", "12:00"], ["c", "v1", "12:00"],
      ["a", "v2", "12:10"], ["b", "v2", "12:10"], ["c", "v2", "12:10"],
    ]);
    expect(new Set(posts.map((post) => post.id)).size).toBe(6);
  });
  it("alterna as legendas entre contas e vídeos", () => {
    expect(plan(["a", "b", "c"], ["v1", "v2"], { captions: ["1", "2"] }).map((post) => post.caption)).toEqual(["1", "2", "1", "2", "1", "2"]);
  });
});

describe("envio para muitas contas", () => {
  it("pula a conta desconectada, continua nas outras e diz quem faltou", async () => {
    const save = vi.fn(async (post: PlannedPost) => { if (post.account_id === "b") throw refusal("account_not_connected"); });
    const { sent, unsent } = await sendPosts(plan(["a", "b", "c", "d"], ["v1", "v2"]), save);
    expect(sent).toBe(6);
    expect(accounts(unsent.map((item) => item.post))).toEqual(["b", "b"]);
    expect(unsent.every((item) => item.reconnect)).toBe(true);
    // The second video of the refused account is not even tried.
    expect(save.mock.calls.filter(([post]) => post.account_id === "b")).toHaveLength(1);
  });
  it("tenta de novo com o mesmo id quando a resposta se perde e não conta como falha o que já estava salvo", async () => {
    const seen: string[] = [];
    const save = vi.fn(async (post: PlannedPost) => {
      seen.push(post.id);
      if (seen.length === 1) throw lost();
      if (seen.length === 2) throw refusal("duplicate_conflict");
    });
    expect(await sendPosts(plan(["a"]), save, { retryDelayMs: 0 })).toEqual({ sent: 1, unsent: [] });
    expect(seen[0]).toBe(seen[1]);
  });
  it("reenviar o que faltou não repete nenhum post", async () => {
    const server = new Map<string, PlannedPost>();
    let down = true;
    const save = async (post: PlannedPost) => {
      if (down && post.account_id > "c") throw refusal("database_error");
      server.set(post.id, post);
    };
    const first = await sendPosts(plan(["a", "b", "c", "d", "e"]), save);
    expect([first.sent, accounts(first.unsent.map((item) => item.post))]).toEqual([3, ["d", "e"]]);
    down = false;
    expect((await sendPosts(first.unsent.map((item) => item.post), save)).unsent).toEqual([]);
    expect(accounts([...server.values()]).sort()).toEqual(["a", "b", "c", "d", "e"]);
  });
  it("sem conexão, para de insistir e devolve tudo o que faltou", async () => {
    const save = vi.fn(async () => { throw lost(); });
    const posts = plan(Array.from({ length: 136 }, (_, i) => `c${i}`));
    const { sent, unsent } = await sendPosts(posts, save, { retryDelayMs: 0 });
    expect([sent, unsent.length]).toEqual([0, 136]);
    expect(unsent.map((item) => item.post.id)).toEqual(posts.map((post) => post.id));
    expect(save.mock.calls.length).toBeLessThan(20);
  });
  it("nunca manda um horário que já passou", async () => {
    const times: number[] = [];
    await sendPosts(plan(["a", "b"], ["v1"], { startMs: Date.now() - 60_000 }), async (post) => { times.push(Date.parse(post.scheduled_at) - Date.now()); });
    expect(times.every((ahead) => ahead > 10_000)).toBe(true);
  });
  it("avisa o andamento até o fim", async () => {
    const steps: string[] = [];
    await sendPosts(plan(["a", "b", "c"]), async () => {}, { onProgress: (done, total) => steps.push(`${done}/${total}`) });
    expect(steps).toEqual(["1/3", "2/3", "3/3"]);
  });
});
