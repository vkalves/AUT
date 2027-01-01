import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DestinationPicker } from "@/features/media-download/DestinationPicker";
import { DAY, DEFAULT_FILTERS, rankSongs, selectPosts, type Filters, type Length, type Period, type Sort } from "./analysis";
import { useCovers, useMining, useSending } from "./context";
import { plural, postLink, short } from "./format";
import { Avatar, Choice, Empty, PostCard, ProfileName } from "./parts";

const PERIODS: [Period, string][] = [["today", "Hoje"], ["yesterday", "Ontem"], [7, "7 dias"], [15, "15 dias"], [30, "30 dias"], [90, "90 dias"]];
const PAGE = 30;

export function Videos({ filters, onFilters, onSongs }: { filters: Filters; onFilters: (filters: Filters) => void; onSongs: () => void }) {
  const { userId, niche, posts, stats, openProfile, openPost, send, dismiss } = useMining();
  const [amount, setAmount] = useState(PAGE);
  const [marked, setMarked] = useState<Set<string>>(new Set());
  const [sending, setSending] = useState(false);
  const runAt = niche?.runAt ?? null;
  const found = useMemo(() => selectPosts(posts, filters, runAt), [posts, filters, runAt]);
  const shown = found.slice(0, amount);
  const covers = useCovers(shown.map(post => post.code));
  const queue = useSending();
  const change = (changes: Partial<Filters>) => { onFilters({ ...filters, ...changes }); setAmount(PAGE); };
  const mark = (code: string) => setMarked(before => { const next = new Set(before); if (!next.delete(code)) next.add(code); return next; });
  const chosen = posts.filter(post => marked.has(post.code));

  const rising = [...stats].filter(item => item.recentViews > 0).sort((a, b) => b.recentViews - a.recentViews).slice(0, 6);
  const songs = useMemo(() => rankSongs(posts.filter(post => Date.now() - post.at <= 7 * DAY)).sort((a, b) => b.posts - a.posts || b.views - a.views).slice(0, 6), [posts]);

  return <div className="mn-radar">
    <section aria-labelledby="mn-hot" className="ws-stack">
      <div className="mn-filters">
        <Choice label="Período" value={filters.period} options={PERIODS} onChange={period => change({ period })} />
        <Choice label="Tipo" value={filters.kind} onChange={kind => change({ kind })}
          options={[["reel", "Reels"], ["carousel", "Carrosséis"], ["photo", "Fotos"], ["all", "Todos"]]} />
        <select aria-label="Ordenar por" value={filters.sort} onChange={event => change({ sort: event.target.value as Sort })}>
          <option value="rising">Subindo agora</option><option value="times">Mais acima do normal</option><option value="views">Mais vistos</option><option value="likes">Mais curtidos</option>
          <option value="comments">Mais comentados</option><option value="recent">Mais recentes</option>
        </select>
        <select aria-label="Duração" value={filters.length} onChange={event => change({ length: event.target.value as Length })}>
          <option value="">Qualquer duração</option><option value="15">Até 15 s</option><option value="30">16 a 30 s</option>
          <option value="60">31 a 60 s</option><option value="more">Mais de 1 min</option>
        </select>
        <select aria-label="Mínimo de visualizações" value={filters.minViews} onChange={event => change({ minViews: Number(event.target.value) })}>
          <option value={0}>Qualquer view</option>
          {[10_000, 50_000, 100_000, 500_000, 1_000_000].map(value => <option key={value} value={value}>{short(value)}+ views</option>)}
        </select>
        <label><input type="checkbox" checked={filters.fresh} onChange={event => change({ fresh: event.target.checked })} />Só novos</label>
        <label><input type="checkbox" checked={filters.viral} onChange={event => change({ viral: event.target.checked })} />Só virais (3x+)</label>
        <label><input type="checkbox" checked={filters.hideSent} onChange={event => change({ hideSent: event.target.checked })} />Ocultar enviados</label>
      </div>
      <div className="mn-section-head">
        <h2 id="mn-hot">{filters.kind === "reel" ? "Vídeos do nicho" : "Posts do nicho"} <span>{found.length.toLocaleString("pt-BR")}</span></h2>
        {shown.length > 0 && <button type="button" onClick={() => setMarked(new Set(shown.every(post => marked.has(post.code)) ? [] : shown.map(post => post.code)))}>
          {shown.every(post => marked.has(post.code)) ? "Desmarcar todos" : "Marcar os que aparecem"}</button>}
      </div>
      {shown.length ? <ul className="mn-grid">
        {shown.map(post => <PostCard key={post.code} post={post} thumb={covers.get(post.code)?.thumb} caption={covers.get(post.code)?.caption ?? ""}
          item={queue.get(postLink(post))} marked={marked.has(post.code)} onMark={() => mark(post.code)} />)}
      </ul> : <Empty>
        <p>{posts.length ? "Nenhum post com esses filtros." : "Os vídeos aparecem aqui assim que a busca encontrar os primeiros."}</p>
        {posts.length > 0 && <Button type="button" variant="outline" onClick={() => change({ ...DEFAULT_FILTERS, period: 90, kind: "all", hideSent: false })}>Ver tudo dos últimos 90 dias</Button>}
      </Empty>}
      {found.length > amount && <Button type="button" variant="outline" className="mx-auto" onClick={() => setAmount(amount + PAGE)}>Mostrar mais</Button>}
    </section>

    <aside className="mn-side">
      <section className="ws-card" aria-labelledby="mn-rising">
        <div className="mn-section-head" title="Views dos posts dos últimos 3 dias"><h2 id="mn-rising">Criadores em alta</h2></div>
        {rising.length ? <ol className="mn-list">{rising.map(item => <li key={item.profile.username}><button type="button" onClick={() => openProfile(item.profile.username)}>
          <Avatar profile={item.profile} /><span><ProfileName profile={item.profile} /><small>{short(item.recentViews)} views em 3 dias</small></span>
        </button></li>)}</ol> : <p className="mn-hint">Nenhum post nos últimos 3 dias.</p>}
      </section>
      <section className="ws-card" aria-labelledby="mn-week-songs">
        <div className="mn-section-head"><h2 id="mn-week-songs">Músicas da semana</h2><button type="button" onClick={onSongs}>Ver todas</button></div>
        {songs.length ? <ol className="mn-list">{songs.map(song => <li key={song.id}><button type="button" onClick={() => openPost(song.best)}>
          <span><span className="mn-name">{song.title}</span><small>{song.artist && `${song.artist} · `}{plural(song.posts, "post", "posts")}</small></span>
        </button></li>)}</ol> : <p className="mn-hint">Nenhuma música nos posts da semana.</p>}
      </section>
    </aside>

    {chosen.length > 0 && <div className="mn-selection" role="region" aria-label="Posts marcados">
      <p>{plural(chosen.length, "marcado", "marcados")}</p>
      <Button type="button" variant="outline" size="sm" className="max-sm:hidden" onClick={() => setMarked(new Set())}>Limpar</Button>
      <Button type="button" variant="outline" size="sm" onClick={() => { dismiss(chosen); setMarked(new Set()); }}>Descartar</Button>
      <Button type="button" size="sm" onClick={() => setSending(true)}>Enviar ao Fluxo</Button>
    </div>}
    {sending && <Dialog open onOpenChange={setSending}>
      <DialogContent className="max-w-md">
        <div><DialogTitle>Enviar {plural(chosen.length, "post", "posts")} ao Modo Fluxo</DialogTitle>
          <DialogDescription>Os arquivos entram na biblioteca sem metadados. Nada é publicado agora.</DialogDescription></div>
        <DestinationPicker userId={userId} />
        <p className="mn-hint">Envie só o que você tem autorização para publicar. Mantenha esta página aberta até terminar.</p>
        <Button type="button" onClick={() => { send(chosen); setMarked(new Set()); setSending(false); }}>Enviar</Button>
      </DialogContent>
    </Dialog>}
  </div>;
}
