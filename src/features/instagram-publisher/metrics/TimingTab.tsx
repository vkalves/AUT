import { useState } from "react";
import type { VideoMetric } from "../../../../supabase/functions/instagram-publisher/analytics";
import {
  bestSlots,
  HOUR_BLOCK,
  hourRange,
  postingHeatmap,
  WEEKDAY_NAMES,
  WEEKDAYS,
  type Slot,
} from "./calc";
import { number } from "./format";
import { Panel } from "./ui";

const describe = (slot: Slot) =>
  `${WEEKDAY_NAMES[slot.weekday]}, ${hourRange(slot.block)}: ` +
  (slot.typical === null
    ? "sem vídeos"
    : `mediana de ${number(Math.round(slot.typical))} visualizações em ${slot.posts} ${slot.posts === 1 ? "vídeo" : "vídeos"}`);

export function TimingTab({ videos, timezone }: { videos: VideoMetric[]; timezone: string }) {
  const [focus, setFocus] = useState<Slot | null>(null);
  const { grid, weekdays, sample } = postingHeatmap(videos, timezone);
  if (!sample) {
    return (
      <Panel title="Melhores horários">
        <p className="mx-empty">Ainda não há vídeos com visualizações neste período e filtro.</p>
      </Panel>
    );
  }
  const best = bestSlots(grid);
  const max = Math.max(1, ...grid.flat().map((slot) => slot.typical ?? 0));
  const maxDay = Math.max(1, ...weekdays.map((day) => day.typical ?? 0));

  return (
    <>
      <Panel
        title="Quando seus vídeos vão melhor"
        description={`Mediana de visualizações por dia e hora de publicação (fuso ${timezone}), com ${number(sample)} vídeos. Quanto mais claro, melhor.`}
      >
        <div className="mx-scroll">
          <div className="mx-heatmap" role="group" aria-label="Mapa de horários de publicação">
            <span />
            {Array.from({ length: 24 / HOUR_BLOCK }, (_, block) => (
              <span key={block} className="mx-heat-hour">{block * HOUR_BLOCK}h</span>
            ))}
            {grid.map((row, weekday) => (
              <div key={weekday} className="mx-heat-row">
                <span className="mx-heat-day">{WEEKDAYS[weekday]}</span>
                {row.map((slot) => (
                  <button
                    key={slot.block}
                    type="button"
                    className={slot.typical === null ? "mx-heat-cell is-empty" : "mx-heat-cell"}
                    style={slot.typical === null ? undefined : { backgroundColor: `rgba(255,255,255,${0.14 + 0.82 * (slot.typical / max)})` }}
                    aria-label={describe(slot)}
                    title={describe(slot)}
                    onFocus={() => setFocus(slot)}
                    onPointerEnter={() => setFocus(slot)}
                  />
                ))}
              </div>
            ))}
          </div>
        </div>
        <p className="mx-note" role="status">{focus ? describe(focus) : "Passe o mouse ou toque em um quadrado para ver os números."}</p>
      </Panel>

      <div className="mx-columns">
        <Panel title="Horários recomendados" description="Faixas com pelo menos 2 vídeos, da maior mediana para a menor.">
          {best.length ? (
            <ol className="mx-ranking">
              {best.map((slot, index) => (
                <li key={`${slot.weekday}-${slot.block}`}>
                  <span className="mx-position">{index + 1}º</span>
                  <div>
                    <strong>{WEEKDAY_NAMES[slot.weekday]}, {hourRange(slot.block)}</strong>
                    <small>{slot.posts} vídeos publicados</small>
                  </div>
                  <b>{number(Math.round(slot.typical!))} vis.</b>
                </li>
              ))}
            </ol>
          ) : <p className="mx-empty">Falta amostra: nenhum horário tem 2 vídeos ainda.</p>}
        </Panel>

        <Panel title="Por dia da semana" description="Mediana de visualizações por vídeo.">
          <ul className="mx-bars">
            {weekdays.map((day) => (
              <li key={day.weekday}>
                <span>{WEEKDAYS[day.weekday]}</span>
                <div aria-hidden="true">
                  <i style={{ width: `${day.typical ? Math.max(2, (day.typical / maxDay) * 100) : 0}%` }} />
                </div>
                <b>{day.typical === null ? "—" : number(Math.round(day.typical))}</b>
                <small>{day.posts} {day.posts === 1 ? "vídeo" : "vídeos"}</small>
              </li>
            ))}
          </ul>
        </Panel>
      </div>
    </>
  );
}
