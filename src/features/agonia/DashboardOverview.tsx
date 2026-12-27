import { useState } from "react";
import { MediaPreview } from "@/features/instagram-publisher/MediaPreview";
import { AlertTriangle, ArrowRight, Ban, BarChart3, CalendarClock, Check, Film, MoreHorizontal, Trash2, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Post } from "@/features/instagram-publisher/model";
import type { Flow } from "@/features/instagram-publisher/flows-api";
import { FlowHealthPanel } from "@/features/instagram-publisher/FlowHealthPanel";
import { flowMoment, type FlowHealthReport } from "@/features/instagram-publisher/flow-health";
import { healthLabels, type AccountAlert } from "@/features/instagram-publisher/monitor";
import type { AnalyticsReport } from "@/features/instagram-publisher/useInstagramAnalytics";
import {
  agoText, nextRounds, periodTotals, publicationBars, scaleTop, untilText,
  type Bar, type DashboardActivity, type DashboardPeriod,
} from "./dashboard-activity";

const number = new Intl.NumberFormat("pt-BR");
const shortDate = new Intl.DateTimeFormat("pt-BR", { day: "2-digit", month: "short" });

/** From the first minute of the day six days ago until the end of today. */
function lastSevenDays(now = new Date()) {
  const start = +new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  const end = +new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return (value?: string | null) => {
    const time = value ? Date.parse(value) : NaN;
    return time >= start && time < end;
  };
}

// Curva suave que passa pelos pontos sem subir ou descer além deles.
function smoothPath(points: number[][]) {
  return points.map(([x, y], i) => {
    if (!i) return `M${x} ${y}`;
    const [px, py] = points[i - 1];
    const mid = (px + x) / 2;
    return `C${mid} ${py} ${mid} ${y} ${x} ${y}`;
  }).join(" ");
}

export function DashboardViewsChart({ report, accountIds }: { report?: AnalyticsReport; accountIds: string[] }) {
  const groups = new Map<number, number>();
  const includes = lastSevenDays();
  const selectedAccounts = new Set(accountIds);
  const seen = new Set<string>();
  // Only the last videos of each account are read: a day before the oldest one is missing videos.
  let wholeSince = 0;
  for (const account of report?.accounts ?? []) {
    if (!selectedAccounts.has(account.account_id)) continue;
    if (!account.complete && !account.unavailable && account.videos.length) {
      wholeSince = Math.max(wholeSince, Math.min(...account.videos.map((video) => Date.parse(video.timestamp)).filter(Number.isFinite)));
    }
    for (const video of account.videos) {
      if (
        typeof video.views !== "number" ||
        !Number.isFinite(video.views) ||
        video.views < 0 ||
        !includes(video.timestamp) ||
        seen.has(video.id)
      ) continue;
      seen.add(video.id);
      const date = new Date(video.timestamp);
      const day = +new Date(date.getFullYear(), date.getMonth(), date.getDate());
      groups.set(day, (groups.get(day) ?? 0) + video.views);
    }
  }
  const days = [...groups].sort(([a], [b]) => a - b);
  const max = Math.max(1, ...days.map(([, views]) => views));
  const points = days.map(([, views], index) => [days.length === 1 ? 180 : 16 + 328 * index / (days.length - 1), 116 - views / max * 94]);
  const line = smoothPath(points);
  const partial = days.map(([day]) => day < wholeSince);

  return (
    <figure className="home-chart">
      <figcaption className="sr-only"><strong>Visualizações por data de publicação</strong><small>Totais dos vídeos consultados, publicados nos últimos 7 dias.</small></figcaption>
      {points.length ? <>
        <svg viewBox="0 0 360 130" preserveAspectRatio="none" aria-hidden="true">
          <defs><linearGradient id="avanca-chart-fill" x2="0" y2="1"><stop stopColor="white" stopOpacity=".25" /><stop offset="1" stopColor="white" stopOpacity="0" /></linearGradient></defs>
          {[22, 53, 84, 116].map(y => <path key={y} className="home-chart-grid" d={`M16 ${y}H344`} />)}
          {points.length > 1 && <>
            <path d={`${line} L${points.at(-1)![0]} 116 L${points[0][0]} 116 Z`} fill="url(#avanca-chart-fill)" />
            <path className="home-chart-line" d={line} />
          </>}
          {points.map(([x, y], i) => <path key={days[i][0]} className={`home-chart-dot${i === points.length - 1 ? " is-last" : ""}${partial[i] ? " is-partial" : ""}`} d={`M${x} ${y}h.01`}><title>{shortDate.format(days[i][0])}: {number.format(days[i][1])} visualizações{partial[i] ? " (parcial)" : ""}</title></path>)}
        </svg>
        <ol className="home-chart-x">{days.map(([day, views], i) => <li key={day} style={{ left: `${points[i][0] / 3.6}%` }}><span>{shortDate.format(day)}</span><strong>{number.format(views)}</strong></li>)}</ol>
        {partial.some(Boolean) && <p className="home-chart-note">Pontos apagados: dias em que só parte dos vídeos foi consultada.</p>}
      </> : <div className="home-empty home-chart-empty">Sem visualizações disponíveis para vídeos publicados nesse intervalo.</div>}
    </figure>
  );
}

