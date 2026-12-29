import { useMemo, useState } from "react";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
import type { FlowEdit } from "../../../supabase/functions/instagram-publisher/flow-edit";
import { isValidTimeZone, parseSlots } from "../../../supabase/functions/instagram-publisher/schedule";

export const SLOT_RULE = "Informe de 1 a 24 horários HH:MM, sem repetir e com pelo menos 3 minutos entre eles.";
const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const longZones = (Intl as typeof Intl & { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf;

/** The state of a rhythm being edited, starting from the settings of a flow. */
function draftOf(settings?: Partial<FlowInput>) {
  const fixed = settings?.schedule === "slots" && !!settings.slots?.length;
  const minutes = settings?.gapMinutes || 60;
  const hours = minutes >= 60 && minutes % 60 === 0;
  const rests = !!settings?.restMinutes && settings.restMinutes > 0 && !!settings.batchSize && settings.batchSize <= 500;
  return {
    mode: fixed ? "slots" as const : "gap" as "gap" | "slots",
    gap: fixed ? 1 : hours ? minutes / 60 : minutes,
    unit: fixed || hours ? 60 : 1,
    slots: fixed ? settings!.slots! : ["09:00", "12:30", "18:00", "21:00"],
    /** Typed but not added yet. */
    slotTime: "",
    timeZone: (fixed && settings!.timeZone) || localZone(),
    rests,
    batchSize: rests ? settings!.batchSize! : 3,
    restMinutes: rests ? settings!.restMinutes! : 20,
  };
}

/** How often a flow posts: a new flow and an existing one use the same controls and rules. */
export function useRhythm(settings?: Partial<FlowInput>) {
  const [draft, setDraft] = useState(() => draftOf(settings));
  const change = (values: Partial<typeof draft>) => setDraft((previous) => ({ ...previous, ...values }));
  const zones = useMemo(
    () => longZones ? [...new Set(["UTC", draft.timeZone, ...longZones("timeZone")])].sort() : [draft.timeZone],
    [draft.timeZone],
  );
  const gapMinutes = draft.gap * draft.unit;
  const badGap = !Number.isFinite(gapMinutes) || gapMinutes < 3;
  let warning = "";
  if (draft.mode === "slots") {
    if (draft.slotTime) warning = "Clique em Adicionar para incluir o horário digitado ou limpe o campo.";
    else try { parseSlots(draft.slots); } catch { warning = SLOT_RULE; }
  }
  const badRest = draft.rests && (!Number.isInteger(draft.batchSize) || draft.batchSize < 1 || draft.batchSize > 500 ||
    !Number.isFinite(draft.restMinutes) || draft.restMinutes < 0 || draft.restMinutes > 10080);
  return {
    ...draft, change, zones, warning,
    load: (from?: Partial<FlowInput>) => setDraft(draftOf(from)),
    invalid: badRest || (draft.mode === "gap" ? badGap : !!warning),
    addSlot(value: string) {
      const slot = value.trim();
      if (slot) change({ slots: [...new Set([...draft.slots, slot])].sort(), slotTime: "" });
    },
    removeSlot: (value: string) => change({ slots: draft.slots.filter((slot) => slot !== value) }),
    /** What is sent to the server, or an error to show. */
    read(): NonNullable<FlowEdit["rhythm"]> {
      const rest = { batchSize: draft.rests ? draft.batchSize : 500, restMinutes: draft.rests ? draft.restMinutes : 0 };
      if (draft.mode === "gap") {
        if (badGap) throw new Error("O intervalo mínimo é de 3 minutos.");
        return { schedule: "gap", gapMinutes, ...rest };
      }
      if (warning) throw new Error(warning);
      if (!isValidTimeZone(draft.timeZone)) throw new Error("Escolha um fuso horário válido.");
      return { schedule: "slots", slots: [...draft.slots].sort(), timeZone: draft.timeZone, ...rest };
    },
  };
}
export type RhythmState = ReturnType<typeof useRhythm>;
