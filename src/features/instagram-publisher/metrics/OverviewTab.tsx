import { useState } from "react";
import { CalendarDays, Clock, TrendingUp, Trophy } from "lucide-react";
import type { VideoMetric } from "../../../../supabase/functions/instagram-publisher/analytics";
import {
  accountVideos,
  bestSlots,
  canCompare,
  changeBetween,
  DAY_MS,
  followerTimeline,
  formatDay,
  hourRange,
  postingHeatmap,
  seriesByBucket,
  sumKnown,
  timeBuckets,
  totalsOf,
  validCount,
  videosInPreviousPeriod,
  WEEKDAY_NAMES,
  type AccountSummary,
  type Period,
  type SeriesMetric,
} from "./calc";
import { Sparkline, TrendChart } from "./charts";
import { number, orDash, percent, safeLink, signed } from "./format";
import { Kpi, Panel } from "./ui";

const SERIES: { key: SeriesMetric; label: string }[] = [
  { key: "views", label: "Visualizações" },
  { key: "likes", label: "Curtidas" },
  { key: "comments", label: "Comentários" },
  { key: "shares", label: "Compartilhamentos" },
  { key: "saves", label: "Salvamentos" },
  { key: "posts", label: "Publicações" },
];

const META_FIELDS = [
  ["views", "Visualizações"],
  ["reach", "Alcance"],
  ["accounts_engaged", "Contas engajadas"],
  ["total_interactions", "Interações"],
  ["likes", "Curtidas"],
  ["comments", "Comentários"],
  ["shares", "Compartilhamentos"],
  ["saves", "Salvamentos"],
] as const;

