import { describe, expect, it } from "vitest";
import { firstPosts, flowChanges } from "../../../supabase/functions/instagram-publisher/flow-edit";
import { queueSpan, rhythmLabel, rhythmOf } from "./flow-summary";
import type { FlowInput } from "../../../supabase/functions/instagram-publisher/flow";

const NOW = Date.parse("2026-12-29T12:00:00Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const cfg = (extra: Partial<FlowInput>) => ({ gapMinutes: 60, batchSize: 500, restMinutes: 0, ...extra }) as FlowInput;

describe("the first post after changing the rhythm", () => {
  it("counts the interval from the last post of each account, never in the past", () => {
    const rows = [{ last_base: at(-30), next_base: at(30) }, { last_base: at(-600), next_base: at(30) }, { last_base: at(-10), next_base: null }];
    expect(firstPosts({ schedule: "gap", gapMinutes: 120, batchSize: 500, restMinutes: 0 }, rows, null, NOW)).toEqual([NOW + 60_000, NOW + 90 * 60_000]);
  });
  it("uses the next fixed time, or the start of the flow", () => {
    const slots = { schedule: "slots" as const, slots: ["09:00", "18:00"], timeZone: "UTC", batchSize: 500, restMinutes: 0 };
    expect(firstPosts(slots, [], null, NOW)[0]).toBe(Date.parse("2026-12-29T18:00:00Z"));
    expect(firstPosts(slots, [], "2027-01-02T10:00:00Z", NOW)[0]).toBe(Date.parse("2027-01-02T18:00:00Z"));
  });
});

describe("what a change of the flow sends to the database", () => {
  it("sends only the known settings", () => {
    expect(flowChanges({ name: " A ", repeat: "loop", accountIds: ["x"] } as never)).toEqual({ name: "A", settings: { repeat: "loop" } });
  });
  it.each([null, [], "x", {}, { repeat: "sempre" }, { texts: { caption: 1, variations: [] } }, { rhythm: { schedule: "gap" } }])("refuses %j", (value) => {
    expect(() => flowChanges(value as never)).toThrow();
  });
});

describe("the summary of a flow", () => {
  it.each([
    [cfg({ gapMinutes: 180 }), "a cada 3 h"], [cfg({ gapMinutes: 45 }), "a cada 45 min"], [cfg({ gapMinutes: 90 }), "a cada 1 h 30 min"],
    [cfg({ schedule: "slots", slots: ["09:00"] }), "todo dia às 09:00"], [cfg({ schedule: "slots", slots: ["09:00", "18:00"] }), "às 09:00 e 18:00"],
    [cfg({ schedule: "slots", slots: Array(8).fill("09:00") }), "8 horários por dia"],
  ])("says the rhythm in words", (settings, text) => expect(rhythmLabel(settings)).toBe(text));
  it("reads old flows, without a rest or a schedule", () => {
    expect(rhythmOf({ gapMinutes: 30 } as FlowInput)).toEqual({ schedule: "gap", gapMinutes: 30, batchSize: 500, restMinutes: 0 });
  });
  it("estimates when the queue ends", () => {
    expect(queueSpan(cfg({ gapMinutes: 60 }), [{ pending: 3, next_base: at(60) }, { pending: 0, next_base: null }], NOW)).toEqual({ next: Date.parse(at(240)), end: Date.parse(at(180)) });
    expect(queueSpan(cfg({}), [], NOW)).toBeNull();
  });
});
