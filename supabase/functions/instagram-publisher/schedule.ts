const SLOT = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function parseSlots(slots: string[]) {
  if (!Array.isArray(slots) || slots.length < 1 || slots.length > 24)
    throw new Error("invalid_slots");
  const minutes = slots.map((slot) => {
    const match = typeof slot === "string" && SLOT.exec(slot);
    if (!match) throw new Error("invalid_slots");
    return Number(match[1]) * 60 + Number(match[2]);
  });
  const unique = [...new Set(minutes)].sort((a, b) => a - b);
  if (unique.length !== slots.length) throw new Error("invalid_slots");
  for (let i = 0; i < unique.length; i++) {
    const next = i + 1 < unique.length ? unique[i + 1] : unique[0] + 1440;
    if (next - unique[i] < 3) throw new Error("invalid_slots");
  }
  return unique;
}

export function isValidTimeZone(timeZone: string) {
  // Newer Intl versions allow "+03:00", but PostgreSQL can interpret it
  // with the opposite sign during recovery. Use named zones in both paths.
  if (typeof timeZone !== "string" || timeZone.length > 80 || !/^[A-Za-z]/.test(timeZone)) return false;
  try {
    Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
}

// Large campaigns use the same zone thousands of times. Retain one formatter
// instead of rebuilding ICU data for every candidate on every account.
let lastZone: { name: string; formatter: Intl.DateTimeFormat } | undefined;
function zonedParts(ms: number, timeZone: string) {
  if (lastZone?.name !== timeZone) {
    const formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    lastZone = { name: timeZone, formatter };
  }
  const parts = lastZone.formatter.formatToParts(ms);
  const get = (type: string) =>
    Number(parts.find((part) => part.type === type)?.value);
  const hour = get("hour") === 24 ? 0 : get("hour");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour,
    minute: get("minute"),
    second: get("second"),
  };
}

const DAY = 86_400_000;
const MINUTE = 60_000;

function calendarDate(year: number, month: number, day: number) {
  const local = new Date(Date.UTC(year, month - 1, day));
  // Date.UTC and Date.parse silently normalize e.g. February 31 into March.
  return local.getUTCFullYear() === year && local.getUTCMonth() === month - 1 &&
      local.getUTCDate() === day
    ? local.getTime()
    : NaN;
}

function wallTime(instant: number, zone: string) {
  const p = zonedParts(instant, zone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

// A calendar date can have a skipped or repeated wall time. Probe both
// sides of the local day, including offsets east and west of UTC. Round-trip
// each candidate, then order by real time as ig_next_flow_slot does in SQL.
function dayInstants(day: number, minutes: number[], zone: string) {
  const offsets = new Set([day - DAY, day + 2 * DAY].map((at) => wallTime(at, zone) - at));
  const instants: number[] = [];
  for (const minute of minutes) {
    const wall = day + minute * MINUTE;
    for (const offset of offsets) {
      const instant = wall - offset;
      if (wallTime(instant, zone) === wall) instants.push(instant);
    }
  }
  return instants.sort((a, b) => a - b);
}

export function zonedTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
) {
  const date = calendarDate(year, month, day);
  if (!Number.isFinite(date) || hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return dayInstants(date, [hour * 60 + minute], timeZone)[0] ?? null;
}

// datetime-local carries no offset. GAP uses the browser zone and fixed
// schedules use the same named zone as the preview and the worker.
export function flowStartMs(value: string, zone?: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return NaN;
  const timeZone = zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  if (!isValidTimeZone(timeZone)) return NaN;
  return zonedTimeToUtc(+match[1], +match[2], +match[3], +match[4], +match[5], timeZone) ?? NaN;
}

// After the UI has resolved the local clock, API requests must contain an
// explicit instant so the Lambda's timezone cannot change the chosen start.
export function flowStartInstant(value: string): number {
  const match = typeof value === "string" &&
    /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/i.exec(value);
  if (!match || !Number.isFinite(calendarDate(+match[1], +match[2], +match[3]))) return NaN;
  return Date.parse(value);
}

type SlotOptions = { offset?: number; batch?: number; restMs?: number };

// Share only the local calendar within a plan. The cursor, batch position
// and draws belong to each individual account.
export function createSlotPlanner(slotMinutes: number[], timeZone: string) {
  const days = new Map<number, number[]>();
  const localDay = (at: number) => Math.floor(wallTime(at, timeZone) / DAY) * DAY;
  return (count: number, fromMs: number, options: SlotOptions = {}) => {
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(fromMs) || !slotMinutes.length)
      throw new Error("invalid_schedule");
    const { offset = 0, batch = 500, restMs = 0 } = options;
    const times: number[] = [];
    let cursor = fromMs;
    let day = localDay(cursor);
    while (times.length < count) {
      let instants = days.get(day);
      if (!instants) {
        instants = dayInstants(day, slotMinutes, timeZone);
        if (days.size >= 512) days.delete(days.keys().next().value!);
        days.set(day, instants);
      }
      for (const at of instants) {
        if (at < cursor) continue;
        times.push(at);
        if (times.length === count) return times;
        cursor = at + 3 * MINUTE;
        if ((offset + times.length) % batch === 0) cursor += restMs;
      }
      const earliest = localDay(cursor);
      day = Math.max(day + DAY, earliest);
      if (day > earliest + 2 * DAY) throw new Error("invalid_schedule");
    }
    return times;
  };
}

export function slotInstants(
  count: number,
  fromMs: number,
  slotMinutes: number[],
  timeZone: string,
  options: SlotOptions = {},
) {
  return createSlotPlanner(slotMinutes, timeZone)(count, fromMs, options);
}