export type FlowCard = { flow: Flow; published: number; pending: number };

/** The first thing to read: is anything going out by itself, and does it need the person? */
export function DashboardNow({ flows, more, state, onRetry, health, healthFailed, onRetryHealth, accounts, accountsReady, queued, ending, onEnd }: {
  flows: FlowCard[];
  more: number;
  state: "pending" | "error" | "ready";
  onRetry: () => void;
  health?: FlowHealthReport;
  healthFailed: boolean;
  onRetryHealth: () => void;
  accounts: { id: string; username: string }[];
  accountsReady: boolean;
  queued: number;
  ending: boolean;
  onEnd: (card: FlowCard, action: "cancel" | "delete") => void;
}) {
  if (!flows.length) {
    const connect = accountsReady && !accounts.length;
    return (
      <section className={`home-card home-now${state === "ready" ? " is-empty" : ""}`} aria-label="Situação dos fluxos">
        {state === "pending" ? <p className="home-muted" role="status">Verificando seus fluxos…</p> : state === "error" ? (
          <p className="home-muted" role="alert">Não foi possível carregar seus fluxos agora. <button type="button" className="home-text-btn" onClick={onRetry}>Tentar novamente</button></p>
        ) : <>
          <span className="home-now-icon"><AlertTriangle aria-hidden="true" /></span>
          <div>
            <h2>{connect ? "Nenhuma conta conectada" : "Nenhum fluxo ativo"}</h2>
            <p>
              {connect ? "Conecte uma conta do Instagram para começar a programar seus vídeos."
                : "Você não tem fluxo ativo nem pausado. Crie um para programar os vídeos da biblioteca nas suas contas."}
              {!connect && queued > 0 && ` ${queued === 1 ? "A publicação que já está" : `As ${number.format(queued)} publicações que já estão`} na fila ${queued === 1 ? "continua programada" : "continuam programadas"}.`}
            </p>
          </div>
          <Link className="home-btn is-primary" to={connect ? "/avanca/conectar" : "/avanca/fluxos"}>{connect ? "Conectar conta" : "Criar fluxo"}</Link>
        </>}
      </section>
    );
  }
  return (
    <section className="home-card home-now" aria-label="Situação dos fluxos">
      {flows.map((card) => {
        const { flow, published, pending } = card;
        const slots = flow.settings.slots?.length ?? 0;
        return (
          <article key={flow.id} className="home-flow">
            <div className="home-flow-head">
              <h2>{flow.name || "Fluxo sem nome"}</h2>
              <span className={`badge ${flow.state === "paused" ? "badge-yellow" : "badge-green"}`}>{flow.state === "paused" ? "Pausado" : "Ativo"}</span>
              <p>
                {flow.settings.schedule === "slots" ? `${slots} ${slots === 1 ? "horário" : "horários"} por dia` : `a cada ${flow.settings.gapMinutes || 60} min`}
                {flow.settings.repeat === "loop" && ` · ciclo ${flow.cycle || 1}`}
                {` · ${number.format(published)} publicados`}
                {flows.length > 1 && ` · ${number.format(pending)} na fila`}
              </p>
              <div className="home-flow-actions">
                <Link className="home-flow-open" to="/avanca/fluxos">Abrir fluxo <ArrowRight aria-hidden="true" /></Link>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <button type="button" disabled={ending} aria-label={`Mais ações de ${flow.name || "Fluxo sem nome"}`} title="Mais ações"><MoreHorizontal aria-hidden="true" /></button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onSelect={() => onEnd(card, "cancel")}><Ban size={14} aria-hidden="true" /> Cancelar fluxo</DropdownMenuItem>
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => onEnd(card, "delete")}><Trash2 size={14} aria-hidden="true" /> Apagar fluxo</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            <FlowHealthPanel compact={flows.length > 1 ? "line" : "problems"} flow={flow} rows={health && (health.flows[flow.id] ?? [])} accounts={accounts}
              checkedAt={health?.checked_at} failed={healthFailed} onRetry={onRetryHealth} />
          </article>
        );
      })}
      {more > 0 && <Link className="home-text-btn" to="/avanca/fluxos">e mais {more} {more === 1 ? "fluxo" : "fluxos"}</Link>}
    </section>
  );
}

