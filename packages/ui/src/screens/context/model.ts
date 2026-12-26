/**
 * The Context screen and the item page as data: pure helpers over the
 * protocol shapes (`context/get`, `sessions/get`, `component/get`). No React.
 */
import type {
  ContextLine,
  ContextResult,
  Finding,
  SessionDetail,
} from "@daedalyze/server/protocol";
import { formatNumber, plural } from "../../format.ts";

export type Report = ContextResult["report"];
export type Threshold = NonNullable<Report["threshold"]>;

/** Words for how much of a component loads at start (`BudgetLine.part`). */
export const PART: Record<string, string> = {
  full: "full text",
  metadata: "name + description",
  name: "name only",
};

export const partLabel = (part: string): string => PART[part] ?? part;

/** Lines largest first; the lines of unknown size last, by name. */
export function sortLines<L extends { tokens: number | null; name: string }>(
  lines: readonly L[],
): L[] {
  return [...lines].sort(
    (a, b) => (b.tokens ?? -1) - (a.tokens ?? -1) || a.name.localeCompare(b.name),
  );
}

/**
 * Dead weight: loaded at every start, its use is visible in the logs, and the
 * imported sessions never used it (the same rule as `ContextSummary.deadWeight`).
 */
export const isDead = (line: ContextLine): boolean =>
  !!line.usage?.observable && line.usage.uses === 0;

/** The threshold if it sets a limit; `{}` (both bounds absent) is no limit. */
export const limitOf = (threshold: Threshold | undefined): Threshold | undefined =>
  threshold && (threshold.warn !== undefined || threshold.fail !== undefined)
    ? threshold
    : undefined;

/** Level of a size against a threshold, as the engine checks it: above `fail`, else above `warn`. */
export function levelOf(
  tokens: number,
  threshold: Threshold | undefined,
): "error" | "warn" | undefined {
  if (!threshold) return undefined;
  if (threshold.fail !== undefined && tokens > threshold.fail) return "error";
  if (threshold.warn !== undefined && tokens > threshold.warn) return "warn";
  return undefined;
}

/** `n` rounded up to a multiple of 500 (at least 500). */
const roundUp = (n: number): number => Math.max(500, Math.ceil(n / 500) * 500);

/**
 * Limits that fit the current size: warn at 125 %, fail at 150 %, both
 * rounded up to 500 and fail above warn. A starting point, not a rule.
 */
export function suggestedThreshold(total: number): { warn: number; fail: number } {
  const warn = roundUp(total * 1.25);
  const fail = Math.max(roundUp(total * 1.5), warn + 500);
  return { warn, fail };
}

/** YAML key of an agent name, quoted when it is not a plain word. */
const yamlKey = (name: string): string => (/^[\w.-]+$/.test(name) ? name : JSON.stringify(name));

/** The config file that sets limits. */
export const CONFIG_FILE = ".daedalyze/config.yaml";

/** A minimal `budgets` section that sets a limit for this agent, to copy into the config. */
export function thresholdSnippet(agent: string | null, total: number): string {
  const { warn, fail } = suggestedThreshold(total);
  const limits = `{ warn: ${warn}, fail: ${fail} }`;
  return agent === null
    ? `budgets:\n  always_loaded_tokens: ${limits}`
    : `budgets:\n  per_agent:\n    ${yamlKey(agent)}:\n      always_loaded_tokens: ${limits}`;
}

/** What a line's use looks like on a card: the words and whether it is bad news. */
export function usageText(
  line: ContextLine,
  vendorSessions: number,
  kind: string,
  logsRead = true,
): { text: string; tone?: "dead" | "muted" } {
  const u = line.usage;
  if (!u) {
    return vendorSessions
      ? { text: "Not judged by the logs", tone: "muted" }
      : { text: `Usage unknown${logsRead ? ": import sessions" : ""}`, tone: "muted" };
  }
  if (!u.observable || u.uses === null) {
    return { text: "Always on · logs can't show use", tone: "muted" };
  }
  if (u.uses === 0) {
    return {
      text: `${kind === "hook" ? "Never fired" : "Dead weight"} · 0 / ${plural(vendorSessions, "session")}`,
      tone: "dead",
    };
  }
  return {
    text: `Used ${u.partial ? "≥" : ""}${formatNumber(u.uses)}× · ${u.sessions}/${vendorSessions} sessions`,
  };
}

/** Worst level of a list of findings with their count, for the flag on a card. */
export function worstOf(
  findings: readonly Finding[],
): { level: "error" | "warn" | "info"; count: number; title: string } | undefined {
  for (const level of ["error", "warn", "info"] as const) {
    if (findings.some((f) => f.level === level)) {
      return { level, count: findings.length, title: findings.map((f) => f.message).join("\n") };
    }
  }
  return undefined;
}

