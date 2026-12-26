/** Trends as data for the charts: scales, points and the texts of a week. Pure, tested without a DOM. */
import type { TrendCommit, TrendsResult, VendorTrends } from "@daedalyze/server/protocol";
import { TREND_TEXT, trendNumber } from "@daedalyze/server/trend-text";
import { formatNumber, plural } from "../../format.ts";

export type TrendMetric = keyof typeof TREND_TEXT;
type TrendWeek = VendorTrends["weeks"][number];

export interface WeekPoint {
  week: number;
  /** 0..1 along the time axis: the middle of the week. */
  x: number;
  value: number;
  few: boolean;
}

/** Ticks of an axis from zero over `max`, in steps of 1, 2 or 5; at least one step. */
export function axisTicks(max: number, whole: boolean): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / 2;
  const power = 10 ** Math.floor(Math.log10(raw));
  const nice = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= raw) ?? raw;
  const step = whole ? Math.max(1, nice) : nice;
  const count = Math.ceil(max / step - 1e-9);
  return Array.from({ length: count + 1 }, (_, i) => Number((i * step).toPrecision(6)));
}

/** Points of a metric; weeks without a value are left out, and `lines` does not cross them. */
export function pointsOf(weeks: readonly TrendWeek[], metric: TrendMetric): WeekPoint[] {
  return weeks.flatMap((week, i) => {
    const { value } = week.values[metric];
    return value === null ? [] : [{ week: i, x: (i + 0.5) / weeks.length, value, few: week.few }];
  });
}

/** Neighbouring points to join: only of weeks that follow each other. */
export function linesOf(points: readonly WeekPoint[]): [WeekPoint, WeekPoint][] {
  return points.flatMap((point, i) => {
    const next = points[i + 1];
    return next && next.week === point.week + 1 ? [[point, next] as [WeekPoint, WeekPoint]] : [];
  });
}

/** 0..1 along the time axis; weeks are equally wide also when the clock changes. */
export function placeInTime(weeks: TrendsResult["weeks"], at: string): number | undefined {
  const time = Date.parse(at);
  const i = weeks.findIndex((w) => time >= Date.parse(w.from) && time < Date.parse(w.to));
  const week = weeks[i];
  if (!week) return undefined;
  const from = Date.parse(week.from);
  return (i + (time - from) / (Date.parse(week.to) - from)) / weeks.length;
}

/** `Dec 14`, in local time, like the weeks. */
export const dayLabel = (iso: string): string =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });

/** What a value was counted from: `93 of 4,460 calls`. */
export function basisText(metric: TrendMetric, week: TrendWeek): string {
  const { count, of } = week.values[metric];
  if (metric === "context") return plural(of, "session");
  if (metric === "failures" || metric === "denials")
    return `${formatNumber(count ?? 0)} of ${plural(of, "call")}`;
  return plural(of, "session");
}

/** The chart in one sentence, for those who do not see it. */
export function chartText(
  metric: TrendMetric,
  weeks: TrendsResult["weeks"],
  points: readonly WeekPoint[],
): string {
  const first = points[0];
  const last = points.at(-1);
  const name = TREND_TEXT[metric].name;
  if (!first || !last) return `${name}: no values in these weeks`;
  const part = (p: WeekPoint) =>
    `${trendNumber(metric, p.value)} in the week from ${dayLabel(weeks[p.week]?.from ?? "")}`;
  return first === last
    ? `${name} by week: ${part(first)}`
    : `${name} by week: ${part(first)}, ${part(last)}; all values are in the table`;
}

/** The commit to show first: the newest with enough sessions on both sides, else the newest with any. */
export function firstCommit(commits: readonly TrendCommit[], few: number): TrendCommit | undefined {
  return (
    commits.find((c) => c.before >= few && c.after >= few) ??
    commits.find((c) => c.before > 0 && c.after > 0)
  );
}
