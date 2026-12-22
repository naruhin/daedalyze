/**
 * Pure model of the session page: lanes (one per agent run), the context
 * series of each lane, tool spans, compactions, key moments, the stat plate
 * and the summary sentence. Built from `sessions/get` (agents, context
 * samples, counts) and `sessions/marks` (one reduced mark per event). No DOM.
 */
import type {
  AgentRun,
  ContextSample,
  SessionDetail,
  SessionMark,
} from "@daedalyze/server/protocol";
import { compactTokens, formatNumber, plural } from "../../format.ts";
import { flattenAgents, pathKey } from "../sessions/model.ts";

/** Lanes drawn one by one; further subagent runs share one last lane. */
export const MAX_LANES = 12;

export interface Lane {
  key: string;
  /** `agentPath` of the run; the shared lane has the first merged run's path. */
  path: string[];
  name: string;
  /** Name with the shortest id slice unique in the session (`code-reviewer#a1b2c3`). */
  label: string;
  /** Short run id for the second line (`a1b2c3`), when the path has one. */
  runId?: string;
  depth: number;
  nodeId?: string;
  calls: number;
  peak: number;
  /** The shared lane: how many runs it holds. */
  merged?: number;
}

export interface Point {
  i: number;
  t: number;
  tokens: number | null;
}

/** A tool call drawn from the call to its result (the next result of the same agent). */
export interface Span {
  lane: number;
  from: SessionMark;
  to?: SessionMark;
}

export interface Compaction {
  i: number;
  t: number;
  lane: number;
  /** Context before, from the log (`compactedFrom` of the sample); unknown when not logged. */
  before?: number;
  /** Context after; `null` when the vendor did not log it. */
  after: number | null;
  /** The log's size before is above every model call of the session: drawn off the chart's scale. */
  offScale: boolean;
}

export interface Spawn {
  mark: SessionMark;
  lane: number;
  /** Lane of the run it started, matched by order among the parent's children. */
  child?: number;
}

export interface TimelineModel {
  lanes: Lane[];
  /** Marks in event order. */
  marks: SessionMark[];
  /** Marks of each lane, in event order. */
  byLane: SessionMark[][];
  laneOfMark: Map<number, number>;
  /** Model calls of each lane with their context. */
  series: Point[][];
  spans: Span[];
  compactions: Compaction[];
  spawns: Spawn[];
  /** Milliseconds from the first to the last event. */
  duration: number;
  /** Events of the session; `marks.length` is less when the server cut the marks. */
  total: number;
  /** Largest context of one model call over all lanes. */
  maxCall: number;
  /** Largest context of one model call and its lane. */
  peak?: { tokens: number; lane: number };
}

/** Appends to the list at `k`, making it when missing. */
function push<T>(lists: T[][], k: number, item: T): void {
  const list = lists[k];
  if (list) list.push(item);
  else lists[k] = [item];
}

