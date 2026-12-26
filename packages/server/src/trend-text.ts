import type { TrendMetric, TrendValue } from "@daedalyze/engine";

/** Names and numbers of the trends, the same in the CLI and in the UI. Pure and without Node imports. */

interface MetricText {
  /** Whole, for a chart or a row. */
  name: string;
  /** Short, for a column. */
  short: string;
  /** How it is counted. */
  about: string;
  digits: 0 | 1;
  unit: "" | "%";
}

export const TREND_TEXT: Record<TrendMetric, MetricText> = {
  context: {
    name: "Tokens at start",
    short: "at start",
    about: "Context of the first model call, median of the sessions",
    digits: 0,
    unit: "",
  },
  failures: {
    name: "Failed tool calls",
    short: "failed",
    about: "Share of all tool calls that ended with an error",
    digits: 1,
    unit: "%",
  },
  denials: {
    name: "Denied tool calls",
    short: "denied",
    about: "Share of all tool calls that a person or a rule denied",
    digits: 1,
    unit: "%",
  },
  compactions: {
    name: "Compactions per session",
    short: "compactions",
    about: "How often the context was compacted, on average",
    digits: 1,
    unit: "",
  },
  components: {
    name: "Components used per session",
    short: "components",
    about:
      "Different skills, agents, hooks, servers and files of the harness a session used, on average",
    digits: 1,
    unit: "",
  },
};
export const TREND_ORDER = Object.keys(TREND_TEXT) as TrendMetric[];

export const NO_VALUE = "–";

const rounded = (metric: TrendMetric, value: number): number => {
  const scale = 10 ** TREND_TEXT[metric].digits;
  return Math.round(value * scale) / scale;
};

/** `39,231`, `2.1%`, `1.3`. */
export function trendNumber(metric: TrendMetric, value: number | null): string {
  if (value === null) return NO_VALUE;
  const { digits, unit } = TREND_TEXT[metric];
  const text = rounded(metric, value).toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
  return text + unit;
}

/** The change between two values as they are shown, so that the numbers of a row add up. */
export function trendChange(metric: TrendMetric, before: TrendValue, after: TrendValue): string {
  if (before.value === null || after.value === null) return NO_VALUE;
  const change = rounded(metric, rounded(metric, after.value) - rounded(metric, before.value));
  if (change === 0) return "same";
  const text = trendNumber(metric, Math.abs(change)).replace("%", " points");
  return `${change > 0 ? "+" : "−"}${text}`;
}
