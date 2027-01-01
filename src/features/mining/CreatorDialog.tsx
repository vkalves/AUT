import { Search, UserX } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { topHashtags, type ProfileStats } from "./analysis";
import { useCovers, useMining } from "./context";
import { age, decimal, plural, PROBLEMS, short, signed, timesText } from "./format";
import { Avatar, PostCard, ProfileLink, ProfileName } from "./parts";

export function CreatorDialog({ item, onClose }: { item: ProfileStats; onClose: () => void }) {
  const { canMine, mineLike, refuse } = useMining();
  const { profile, posts } = item;
  const best = [...posts].sort((a, b) => (b.times ?? 0) - (a.times ?? 0) || (b.views ?? 0) - (a.views ?? 0)).slice(0, 8);
  const covers = useCovers([...new Set([...best, ...posts.slice(0, 50)].map(post => post.code))]);
  const hashtags = topHashtags([...covers.values()].map(cover => cover.caption));
  const facts: [string, string][] = [
    ["Seguidores", short(profile.followers)], ["Crescimento", item.growth ? `${signed(item.growth.percent)} em ${plural(item.growth.days, "dia", "dias")}` : "—"],
    ["Views em 30 dias", short(item.views)], ["Normal por Reel", item.usual === null ? "—" : short(Math.round(item.usual))],
    ["Virais em 30 dias", String(item.virals)], ["Melhor post", best[0]?.times ? timesText(best[0].times) : "—"],
    ["Engajamento", item.engagement === null ? "—" : `${decimal(item.engagement)}%`], ["Posts por semana", decimal(item.perWeek)],
  ];
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="mn-profile max-w-3xl" onOpenAutoFocus={event => { event.preventDefault(); (event.currentTarget as HTMLElement).focus(); }}>
      <div className="mn-profile-head"><Avatar profile={profile} /><div>
        <DialogTitle><ProfileName profile={profile} /></DialogTitle>
        <DialogDescription>{profile.name && `${profile.name} · `}{PROBLEMS[profile.problem] || (profile.checkedAt ? `Lido ${age(profile.checkedAt)}` : "Veio da busca; os outros vídeos ainda não foram lidos")}</DialogDescription>
      </div><ProfileLink username={profile.username} /></div>
      <dl className="mn-facts mn-facts-wide">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {best.length > 0 && <section aria-label="Melhores posts"><h3>Melhores posts em 30 dias</h3>
        <ul className="mn-grid mn-grid-small">{best.map(post => <PostCard key={post.code} post={post} thumb={covers.get(post.code)?.thumb} />)}</ul></section>}
      {hashtags.length > 0 && <p className="mn-hashtags">{hashtags.map(([tag, count]) => <span key={tag}>{tag} <small>{count}</small></span>)}</p>}
      <div className="mn-actions">
        <Button type="button" size="sm" disabled={!canMine} onClick={() => { mineLike(profile.username); onClose(); }}><Search />Minerar parecidos</Button>
        <Button type="button" size="sm" variant="outline" onClick={async () => { if (await refuse(profile.username)) onClose(); }}><UserX />Não é do meu nicho</Button>
      </div>
    </DialogContent>
  </Dialog>;
}
