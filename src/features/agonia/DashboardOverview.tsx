import { MediaPreview } from "@/features/instagram-publisher/MediaPreview";
import { AlertTriangle, ArrowDownRight, ArrowRight, ArrowUpRight, CalendarClock, Check, Layers, MoreHorizontal, TrendingUp, Zap, type LucideIcon } from "lucide-react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import type { Post } from "@/features/instagram-publisher/model";
import { healthLabels, type AccountAlert } from "@/features/instagram-publisher/monitor";
import type { AnalyticsReport } from "@/features/instagram-publisher/useInstagramAnalytics";

export type DashboardPeriod = "today" | "yesterday" | "7d";
const number = new Intl.NumberFormat("pt-BR");
const compact = new Intl.NumberFormat("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
const monthName = new Intl.DateTimeFormat("pt-BR", { month: "short" });
const clock = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });
const shortDay = (value: number | Date) => `${String(new Date(value).getDate()).padStart(2, "0")} ${monthName.format(value).replace(".", "")}`;
const startOfDay = (value: number | Date) => {
  const date = new Date(value);
  return +new Date(date.getFullYear(), date.getMonth(), date.getDate());
};

export function dashboardWindow(period: DashboardPeriod, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start);
  start.setDate(start.getDate() - (period === "7d" ? 6 : period === "yesterday" ? 1 : 0));
  if (period !== "yesterday") end.setDate(end.getDate() + 1);
  return (value?: string | null) => {
    const time = value ? Date.parse(value) : NaN;
    return time >= +start && time < +end;
  };
}

/** "Hoje · 14:00", "Amanhã · 10:00" ou "12 jan · 10:00". */
export function scheduleLabel(value: string, now = new Date()) {
  const time = new Date(value);
  const days = Math.round((startOfDay(time) - startOfDay(now)) / 86_400_000);
  const day = days === 0 ? "Hoje" : days === 1 ? "Amanhã" : days === -1 ? "Ontem" : shortDay(time);
  return `${day} · ${clock.format(time)}`;
}

/** "agora", "há 12 min", "há 3 h" ou a data. */
export function elapsedLabel(value: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(value)) / 60_000);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  if (minutes < 60 * 24) return `há ${Math.floor(minutes / 60)} h`;
  return shortDay(Date.parse(value));
}

const percent = new Intl.NumberFormat("pt-BR", { minimumFractionDigits: 1, maximumFractionDigits: 1, signDisplay: "exceptZero" });
const variation = (current: number, previous: number) => previous > 0 ? ((current - previous) / previous) * 100 : null;

/**
 * Últimos 7 dias contra os 7 anteriores. Visualizações e curtidas somam os vídeos
 * publicados em cada janela. Devolve null quando não dá para comparar com honestidade:
 * conta sem dados, consulta que não alcança a janela anterior ou janela anterior zerada.
 */
export function weeklyChange(report: AnalyticsReport | undefined, accountIds: string[], posts: Post[], now = new Date()) {
  const at = (back: number) => +new Date(now.getFullYear(), now.getMonth(), now.getDate() - back);
  const [previousStart, currentStart, end] = [at(13), at(6), at(-1)];
  const bucket = (time: number) => time >= currentStart && time < end ? 1 : time >= previousStart && time < currentStart ? 0 : null;

  const publications = [0, 0];
  for (const post of posts) {
    if (post.status !== "published") continue;
    const index = bucket(Date.parse(post.published_at || post.created_at));
    if (index !== null) publications[index]++;
  }

  const totals = { views: [0, 0], likes: [0, 0] };
  const missing = { views: accountIds.length === 0, likes: accountIds.length === 0 };
  const seen = new Set<string>();
  for (const id of accountIds) {
    const account = report?.accounts.find(item => item.account_id === id);
    const reaches = account && !account.unavailable &&
      (account.complete || account.videos.some(video => Date.parse(video.timestamp) < previousStart));
    if (!reaches) {
      missing.views = missing.likes = true;
      continue;
    }
    for (const video of account.videos) {
      const index = bucket(Date.parse(video.timestamp));
      if (index === null || seen.has(video.id)) continue;
      seen.add(video.id);
      for (const key of ["views", "likes"] as const) {
        const value = video[key];
        if (typeof value === "number" && Number.isFinite(value)) totals[key][index] += value;
        else missing[key] = true;
      }
    }
  }

  return {
    views: missing.views ? null : variation(totals.views[1], totals.views[0]),
    likes: missing.likes ? null : variation(totals.likes[1], totals.likes[0]),
    publications: variation(publications[1], publications[0]),
  };
}