export function OverviewTab({ accounts, videos, period, now, timezone, folderCaption, username }: {
  accounts: AccountSummary[];
  videos: VideoMetric[];
  period: Period;
  now: number;
  timezone: string;
  folderCaption: string;
  username: (accountId: string) => string;
}) {
  const [metric, setMetric] = useState<SeriesMetric>("views");
  const totals = totalsOf(videos);
  const days = period === "all" ? null : Number(period);
  const previousVideos = accounts.flatMap((account) =>
    videosInPreviousPeriod(accountVideos(account), period, now)
  );
  const comparable = canCompare(accounts, period, now);
  const previous = totalsOf(previousVideos);
  const change = (current: number | null, before: number | null) =>
    comparable && previousVideos.length ? changeBetween(current, before) : null;
  const changeTitle = days ? `Comparado com os ${days} dias anteriores` : "";

  const { granularity, buckets } = timeBuckets(videos, period, now, timezone);
  const series = (key: SeriesMetric) => seriesByBucket(videos, key, buckets, granularity, timezone);
  const metricLabel = SERIES.find((item) => item.key === metric)!.label;

  // Os cinco indicadores principais somam o que cada conta mostra na tabela.
  const views = sumKnown(accounts, (account) => account.cardViews);
  const likes = sumKnown(accounts, (account) => account.cardLikes);
  const followers = sumKnown(accounts, (account) => account.followers);
  const reels = sumKnown(accounts, (account) => account.reelsCount);
  const likedVideos = videos.filter((video) => validCount(video.likes));
  const newFollowers = sumKnown(accounts, (account) => account.newFollowers28d);
  const partial = accounts.some((account) => !account.complete || account.unavailable);
  const periodLabel = days ? `Nos últimos ${days} dias` : "No histórico carregado";

  const followerDays = days ?? 90;
  const timeline = followerTimeline(accounts, followerDays, now);
  const firstPoint = timeline.points[0];
  const lastPoint = timeline.points[timeline.points.length - 1];
  const followerMove = days && timeline.points.length > 1
    ? changeBetween(lastPoint.followers, firstPoint.followers)
    : null;

  const withOverview = accounts.filter((account) => account.overview);

  const top = videos.reduce<VideoMetric | null>(
    (best, video) => validCount(video.views) && video.views > (best?.views ?? -1) ? video : best,
    null,
  );
  const grower = accounts
    .filter((account) => (account.change7d?.delta ?? 0) > 0)
    .sort((a, b) => b.change7d!.delta - a.change7d!.delta)[0];
  const heatmap = postingHeatmap(videos, timezone);
  const slot = bestSlots(heatmap.grid)[0];
  const bestDay = heatmap.weekdays
    .filter((day) => day.posts >= 2 && day.typical !== null)
    .sort((a, b) => b.typical! - a.typical!)[0];

  return (
    <>
      <div className="mx-kpis">
        <Kpi
          testId="kpi-views"
          label="Visualizações"
          value={orDash(views)}
          change={change(totals.views, previous.views)}
          changeTitle={changeTitle}
          hint={videos.length > 0 ? `${totals.measuredViews}/${videos.length} vídeos medidos` : "Nenhum vídeo no período"}
        >
          <Sparkline values={series("views")} />
        </Kpi>
        <Kpi
          testId="kpi-likes"
          label="Curtidas"
          value={orDash(likes)}
          change={change(totals.likes, previous.likes)}
          changeTitle={changeTitle}
          hint={likedVideos.length > 0
            ? `Média ${number(Math.round((totals.likes ?? 0) / likedVideos.length))}/vídeo`
            : "Total acumulado"}
        >
          <Sparkline values={series("likes")} />
        </Kpi>
        <Kpi
          testId="kpi-reels-posted"
          label="Reels postados"
          value={orDash(reels)}
          hint={partial ? `${periodLabel} (parcial)` : periodLabel}
        >
          <Sparkline values={series("posts")} />
        </Kpi>
        <Kpi
          testId="kpi-followers"
          label="Seguidores"
          value={orDash(followers)}
          change={followerMove}
          changeTitle={firstPoint ? `Variação líquida desde ${formatDay(firstPoint.day)}` : ""}
          hint={newFollowers !== null ? `${signed(newFollowers)} nos últimos 28d` : "Total nas contas selecionadas"}
        >
          <Sparkline values={timeline.points.map((point) => point.followers - Math.min(...timeline.points.map((item) => item.followers)))} />
        </Kpi>
        <Kpi
          testId="kpi-accounts"
          label="Contas ativas"
          value={`${accounts.filter((account) => !account.unavailable).length}/${accounts.length}`}
          hint={folderCaption}
        />
      </div>

      <div className="mx-kpis is-secondary">
        <Kpi
          testId="kpi-engagement"
          label="Taxa de engajamento"
          value={percent(totals.engagement)}
          change={change(totals.engagement, previous.engagement)}
          changeTitle={changeTitle}
          changeInPoints
          hint="Interações ÷ visualizações"
        />
        <Kpi testId="kpi-average" label="Média por vídeo" value={orDash(totals.avgViews)} change={change(totals.avgViews, previous.avgViews)} changeTitle={changeTitle} hint="Visualizações" />
        <Kpi testId="kpi-comments" label="Comentários" value={orDash(totals.comments)} change={change(totals.comments, previous.comments)} changeTitle={changeTitle} />
        <Kpi testId="kpi-shares" label="Compartilhamentos" value={orDash(totals.shares)} change={change(totals.shares, previous.shares)} changeTitle={changeTitle} />
        <Kpi testId="kpi-saves" label="Salvamentos" value={orDash(totals.saves)} change={change(totals.saves, previous.saves)} changeTitle={changeTitle} />
      </div>

      <p className="mx-note">
        {!days
          ? "Escolha um período (7, 30 ou 90 dias) para comparar com o período anterior."
          : comparable
          ? `As setas comparam vídeos publicados nos últimos ${days} dias com os ${days} dias anteriores. Os mais antigos tiveram mais tempo para somar visualizações.`
          : `Sem comparação: o histórico carregado não cobre os ${days} dias anteriores de todas as contas.`}
      </p>

      <Panel
        title="Desempenho por data de publicação"
        description={`${metricLabel} dos vídeos publicados em cada ${granularity === "day" ? "dia" : granularity === "week" ? "semana" : "mês"}.`}
        actions={
          <div className="mx-segmented" role="group" aria-label="Indicador do gráfico">
            {SERIES.map((item) => (
              <button key={item.key} type="button" aria-pressed={metric === item.key} onClick={() => setMetric(item.key)}>
                {item.label}
              </button>
            ))}
          </div>
        }
      >
        {videos.length ? (
          <TrendChart
            label={`${metricLabel} por data de publicação`}
            labels={buckets.map((bucket) => bucket.label)}
            titles={buckets.map((bucket) => bucket.title)}
            series={[
              { name: days && comparable && previousVideos.length ? "Período atual" : metricLabel, values: series(metric) },
              ...(days && comparable && previousVideos.length
                ? [{
                  name: "Período anterior",
                  muted: true,
                  values: seriesByBucket(previousVideos, metric, buckets, granularity, timezone, days * DAY_MS),
                }]
                : []),
            ]}
          />
        ) : <p className="mx-empty">Nenhum vídeo publicado neste período e filtro.</p>}
      </Panel>

      <div className="mx-columns">
        <Panel
          title="Evolução de seguidores"
          description={timeline.points.length > 1
            ? `${number(timeline.included)} de ${number(accounts.length)} conta(s) com histórico desde ${formatDay(firstPoint.day)}.`
            : "Uma foto por dia, desde que a conta foi conectada."}
        >
          {timeline.points.length > 1 ? (
            <TrendChart
              label="Seguidores por dia"
              baseline="auto"
              height={200}
              labels={timeline.points.map((point) => formatDay(point.day))}
              titles={timeline.points.map((point) => formatDay(point.day))}
              series={[{ name: "Seguidores", values: timeline.points.map((point) => point.followers) }]}
            />
          ) : <p className="mx-empty">O gráfico aparece quando houver pelo menos dois dias de histórico.</p>}
        </Panel>

        <Panel
          title="Conta inteira · últimos 28 dias"
          description={withOverview.length
            ? `Resumo da Meta para ${withOverview.length} de ${accounts.length} conta(s). Inclui fotos e Stories, por isso não bate com a soma dos vídeos.`
            : "Resumo que a Meta calcula para cada conta."}
        >
          {withOverview.length ? (
            <dl className="mx-facts">
              {META_FIELDS.map(([field, label]) => (
                <div key={field}>
                  <dt>{label}</dt>
                  <dd>{orDash(sumKnown(withOverview, (account) => account.overview![field]))}</dd>
                </div>
              ))}
            </dl>
          ) : <p className="mx-empty">A Meta não informou o resumo das contas selecionadas.</p>}
        </Panel>
      </div>

      <Panel title="Destaques">
        <ul className="mx-highlights">
          <li>
            <Trophy aria-hidden="true" />
            <div>
              <small>Vídeo com mais visualizações</small>
              {top ? (
                <>
                  <strong>{orDash(top.views)} visualizações</strong>
                  <span className="mx-clamp">
                    {username(top.account_id)} · {top.caption || "Sem legenda"}
                  </span>
                  {safeLink(top.permalink) && <a href={safeLink(top.permalink)!} target="_blank" rel="noreferrer">Abrir no Instagram</a>}
                </>
              ) : <span>Sem visualizações medidas.</span>}
            </div>
          </li>
          <li>
            <TrendingUp aria-hidden="true" />
            <div>
              <small>Quem mais cresceu em 7 dias</small>
              {grower ? (
                <>
                  <strong>{username(grower.account_id)}</strong>
                  <span>{signed(grower.change7d!.delta)} seguidores{grower.change7d!.fullWindow ? "" : ` desde ${formatDay(grower.change7d!.since)}`}</span>
                </>
              ) : <span>Nenhuma conta com alta registrada.</span>}
            </div>
          </li>
          <li>
            <Clock aria-hidden="true" />
            <div>
              <small>Melhor horário para publicar</small>
              {slot ? (
                <>
                  <strong>{WEEKDAY_NAMES[slot.weekday]}, {hourRange(slot.block)}</strong>
                  <span>Mediana de {number(Math.round(slot.typical!))} visualizações em {slot.posts} vídeos.</span>
                </>
              ) : <span>Falta amostra: é preciso ao menos 2 vídeos no mesmo horário.</span>}
            </div>
          </li>
          <li>
            <CalendarDays aria-hidden="true" />
            <div>
              <small>Dia mais forte</small>
              {bestDay ? (
                <>
                  <strong>{WEEKDAY_NAMES[bestDay.weekday]}</strong>
                  <span>Mediana de {number(Math.round(bestDay.typical!))} visualizações em {bestDay.posts} vídeos.</span>
                </>
              ) : <span>Ainda sem amostra suficiente.</span>}
            </div>
          </li>
        </ul>
      </Panel>
    </>
  );
}