const PERIODS = [["today", "Hoje"], ["yesterday", "Ontem"], ["7d", "7 dias"]] as const;
const WHEN = { today: "hoje", yesterday: "ontem", "7d": "em 7 dias" };
const COMPARED = { today: "que ontem até esta hora", yesterday: "que anteontem", "7d": "que nos 7 dias anteriores" };
const SERIES = [["published", "Publicadas"], ["scheduled", "Na fila"], ["failed", "Falharam"]] as const;

function Bars({ bars, label }: { bars: Bar[]; label: string }) {
  const [active, setActive] = useState<number | null>(null);
  const top = scaleTop(Math.max(1, ...bars.map((bar) => bar.published + bar.failed + bar.scheduled)));
  const shown = SERIES.filter(([key]) => key === "published" || bars.some((bar) => bar[key] > 0));
  const every = bars.length > 7 ? 3 : 1;
  const focus = active === null ? null : bars[active];
  return (
    <figure className="home-bars" onPointerLeave={(event) => event.pointerType === "mouse" && setActive(null)}>
      <div className="home-bars-plot" aria-hidden="true">
        {[1, .5, 0].map((part) => <span key={part} className="home-bars-tick" style={{ bottom: `${part * 100}%` }}><i>{number.format(top * part)}</i></span>)}
        <div className="home-bars-cols">
          {bars.map((bar, index) => (
            <div key={bar.key} className={`home-bar${bar.now ? " is-now" : ""}${index === active ? " is-active" : ""}`}
              onPointerEnter={(event) => event.pointerType === "mouse" && setActive(index)}
              onPointerDown={(event) => event.pointerType !== "mouse" && setActive(index === active ? null : index)}>
              {SERIES.map(([key]) => bar[key] > 0 && <span key={key} className={`is-${key}`} style={{ height: `${bar[key] / top * 100}%` }} />)}
            </div>
          ))}
        </div>
        {focus && (
          <div className="home-bars-tip" style={{ left: `${Math.min(84, Math.max(16, (active! + .5) / bars.length * 100))}%` }}>
            <strong>{focus.title}</strong>
            {SERIES.map(([key, name]) => focus[key] > 0 && <span key={key}><i className={`home-key is-${key}`} />{name}<b>{number.format(focus[key])}</b></span>)}
            {focus.published + focus.scheduled + focus.failed === 0 && <span>Nenhuma publicação</span>}
          </div>
        )}
      </div>
      <div className="home-bars-x" aria-hidden="true">{bars.map((bar, index) => <span key={bar.key} className={bar.now ? "is-now" : ""}>{index % every === 0 ? bar.label : ""}</span>)}</div>
      {shown.length > 1 && <figcaption aria-hidden="true">{shown.map(([key, name]) => <span key={key}><i className={`home-key is-${key}`} />{name}</span>)}</figcaption>}
      <table className="sr-only">
        <caption>{label}</caption>
        <thead><tr><th>Período</th>{shown.map(([key, name]) => <th key={key}>{name}</th>)}</tr></thead>
        <tbody>{bars.filter((bar) => bar.published + bar.failed + bar.scheduled > 0).map((bar) => <tr key={bar.key}><th>{bar.title}</th>{shown.map(([key]) => <td key={key}>{number.format(bar[key])}</td>)}</tr>)}</tbody>
      </table>
    </figure>
  );
}

/** What this site sent, counted by the server: the lists of the screen only have the first rows. */
export function DashboardPublications({ data, failed, onRetry, timezone }: { data?: DashboardActivity; failed: boolean; onRetry: () => void; timezone: string }) {
  const [period, setPeriod] = useState<DashboardPeriod>("today");
  const totals = data && periodTotals(data, period);
  const change = totals?.change;
  return (
    <section className="home-card home-pubs">
      <div className="home-card-head">
        <h2><BarChart3 aria-hidden="true" /> Publicações pelo site</h2>
        <div className="home-tabs" role="tablist" aria-label="Período das publicações">
          {PERIODS.map(([key, name]) => (
            <button key={key} type="button" role="tab" aria-selected={period === key} className={period === key ? "is-active" : ""} onClick={() => setPeriod(key)}>{name}</button>
          ))}
        </div>
      </div>
      {data && totals ? <>
        <div className="home-pubs-sum">
          <p>
            <strong>{number.format(totals.published)}</strong> {totals.published === 1 ? "publicada" : "publicadas"} {WHEN[period]}
            {change != null && <span>{change === 0 ? `o mesmo ${COMPARED[period]}` : `${number.format(Math.abs(change))} a ${change > 0 ? "mais" : "menos"} ${COMPARED[period]}`}</span>}
          </p>
          <dl>
            {period !== "yesterday" && <div><dt>Ainda hoje</dt><dd>{number.format(totals.scheduled)}</dd></div>}
            {totals.failed > 0 && <div className="is-bad"><dt>Falhas</dt><dd>{number.format(totals.failed)}</dd></div>}
            {totals.stories > 0 && <div><dt>Stories</dt><dd>{number.format(totals.stories)}</dd></div>}
          </dl>
        </div>
        <Bars key={period} bars={publicationBars(data, period, timezone)} label={`Publicações ${WHEN[period]}, por ${period === "7d" ? "dia" : "hora"}`} />
      </> : (
        <p className="home-empty home-pubs-wait" role="status">
          {failed ? <>Não foi possível contar as publicações agora. <button type="button" className="home-text-btn" onClick={onRetry}>Tentar novamente</button></> : "Contando as publicações…"}
        </p>
      )}
    </section>
  );
}