function Change({ label, value }: { label: string; value: number | null }) {
  const Arrow = value !== null && value < 0 ? ArrowDownRight : ArrowUpRight;
  return (
    <div>
      <dt>{label}</dt>
      {value === null
        ? <dd className="is-empty" title="Ainda não há dados suficientes nas duas semanas para comparar">—</dd>
        : <dd className={value < 0 ? "is-down" : value > 0 ? "is-up" : ""}>{percent.format(value)}% {value !== 0 && <Arrow aria-hidden="true" />}</dd>}
    </div>
  );
}

export function Metric({ icon: Icon, label, value, note, to, valueLabel, title, tone }: {
  icon: LucideIcon; label: string; value: React.ReactNode; note?: string | null;
  to?: string; valueLabel?: string; title?: string; tone?: "alert";
}) {
  const length = String(value).length;
  const size = length > 7 ? " is-huge" : length > 6 ? " is-long" : "";
  const content = (
    <>
      <span className="home-metric-icon"><Icon aria-hidden="true" /></span>
      <span className="home-metric-label">{label}</span>
      <span className={`home-metric-value${size}`} aria-label={valueLabel} title={title}>{value}</span>
      {note && <span className="home-metric-note">{note}</span>}
    </>
  );
  const className = `home-card home-metric${tone ? ` is-${tone}` : ""}`;
  return to ? <Link to={to} className={className}>{content}</Link> : <div className={className}>{content}</div>;
}

/** Curva que passa por todos os pontos sem inventar picos entre eles. */
function smoothPath(points: number[][]) {
  if (points.length < 2) return "";
  const slopes = points.slice(1).map(([x, y], i) => (y - points[i][1]) / (x - points[i][0]));
  const tangents = points.map((_, i) => {
    const a = slopes[i - 1], b = slopes[i];
    if (a === undefined) return b;
    if (b === undefined) return a;
    return a * b <= 0 ? 0 : (2 * a * b) / (a + b);
  });
  return points.slice(1).reduce((path, [x, y], i) => {
    const [px, py] = points[i];
    const third = (x - px) / 3;
    return `${path} C${px + third} ${py + tangents[i] * third} ${x - third} ${y - tangents[i + 1] * third} ${x} ${y}`;
  }, `M${points[0][0]} ${points[0][1]}`);
}

