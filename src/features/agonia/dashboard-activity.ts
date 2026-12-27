import { useQuery } from "@tanstack/react-query";
import { publisherRequest } from "@/features/instagram-publisher/api";
import type { Post } from "@/features/instagram-publisher/model";

export type DashboardPeriod = "today" | "yesterday" | "7d";
type Counts = { published: number; failed: number; scheduled: number };
export type Round = {
  /** The time of the round; each account leaves a few minutes after it. */
  at: string;
  starts: string;
  flow_id: string | null;
  posts: number;
  accounts: number;
  first_id: string;
};
export type DashboardActivity = {
  checked_at: string;
  today: string;
  days: (Counts & { day: string; stories: number })[];
  hours: (Counts & { day: string; hour: number })[];
  /** Published in the same stretch of the period before. */
  before: Record<DashboardPeriod, number>;
  next: Round[];
};
export type Bar = Counts & { key: string; label: string; title: string; now: boolean };

const MINUTE = 60_000;
const DAY = 86_400_000;

export async function loadDashboardActivity(timezone: string): Promise<DashboardActivity> {
  const data = await publisherRequest<DashboardActivity>("dashboard_activity", { timezone });
  if (!Array.isArray(data?.days) || !Array.isArray(data.hours) || !Array.isArray(data.next)) {
    throw new Error("dashboard_activity_unavailable");
  }
  return data;
}

/** Under the queue key, so that whatever changes the queue also refreshes it. */
export function useDashboardActivity(userId: string | undefined, enabled: boolean, timezone: string) {
  return useQuery({
    queryKey: ["instagram-publisher", userId, "activity", timezone],
    queryFn: () => loadDashboardActivity(timezone),
    enabled: !!userId && enabled,
    staleTime: 30_000,
    refetchInterval: enabled ? 60_000 : false,
    retry: 1,
  });
}

const shiftDay = (day: string, by: number) =>
  new Date(Date.parse(`${day}T12:00:00Z`) + by * DAY).toISOString().slice(0, 10);
const dayText = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString("pt-BR", { timeZone: "UTC", ...options });
const two = (value: number) => String(value).padStart(2, "0");

export function periodDays(today: string, period: DashboardPeriod) {
  if (period === "7d") return Array.from({ length: 7 }, (_, i) => shiftDay(today, i - 6));
  return [period === "today" ? today : shiftDay(today, -1)];
}

/** One bar for each hour of the day, or for each day of the week. */
export function publicationBars(data: DashboardActivity, period: DashboardPeriod, timezone: string, now = Date.now()): Bar[] {
  const days = periodDays(data.today, period);
  const counts = (row?: Counts): Counts => ({ published: row?.published ?? 0, failed: row?.failed ?? 0, scheduled: row?.scheduled ?? 0 });
  if (period === "7d") {
    return days.map((day) => ({
      ...counts(data.days.find((row) => row.day === day)),
      key: day,
      label: dayText(day, { day: "2-digit", month: "2-digit" }),
      title: dayText(day, { weekday: "long", day: "2-digit", month: "2-digit" }),
      now: day === data.today,
    }));
  }
  const current = Number(new Date(now).toLocaleTimeString("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).slice(0, 2));
  return Array.from({ length: 24 }, (_, hour) => ({
    ...counts(data.hours.find((row) => row.day === days[0] && row.hour === hour)),
    key: String(hour),
    label: `${two(hour)}h`,
    title: `${two(hour)}:00 às ${two(hour)}:59`,
    now: period === "today" && hour === current,
  }));
}

export function periodTotals(data: DashboardActivity, period: DashboardPeriod) {
  const days = new Set(periodDays(data.today, period));
  const totals = { published: 0, failed: 0, scheduled: 0, stories: 0 };
  for (const row of data.days) {
    if (!days.has(row.day)) continue;
    totals.published += row.published;
    totals.failed += row.failed;
    totals.scheduled += row.scheduled;
    totals.stories += row.stories;
  }
  const before = data.before?.[period] ?? 0;
  // With nothing to compare to, a difference would only repeat the total.
  return { ...totals, change: before > 0 ? totals.published - before : null };
}

/** The next rounds. Scheduled drafts are not jobs: the server does not know them. */
export function nextRounds(data: DashboardActivity | undefined, posts: Post[], now = Date.now(), limit = 5): Round[] {
  const alone = posts
    .filter((post) => (post.source === "draft" || !data) && (post.status === "scheduled" || post.status === "processing") &&
      Date.parse(post.scheduled_at ?? "") > now - 20 * MINUTE)
    .map((post): Round => ({ at: post.scheduled_at!, starts: post.scheduled_at!, flow_id: post.flow_id ?? null, posts: 1, accounts: 1, first_id: post.id }));
  return [...(data?.next ?? []), ...alone].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(0, limit);
}

export function untilText(value: string, now = Date.now()) {
  const minutes = Math.round((Date.parse(value) - now) / MINUTE);
  if (minutes < 1) return "saindo agora";
  if (minutes < 60) return `em ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return minutes % 60 ? `em ${hours} h ${two(minutes % 60)}` : `em ${hours} h`;
  const days = Math.round(hours / 24);
  return days === 1 ? "em 1 dia" : `em ${days} dias`;
}

export function agoText(value: string, now = Date.now()) {
  const minutes = Math.floor((now - Date.parse(value)) / MINUTE);
  if (minutes < 1) return "agora";
  if (minutes < 60) return `há ${minutes} min`;
  if (minutes < 1440) return `há ${Math.floor(minutes / 60)} h`;
  const days = Math.floor(minutes / 1440);
  return days === 1 ? "há 1 dia" : `há ${days} dias`;
}

/** Top of the scale: the smallest round pair of steps that holds the highest bar. */
export function scaleTop(highest: number) {
  for (let unit = 1; ; unit *= 10) {
    for (const step of [1, 2, 5]) if (step * unit * 2 >= highest) return step * unit * 2;
  }
}