export function DashboardNext({ data, waiting, posts, flowNames, accounts, timezone, pending, error }: {
  data?: DashboardActivity;
  /** The server has not answered yet: the list alone cannot say how many accounts are in a round. */
  waiting: boolean;
  posts: Post[];
  flowNames: Map<string, string>;
  accounts: Map<string, string>;
  timezone: string;
  pending: boolean;
  error: boolean;
}) {
  const now = Date.now();
  const rounds = waiting ? [] : nextRounds(data, posts, now, 4);
  return (
    <section className="home-card home-schedule">
      <div className="home-card-head"><h2><CalendarClock aria-hidden="true" /> Próximas postagens</h2><Link to="/avanca/scheduled">Ver todas <ArrowRight aria-hidden="true" /></Link></div>
      {rounds.length ? <ul className="home-rows">{rounds.map((round) => {
        const first = posts.find((post) => post.id === round.first_id);
        const [day, clock] = flowMoment(round.at, timezone, now).split(", ");
        const cover = first && (first.cover_url || first.media_urls[0]);
        const username = first && accounts.get(first.account_id);
        return (
          <li key={`${round.first_id}-${round.at}`}>
            <span className="home-when"><strong>{clock}</strong><small>{day}</small></span>
            {/* In a round each account gets its own video: one cover would mislead. */}
            {round.accounts === 1 && <span className="home-thumb">{cover ? <MediaPreview url={cover} label="Capa do agendamento" minimal /> : <Film aria-hidden="true" />}</span>}
            <div>
              <strong>{(round.flow_id && (flowNames.get(round.flow_id) || "Fluxo")) || first?.caption.trim() || `${first?.format ?? "Publicação"} sem legenda`}</strong>
              <small>{round.accounts > 1 ? `${number.format(round.accounts)} contas` : username ? `@${username}` : "1 conta"}</small>
            </div>
            <time dateTime={round.starts}>{untilText(round.starts, now)}</time>
          </li>
        );
      })}</ul> : <p className="home-empty" role="status">{waiting || pending ? "Carregando a fila…" : error && !data ? "Não foi possível carregar a fila." : "Nada programado para sair."}</p>}
    </section>
  );
}

export function DashboardRecent({ posts, alerts, accounts, pending, error }: { posts: Post[]; alerts: AccountAlert[]; accounts: Map<string, string>; pending: boolean; error: boolean }) {
  const recent = [
    ...alerts.map((alert) => ({ id: `alert-${alert.id}`, bad: true, date: alert.created_at, title: healthLabels[alert.state], name: alert.username || accounts.get(alert.account_id), to: "/avanca/alertas" })),
    ...posts.filter((post) => post.status === "published" || post.status === "failed").map((post) => ({
      id: `post-${post.id}`, bad: post.status === "failed", date: (post.status === "failed" ? post.scheduled_at : post.published_at) || post.updated_at || post.created_at,
      title: post.status === "published" ? `${post.format} publicado` : `Falha ao publicar ${post.format}`,
      name: accounts.get(post.account_id), to: "/avanca/reels",
    })),
  ].filter((item) => Number.isFinite(Date.parse(item.date))).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 5);
  return (
    <section className="home-card home-recent">
      <div className="home-card-head"><h2><Zap aria-hidden="true" /> Atividade recente</h2><Link to="/avanca/reels">Ver histórico <ArrowRight aria-hidden="true" /></Link></div>
      {recent.length ? <ul className="home-activity">{recent.map((item) => (
        <li key={item.id}><Link to={item.to}>
          <span className={item.bad ? "is-bad" : ""}>{item.bad ? <AlertTriangle aria-hidden="true" /> : <Check aria-hidden="true" />}</span>
          <div><strong>{item.title}</strong><small>{item.name ? `@${item.name}` : "Conta desconectada"}</small></div>
          <time dateTime={item.date}>{agoText(item.date)}</time>
        </Link></li>
      ))}</ul> : <p className="home-empty">{pending ? "Carregando atividade…" : error ? "Não foi possível carregar as publicações." : "Nenhuma atividade recente."}</p>}
    </section>
  );
}