/** Words for when an IR node loads (`load`). */
export function loadText(kind: string, load: string | undefined): string {
  if (kind === "hook") return "Runs outside the model. Costs no context.";
  if (load === "always") return "Loaded at every session start.";
  if (load === "conditional") return "Loaded when the agent touches matching paths.";
  if (load === "on-invoke") return "Body loads only when invoked; may be listed at start.";
  if (load === "never") return "Never loaded.";
  return load ?? "Load unknown.";
}

// ---------- first model call ----------

/** The first model call of an agent in one session: its context and the event. */
export interface FirstCall {
  context: number;
  index: number;
  sessionId: string;
  startedAt: string | null;
}

/**
 * The first model call of `agent` (`null`: the main agent) in a session, from
 * the context samples of `sessions/get`. A subagent run is matched by its name
 * (`code-reviewer#a1b2c3` → `code-reviewer`) or its config node.
 */
export function firstCallOf(
  detail: SessionDetail,
  agent: string | null,
  agentNodeId?: string,
): FirstCall | undefined {
  let path: string | undefined;
  if (agent === null) path = detail.agents.path.join("/");
  else {
    const stack = [...detail.agents.children];
    while (stack.length && path === undefined) {
      const run = stack.shift();
      if (!run) break;
      const last = run.path.at(-1) ?? "";
      if (
        run.name === agent ||
        last.split("#")[0] === agent ||
        (agentNodeId && run.nodeId === agentNodeId)
      ) {
        path = run.path.join("/");
      } else stack.push(...run.children);
    }
  }
  if (path === undefined) return undefined;
  const sample = detail.context.find((s) => s.agentPath.join("/") === path && s.context !== null);
  if (!sample || sample.context === null) return undefined;
  return {
    context: sample.context,
    index: sample.index,
    sessionId: detail.session.sessionId,
    startedAt: detail.session.startedAt,
  };
}

/** Median, range and count of first calls; the latest is the first of the list (newest first). */
export function firstCallStats(calls: readonly FirstCall[]):
  | {
      median: number;
      min: number;
      max: number;
      n: number;
      latest: FirstCall;
    }
  | undefined {
  const latest = calls[0];
  if (!latest) return undefined;
  const sorted = calls.map((c) => c.context).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2
      ? (sorted[mid] ?? 0)
      : Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2);
  return {
    median,
    min: sorted[0] ?? 0,
    max: sorted.at(-1) ?? 0,
    n: sorted.length,
    latest,
  };
}

// ---------- treemap ----------

export interface TreeRect<T> {
  x: number;
  y: number;
  w: number;
  h: number;
  value: number;
  item: T;
}

/**
 * Squarified treemap layout (Bruls, Huizing, van Wijk) of `values` into a
 * `width` × `height` box. Values must be sorted largest first; zeros are left out.
 */
export function squarify<T>(
  values: readonly { value: number; item: T }[],
  width: number,
  height: number,
): TreeRect<T>[] {
  const out: TreeRect<T>[] = [];
  let rest = values.filter((v) => v.value > 0);
  let x = 0;
  let y = 0;
  let w = width;
  let h = height;
  const sum = (row: readonly { value: number }[]) => row.reduce((s, r) => s + r.value, 0);
  const worst = (row: readonly { value: number }[], side: number, scale: number) => {
    const s = sum(row) * scale;
    const max = Math.max(...row.map((r) => r.value)) * scale;
    const min = Math.min(...row.map((r) => r.value)) * scale;
    return Math.max((side * side * max) / (s * s), (s * s) / (side * side * min));
  };
  while (rest.length) {
    const scale = (w * h) / sum(rest);
    const side = Math.min(w, h);
    let row = rest.slice(0, 1);
    let best = worst(row, side, scale);
    for (let i = 1; i < rest.length; i++) {
      const next = rest.slice(0, i + 1);
      const value = worst(next, side, scale);
      if (value > best) break;
      row = next;
      best = value;
    }
    const rowSum = sum(row);
    if (w >= h) {
      const rw = (rowSum * scale) / h;
      let yy = y;
      for (const r of row) {
        const rh = (r.value / rowSum) * h;
        out.push({ x, y: yy, w: rw, h: rh, value: r.value, item: r.item });
        yy += rh;
      }
      x += rw;
      w -= rw;
    } else {
      const rh = (rowSum * scale) / w;
      let xx = x;
      for (const r of row) {
        const rw = (r.value / rowSum) * w;
        out.push({ x: xx, y, w: rw, h: rh, value: r.value, item: r.item });
        xx += rw;
      }
      y += rh;
      h -= rh;
    }
    rest = rest.slice(row.length);
  }
  return out;
}

/** `Dec 1` from an ISO time, in local time; `—` without one. */
export function day(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/** A what-if difference with its sign: `−4,183`, `±0`. */
export const minus = (n: number): string => (n > 0 ? `−${formatNumber(n)}` : "±0");
