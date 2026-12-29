import type { FlowInput } from "./flow.ts";
import { isGrade, type VideoGrade } from "./flow-favor.ts";
import { isValidTimeZone, parseSlots, slotInstants } from "./schedule.ts";

/** What can change in a flow that already exists. Only the fields that changed are sent. */
export type FlowEdit = {
  name?: string;
  rhythm?:
    | { schedule: "gap"; gapMinutes: number; batchSize: number; restMinutes: number }
    | { schedule: "slots"; slots: string[]; timeZone: string; batchSize: number; restMinutes: number };
  repeat?: "once" | "loop";
  /** Whether the videos that perform go out more often, and what the person decided for some of them. */
  favor?: { on: boolean; rules: Record<string, VideoGrade> };
  texts?: { caption: string; variations: string[] };
};

const within = (value: unknown, min: number, max: number): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;

/** Checks an edit with the rules of a new flow and gives the changes ig_edit_flow applies. */
export function flowChanges(edit: FlowEdit | null | undefined) {
  if (!edit || typeof edit !== "object") throw new Error("invalid_flow");
  const changes: { name?: string; settings: Partial<FlowInput> } = { settings: {} };
  if (edit.name !== undefined) {
    const name = typeof edit.name === "string" ? edit.name.trim() : "";
    if (!name || name.length > 120) throw new Error("invalid_flow");
    changes.name = name;
  }
  if (edit.rhythm !== undefined) {
    const { rhythm } = edit;
    if (!Number.isInteger(rhythm?.batchSize) || !within(rhythm.batchSize, 1, 500) || !within(rhythm.restMinutes, 0, 10080))
      throw new Error("invalid_campaign");
    const pause = { batchSize: rhythm.batchSize, restMinutes: rhythm.restMinutes };
    if (rhythm.schedule === "slots") {
      parseSlots(rhythm.slots);
      if (!isValidTimeZone(rhythm.timeZone)) throw new Error("invalid_timezone");
      Object.assign(changes.settings, { schedule: "slots", slots: [...rhythm.slots].sort(), timeZone: rhythm.timeZone, gapMinutes: 3, ...pause });
    } else if (rhythm.schedule === "gap") {
      if (!within(rhythm.gapMinutes, 3, 525600)) throw new Error("invalid_gap");
      Object.assign(changes.settings, { schedule: "gap", gapMinutes: rhythm.gapMinutes, ...pause });
    } else throw new Error("invalid_schedule");
  }
  if (edit.repeat !== undefined) {
    if (!["once", "loop"].includes(edit.repeat)) throw new Error("invalid_campaign");
    changes.settings.repeat = edit.repeat;
  }
  if (edit.favor !== undefined) {
    const { on, rules } = edit.favor ?? {};
    if (typeof on !== "boolean" || !rules || typeof rules !== "object" || Array.isArray(rules) ||
      Object.keys(rules).length > 5000 || !Object.values(rules).every(isGrade)) throw new Error("invalid_campaign");
    Object.assign(changes.settings, { favor: on, favorRules: rules });
  }
  if (edit.texts !== undefined) {
    const { caption, variations } = edit.texts ?? {};
    if (typeof caption !== "string" || caption.length > 2200 || !Array.isArray(variations) || variations.length > 100 ||
      variations.some((text) => typeof text !== "string" || text.length > 2200)) throw new Error("invalid_caption");
    changes.settings.caption = caption;
    changes.settings.variations = variations.map((text) => text.trim()).filter(Boolean);
  }
  if (changes.name === undefined && !Object.keys(changes.settings).length) throw new Error("invalid_flow");
  return changes;
}

const MINUTE = 60_000;
/** The first posts in a rhythm, as ig_retime_flow plans them, to show before saving. */
export function firstPosts(
  rhythm: NonNullable<FlowEdit["rhythm"]>,
  accounts: { last_base: string | null; next_base: string | null }[],
  startAt: string | null,
  now = Date.now(),
) {
  const opens = startAt ? Date.parse(startAt) : 0;
  if (rhythm.schedule === "slots") return slotInstants(1, Math.max(now + 1000, opens), parseSlots(rhythm.slots), rhythm.timeZone);
  return accounts.filter((account) => account.next_base).map((account) => Math.max(now + MINUTE, opens,
    account.last_base ? Date.parse(account.last_base) + rhythm.gapMinutes * MINUTE : Date.parse(account.next_base!)))
    .sort((a, b) => a - b);
}
