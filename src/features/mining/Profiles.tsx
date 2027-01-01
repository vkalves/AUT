import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { parseTags, topHashtags, type ProfileStats } from "./analysis";
import { boardKey, hideProfile, saveTags } from "./api";
import { useCovers, useMining } from "./context";
import { age, decimal, plural, PROBLEMS, short, signed, timesText } from "./format";
import { Avatar, Empty, PostCard, ProfileLink, ProfileName } from "./parts";

type Order = "views" | "followers" | "growth" | "virals" | "engagement" | "name";
const ORDERS: Record<Order, [string, (item: ProfileStats) => number | null]> = {
  views: ["Mais views em 30 dias", item => item.views], followers: ["Mais seguidores", item => item.profile.followers],
  growth: ["Maior crescimento", item => item.growth?.percent ?? null], virals: ["Mais virais", item => item.virals],
  engagement: ["Mais engajamento", item => item.engagement], name: ["Nome", () => null],
};
const errorText = (error: unknown) => error instanceof Error ? error.message : "Não foi possível concluir. Tente de novo.";

function useHide() {
  const { userId } = useMining();
  const cache = useQueryClient();
  return async (username: string) => {
    try {
      await hideProfile(username);
      await cache.invalidateQueries({ queryKey: boardKey(userId) });
      return true;
    } catch (error) { toast.error(errorText(error)); return false; }
  };
}

