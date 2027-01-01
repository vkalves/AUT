/** Liga os posts de Minerar à fila que já salva no Modo Fluxo e marca os que terminaram. */
import type { QueryClient } from "@tanstack/react-query";
import { enqueue, sendQueue, subscribeSendQueue } from "@/features/media-download/send-queue";
import type { MinedPost } from "./analysis";
import { boardKey, markSent, type Board } from "./api";
import { postLink } from "./format";

type Waiting = { userId: string; client: QueryClient; code: string };
const waiting = new Map<string, Waiting>();
let listening = false;

function check() {
  for (const item of sendQueue()) {
    const entry = item.status === "done" && waiting.get(item.link);
    if (!entry) continue;
    waiting.delete(item.link);
    const { userId, client, code } = entry;
    client.setQueryData<Board>(boardKey(userId), board => board && {
      ...board, posts: board.posts.map(post => post.code === code ? { ...post, sentAt: Date.now() } : post),
    });
    // O vídeo já está salvo; sem a marca, ele só continua aparecendo como não enviado.
    void markSent(userId, code).catch(() => {});
  }
}

export function sendPosts(userId: string, client: QueryClient, posts: Pick<MinedPost, "code" | "kind">[]) {
  if (!listening) { subscribeSendQueue(check); listening = true; }
  for (const post of posts) waiting.set(postLink(post), { userId, client, code: post.code });
  enqueue(userId, client, posts.map(post => ({ link: postLink(post) })));
}
