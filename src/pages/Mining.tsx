import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { AddProfiles } from "@/features/mining/AddProfiles";
import { DEFAULT_FILTERS, profileStats, scorePosts, suggestProfiles, type ScoredPost } from "@/features/mining/analysis";
import { boardKey, loadBoard, type Board } from "@/features/mining/api";
import { MiningContext, type Mining as MiningValue } from "@/features/mining/context";
import { Empty, PostDialog } from "@/features/mining/parts";
import { NoProfiles, ProfileDialog, Profiles } from "@/features/mining/Profiles";
import { Radar } from "@/features/mining/Radar";
import { ReaderBar } from "@/features/mining/ReaderBar";
import { detectExtension, isStale, readAuto, readerState, readProfiles, subscribeReader } from "@/features/mining/reader";
import { sendPosts } from "@/features/mining/sending";
import { Songs } from "@/features/mining/Songs";
import { Strategies } from "@/features/mining/Strategies";
import "@/features/mining/mining.css";

const TABS = [["radar", "Radar"], ["profiles", "Perfis"], ["songs", "Músicas"], ["strategies", "Estratégias"]] as const;
type Tab = typeof TABS[number][0];
const NOTHING: Board = { profiles: [], posts: [], history: [] };

export default function Mining() {
  const { user } = useAuth();
  return user ? <Miner key={user.id} userId={user.id} /> : null;
}

function Miner({ userId }: { userId: string }) {
  const cache = useQueryClient();
  const [address, setAddress] = useSearchParams();
  const [tab, setTab] = useState<Tab>("radar");
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [post, setPost] = useState<ScoredPost | null>(null);
  const [profile, setProfile] = useState("");
  const [adding, setAdding] = useState<string | null>(null);
  const reader = useSyncExternalStore(subscribeReader, readerState);
  const board = useQuery({ queryKey: boardKey(userId), queryFn: () => loadBoard(userId), staleTime: 60_000, retry: 1 });
  const data = board.data ?? NOTHING;

  useEffect(() => { void detectExtension(); }, []);
  // Ao abrir, lê de novo só o que já passou de seis horas.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !board.data || reader.extension !== "ready") return;
    opened.current = true;
    if (readAuto(userId)) void readProfiles(userId, cache, board.data.profiles.filter(item => isStale(item)));
  }, [board.data, reader.extension, userId, cache]);
  // "Acompanhar" na extensão abre esta tela com o perfil no endereço.
  const asked = address.get("perfil");
  useEffect(() => {
    if (!asked || !board.data) return;
    if (board.data.profiles.some(item => item.username === asked && !item.hidden)) setProfile(asked); else setAdding(asked);
    setAddress({}, { replace: true });
  }, [asked, board.data, setAddress]);

  const value = useMemo<MiningValue>(() => {
    const profiles = data.profiles.filter(item => !item.hidden);
    const posts = scorePosts(data.posts);
    return {
      userId, profiles, posts, history: data.history, stats: profileStats(profiles, posts, data.history), suggestions: suggestProfiles(data.profiles, data.posts),
      tags: [...new Set(profiles.flatMap(item => item.tags))].sort((a, b) => a.localeCompare(b)),
      openPost: next => { setProfile(""); setPost(next); }, openProfile: next => { setPost(null); setProfile(next); },
      add: names => setAdding(names ?? ""), refresh: list => void readProfiles(userId, cache, list), send: posts => sendPosts(userId, cache, posts),
    };
  }, [data, userId, cache]);
  const shown = value.stats.find(item => item.profile.username === profile);

  return <MiningContext.Provider value={value}>
    <section className="ws-page mn" aria-label="Minerar">
      <header className="ws-head mn-head">
        <div><h1>Minerar</h1></div>
        {value.profiles.length > 0 && <Button type="button" size="sm" onClick={() => setAdding("")}><Plus />Adicionar perfis</Button>}
      </header>
      {board.isError && !board.data ? <Empty><p role="alert">{board.error.message}</p><Button type="button" variant="outline" onClick={() => void board.refetch()}>Tentar de novo</Button></Empty>
        : board.isPending ? <ul className="mn-grid" aria-label="Carregando">{Array.from({ length: 12 }, (_, index) => <li key={index} className="mn-ghost" />)}</ul>
          : <>
            {(value.profiles.length > 0 || reader.extension !== "ready" && reader.extension !== "checking") && <ReaderBar userId={userId} profiles={value.profiles} state={reader} onRefresh={() => value.refresh(value.profiles)} />}
            {value.profiles.length === 0 ? <NoProfiles /> : <>
              <div className="mn-tabs" role="tablist" aria-label="Minerar">{TABS.map(([key, label]) =>
                <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>{label}</button>)}</div>
              <div role="tabpanel" aria-label={TABS.find(([key]) => key === tab)![1]} className="ws-stack">
                {tab === "radar" ? <Radar filters={filters} onFilters={setFilters} onTab={setTab} /> : tab === "profiles" ? <Profiles />
                  : tab === "songs" ? <Songs /> : <Strategies />}
              </div>
            </>}
          </>}
    </section>
    {post && <PostDialog key={post.code} post={value.posts.find(item => item.code === post.code) ?? post} onClose={() => setPost(null)} />}
    {shown && <ProfileDialog key={profile} item={shown} reading={reader.running || reader.extension !== "ready"} onClose={() => setProfile("")} />}
    {adding !== null && <AddProfiles names={adding} onClose={() => setAdding(null)} />}
  </MiningContext.Provider>;
}
