import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";
import type { FlowEdit } from "../../../supabase/functions/instagram-publisher/flow-edit";
import type { FlowAccountHealth } from "./flow-health";
import type { Flow } from "./flows-api";

const MINUTE = 60_000;
export const count = (value: number, one: string, many: string) => `${value.toLocaleString("pt-BR")} ${value === 1 ? one : many}`;

/** Media and accounts can join while the flow was not cancelled. */
export const receives = (flow: Pick<Flow, "state">) => (flow.state ?? "active") !== "stopped";
/** Something can still go out, so there is something to change. */
export const editable = (flow: Pick<Flow, "state">) => ["active", "paused"].includes(flow.state ?? "active");

/** Why the robot stopped the flow by itself, and what brings it back. */
export function stoppedReason(flow: Pick<Flow, "state" | "last_error">) {
  if (!flow.last_error) return null;
  if (flow.last_error === "no_available_accounts")
    return "O robô parou porque nenhuma conta consegue postar. Reconecte uma delas ou adicione outra, e ele volta sozinho.";
  if (flow.last_error === "no_available_media")
    return "O robô parou porque acabaram as mídias que podem ser postadas. Adicione novas, e ele volta sozinho.";
  if (flow.last_error === "account_suspended")
    return "O fluxo parou quando a administração suspendeu seu acesso. Confira os horários e retome quando quiser.";
  return "O robô não conseguiu preparar o próximo ciclo. Confira os horários em Editar e retome o fluxo.";
}

export function rhythmLabel({ schedule, slots, gapMinutes }: Pick<FlowInput, "schedule" | "slots" | "gapMinutes">) {
  if (schedule === "slots" && slots?.length)
    return slots.length > 6 ? `${slots.length} horários por dia` : slots.length === 1 ? `todo dia às ${slots[0]}` : `às ${slots.slice(0, -1).join(", ")} e ${slots[slots.length - 1]}`;
  const hours = Math.floor(gapMinutes / 60), minutes = Math.round((gapMinutes % 60) * 10) / 10;
  return `a cada ${[hours ? `${hours} h` : "", minutes ? `${minutes.toLocaleString("pt-BR")} min` : ""].filter(Boolean).join(" ")}`;
}

/** The rhythm a flow has now, in the form it is edited. */
export function rhythmOf(cfg: FlowInput): NonNullable<FlowEdit["rhythm"]> {
  const rests = !!cfg.restMinutes && !!cfg.batchSize && cfg.batchSize <= 500;
  const rest = { batchSize: rests ? cfg.batchSize! : 500, restMinutes: rests ? cfg.restMinutes! : 0 };
  return cfg.schedule === "slots" && cfg.slots?.length
    ? { schedule: "slots", slots: [...cfg.slots].sort(), timeZone: cfg.timeZone ?? "", ...rest }
    : { schedule: "gap", gapMinutes: cfg.gapMinutes, ...rest };
}

/** About when the queue of a flow ends: `next`, the first free time; `end`, the last post. */
export function queueSpan(cfg: FlowInput, rows: Pick<FlowAccountHealth, "pending" | "next_base">[] = [], now = Date.now()) {
  const step = (cfg.schedule === "slots" && cfg.slots?.length ? 1440 / cfg.slots.length : Math.max(3, cfg.gapMinutes)) * MINUTE;
  const batch = cfg.batchSize || 500, rest = (cfg.restMinutes || 0) * MINUTE;
  const free: number[] = [], last: number[] = [];
  for (const row of rows) {
    if (!row.pending || !row.next_base) continue;
    const from = Math.max(now, Date.parse(row.next_base));
    const wait = (posts: number) => from + posts * step + Math.floor(posts / batch) * rest;
    free.push(wait(row.pending));
    last.push(wait(row.pending - 1));
  }
  return free.length ? { next: Math.min(...free), end: Math.max(...last) } : null;
}