export function buildTimeline(
  detail: Pick<SessionDetail, "agents" | "context">,
  marks: readonly SessionMark[],
  total: number = marks.length,
  maxLanes = MAX_LANES,
): TimelineModel {
  const sorted = [...marks].sort((a, b) => a.i - b.i);
  const rows = flattenAgents(detail.agents);
  const lanes: Lane[] = [];
  const laneOfPath = new Map<string, number>();
  const runOf = new Map<string, AgentRun>();
  const add = (run: AgentRun, depth: number, label: string) => {
    const key = pathKey(run.path);
    runOf.set(key, run);
    if (lanes.length < maxLanes - 1 || rows.length <= maxLanes) {
      laneOfPath.set(key, lanes.length);
      lanes.push({
        key,
        path: run.path,
        name: run.name,
        label,
        ...(label.includes("#") ? { runId: label.slice(label.indexOf("#") + 1) } : {}),
        depth,
        ...(run.nodeId ? { nodeId: run.nodeId } : {}),
        calls: run.usage.calls,
        peak: run.peakContext,
      });
      return;
    }
    // The shared last lane.
    let shared = lanes[maxLanes - 1];
    if (!shared) {
      shared = {
        key: "*more",
        path: run.path,
        name: "more runs",
        label: "more runs",
        depth: 1,
        calls: 0,
        peak: 0,
        merged: 0,
      };
      lanes.push(shared);
    }
    shared.merged = (shared.merged ?? 0) + 1;
    shared.calls += run.usage.calls;
    shared.peak = Math.max(shared.peak, run.peakContext);
    shared.name = `${shared.merged} more runs`;
    shared.label = shared.name;
    laneOfPath.set(key, maxLanes - 1);
  };
  for (const row of rows) add(row.run, row.depth, row.label);

  // Marks of a path the agent tree lacks get a lane of their own (or the shared one).
  const laneOf = (path: readonly string[]): number => {
    const key = pathKey(path);
    const known = laneOfPath.get(key);
    if (known !== undefined) return known;
    const fake: AgentRun = {
      path: [...path],
      name: path.at(-1)?.split("#")[0] ?? key,
      events: 0,
      usage: { input: 0, cached: 0, cacheWrite: 0, output: 0, calls: 0 },
      peakContext: 0,
      children: [],
    };
    add(fake, Math.max(0, path.length - 1), fake.name);
    return laneOfPath.get(key) ?? 0;
  };

  const byLane: SessionMark[][] = [];
  const series: Point[][] = [];
  const laneOfMark = new Map<number, number>();
  const open = new Map<number, Span[]>();
  const spans: Span[] = [];
  const spawns: Spawn[] = [];
  let maxCall = 0;
  let peak: TimelineModel["peak"];
  for (const m of sorted) {
    const lane = laneOf(m.agentPath);
    laneOfMark.set(m.i, lane);
    push(byLane, lane, m);
    if (m.type === "model.call") {
      const tokens = m.tokens ?? null;
      push(series, lane, { i: m.i, t: m.t, tokens });
      if (tokens !== null && tokens > maxCall) {
        maxCall = tokens;
        peak = { tokens, lane };
      }
    } else if (m.type === "tool.call") {
      const span: Span = { lane, from: m };
      spans.push(span);
      const queue = open.get(lane) ?? [];
      queue.push(span);
      open.set(lane, queue);
    } else if (m.type === "tool.result") {
      const span = open.get(lane)?.shift();
      if (span) span.to = m;
    } else if (m.type === "agent.spawned") {
      spawns.push({ mark: m, lane });
    }
  }
  for (let i = 0; i < lanes.length; i++) {
    byLane[i] ??= [];
    series[i] ??= [];
  }

  // A spawn leads to the run it started: the k-th spawn of a parent to its k-th child run.
  const childrenOf = new Map<string, AgentRun[]>();
  for (const run of runOf.values()) {
    if (run.path.length < 2) continue;
    const parent = pathKey(run.path.slice(0, -1));
    childrenOf.set(parent, [...(childrenOf.get(parent) ?? []), run]);
  }
  const used = new Map<string, number>();
  for (const spawn of spawns) {
    const parent = pathKey(spawn.mark.agentPath);
    const kids = (childrenOf.get(parent) ?? []).sort((a, b) =>
      (a.firstTs ?? "").localeCompare(b.firstTs ?? ""),
    );
    const k = used.get(parent) ?? 0;
    used.set(parent, k + 1);
    const kid = kids[k];
    if (kid) spawn.child = laneOfPath.get(pathKey(kid.path));
  }

  const samples = new Map<number, ContextSample>();
  for (const s of detail.context) samples.set(s.index, s);
  const compactions: Compaction[] = sorted
    .filter((m) => m.type === "context.compacted")
    .map((m) => {
      const sample = samples.get(m.i);
      const before = sample?.compactedFrom;
      const after = sample ? sample.context : (m.tokens ?? null);
      return {
        i: m.i,
        t: m.t,
        lane: laneOfMark.get(m.i) ?? 0,
        ...(before !== undefined ? { before } : {}),
        after,
        offScale: before !== undefined && maxCall > 0 && before > maxCall,
      };
    });

  const last = sorted.at(-1);
  return {
    lanes,
    marks: sorted,
    byLane,
    laneOfMark,
    series,
    spans,
    compactions,
    spawns,
    duration: Math.max(last?.t ?? 0, 0),
    total: Math.max(total, sorted.length),
    maxCall,
    ...(peak ? { peak } : {}),
  };
}

// ---------- x axis ----------

export type Axis = "time" | "sequence";

/** x of a mark as a share 0..1 of the axis: its time, or its place in the event order. */
export function shareOf(model: TimelineModel, axis: Axis): (m: { i: number; t: number }) => number {
  if (axis === "sequence") {
    const n = Math.max(1, model.total - 1);
    return (m) => m.i / n;
  }
  const d = Math.max(1, model.duration);
  return (m) => m.t / d;
}

/**
 * The mark nearest to a share of the axis, in a lane or in all of them.
 * `marks` must be in event order (x grows with it on both axes).
 */
export function nearestMark(
  marks: readonly SessionMark[],
  share: (m: SessionMark) => number,
  at: number,
): SessionMark | undefined {
  if (marks.length === 0) return undefined;
  let lo = 0;
  let hi = marks.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const m = marks[mid];
    if (m && share(m) < at) lo = mid + 1;
    else hi = mid;
  }
  const a = marks[lo];
  const b = marks[lo - 1];
  if (!a) return b;
  if (!b) return a;
  return Math.abs(share(b) - at) <= Math.abs(share(a) - at) ? b : a;
}

