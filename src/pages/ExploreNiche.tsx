import { useEffect, useMemo, useState } from "react";
import { ExternalLink, Heart, Loader2, MessageCircle, Play, RefreshCw, Search, Share2, X } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  cleanNiche, engagement, perDay, playerLink, profileLink, rankProfiles, selectVideos, videoLink,
  type NicheAuthor, type NicheProfile, type NicheVideo, type Period, type SortBy,
} from "@/features/explore/tiktok-niche";
import { searchMore, searchNiche, useNicheSearch } from "@/features/explore/niche-store";
import { loadNiches, saveNiches } from "@/features/explore/saved-niches";
import "@/features/explore/explore.css";

const short = (value: number) => new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 }).format(value);
const percent = (value: number) => value.toLocaleString("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const length = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
const plural = (value: number, one: string, many: string) => `${value.toLocaleString("pt-BR")} ${value === 1 ? one : many}`;
function age(at: number) {
  const days = Math.max(0, Math.floor((Date.now() - at) / 86400000));
  if (days < 1) return "hoje";
  const [amount, unit] = days < 30 ? [days, "day"] as const
    : days < 365 ? [Math.floor(days / 30), "month"] as const : [Math.floor(days / 365), "year"] as const;
  return new Intl.RelativeTimeFormat("pt-BR").format(-amount, unit);
}

export default function ExploreNiche() {
  const { user } = useAuth();
  return user ? <Explorer key={user.id} userId={user.id} /> : null;
}

function Explorer({ userId }: { userId: string }) {
  const [address, setAddress] = useSearchParams();
  const asked = cleanNiche(address.get("nicho") ?? "");
  const [saved, setSaved] = useState(() => loadNiches(userId));
  const [input, setInput] = useState(asked);
  const [tab, setTab] = useState<"videos" | "profiles">("videos");
  const [period, setPeriod] = useState<Period>(90);
  const [brazil, setBrazil] = useState(true);
  const [sort, setSort] = useState<SortBy>("views");
  const [open, setOpen] = useState<NicheVideo | null>(null);
  const search = useNicheSearch();

  // Sem nicho no endereço, a tela já abre com o último pesquisado.
  const last = saved[0] ?? "";
  useEffect(() => {
    if (!asked) { if (last) setAddress({ nicho: last }, { replace: true }); return; }
    setInput(asked);
    searchNiche(asked);
    setSaved(before => {
      const next = [asked, ...before.filter(item => item.toLowerCase() !== asked.toLowerCase())].slice(0, 12);
      saveNiches(userId, next);
      return next;
    });
  }, [asked, last, setAddress, userId]);

  const videos = useMemo(() => selectVideos(search.videos, { period, brazil, sort }), [search.videos, period, brazil, sort]);
  const profiles = useMemo(() => rankProfiles(videos), [videos]);
  const amount = tab === "videos" ? videos.length : profiles.length;

  function go(value: string) {
    const niche = cleanNiche(value);
    if (!niche) return;
    if (niche === asked) searchNiche(niche, !!search.error);
    else setAddress({ nicho: niche });
  }
  function forget(niche: string) {
    const next = saved.filter(item => item !== niche);
    setSaved(next);
    saveNiches(userId, next);
    if (niche === asked) setAddress(next[0] ? { nicho: next[0] } : {}, { replace: true });
  }

  return (
    <section className="ws-page nx" aria-label="Explorar nicho">
      <header className="ws-head"><h1>Explorar nicho</h1></header>

      <div className="ws-card nx-search">
        <form role="search" onSubmit={event => { event.preventDefault(); go(input); }}>
          <Search aria-hidden="true" />
          <Input aria-label="Nicho" value={input} maxLength={60} autoComplete="off" enterKeyHint="search"
            placeholder="Digite um nicho: receitas, barbearia, renda extra…" onChange={event => setInput(event.target.value)} />
          <Button type="submit" disabled={!cleanNiche(input)}>Pesquisar</Button>
        </form>
        {saved.length > 0 && <ul className="nx-saved" aria-label="Meus nichos">
          {saved.map(niche => <li key={niche} className={niche.toLowerCase() === asked.toLowerCase() ? "is-active" : undefined}>
            <button type="button" aria-pressed={niche.toLowerCase() === asked.toLowerCase()} onClick={() => go(niche)}>{niche}</button>
            <button type="button" aria-label={`Remover ${niche}`} onClick={() => forget(niche)}><X aria-hidden="true" /></button>
          </li>)}
        </ul>}
      </div>

      {!asked && <div className="nx-empty"><p>Pesquise um nicho para ver os vídeos e os perfis do TikTok que mais se destacam nele.</p></div>}

      {asked && <>
        <div className="nx-bar">
          <div className="nx-tabs" role="tablist" aria-label="Resultados">
            <button type="button" role="tab" aria-selected={tab === "videos"} onClick={() => setTab("videos")}>
              Vídeos <span>{videos.length}</span></button>
            <button type="button" role="tab" aria-selected={tab === "profiles"} onClick={() => setTab("profiles")}>
              Perfis <span>{profiles.length}</span></button>
          </div>
          <div className="nx-filters">
            <select aria-label="Período" value={period} onChange={event => setPeriod(Number(event.target.value) as Period)}>
              <option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option>
              <option value={90}>Últimos 3 meses</option><option value={365}>Último ano</option><option value={0}>Qualquer data</option>
            </select>
            <select aria-label="País" value={brazil ? "BR" : ""} onChange={event => setBrazil(event.target.value === "BR")}>
              <option value="BR">Brasil</option><option value="">Todos os países</option>
            </select>
            {tab === "videos" && <select aria-label="Ordenar por" value={sort} onChange={event => setSort(event.target.value as SortBy)}>
              <option value="views">Mais vistos</option><option value="rising">Subindo mais rápido</option>
              <option value="engagement">Mais engajamento</option><option value="recent">Mais recentes</option>
            </select>}
            <Button type="button" variant="outline" size="icon" aria-label="Atualizar pesquisa" title="Atualizar pesquisa"
              disabled={search.loading} onClick={() => searchNiche(asked, true)}>
              <RefreshCw className={search.loading ? "animate-spin" : undefined} />
            </Button>
          </div>
        </div>

        {search.hashtags.length > 0 && <p className="nx-tags">
          {search.hashtags.map(tag => <a key={tag.id} href={`https://www.tiktok.com/tag/${encodeURIComponent(tag.name)}`}
            target="_blank" rel="noopener noreferrer">#{tag.name} <span>{short(tag.views)} views</span></a>)}
        </p>}

        {search.error ? <div className="ws-card nx-empty" role="alert">
          <p>{search.error}</p><Button type="button" variant="outline" onClick={() => searchNiche(asked, true)}>Tentar de novo</Button>
        </div>
          : amount > 0 ? tab === "videos"
            ? <ol className="nx-grid" aria-label="Principais vídeos">
              {videos.map((video, index) => <VideoCard key={video.id} video={video} place={index + 1} onOpen={() => setOpen(video)} />)}
            </ol>
            : <ol className="nx-profiles" aria-label="Principais perfis">
              {profiles.map((profile, index) => <ProfileCard key={profile.handle} profile={profile} place={index + 1} onOpen={setOpen} />)}
            </ol>
            : search.loading ? <ul className="nx-grid" aria-hidden="true">{Array.from({ length: 12 }, (_, index) => <li key={index} className="nx-ghost" />)}</ul>
              : <div className="ws-card nx-empty">
                <p>{search.videos.length ? "Nenhum vídeo com esses filtros." : `Nada encontrado para "${asked}". Tente um termo mais comum.`}</p>
                {search.videos.length > 0 && <Button type="button" variant="outline"
                  onClick={() => { setPeriod(0); setBrazil(false); if (sort === "engagement") setSort("views"); }}>
                  Ver os {search.videos.length} encontrados</Button>}
              </div>}

        <div className="nx-more">
          {search.loading ? <p role="status"><Loader2 className="animate-spin" aria-hidden="true" />
            {search.videos.length ? `Pesquisando… ${plural(search.videos.length, "vídeo lido", "vídeos lidos")}` : "Pesquisando no TikTok…"}</p>
            : search.more && !search.error && <Button type="button" variant="outline" onClick={searchMore}>Buscar mais</Button>}
        </div>
      </>}

      <VideoDialog video={open} onClose={() => setOpen(null)} />
    </section>
  );
}

/** Capas do TikTok vêm em mais de um formato; se uma não abrir, tenta a próxima. */
function Cover({ video }: { video: NicheVideo }) {
  const [attempt, setAttempt] = useState(0);
  const source = video.covers[attempt];
  return source ? <img src={source} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setAttempt(attempt + 1)} />
    : <span className="nx-blank" />;
}
function Avatar({ author }: { author: NicheAuthor }) {
  const [broken, setBroken] = useState(false);
  return <span className="nx-avatar" aria-hidden="true">{author.avatar && !broken
    ? <img src={author.avatar} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setBroken(true)} />
    : author.name.slice(0, 1).toUpperCase()}</span>;
}
const titleOf = (video: NicheVideo) => video.caption || `Vídeo de @${video.author.handle}`;

function VideoCard({ video, place, onOpen }: { video: NicheVideo; place: number; onOpen: () => void }) {
  return <li className="nx-video">
    <button type="button" className="nx-cover" onClick={onOpen} aria-label={`Assistir: ${titleOf(video)}`}>
      <Cover video={video} />
      <span className="nx-place">{place}</span>
      {video.seconds > 0 && <span className="nx-length">{length(video.seconds)}</span>}
      <span className="nx-play"><Play aria-hidden="true" /></span>
      <span className="nx-views">{short(video.views)} <small>views</small></span>
    </button>
    <div className="nx-numbers">
      <span title="Curtidas"><Heart aria-hidden="true" />{short(video.likes)}</span>
      <span title="Comentários"><MessageCircle aria-hidden="true" />{short(video.comments)}</span>
      <span title="Compartilhamentos"><Share2 aria-hidden="true" />{short(video.shares)}</span>
    </div>
    <p className="nx-caption">{titleOf(video)}</p>
    <p className="nx-author"><a href={profileLink(video.author.handle)} target="_blank" rel="noopener noreferrer">@{video.author.handle}</a>
      <span>{age(video.postedAt)}</span></p>
  </li>;
}

function ProfileCard({ profile, place, onOpen }: { profile: NicheProfile; place: number; onOpen: (video: NicheVideo) => void }) {
  return <li className="ws-card nx-profile">
    <div className="nx-profile-head">
      <span className="nx-rank">{place}</span>
      <Avatar author={profile} />
      <div><strong>{profile.name}</strong><span>@{profile.handle}</span></div>
      <Button asChild variant="outline" size="sm"><a href={profileLink(profile.handle)} target="_blank" rel="noopener noreferrer"
        aria-label={`Abrir perfil de ${profile.handle}`}>Abrir perfil</a></Button>
    </div>
    <p className="nx-profile-total"><strong>{short(profile.views)} views</strong> em {plural(profile.videos.length, "vídeo encontrado", "vídeos encontrados")}</p>
    <ul>{profile.videos.slice(0, 4).map(video => <li key={video.id}>
      <button type="button" className="nx-cover" onClick={() => onOpen(video)} aria-label={`Assistir: ${titleOf(video)}`}>
        <Cover video={video} /><span className="nx-views">{short(video.views)}</span>
      </button></li>)}</ul>
  </li>;
}

function VideoDialog({ video, onClose }: { video: NicheVideo | null; onClose: () => void }) {
  return <Dialog open={!!video} onOpenChange={next => { if (!next) onClose(); }}>
    {video && <DialogContent className="nx-dialog max-w-3xl">
      <iframe src={playerLink(video.id)} title={titleOf(video)} allow="autoplay; fullscreen; encrypted-media" allowFullScreen />
      <div className="nx-details">
        <div className="nx-profile-head"><Avatar author={video.author} />
          <div><DialogTitle>{video.author.name}</DialogTitle><span>@{video.author.handle} · {age(video.postedAt)}</span></div></div>
        <DialogDescription>{titleOf(video)}</DialogDescription>
        <dl>
          <div><dt>Visualizações</dt><dd>{short(video.views)}</dd></div>
          <div><dt>Por dia no ar</dt><dd>{short(perDay(video))}</dd></div>
          <div><dt>Curtidas</dt><dd>{short(video.likes)}</dd></div>
          <div><dt>Comentários</dt><dd>{short(video.comments)}</dd></div>
          <div><dt>Compartilhamentos</dt><dd>{short(video.shares)}</dd></div>
          <div><dt>Engajamento</dt><dd>{percent(engagement(video))}</dd></div>
        </dl>
        <div className="nx-links">
          <Button asChild><a href={videoLink(video)} target="_blank" rel="noopener noreferrer"><ExternalLink className="mr-2 h-4 w-4" />Abrir no TikTok</a></Button>
          <Button asChild variant="outline"><a href={profileLink(video.author.handle)} target="_blank" rel="noopener noreferrer">Ver perfil</a></Button>
        </div>
      </div>
    </DialogContent>}
  </Dialog>;
}
