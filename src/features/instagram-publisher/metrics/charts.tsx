import { useCallback, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { compact, number } from "./format";

// Gráficos em SVG, sem biblioteca. Uma cor para a série em foco e cinza para a
// de comparação; o valor sempre pode ser lido também em tabela.

export type ChartSeries = { name: string; values: (number | null)[]; muted?: boolean };

/** Largura real do elemento; onde não há ResizeObserver fica o valor inicial. */
function useWidth(fallback: number) {
  const [width, setWidth] = useState(fallback);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((node: HTMLDivElement | null) => {
    observer.current?.disconnect();
    if (!node || typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width > 0) setWidth(entry.contentRect.width);
    });
    observer.current.observe(node);
  }, []);
  return [ref, width] as const;
}

function niceStep(range: number, ticks: number) {
  const raw = range / ticks || 1;
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].find((candidate) => candidate * power >= raw)! * power;
  return Math.max(1, Math.ceil(step));
}

function scaleFor(values: number[], baseline: "zero" | "auto") {
  let min = baseline === "zero" || !values.length ? 0 : Math.min(...values);
  let max = values.length ? Math.max(...values) : 1;
  if (baseline === "auto") {
    const padding = Math.max(1, (max - min) * 0.15);
    min = Math.max(0, min - padding);
    max += padding;
  }
  const step = niceStep(max - min || 1, 4);
  min = Math.floor(min / step) * step;
  max = Math.max(min + step, Math.ceil(max / step) * step);
  const ticks: number[] = [];
  for (let value = min; value <= max + step / 2; value += step) ticks.push(value);
  return { min, max, ticks };
}

