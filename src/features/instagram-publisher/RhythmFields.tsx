import { Plus, X } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BestHours } from "./BestHours";
import type { RhythmState } from "./flow-rhythm";

export const selectField =
  "h-8 rounded-[8px] border border-border bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";
const PRESETS = [["15m", 15, 1], ["30m", 30, 1], ["1h", 1, 60], ["2h", 2, 60], ["4h", 4, 60], ["6h", 6, 60], ["12h", 12, 60]] as const;

/** Interval or fixed times. `id` separates the fields when two of these are on the screen. */
export function RhythmFields({ rhythm, accountIds, preview, id = "flow" }: { rhythm: RhythmState; accountIds: string[]; preview?: string; id?: string }) {
  const { mode, gap, unit, slots, slotTime, timeZone, zones, warning, change, addSlot, removeSlot } = rhythm;
  return (
    <>
      <fieldset className="border-0 p-0 m-0">
        <legend className="ig-section-label mb-1.5">Cadência</legend>
        <div className="ig-segmented-full">
          <button type="button" aria-pressed={mode === "gap"} onClick={() => change({ mode: "gap" })}>Intervalo (GAP)</button>
          <button type="button" aria-pressed={mode === "slots"} onClick={() => change({ mode: "slots" })}>Horários fixos</button>
        </div>
      </fieldset>

      {mode === "gap" ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Label htmlFor={`${id}-gap`} className="text-xs text-muted-foreground">Intervalo entre envios</Label>
            <div className="flex items-center gap-1.5">
              <Input id={`${id}-gap`} type="number" min={unit === 60 ? 0.05 : 3} step="any" value={gap}
                onChange={(e) => change({ gap: Number(e.target.value) })} className="h-8 w-20 text-xs tabular-nums" />
              <select className={selectField} aria-label="Unidade do intervalo" value={unit}
                onChange={(e) => change({ unit: Number(e.target.value) })}>
                <option value={60}>horas</option>
                <option value={1}>minutos</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {PRESETS.map(([label, g, u]) => {
              const active = gap === g && unit === u;
              return (
                <button key={label} type="button" aria-pressed={active} className={`ig-preset-pill ${active ? "is-active" : ""}`}
                  onClick={() => change({ gap: g, unit: u })}>{label}</button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          <BestHours rhythm={rhythm} accountIds={accountIds} />
          <div className="flex flex-wrap items-center gap-1.5">
            {slots.map((slot) => (
              <span key={slot} className="ig-slot-chip">
                <span>{slot}</span>
                <button type="button" aria-label={`Remover horário ${slot}`} onClick={() => removeSlot(slot)}><X size={11} /></button>
              </span>
            ))}
            <div className="inline-flex items-center gap-1">
              <Input type="time" aria-label="Novo horário" value={slotTime} onChange={(e) => change({ slotTime: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key !== "Enter") return;
                  e.preventDefault();
                  addSlot(slotTime);
                }}
                className="h-7 w-28 px-2 text-xs" />
              <button type="button" disabled={!slotTime} onClick={() => addSlot(slotTime)}
                className="ig-preset-pill h-7 inline-flex items-center gap-1"><Plus size={11} /> Adicionar</button>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <div className="flex items-center gap-2">
              <Label htmlFor={`${id}-zone`} className="text-[11px] text-muted-foreground">Fuso</Label>
              <select id={`${id}-zone`} className={`${selectField} max-w-[190px] h-7 text-[11px]`} value={timeZone}
                onChange={(e) => change({ timeZone: e.target.value })}>
                {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </select>
            </div>
            <span aria-live="polite" className="text-[11px] tabular-nums text-muted-foreground">{warning || preview}</span>
          </div>
        </div>
      )}
    </>
  );
}

/** The optional rest after each batch of posts of an account. */
export function RestFields({ rhythm, disabled, id = "flow" }: { rhythm: RhythmState; disabled?: boolean; id?: string }) {
  const { rests, batchSize, restMinutes, change } = rhythm;
  return (
    <>
      <label className="ig-check-row">
        <input type="checkbox" checked={rests} disabled={disabled} onChange={(e) => change({ rests: e.target.checked })} />
        <span>Descansar entre lotes</span>
      </label>
      {rests && (
        <div className="ig-flow-grid pt-1.5 pl-6">
          <div>
            <Label htmlFor={`${id}-batch-size`} className="text-[11px] text-muted-foreground">Publicações por lote, por conta</Label>
            <Input id={`${id}-batch-size`} type="number" min={1} max={500} value={batchSize}
              onChange={(e) => change({ batchSize: Number(e.target.value) })} className="mt-1 h-8 text-xs" />
          </div>
          <div>
            <Label htmlFor={`${id}-rest`} className="text-[11px] text-muted-foreground">Descanso extra entre lotes (minutos)</Label>
            <Input id={`${id}-rest`} type="number" min={0} max={10080} value={restMinutes}
              onChange={(e) => change({ restMinutes: Number(e.target.value) })} className="mt-1 h-8 text-xs" />
          </div>
        </div>
      )}
    </>
  );
}