/**
 * The figure the cursor tag shows for the selected event, in this order:
 * - a model call: its context (`9.0k tk`), or `? tk` when not logged;
 * - a compaction: the context after it (`tokensAfter` or the sample), `? tk` when not logged;
 * - any other event with a size (prompt, file, tool result, subagent return): `size 40 tk`;
 * - otherwise the context of the lane's last model call before it, as `context ≈ 985 tk`.
 * `at` is where the tag sits on the context scale (absent: at the chart top),
 * `point` the point of the chart it belongs to.
 */
export interface CursorFigure {
  text: string;
  at?: number;
  point?: { i: number; t: number };
  /** The value is the context of an earlier call, not of the event. */
  near?: boolean;
}

export function cursorFigure(model: TimelineModel, mark: SessionMark): CursorFigure | undefined {
  const tk = (v: number) => `${compactTokens(v)} tk`;
  if (mark.type === "model.call") {
    return mark.tokens != null
      ? { text: tk(mark.tokens), at: mark.tokens, point: mark }
      : { text: "? tk" };
  }
  if (mark.type === "context.compacted") {
    const after = model.compactions.find((c) => c.i === mark.i)?.after ?? mark.tokens ?? null;
    return after === null ? { text: "? tk" } : { text: tk(after), at: after, point: mark };
  }
  if (mark.tokens !== undefined) {
    return { text: mark.tokens === null ? "size ? tk" : `size ${tk(mark.tokens)}` };
  }
  const lane = model.laneOfMark.get(mark.i) ?? 0;
  const series = model.series[lane]?.length ? model.series[lane] : model.series[0];
  const last = [...(series ?? [])].reverse().find((p) => p.i <= mark.i && p.tokens !== null);
  if (!last || last.tokens === null) return undefined;
  return { text: `context ≈ ${tk(last.tokens)}`, at: last.tokens, point: last, near: true };
}

/** A tidy step for an axis of `max` with about `ticks` steps: 1, 2, 2.5, 5 × 10ⁿ. */
export function niceStep(max: number, ticks = 4): number {
  if (max <= 0) return 1;
  const raw = max / ticks;
  const mag = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? mag * 10;
}

// ---------- key moments ----------

export type MomentKind = "error" | "failure" | "denied" | "blocked" | "compaction" | "spawn";

export interface Moment {
  i: number;
  t: number;
  kind: MomentKind;
  lane: number;
}

const MOMENT_OF = (m: SessionMark): MomentKind | undefined => {
  if (m.type === "error") return "error";
  if (m.type === "tool.result" && m.status === "error") return "failure";
  if (m.type === "tool.result" && m.status === "denied") return "denied";
  if (m.type === "permission.requested" && m.status === "denied") return "denied";
  if (m.type === "hook.fired" && m.status === "blocked") return "blocked";
  if (m.type === "context.compacted") return "compaction";
  if (m.type === "agent.spawned") return "spawn";
  return undefined;
};

/** Errors, failed and denied tool calls, blocked hooks, compactions and subagent spawns, in order. */
export function momentsOf(model: TimelineModel): Moment[] {
  const out: Moment[] = [];
  for (const m of model.marks) {
    const kind = MOMENT_OF(m);
    if (kind) out.push({ i: m.i, t: m.t, kind, lane: model.laneOfMark.get(m.i) ?? 0 });
  }
  return out;
}

/** Moments that need a look: everything but subagent spawns. */
export const isProblem = (m: Moment) => m.kind !== "spawn";

/** The event the cursor starts on: the first compaction, else the first problem, else the first event. */
export function defaultEvent(model: TimelineModel, moments: readonly Moment[]): number {
  return (
    moments.find((m) => m.kind === "compaction")?.i ??
    moments.find(isProblem)?.i ??
    model.marks[0]?.i ??
    0
  );
}

// ---------- totals and the sentence ----------

export interface SessionTotals {
  durationMs?: number;
  prompts: number;
  modelCalls: number;
  toolCalls: number;
  subagents: number;
  errors: number;
  toolFailures: number;
  denied: number;
  blocked: number;
  compactions: number;
  /** Totals from marks are partial when the server sent fewer marks than events. */
  partial: boolean;
}