export function Profiles() {
  const { stats, tags, suggestions, openProfile, add } = useMining();
  const [order, setOrder] = useState<Order>("views");
  const [tag, setTag] = useState("");
  const [search, setSearch] = useState("");
  const [every, setEvery] = useState(false);
  const hide = useHide();
  const ranked = useMemo(() => {
    const value = ORDERS[order][1], text = search.trim().replace(/^@/, "").toLowerCase();
    return stats.filter(item => (!tag || item.profile.tags.includes(tag)) && (item.profile.username.includes(text) || item.profile.name.toLowerCase().includes(text)))
      .sort((a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || a.profile.username.localeCompare(b.profile.username));
  }, [stats, order, tag, search]);
  const podium = order !== "name" && !tag && !search && ranked.length > 4 ? ranked.slice(0, 4) : [];

  return <>
    {podium.length > 0 && <ol className="mn-podium" aria-label="Primeiros lugares">
      {podium.map((item, index) => <li key={item.profile.username}><button type="button" className="ws-card" onClick={() => openProfile(item.profile.username)}>
        <b>{index + 1}</b><Avatar profile={item.profile} /><ProfileName profile={item.profile} />
        <strong>{order === "followers" ? short(item.profile.followers) : order === "growth" ? item.growth ? signed(item.growth.percent) : "—"
          : order === "virals" ? item.virals : order === "engagement" ? item.engagement === null ? "—" : `${decimal(item.engagement)}%` : short(item.views)}</strong>
        <small>{order === "followers" ? "seguidores" : order === "growth" ? "seguidores no período" : order === "virals" ? "virais em 30 dias" : order === "engagement" ? "engajamento" : "views em 30 dias"}</small>
      </button></li>)}
    </ol>}
    <section className="ws-card ws-stack" aria-label="Ranking de perfis">
      <div className="mn-filters">
        <input type="search" aria-label="Buscar perfil" placeholder="Buscar perfil" value={search} onChange={event => setSearch(event.target.value)} />
        <select aria-label="Ordenar perfis por" value={order} onChange={event => setOrder(event.target.value as Order)}>
          {Object.entries(ORDERS).map(([key, [label]]) => <option key={key} value={key}>{label}</option>)}
        </select>
        {tags.length > 0 && <select aria-label="Tag" value={tag} onChange={event => setTag(event.target.value)}>
          <option value="">Todas as tags</option>{tags.map(name => <option key={name}>{name}</option>)}
        </select>}
      </div>
      {ranked.length ? <div className="mn-table"><table>
        <thead><tr><th scope="col">#</th><th scope="col">Perfil</th><th scope="col">Seguidores</th><th scope="col">Crescimento</th>
          <th scope="col">Views 30 dias</th><th scope="col">Normal por Reel</th><th scope="col">Virais</th><th scope="col">Engajamento</th><th scope="col">Posts por semana</th></tr></thead>
        <tbody>{ranked.map((item, index) => <tr key={item.profile.username}>
          <td>{index + 1}</td>
          <th scope="row"><button type="button" onClick={() => openProfile(item.profile.username)}><Avatar profile={item.profile} />
            <span><ProfileName profile={item.profile} /><small>{PROBLEMS[item.profile.problem] || item.profile.tags.join(", ") || item.profile.name}</small></span></button></th>
          <td>{short(item.profile.followers)}</td>
          <td title={item.growth ? `${item.growth.gained.toLocaleString("pt-BR")} em ${plural(item.growth.days, "dia", "dias")}` : "Precisa de duas leituras em dias diferentes"}>{item.growth ? signed(item.growth.percent) : "—"}</td>
          <td>{short(item.views)}</td><td>{item.usual === null ? "—" : short(Math.round(item.usual))}</td><td>{item.virals}</td>
          <td>{item.engagement === null ? "—" : `${decimal(item.engagement)}%`}</td><td>{decimal(item.perWeek)}</td>
        </tr>)}</tbody>
      </table></div> : <p className="mn-hint">Nenhum perfil com esse filtro.</p>}
    </section>
    {suggestions.length > 0 && <section className="ws-card ws-stack" aria-labelledby="mn-suggestions">
      <div><h2 id="mn-suggestions">Sugestões para acompanhar</h2>
        <p className="mn-hint">Perfis marcados ou citados nos posts de quem você acompanha. Confira cada um antes de adicionar.</p></div>
      <ul className="mn-suggestions">{suggestions.slice(0, every ? 60 : 12).map(item => <li key={item.username}>
        <div><span className="mn-name">@{item.username}</span><small>{item.from.length > 1 ? `Citado por ${item.from.length} perfis` : `Citado por @${item.from[0]}`}</small></div>
        <ProfileLink username={item.username} />
        <Button type="button" size="sm" variant="outline" aria-label={`Acompanhar @${item.username}`} onClick={() => add(item.username)}>Acompanhar</Button>
        <button type="button" aria-label={`Não sugerir @${item.username}`} title="Não sugerir de novo" onClick={() => void hide(item.username)}><X /></button>
      </li>)}</ul>
      {!every && suggestions.length > 12 && <Button type="button" variant="outline" size="sm" className="self-center" onClick={() => setEvery(true)}>Ver mais sugestões</Button>}
    </section>}
  </>;
}

export function ProfileDialog({ item, reading, onClose }: { item: ProfileStats; reading: boolean; onClose: () => void }) {
  const { userId, refresh } = useMining();
  const cache = useQueryClient();
  const hide = useHide();
  const { profile, posts } = item;
  const [tags, setTags] = useState(profile.tags.join(", "));
  const [removing, setRemoving] = useState(false);
  const best = [...posts].sort((a, b) => (b.times ?? 0) - (a.times ?? 0) || (b.views ?? 0) - (a.views ?? 0)).slice(0, 8);
  const covers = useCovers([...new Set([...best, ...posts.slice(0, 50)].map(post => post.code))]);
  const hashtags = topHashtags([...covers.values()].map(cover => cover.caption));
  const facts: [string, string][] = [
    ["Seguidores", short(profile.followers)], ["Crescimento", item.growth ? `${signed(item.growth.percent)} em ${plural(item.growth.days, "dia", "dias")}` : "—"],
    ["Views em 30 dias", short(item.views)], ["Normal por Reel", item.usual === null ? "—" : short(Math.round(item.usual))],
    ["Virais em 30 dias", String(item.virals)], ["Melhor post", best[0]?.times ? timesText(best[0].times) : "—"],
    ["Engajamento", item.engagement === null ? "—" : `${decimal(item.engagement)}%`], ["Posts por semana", decimal(item.perWeek)],
  ];
  async function save(event: React.FormEvent) {
    event.preventDefault();
    try {
      await saveTags(userId, profile.username, parseTags(tags));
      await cache.invalidateQueries({ queryKey: boardKey(userId) });
      toast.success("Tags salvas.");
    } catch (error) { toast.error(errorText(error)); }
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="mn-profile max-w-3xl" onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
      <div className="mn-profile-head"><Avatar profile={profile} /><div>
        <DialogTitle><ProfileName profile={profile} /></DialogTitle>
        <DialogDescription>{profile.name && `${profile.name} · `}{PROBLEMS[profile.problem] || (profile.checkedAt ? `Lido ${age(profile.checkedAt)}` : "Ainda não foi lido")}</DialogDescription>
      </div><ProfileLink username={profile.username} /></div>
      <dl className="mn-facts mn-facts-wide">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      <form className="mn-tags-form" onSubmit={save}>
        <label htmlFor="mn-tags">Tags, separadas por vírgula</label>
        <Input id="mn-tags" value={tags} maxLength={300} placeholder="praia, academia" onChange={event => setTags(event.target.value)} />
        <Button type="submit" variant="outline" disabled={parseTags(tags).join() === profile.tags.join()}>Salvar tags</Button>
      </form>
      {best.length > 0 && <section aria-label="Melhores posts"><h3>Melhores posts em 30 dias</h3>
        <ul className="mn-grid mn-grid-small">{best.map(post => <PostCard key={post.code} post={post} thumb={covers.get(post.code)?.thumb} />)}</ul></section>}
      {hashtags.length > 0 && <p className="mn-hashtags">{hashtags.map(([tag, count]) => <span key={tag}>{tag} <small>{count}</small></span>)}</p>}
      <div className="mn-actions">
        <Button type="button" size="sm" variant="outline" disabled={reading} onClick={() => refresh([profile])}><RefreshCw />Ler agora</Button>
        {removing ? <><span className="mn-hint">Apagar os dados de @{profile.username}?</span>
          <Button type="button" size="sm" variant="destructive" onClick={async () => { if (await hide(profile.username)) onClose(); }}>Remover</Button>
          <Button type="button" size="sm" variant="outline" onClick={() => setRemoving(false)}>Cancelar</Button></>
          : <Button type="button" size="sm" variant="outline" onClick={() => setRemoving(true)}><Trash2 />Parar de acompanhar</Button>}
      </div>
    </DialogContent>
  </Dialog>;
}

export function NoProfiles() {
  const { add } = useMining();
  return <Empty>
    <h2>Comece pelos perfis do seu nicho</h2>
    <ol className="mn-steps">
      <li>Tenha a extensão da Avança instalada no Chrome do computador.</li>
      <li>Abra o Instagram no mesmo navegador e entre com um login que não seja de uma conta em que você publica.</li>
      <li>Adicione os perfis públicos que você quer acompanhar. A Avança lê os posts deles e mostra os que passaram do normal.</li>
    </ol>
    <Button type="button" onClick={() => add()}>Adicionar perfis</Button>
  </Empty>;
}
