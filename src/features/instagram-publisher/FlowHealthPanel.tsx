import { useState } from "react";
import { Link } from "react-router-dom";
import type { Flow } from "./flows-api";
import { flowHealth, flowMoment, type FlowAccountHealth, type FlowProblem } from "./flow-health";
import "./flow-health.css";

const NAMES = 6;

function Problem({ problem }: { problem: FlowProblem }) {
  const [all, setAll] = useState(false);
  const shown = all ? problem.accounts : problem.accounts.slice(0, NAMES);
  const hidden = problem.accounts.length - shown.length;
  return (
    <li className={problem.automatic ? "fh-problem is-automatic" : "fh-problem"}>
      <div>
        <strong>{problem.title}</strong>
        <p>{problem.help}</p>
        <p className="fh-names">
          {shown.map((account) => account.name).join(", ")}
          {(hidden > 0 || all) && (
            <button type="button" onClick={() => setAll(!all)}>{all ? "mostrar menos" : `e mais ${hidden}`}</button>
          )}
        </p>
      </div>
      {problem.action && <Link to={problem.action.to}>{problem.action.label}</Link>}
    </li>
  );
}

type Props = {
  flow: Flow;
  rows?: FlowAccountHealth[];
  accounts: { id: string; username: string }[];
  checkedAt?: string;
  failed?: boolean;
  onRetry?: () => void;
  /** For the dashboard: one line, with or without the list of what needs the person. */
  compact?: "line" | "problems";
};

export function FlowHealthPanel({ flow, rows, accounts, checkedAt, failed, onRetry, compact }: Props) {
  const label = `Saúde do fluxo ${flow.name || "sem nome"}`;
  if (!rows) {
    return (
      <section className="fh-panel" aria-label={label}>
        <p className="fh-note" role="status">
          {failed ? "Não foi possível verificar a saúde deste fluxo agora. " : "Verificando a saúde do fluxo…"}
          {failed && onRetry && <button type="button" onClick={onRetry}>Tentar novamente</button>}
        </p>
      </section>
    );
  }
  const zone = flow.settings.schedule === "slots" ? flow.settings.timeZone : undefined;
  const now = Date.now();
  const health = flowHealth(flow, rows, new Map(accounts.map((account) => [account.id, account.username])), now);
  const { round, next } = health;
  const nextText = !next ? "—" : Date.parse(next) <= now ? "saindo agora" : flowMoment(next, zone, now);
  const roundText = round && `${round.posted.toLocaleString("pt-BR")} de ${round.expected.toLocaleString("pt-BR")} contas`;
  const lastAt = rows.map((row) => row.last_at).filter((at): at is string => !!at)
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

  if (compact) {
    return (
      <section className={`fh-brief is-${health.tone}`} aria-label={label}>
        <p className="fh-line" title={checkedAt && `Verificado às ${new Date(checkedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`}>
          <span className="fh-dot" aria-hidden="true" />
          <strong>{health.title}</strong>
          <span>{health.ready === health.total ? health.total : `${health.ready} de ${health.total}`} {health.total === 1 ? "conta pronta" : "contas prontas"}</span>
          {round && <span>{round.running ? "Rodada" : "Última rodada"} {flowMoment(round.at, zone, now)}: {roundText}{round.running ? " até agora" : ""}</span>}
          {next && <span>Próxima {nextText}</span>}
        </p>
        {compact === "problems" && health.problems.length > 0 && (
          <ul className="fh-problems">{health.problems.map((problem) => <Problem key={problem.kind} problem={problem} />)}</ul>
        )}
      </section>
    );
  }
  return (
    <section className={`fh-panel is-${health.tone}`} aria-label={label}>
      <header>
        <span className="fh-dot" aria-hidden="true" />
        <strong>{health.title}</strong>
        {checkedAt && <span className="fh-checked">Verificado às {new Date(checkedAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}</span>}
      </header>
      <dl className="fh-facts">
        <div><dt>Contas prontas</dt><dd>{health.ready} de {health.total}</dd></div>
        <div>
          <dt>{round?.running ? "Rodada em andamento" : round ? "Última rodada" : "Última postagem"}</dt>
          <dd>{round ? flowMoment(round.at, zone, now) : lastAt ? flowMoment(lastAt, zone, now) : "ainda não houve"}</dd>
          {roundText && <dd className="fh-sub">{roundText} {round.running ? "já postaram" : "postaram"}</dd>}
        </div>
        <div><dt>Próxima postagem</dt><dd>{nextText}</dd></div>
        <div>
          <dt>Últimas 24 horas</dt>
          <dd>{health.postedDay.toLocaleString("pt-BR")} publicados</dd>
          <dd className="fh-sub">{health.failedDay ? `${health.failedDay.toLocaleString("pt-BR")} sem confirmação ou com falha` : "nenhuma falha"}</dd>
        </div>
      </dl>
      {health.problems.length > 0 && (
        <ul className="fh-problems">{health.problems.map((problem) => <Problem key={problem.kind} problem={problem} />)}</ul>
      )}
      {health.fresh > 0 && health.tone !== "paused" && (
        <p className="fh-note">
          {health.fresh === 1 ? "1 conta nova ainda não postou neste fluxo e já tem vídeos na fila." : `${health.fresh} contas novas ainda não postaram neste fluxo e já têm vídeos na fila.`}
        </p>
      )}
    </section>
  );
}
