import { createContext, useContext, useSyncExternalStore } from "react";
import { useQueries } from "@tanstack/react-query";
import { sendQueue, subscribeSendQueue, type SendItem } from "@/features/media-download/send-queue";
import type { FollowerDay, MinedPost, MinedProfile, Niche, ProfileStats, ScoredPost } from "./analysis";
import { loadCovers, type Cover } from "./api";

export type Mining = {
  userId: string; niche: Niche | null;
  /** Os recusados pela pessoa ficam de fora. */
  profiles: MinedProfile[]; posts: ScoredPost[]; history: FollowerDay[]; stats: ProfileStats[];
  /** A extensão está pronta e nada está rodando. */
  canMine: boolean;
  openPost: (post: ScoredPost) => void; openProfile: (username: string) => void;
  /** Procura criadores parecidos com este. */
  mineLike: (username: string) => void;
  send: (posts: Pick<MinedPost, "code" | "kind">[]) => void;
  /** Tira os posts da lista. */
  dismiss: (posts: MinedPost[]) => void;
  /** "Não é do meu nicho": apaga o que veio deste criador e não deixa ele voltar. */
  refuse: (username: string) => Promise<boolean>;
};
export const MiningContext = createContext<Mining | null>(null);
export function useMining() {
  const mining = useContext(MiningContext);
  if (!mining) throw new Error("useMining fora da tela Minerar");
  return mining;
}

/** Capas e legendas dos posts à vista, pedidas em blocos que continuam valendo quando a lista cresce. */
export function useCovers(codes: string[]): Map<string, Cover> {
  const { userId } = useMining();
  const blocks: string[][] = [];
  for (let at = 0; at < codes.length; at += 30) blocks.push(codes.slice(at, at + 30));
  return useQueries({
    queries: blocks.map(block => ({
      queryKey: ["mining-covers", userId, ...block], queryFn: () => loadCovers(userId, block), staleTime: 3600_000,
    })),
    combine: results => new Map(results.flatMap(result => result.data ?? []).map(cover => [cover.code, cover])),
  });
}

/** Situação de cada post na fila do Modo Fluxo, pelo link. */
export function useSending(): Map<string, SendItem> {
  const items = useSyncExternalStore(subscribeSendQueue, sendQueue);
  return new Map(items.map(item => [item.link, item]));
}