export function TrendChart({ labels, titles, series, label, baseline = "zero", height = 220 }: {
  labels: string[];
  /** Nome longo de cada ponto, para a leitura e a tabela. */
  titles: string[];
  series: ChartSeries[];
  label: string;
  baseline?: "zero" | "auto";
  height?: number;
}) {
  const [ref, width] = useWidth(640);
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const count = labels.length;
  const all = series.flatMap((item) => item.values).filter((value): value is number => value !== null);
  const { min, max, ticks } = scaleFor(all, baseline);
  // A margem acompanha o maior número do eixo, para "32,5 mil" não ser cortado.
  const left = Math.max(34, Math.max(...ticks.map((tick) => compact(tick).length)) * 6.5 + 12);
  const right = 14;
  const top = 10;
  const bottom = 24;
  const plotWidth = Math.max(1, width - left - right);
  const plotHeight = height - top - bottom;
  const x = (index: number) => left + (count < 2 ? plotWidth / 2 : (index / (count - 1)) * plotWidth);
  const y = (value: number) => top + plotHeight - ((value - min) / (max - min)) * plotHeight;
  const every = Math.max(1, Math.ceil(count / Math.max(1, Math.floor(plotWidth / 58))));
  const current = active !== null && active < count ? active : null;

  // Trechos contínuos: um dado ausente abre um buraco na linha em vez de virar zero.
  const segments = (values: (number | null)[]) => {
    const result: [number, number][][] = [];
    let open: [number, number][] = [];
    values.forEach((value, index) => {
      if (value === null) {
        if (open.length) result.push(open);
        open = [];
      } else open.push([x(index), y(value)]);
    });
    if (open.length) result.push(open);
    return result;
  };
  const path = (points: [number, number][]) =>
    points.map(([px, py], index) => `${index ? "L" : "M"}${px.toFixed(1)} ${py.toFixed(1)}`).join(" ");

  function move(event: PointerEvent<SVGSVGElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    // The page may be scaled on large screens: go from screen pixels to the drawing's.
    const position = (event.clientX - box.left) * (box.width ? width / box.width : 1) - left;
    const index = count < 2 ? 0 : Math.round((position / plotWidth) * (count - 1));
    setActive(Math.max(0, Math.min(count - 1, index)));
  }

  function key(event: KeyboardEvent) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const step = event.key === "ArrowRight" ? 1 : -1;
    setActive((index) => Math.max(0, Math.min(count - 1, index === null ? count - 1 : index + step)));
  }

  return (
    <div className="mx-chart">
      {series.length > 1 && (
        <ul className="mx-legend">
          {series.map((item) => (
            <li key={item.name}>
              <i className={item.muted ? "is-muted" : ""} aria-hidden="true" />
              {item.name}
            </li>
          ))}
        </ul>
      )}
      <div
        ref={ref}
        className="mx-chart-plot"
        role="group"
        aria-label={`${label}. Use as setas para ler os valores.`}
        tabIndex={0}
        onKeyDown={key}
        onBlur={() => setActive(null)}
      >
        <svg width={width} height={height} aria-hidden="true" onPointerMove={move} onPointerLeave={() => setActive(null)}>
          {ticks.map((tick) => (
            <g key={tick}>
              <line className="mx-grid" x1={left} x2={width - right} y1={y(tick)} y2={y(tick)} />
              <text className="mx-axis" x={left - 8} y={y(tick) + 3.5} textAnchor="end">{compact(tick)}</text>
            </g>
          ))}
          {labels.map((text, index) =>
            (count - 1 - index) % every === 0 && (
              <text
                key={`${text}-${index}`}
                className="mx-axis"
                x={x(index)}
                y={height - 6}
                textAnchor={count < 2 ? "middle" : index === 0 ? "start" : index === count - 1 ? "end" : "middle"}
              >
                {text}
              </text>
            )
          )}
          {[...series].reverse().map((item) => (
            <g key={item.name} className={item.muted ? "mx-series is-muted" : "mx-series"}>
              {segments(item.values).map((points, index) => (
                <g key={index}>
                  {!item.muted && baseline === "zero" && points.length > 1 && (
                    <path
                      className="mx-area"
                      d={`${path(points)} L${points[points.length - 1][0]} ${y(min)} L${points[0][0]} ${y(min)} Z`}
                    />
                  )}
                  {points.length > 1
                    ? <path className="mx-line" d={path(points)} />
                    : <circle className="mx-dot" cx={points[0][0]} cy={points[0][1]} r={4} />}
                </g>
              ))}
            </g>
          ))}
          {current !== null && (
            <g>
              <line className="mx-crosshair" x1={x(current)} x2={x(current)} y1={top} y2={top + plotHeight} />
              {series.map((item) => {
                const value = item.values[current];
                return value === null || value === undefined ? null : (
                  <circle
                    key={item.name}
                    className={item.muted ? "mx-dot is-muted" : "mx-dot"}
                    cx={x(current)}
                    cy={y(value)}
                    r={4.5}
                  />
                );
              })}
            </g>
          )}
        </svg>
        {current !== null && (
          <div
            className="mx-tooltip"
            role="status"
            style={x(current) > width / 2 ? { right: width - x(current) + 10 } : { left: x(current) + 10 }}
          >
            <small>{titles[current]}</small>
            {series.map((item) => (
              <p key={item.name}>
                <i className={item.muted ? "is-muted" : ""} aria-hidden="true" />
                <strong>{item.values[current] === null ? "—" : number(item.values[current]!)}</strong>
                <span>{item.name}</span>
              </p>
            ))}
          </div>
        )}
      </div>
      <button type="button" className="mx-link" aria-expanded={showTable} onClick={() => setShowTable(!showTable)}>
        {showTable ? "Ocultar tabela" : "Ver como tabela"}
      </button>
      {showTable && (
        <div className="mx-scroll mx-chart-table">
          <table className="mx-table">
            <thead>
              <tr>
                <th>Data</th>
                {series.map((item) => <th key={item.name} className="is-number">{item.name}</th>)}
              </tr>
            </thead>
            <tbody>
              {titles.map((title, index) => (
                <tr key={`${title}-${index}`}>
                  <td>{title}</td>
                  {series.map((item) => (
                    <td key={item.name} className="is-number">
                      {item.values[index] === null ? "—" : number(item.values[index]!)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Linha pequena de tendência dentro de um indicador; o número ao lado é a informação. */
export function Sparkline({ values }: { values: (number | null)[] }) {
  const known = values.map((value) => value ?? 0);
  if (known.length < 2 || !known.some((value) => value > 0)) return null;
  const max = Math.max(...known);
  const d = known
    .map((value, index) => `${index ? "L" : "M"}${((index / (known.length - 1)) * 100).toFixed(1)} ${(22 - (value / max) * 20).toFixed(1)}`)
    .join(" ");
  return (
    <svg className="mx-spark" viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
      <path d={d} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