/** Counts of the session: types from `sessions/get`, statuses from the marks. */
export function totalsOf(
  detail: Pick<SessionDetail, "session" | "counts" | "agents">,
  model: TimelineModel,
): SessionTotals {
  const c = detail.counts;
  let failures = 0;
  let denied = 0;
  let blocked = 0;
  for (const m of model.marks) {
    if (m.type === "tool.result" && m.status === "error") failures++;
    if ((m.type === "tool.result" || m.type === "permission.requested") && m.status === "denied")
      denied++;
    if (m.type === "hook.fired" && m.status === "blocked") blocked++;
  }
  const start = detail.session.startedAt ?? detail.agents.firstTs;
  const end = detail.session.endedAt ?? detail.agents.lastTs;
  const ms = start && end ? Date.parse(end) - Date.parse(start) : Number.NaN;
  const countRuns = (run: AgentRun): number =>
    run.children.reduce((n, child) => n + 1 + countRuns(child), 0);
  return {
    ...(Number.isFinite(ms) && ms >= 0 ? { durationMs: ms } : {}),
    prompts: c["prompt.submitted"] ?? 0,
    modelCalls: c["model.call"] ?? 0,
    toolCalls: c["tool.call"] ?? 0,
    subagents: countRuns(detail.agents),
    errors: c.error ?? 0,
    toolFailures: failures,
    denied,
    blocked,
    compactions: c["context.compacted"] ?? 0,
    partial: model.marks.length < model.total,
  };
}

/** A part of the summary sentence: plain text, or a figure in bold with a tone. */
export interface Phrase {
  text: string;
  strong?: boolean;
  tone?: "error" | "warn" | "accent";
}

const span = (text: string, strong = false, tone?: Phrase["tone"]): Phrase => ({
  text,
  ...(strong ? { strong } : {}),
  ...(tone ? { tone } : {}),
});

/**
 * One factual sentence from the counts: which model ran how long on how many
 * prompts, calls and tools, what went wrong, which subagents it spawned, the
 * compactions with the sizes the log reports, and the peak context.
 */
export function summaryOf(input: {
  model: string | null;
  duration?: string;
  totals: SessionTotals;
  subagentNames: string[];
  compactions: readonly Compaction[];
  peak?: { tokens: number; lane: string };
}): Phrase[] {
  const { totals: n } = input;
  const out: Phrase[] = [];
  out.push(span(input.model ?? "The agent", !!input.model));
  out.push(span(" ran "));
  if (input.duration) out.push(span(input.duration, true), span(" "));
  out.push(span(`on ${plural(n.prompts, "prompt")}: `));
  out.push(span(plural(n.modelCalls, "model call"), true), span(" and "));
  out.push(span(plural(n.toolCalls, "tool call"), true));
  const bad: Phrase[] = [];
  if (n.toolFailures) bad.push(span(`${formatNumber(n.toolFailures)} failed`, true, "error"));
  if (n.denied) bad.push(span(`${formatNumber(n.denied)} denied`, true, "warn"));
  if (n.blocked) bad.push(span(`${formatNumber(n.blocked)} blocked by a hook`, true, "warn"));
  if (bad.length) {
    out.push(span(" ("));
    bad.forEach((p, k) => {
      if (k) out.push(span(", "));
      out.push(p);
    });
    out.push(span(")"));
  }
  if (input.subagentNames.length) {
    out.push(span("; spawned "), span(input.subagentNames.join(", "), true));
  }
  if (n.errors) out.push(span("; "), span(plural(n.errors, "error"), true, "error"));
  if (input.compactions.length) {
    const times = input.compactions.length === 1 ? "once" : `${input.compactions.length}×`;
    out.push(span("; the context was "), span(`compacted ${times}`, true, "accent"));
    const sizes = input.compactions
      .filter((c) => c.before !== undefined)
      .map(
        (c) =>
          `${compactTokens(c.before ?? 0)} → ${c.after === null ? "?" : compactTokens(c.after)}`,
      );
    if (sizes.length) out.push(span(`, the log reports ${sizes.join(", ")}`));
  }
  if (input.peak) {
    out.push(span("; peak context per call "), span(formatNumber(input.peak.tokens), true));
    out.push(span(` (${input.peak.lane})`));
  }
  out.push(span("."));
  return out;
}

/** How many times each config node was referred to, most first. */
export function componentsUsed(marks: readonly SessionMark[]): { nodeId: string; uses: number }[] {
  const uses = new Map<string, number>();
  for (const m of marks) if (m.nodeId) uses.set(m.nodeId, (uses.get(m.nodeId) ?? 0) + 1);
  return [...uses.entries()]
    .map(([nodeId, n]) => ({ nodeId, uses: n }))
    .sort((a, b) => b.uses - a.uses || a.nodeId.localeCompare(b.nodeId));
}
