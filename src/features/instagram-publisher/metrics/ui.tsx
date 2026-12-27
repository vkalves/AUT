import { useState, type ReactNode } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, Minus } from "lucide-react";
import type { Change } from "./calc";
import { percent, percentPoints, safeLink, signed } from "./format";

export function DeltaChip({ change, title, points }: {
  change: Change | null;
  title: string;
  /** O indicador já é uma taxa: mostra a diferença em pontos percentuais. */
  points?: boolean;
}) {
  if (!change) return null;
  const relative = points ? change.delta : change.ratio;
  // O que aparece como 0 não ganha seta de alta ou queda.
  const flat = relative === null ? change.delta === 0 : Math.round(relative * 1000) === 0;
  const direction = flat ? "flat" : change.delta > 0 ? "up" : "down";
  const Icon = direction === "up" ? ArrowUp : direction === "down" ? ArrowDown : Minus;
  const text = points
    ? percentPoints(Math.abs(change.delta))
    : change.ratio === null ? signed(change.delta) : percent(Math.abs(change.ratio));
  const spoken = direction === "up" ? "alta de" : direction === "down" ? "queda de" : "sem mudança,";
  return (
    <em className={`mx-delta is-${direction}`} title={title} aria-label={`${spoken} ${text}. ${title}`}>
      <Icon aria-hidden="true" />
      {text}
    </em>
  );
}

export function Kpi({ label, value, hint, title, change, changeTitle, changeInPoints, testId, children }: {
  label: string;
  value: string;
  hint?: string;
  title?: string;
  change?: Change | null;
  changeTitle?: string;
  changeInPoints?: boolean;
  testId?: string;
  children?: ReactNode;
}) {
  return (
    <div className="mx-kpi" data-testid={testId} title={title}>
      <span>{label}</span>
      <div className="mx-kpi-value">
        <strong>{value}</strong>
        <DeltaChip change={change ?? null} title={changeTitle ?? ""} points={changeInPoints} />
      </div>
      {hint && <small>{hint}</small>}
      {children}
    </div>
  );
}

export function Panel({ title, description, actions, children, testId, label }: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
  label?: string;
}) {
  return (
    <section className="mx-panel" data-testid={testId} aria-label={label ?? title}>
      <header>
        <div>
          <h2>{title}</h2>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="mx-panel-actions">{actions}</div>}
      </header>
      {children}
    </section>
  );
}

export function Avatar({ url, name, size = 28 }: { url?: string | null; name: string; size?: number }) {
  const [failed, setFailed] = useState<string | null>(null);
  const safe = safeLink(url);
  const style = { width: size, height: size };
  return safe && failed !== safe
    ? (
      <img
        className="mx-avatar"
        style={style}
        src={safe}
        alt=""
        aria-hidden="true"
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(safe)}
      />
    )
    : <span className="mx-avatar" style={style} aria-hidden="true">{name.replace(/^@/, "").slice(0, 2).toUpperCase()}</span>;
}

export type SortState<K extends string> = { key: K; ascending: boolean };

export function SortHeader<K extends string>({ column, sort, onSort, numeric, children }: {
  column: K;
  sort: SortState<K>;
  onSort: (next: SortState<K>) => void;
  numeric?: boolean;
  children: ReactNode;
}) {
  const selected = sort.key === column;
  const Icon = !selected ? ArrowUpDown : sort.ascending ? ArrowUp : ArrowDown;
  return (
    <th className={numeric ? "is-number" : undefined} aria-sort={selected ? (sort.ascending ? "ascending" : "descending") : undefined}>
      <button
        type="button"
        className={selected ? "mx-sort is-active" : "mx-sort"}
        onClick={() => onSort({ key: column, ascending: selected ? !sort.ascending : false })}
      >
        {children}
        <Icon aria-hidden="true" />
      </button>
    </th>
  );
}