function axisStep(max: number) {
  const raw = Math.max(1, max / 4);
  const base = 10 ** Math.floor(Math.log10(raw));
  return base * ([1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(factor => factor * base >= raw) ?? 10);
}

export function DashboardViewsChart({ report, accountIds }: { report?: AnalyticsReport; accountIds: string[] }) {
  const groups = new Map<number, number>();
  const includes = dashboardWindow("7d");
  const selectedAccounts = new Set(accountIds);
  const seen = new Set<string>();
  const today = new Date();
  // Numa consulta incompleta, os dias antes do vídeo mais antigo carregado são desconhecidos, não zero.
  let knownSince = +new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6);
  for (const account of report?.accounts ?? []) {
    if (!selectedAccounts.has(account.account_id)) continue;
    if (!account.complete && account.videos.length) {
      const oldest = Math.min(...account.videos.map(video => Date.parse(video.timestamp)).filter(Number.isFinite));
      if (Number.isFinite(oldest)) knownSince = Math.max(knownSince, startOfDay(oldest));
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
      const day = startOfDay(Date.parse(video.timestamp));
      groups.set(day, (groups.get(day) ?? 0) + video.views);
    }
  }

  const days: [number, number][] = [];
  if (groups.size) {
    for (let back = 6; back >= 0; back--) {
      const day = +new Date(today.getFullYear(), today.getMonth(), today.getDate() - back);
      if (day >= knownSince || groups.has(day)) days.push([day, groups.get(day) ?? 0]);
    }
  }
  const step = axisStep(Math.max(0, ...days.map(([, views]) => views)));
  const top = step * 4;
  const x = (index: number) => days.length === 1 ? 50 : (100 * index) / (days.length - 1);
  const points = days.map(([, views], index) => [x(index), 100 - (100 * views) / top]);
  const line = smoothPath(points);

  return (
    <figure className="home-chart">
      <figcaption className="sr-only">Visualizações por data de publicação: totais dos vídeos consultados, publicados nos últimos 7 dias.</figcaption>
        <div className="home-chart-plot">
          <ol className="home-chart-y" aria-hidden="true">{[4, 3, 2, 1, 0].map(tick => <li key={tick}>{points.length || !tick ? compact.format(step * tick) : ""}</li>)}</ol>
          <div className="home-chart-area">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs><linearGradient id="avanca-chart-fill" x2="0" y2="1"><stop stopColor="white" stopOpacity=".2" /><stop offset="1" stopColor="white" stopOpacity="0" /></linearGradient></defs>
              {[0, 25, 50, 75, 100].map(y => <path key={y} className="home-chart-grid" d={`M0 ${y}H100`} />)}
              {line && <>
                <path d={`${line} L${points.at(-1)![0]} 100 L${points[0][0]} 100 Z`} fill="url(#avanca-chart-fill)" />
                <path className="home-chart-line" d={line} />
              </>}
            </svg>
            {points.map(([left, topPercent], i) => (
              <span key={days[i][0]} className={`home-chart-dot${i === points.length - 1 ? " is-last" : ""}`} style={{ left: `${left}%`, top: `${topPercent}%` }} title={`${shortDay(days[i][0])}: ${number.format(days[i][1])} visualizações`} />
            ))}
            {!points.length && <p className="home-chart-empty">Sem visualizações disponíveis para vídeos publicados nesse intervalo.</p>}
          </div>
        </div>
        <ol className="home-chart-x">{points.length
          ? days.map(([day, views], i) => <li key={day} style={{ left: `${x(i)}%` }}><span>{shortDay(day)}</span><strong className="sr-only">{number.format(views)}</strong></li>)
          : Array.from({ length: 7 }, (_, i) => <li key={i} style={{ left: `${(100 * i) / 6}%` }}>{shortDay(+new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i))}</li>)}
        </ol>
    </figure>
  );
}

