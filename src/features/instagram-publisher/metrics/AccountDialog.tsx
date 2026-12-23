import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { followerTimeline, formatDay, validCount, type AccountSummary } from "./calc";
import { TrendChart } from "./charts";
import { number, orDash, percent, safeLink, signed } from "./format";
import { Avatar } from "./ui";

export function AccountDialog({ account, username, now, onClose }: {
  account: AccountSummary | null;
  username: string;
  now: number;
  onClose: () => void;
}) {
  const timeline = account ? followerTimeline([account], 90, now) : null;
  const top = account
    ? [...account.periodVideos]
      .filter((video) => validCount(video.views))
      .sort((a, b) => b.views! - a.views!)
      .slice(0, 5)
    : [];
  const handle = username.replace(/^@/, "");
  const insights = account?.overview;
  const change = (value: AccountSummary["change7d"]) =>
    value ? `${signed(value.delta)}${value.fullWindow ? "" : ` (desde ${formatDay(value.since)})`}` : "—";

  return (
    <Dialog open={!!account} onOpenChange={(open) => !open && onClose()}>
      {account && (
        <DialogContent className="mx-dialog max-w-2xl">
          <DialogHeader>
            <DialogTitle className="mx-dialog-title">
              <Avatar url={account.profile?.profile_picture_url} name={username} size={36} />
              {username}
            </DialogTitle>
            <DialogDescription>
              {account.folder || "Sem pasta"}
              {account.shared ? " · Compartilhada" : ""}
              {/^[a-z0-9._]{1,30}$/i.test(handle) && (
                <>
                  {" · "}
                  <a className="underline" href={`https://www.instagram.com/${handle}/`} target="_blank" rel="noreferrer">Ver perfil</a>
                </>
              )}
            </DialogDescription>
          </DialogHeader>

          <dl className="mx-facts">
            <div><dt>Seguidores</dt><dd>{orDash(account.followers)}</dd></div>
            <div><dt>7 dias</dt><dd>{change(account.change7d)}</dd></div>
            <div><dt>30 dias</dt><dd>{change(account.change30d)}</dd></div>
            <div><dt>Visualizações</dt><dd>{orDash(account.cardViews)}</dd></div>
            <div><dt>Curtidas</dt><dd>{orDash(account.cardLikes)}</dd></div>
            <div><dt>Engajamento</dt><dd>{percent(account.engagement)}</dd></div>
          </dl>

          {timeline && timeline.points.length > 1 && (
            <section>
              <h3>Seguidores por dia</h3>
              <TrendChart
                label={`Seguidores de ${username} por dia`}
                baseline="auto"
                height={170}
                labels={timeline.points.map((point) => formatDay(point.day))}
                titles={timeline.points.map((point) => formatDay(point.day))}
                series={[{ name: "Seguidores", values: timeline.points.map((point) => point.followers) }]}
              />
            </section>
          )}

          {insights && (
            <section>
              <h3>Conta inteira · últimos 28 dias</h3>
              <dl className="mx-facts">
                <div><dt>Visualizações</dt><dd>{orDash(insights.views)}</dd></div>
                <div><dt>Alcance</dt><dd>{orDash(insights.reach)}</dd></div>
                <div><dt>Contas engajadas</dt><dd>{orDash(insights.accounts_engaged)}</dd></div>
                <div><dt>Interações</dt><dd>{orDash(insights.total_interactions)}</dd></div>
                <div><dt>Compartilhamentos</dt><dd>{orDash(insights.shares)}</dd></div>
                <div><dt>Novos seguidores</dt><dd>{orDash(insights.new_followers)}</dd></div>
              </dl>
            </section>
          )}

          <section>
            <h3>Melhores vídeos do período</h3>
            {top.length ? (
              <ol className="mx-ranking">
                {top.map((video, index) => (
                  <li key={video.id}>
                    <span className="mx-position">{index + 1}º</span>
                    <div>
                      {safeLink(video.permalink)
                        ? <a href={safeLink(video.permalink)!} target="_blank" rel="noreferrer">{video.caption || "Sem legenda"}</a>
                        : <strong>{video.caption || "Sem legenda"}</strong>}
                      <small>{video.timestamp ? new Date(video.timestamp).toLocaleDateString("pt-BR") : "Sem data"}</small>
                    </div>
                    <b>{number(video.views!)} vis.</b>
                  </li>
                ))}
              </ol>
            ) : <p className="mx-empty">Nenhum vídeo com visualizações no período.</p>}
          </section>
        </DialogContent>
      )}
    </Dialog>
  );
}
