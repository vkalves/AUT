import { useState } from "react";
import { BadgeCheck, Check, ExternalLink, FolderInput, Heart, Images, Loader2, MessageCircle, Music2, Play, Search, UserX, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import type { SendItem } from "@/features/media-download/send-queue";
import { isNew, VIRAL, type Kind, type MinedPost, type MinedProfile, type ScoredPost } from "./analysis";
import { useCovers, useMining, useSending } from "./context";
import { age, KINDS, postLink, profileLink, short, timesText } from "./format";

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** Os endereços do Instagram vencem em alguns dias: sem a imagem, fica o espaço até a próxima leitura. */
function Picture({ src, children }: { src?: string; children: React.ReactNode }) {
  const [failed, setFailed] = useState("");
  return src && failed !== src
    ? <img src={src} alt="" loading="lazy" crossOrigin="anonymous" referrerPolicy="no-referrer" onError={() => setFailed(src)} />
    : <span className="mn-blank" aria-hidden="true">{children}</span>;
}
export function Avatar({ profile }: { profile: Pick<MinedProfile, "username" | "avatar"> }) {
  return <span className="mn-avatar"><Picture src={profile.avatar}>{profile.username[0].toUpperCase()}</Picture></span>;
}
export function Cover({ src, kind }: { src?: string; kind: Kind }) {
  return <Picture src={src}>{kind === "reel" ? <Play /> : <Images />}</Picture>;
}
export function Times({ value }: { value: number | null }) {
  return value === null ? null
    : <span className={`mn-times${value >= VIRAL ? " is-viral" : ""}`} title="Quantas vezes o normal deste criador">{timesText(value)}</span>;
}
export function ProfileName({ profile }: { profile: MinedProfile }) {
  return <span className="mn-name">@{profile.username}{profile.verified && <BadgeCheck aria-label="Verificado" />}</span>;
}
export function SendButton({ post, item, full }: { post: MinedPost; item?: SendItem; full?: boolean }) {
  const { send } = useMining();
  const busy = item?.status === "waiting" || item?.status === "working";
  const failed = item?.status === "error";
  return <div className="mn-send">
    <Button type="button" size="sm" variant={full ? "default" : "outline"} disabled={busy} title={post.sentAt ? "Enviar outra vez" : undefined} onClick={() => send([post])}>
      {busy ? <Loader2 className="animate-spin" /> : post.sentAt ? <Check /> : <FolderInput />}
      {busy ? item.status === "waiting" ? "Na fila" : "Enviando…" : failed ? "Tentar de novo" : post.sentAt ? "Enviado" : "Enviar ao Fluxo"}
    </Button>
    {failed && <p role="alert">{item.detail}</p>}
  </div>;
}

export function PostCard({ post, thumb, caption, item, marked, onMark }: {
  post: ScoredPost; thumb?: string; caption?: string; item?: SendItem; marked?: boolean; onMark?: () => void;
}) {
  const { niche, openPost, openProfile, canMine, mineLike, dismiss } = useMining();
  return <li className={`mn-post${marked ? " is-marked" : ""}`}>
    <div className="mn-cover">
      <button type="button" aria-label={`Ver ${KINDS[post.kind].toLowerCase()} de @${post.username}`} onClick={() => openPost(post)}>
        <Cover src={thumb} kind={post.kind} />
        {onMark && isNew(post, niche?.runAt ?? null) && <span className="mn-new">Novo</span>}
        <span className="mn-kind">{KINDS[post.kind]}{post.seconds ? ` ${clock(post.seconds)}` : post.slides ? ` ${post.slides}` : ""}</span>
        <Times value={post.times} />
        <strong>{post.views ? <>{short(post.views)} <small>views</small></> : post.likes !== null && <>{short(post.likes)} <small>curtidas</small></>}</strong>
      </button>
      {onMark && <label className="mn-mark"><input type="checkbox" checked={marked} onChange={onMark} /><span className="sr-only">Marcar post de @{post.username}</span></label>}
    </div>
    <div className="mn-post-line">
      <button type="button" onClick={() => openProfile(post.username)}>@{post.username}</button>
      <span>{age(post.at)}</span>
    </div>
    {caption !== undefined && <p className="mn-caption">{caption || " "}</p>}
    {onMark && <><p className="mn-numbers">
      <span title="Curtidas"><Heart aria-label="Curtidas" />{short(post.likes)}</span>
      <span title="Comentários"><MessageCircle aria-label="Comentários" />{short(post.comments)}</span>
    </p>
    <SendButton post={post} item={item} />
    <div className="mn-more">
      <button type="button" disabled={!canMine} title={`Procurar criadores parecidos com @${post.username}`} onClick={() => mineLike(post.username)}><Search />Mais como este</button>
      <button type="button" aria-label={`Descartar post de @${post.username}`} title="Descartar" onClick={() => dismiss([post])}><X /></button>
    </div></>}
  </li>;
}

export function PostDialog({ post, onClose }: { post: ScoredPost; onClose: () => void }) {
  const { openProfile, canMine, mineLike, refuse } = useMining();
  const cover = useCovers([post.code]).get(post.code);
  const item = useSending().get(postLink(post));
  const numbers: [string, string][] = [
    ["Visualizações", short(post.views)], ["Curtidas", short(post.likes)], ["Comentários", short(post.comments)],
    ["Normal do criador", post.usual === null ? "—" : `${short(Math.round(post.usual))} ${post.kind === "reel" && post.views ? "views" : "interações"}`],
  ];
  return <Dialog open onOpenChange={open => { if (!open) onClose(); }}>
    <DialogContent className="mn-dialog max-w-3xl">
      <iframe title={`Publicação de @${post.username}`} src={`${postLink(post)}embed/`} loading="lazy" allow="encrypted-media; fullscreen" referrerPolicy="no-referrer"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" />
      <div className="mn-details">
        <div>
          <DialogTitle>{KINDS[post.kind]} de <button type="button" onClick={() => openProfile(post.username)}>@{post.username}</button></DialogTitle>
          <DialogDescription>{new Date(post.at).toLocaleString("pt-BR", { dateStyle: "long", timeStyle: "short" })}</DialogDescription>
        </div>
        {post.times !== null && <p className="mn-big"><Times value={post.times} /> o normal deste criador</p>}
        <dl className="mn-facts">{numbers.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        {post.music && <p className="mn-song-line"><Music2 aria-hidden="true" />{post.music}{post.artist && ` · ${post.artist}`}</p>}
        {cover?.caption && <p className="mn-full-caption">{cover.caption}</p>}
        <div className="mn-actions">
          <SendButton post={post} item={item} full />
          <Button asChild size="sm" variant="outline"><a href={postLink(post)} target="_blank" rel="noopener noreferrer"><ExternalLink />Abrir no Instagram</a></Button>
          <Button type="button" size="sm" variant="outline" disabled={!canMine} onClick={() => { mineLike(post.username); onClose(); }}><Search />Mais como este</Button>
          <Button type="button" size="sm" variant="outline" onClick={async () => { if (await refuse(post.username)) onClose(); }}><UserX />Não é do meu nicho</Button>
        </div>
        <p className="mn-hint">Envie só o que você tem autorização para publicar.</p>
      </div>
    </DialogContent>
  </Dialog>;
}

export function Empty({ children }: { children: React.ReactNode }) { return <div className="ws-card mn-empty">{children}</div>; }
export function ProfileLink({ username }: { username: string }) {
  return <a href={profileLink(username)} target="_blank" rel="noopener noreferrer" aria-label={`Abrir @${username} no Instagram`}><ExternalLink /></a>;
}
export function Choice<T extends string | number>({ label, value, options, onChange }: {
  label: string; value: T; options: [T, string][]; onChange: (value: T) => void;
}) {
  return <div className="mn-choice" role="group" aria-label={label}>
    {options.map(([option, text]) => <button key={option} type="button" aria-pressed={option === value} onClick={() => onChange(option)}>{text}</button>)}
  </div>;
}