export function DashboardSchedule({ posts, accounts, pending, error }: { posts: Post[]; accounts: Map<string, string>; pending: boolean; error: boolean }) {
  const copy = async (caption: string) => {
    try {
      await navigator.clipboard.writeText(caption);
      toast.success("Legenda copiada.");
    } catch {
      toast.error("Não foi possível copiar a legenda.");
    }
  };
  return (
    <section className="home-card home-schedule">
      <div className="home-card-head"><h2><CalendarClock aria-hidden="true" /> Próximos agendamentos</h2><Link to="/avanca/scheduled">Ver todos <ArrowRight aria-hidden="true" /></Link></div>
      {posts.length ? <ul className="home-rows">{posts.slice(0, 3).map((post, index) => {
        const cover = post.cover_url || post.media_urls[0];
        const caption = post.caption.trim();
        const title = caption || `${post.format} sem legenda`;
        const when = post.scheduled_at && Number.isFinite(Date.parse(post.scheduled_at)) ? scheduleLabel(post.scheduled_at) : "Horário indisponível";
        return (
          <li key={post.id}>
            <span className="home-thumb">{cover ? <MediaPreview url={cover} label="Capa do agendamento" minimal /> : <img src={`/branding/painel/capa-${index + 1}.png`} alt="" />}</span>
            <div><strong>{title}</strong><small>{when} · {accounts.has(post.account_id) ? `@${accounts.get(post.account_id)}` : post.format}</small></div>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger className="home-more" aria-label={`Opções de ${title}`}><MoreHorizontal aria-hidden="true" /></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem asChild><Link to="/avanca/scheduled">Abrir nos agendamentos</Link></DropdownMenuItem>
                {caption && <DropdownMenuItem onSelect={() => void copy(caption)}>Copiar legenda</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </li>
        );
      })}</ul> : <p className="home-empty" role="status">{pending ? "Carregando agendamentos…" : error ? "Não foi possível carregar os agendamentos." : "Nenhuma publicação na fila."}</p>}
    </section>
  );
}

export function DashboardOverview({ posts, alerts, accounts, report, accountIds, period, periodLabel, pending, error }: { posts: Post[]; alerts: AccountAlert[]; accounts: Map<string, string>; report?: AnalyticsReport; accountIds: string[]; period: DashboardPeriod; periodLabel: string; pending: boolean; error: boolean }) {
  const includes = dashboardWindow(period);
  const created = posts.filter(post => includes(post.created_at)).length;
  const queued = posts.filter(post => (post.status === "scheduled" || post.status === "processing") && includes(post.scheduled_at)).length;
  const published = posts.filter(post => post.status === "published" && includes(post.published_at || post.created_at)).length;
  const change = weeklyChange(report, accountIds, posts);
  const recent = [
    ...alerts.map(alert => {
      const username = accounts.get(alert.account_id) || alert.username?.replace(/^@/, "");
      return { id: `alert-${alert.id}`, date: alert.created_at, icon: AlertTriangle, title: "Alerta de conta gerado", detail: `${username ? `@${username} · ` : ""}${healthLabels[alert.state]}`, to: "/avanca/alertas" };
    }),
    ...posts.filter(post => post.status === "published" || post.status === "failed").map(post => ({
      id: `post-${post.id}`, date: post.published_at || post.updated_at || post.created_at,
      icon: post.status === "published" ? Check : AlertTriangle,
      title: post.status === "published" ? `${post.format} publicado` : `Falha ao publicar ${post.format}`,
      detail: post.caption.trim() || "Sem legenda", to: "/avanca/reels",
    })),
  ].filter(item => Number.isFinite(Date.parse(item.date))).sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 1);
  const count = (value: number) => pending || error ? "—" : number.format(value);
  // Feito, etapa atual (a seguinte à última feita) ou ainda por fazer.
  const steps = [["Criados", created], ["Agendados", queued], ["Publicados", published]] as const;
  const state = (index: number) => {
    if (pending || error) return "";
    if (steps[index][1] > 0) return "is-done";
    return index > 0 && steps[index - 1][1] > 0 ? "is-current" : "";
  };

  return (
    <div className="home-bottom">
      <section className="home-card">
        <div className="home-card-head"><h2><TrendingUp aria-hidden="true" /> Resumo de desempenho</h2></div>
        <p className="home-muted home-sub" title="Visualizações e curtidas dos vídeos publicados nos últimos 7 dias, comparadas com as dos 7 dias antes">Variação em relação aos 7 dias anteriores.</p>
        <dl className="home-changes">
          <Change label="Visualizações" value={change.views} />
          <Change label="Curtidas" value={change.likes} />
          <Change label="Publicações" value={pending || error ? null : change.publications} />
        </dl>
      </section>
      <section className="home-card">
        <div className="home-card-head"><h2><Layers aria-hidden="true" /> Funil de publicação <span className="home-muted">({periodLabel.toLowerCase()})</span></h2></div>
        <ol className="home-steps">
          {steps.map(([label, value], index) => (
            <li key={label} className={state(index)}><span className="home-step-marker">{state(index) === "is-done" && <Check aria-hidden="true" />}</span><span>{label}</span><strong>{count(value)}</strong></li>
          ))}
        </ol>
      </section>
      <section className="home-card">
        <div className="home-card-head"><h2><Zap aria-hidden="true" /> Atividade recente</h2><Link to="/avanca/reels">Ver histórico <ArrowRight aria-hidden="true" /></Link></div>
        {recent.length ? <ul className="home-activity">{recent.map(item => (
          <li key={item.id}><Link to={item.to}><span><item.icon aria-hidden="true" /></span><div><strong>{item.title}</strong><small>{item.detail}</small></div><time dateTime={item.date}>{elapsedLabel(item.date)}</time></Link></li>
        ))}</ul> : <p className="home-empty">{pending ? "Carregando atividade…" : error ? "Não foi possível carregar as publicações." : "Nenhuma atividade recente."}</p>}
      </section>
    </div>
  );
}
