import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { DEFAULT_FILTERS, profileStats, scorePosts, type ScoredPost } from "@/features/mining/analysis";
import { boardKey, dismissPosts, hideProfile, loadBoard, type Board } from "@/features/mining/api";
import { MiningContext, type Mining as MiningValue } from "@/features/mining/context";
import { CreatorDialog } from "@/features/mining/CreatorDialog";
import { detectExtension, isDue, mine, minerState, readAuto, showFound, subscribeMiner } from "@/features/mining/miner";
import { ExtensionNeeded, MinerBar } from "@/features/mining/MinerBar";
import { FirstNiche, NicheDialog } from "@/features/mining/NicheForm";
import { Empty, PostDialog } from "@/features/mining/parts";
import { sendPosts } from "@/features/mining/sending";
import { Songs } from "@/features/mining/Songs";
import { Strategies } from "@/features/mining/Strategies";
import { Videos } from "@/features/mining/Videos";
import "@/features/mining/mining.css";

const TABS = [["videos", "Vídeos"], ["songs", "Músicas"], ["strategies", "Estratégias"]] as const;
type Tab = typeof TABS[number][0];
const NOTHING: Board = { niche: null, profiles: [], posts: [], history: [] };
const failed = (error: unknown) => { toast.error(error instanceof Error ? error.message : "Não foi possível concluir. Tente de novo."); };

export default function Mining() {
  const { user } = useAuth();
  return user ? <Miner key={user.id} userId={user.id} /> : null;
}

function Miner({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const [address, setAddress] = useSearchParams();
  const [tab, setTab] = useState<Tab>("videos");
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [post, setPost] = useState<ScoredPost | null>(null);
  const [creator, setCreator] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const miner = useSyncExternalStore(subscribeMiner, minerState);
  const board = useQuery({ queryKey: boardKey(userId), queryFn: () => loadBoard(userId), staleTime: 60_000, retry: 1 });
  const data = board.data ?? NOTHING;
  const { niche } = data;

  useEffect(() => { void detectExtension(); }, []);
  // "Minerar parecidos" na extensão abre esta tela com o perfil no endereço: ele entra como exemplo.
  const asked = address.get("perfil");
  useEffect(() => {
    if (!asked || !board.data) return;
    setEditing([`@${asked}`, ...board.data.niche?.words.filter(word => word !== `@${asked}`) ?? []].join(", "));
    setAddress({}, { replace: true });
  }, [asked, board.data, setAddress]);
  // Ao abrir, procura de novo se a última busca já tem algumas horas.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || asked || !board.data || miner.extension !== "ready") return;
    opened.current = true;
    if (board.data.niche && isDue(board.data.niche.runAt) && readAuto(userId)) void mine(userId, cache);
  }, [asked, board.data, miner.extension, userId, cache]);

  const canMine = miner.extension === "ready" && !miner.running;
  const value = useMemo<MiningValue>(() => {
    const profiles = data.profiles.filter(item => !item.hidden);
    const posts = scorePosts(data.posts);
    const refuse = async (username: string) => {
      try {
        await hideProfile(username);
        cache.setQueryData<Board>(boardKey(userId), before => before && {
          ...before, posts: before.posts.filter(item => item.username !== username),
          profiles: before.profiles.map(item => item.username === username ? { ...item, hidden: true } : item),
        });
        toast.success(`@${username} não aparece mais.`);
        return true;
      } catch (error) { failed(error); return false; }
    };
    return {
      userId, niche: data.niche, profiles, posts, history: data.history, stats: profileStats(profiles, posts, data.history), canMine,
      openPost: next => { setCreator(""); setPost(next); }, openProfile: next => { setPost(null); setCreator(next); },
      mineLike: username => { void mine(userId, cache, username); window.scrollTo({ top: 0, behavior: "smooth" }); },
      send: posts => sendPosts(userId, cache, posts), refuse,
      dismiss: async gone => {
        const codes = gone.map(item => item.code);
        cache.setQueryData<Board>(boardKey(userId), before => before && { ...before, posts: before.posts.filter(item => !codes.includes(item.code)) });
        const [{ username }] = gone;
        try {
          await dismissPosts(userId, codes);
          if (gone.every(item => item.username === username)) {
            toast("Descartado.", { action: { label: `Não mostrar @${username}`, onClick: () => void refuse(username) } });
          }
        } catch (error) {
          failed(error);
          void cache.invalidateQueries({ queryKey: boardKey(userId) });
        }
      },
    };
  }, [data, userId, cache, canMine]);
  const shown = value.stats.find(item => item.profile.username === creator);
  const saved = () => { setEditing(null); opened.current = true; void mine(userId, cache); };

  return <MiningContext.Provider value={value}>
    <section className="ws-page mn" aria-label="Minerar">
      <header className="ws-head"><div><h1>Minerar</h1></div></header>
      {board.isError && !board.data ? <Empty><p role="alert">{board.error.message}</p><Button type="button" variant="outline" onClick={() => void board.refetch()}>Tentar de novo</Button></Empty>
        : board.isPending ? <ul className="mn-grid" aria-label="Carregando">{Array.from({ length: 12 }, (_, index) => <li key={index} className="mn-ghost" />)}</ul>
          : <>
            {(miner.extension === "missing" || miner.extension === "old") && <ExtensionNeeded old={miner.extension === "old"} />}
            {!niche ? <FirstNiche key={editing} text={editing ?? ""} onSaved={saved} /> : <>
              <MinerBar userId={userId} niche={niche} state={miner} onEdit={() => setEditing(niche.words.join(", "))} onMine={() => void mine(userId, cache)} onShow={() => { setTab("videos"); setFilters(before => ({ ...before, fresh: true })); void showFound(userId, cache); }} />
              <div className="mn-tabs" role="tablist" aria-label="Minerar">{TABS.map(([key, label]) =>
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
              <div role="tabpanel" aria-label={TABS.find(([key]) => key === tab)![1]} className="ws-stack">
                {tab === "videos" ? <Videos filters={filters} onFilters={setFilters} onSongs={() => setTab("songs")} /> : tab === "songs" ? <Songs /> : <Strategies />}
              </div>
            </>}
          </>}
    </section>
    {post && <PostDialog key={post.code} post={value.posts.find(item => item.code === post.code) ?? post} onClose={() => setPost(null)} />}
    {shown && <CreatorDialog key={creator} item={shown} onClose={() => setCreator("")} />}
    {niche && editing !== null && <NicheDialog text={editing} onSaved={saved} onClose={() => setEditing(null)} />}
  </MiningContext.Provider>;
}
