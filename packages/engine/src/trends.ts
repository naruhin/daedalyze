import type { TraceEvent } from "@daedalyze/ir";
import type { UnboundRef } from "./trace.ts";

/** Sessions a week or a side of a comparison needs before its values say much. */
export const FEW_SESSIONS = 5;
/** Sessions compared on each side of a commit, at most. */
export const COMPARED_SESSIONS = 20;

/** What the trends show. */
export type TrendMetric = "context" | "failures" | "denials" | "compactions" | "components";

/** One session reduced to what the trends count. */
export interface TrendSession {
  vendor: string;
  sessionId: string;
  /** Epoch ms. */
  start: number;
  end: number;
  /** Model of the first call of the main agent. */
  model?: string;
  vendorVersion?: string;
  /** Context of the first call of the main agent; `null` when the log has no count. */
  context: number | null;
  toolCalls: number;
  failures: number;
  denials: number;
  compactions: number;
  /** Different components of the harness it used, also those the config no longer has. */
  components: number;
}

const contextOf = (e: Extract<TraceEvent, { type: "model.call" }>): number =>
  e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0);

/**
 * A session from its bound events. `undefined` without a call of the model or
 * a time: nothing was done in it that could be compared.
 */
export function trendSession(
  session: { vendor: string; sessionId: string; start: number; end?: number },
  events: readonly TraceEvent[],
  unbound: readonly UnboundRef[],
): TrendSession | undefined {
  let first: Extract<TraceEvent, { type: "model.call" }> | undefined;
  let vendorVersion: string | undefined;
  let last = session.end ?? session.start;
  const used = new Set<string>();
  const counts = { toolCalls: 0, failures: 0, denials: 0, compactions: 0 };
  for (const e of events) {
    for (const ref of e.refs) used.add(ref);
    const at = Date.parse(e.ts);
    if (at > last) last = at;
    if (e.type === "session.start") vendorVersion ??= e.vendorVersion;
    else if (e.type === "model.call") {
      // Logs of subagents may be stored first: the earliest call, not the first line.
      if (e.agentPath.length <= 1 && (!first || e.ts < first.ts)) first = e;
    } else if (e.type === "tool.call") counts.toolCalls += 1;
    else if (e.type === "tool.result") {
      if (e.status === "error") counts.failures += 1;
      else if (e.status === "denied") counts.denials += 1;
    } else if (e.type === "context.compacted") counts.compactions += 1;
  }
  if (!first || !Number.isFinite(session.start)) return undefined;
  // One hook has a name per tool it ran for; its event counts once.
  for (const { kind, name, event } of unbound)
    used.add(`${kind}\u0000${event.type === "hook.fired" ? event.rawEvent : name}`);
  const context = contextOf(first);
  return {
    vendor: session.vendor,
    sessionId: session.sessionId,
    start: session.start,
    end: last,
    model: first.model,
    ...(vendorVersion ? { vendorVersion } : {}),
    context: context > 0 ? context : null,
    ...counts,
    components: used.size,
  };
}

/** A value with what it was made of. */
export interface TrendValue {
  /** `null`: nothing to count it from. */
  value: number | null;
  /** The middle half of the sessions lies between these; only for medians. */
  low?: number;
  high?: number;
  /** What was counted: tokens have none. */
  count?: number;
  /** Tool calls or sessions it was counted over. */
  of: number;
}
export type TrendValues = Record<TrendMetric, TrendValue>;

/** Linear between the neighbours, as spreadsheets do it; `sorted` is not empty. */
function quantile(sorted: readonly number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const below = sorted[Math.floor(at)] ?? 0;
  const above = sorted[Math.ceil(at)] ?? below;
  return below + (above - below) * (at - Math.floor(at));
}

/**
 * The values of a group of sessions: tokens at start as a median, failures and
 * denials per 100 tool calls of all sessions together, compactions and used
 * components per session.
 */
export function trendValues(sessions: readonly TrendSession[]): TrendValues {
  const sum = (key: "toolCalls" | "failures" | "denials" | "compactions" | "components") =>
    sessions.reduce((total, s) => total + s[key], 0);
  const contexts = sessions.flatMap((s) => s.context ?? []).sort((a, b) => a - b);
  const calls = sum("toolCalls");
  const per = (count: number, of: number, scale = 1): TrendValue => ({
    value: of > 0 ? (count / of) * scale : null,
    count,
    of,
  });
  return {
    context:
      contexts.length > 0
        ? {
            value: Math.round(quantile(contexts, 0.5)),
            low: Math.round(quantile(contexts, 0.25)),
            high: Math.round(quantile(contexts, 0.75)),
            of: contexts.length,
          }
        : { value: null, of: 0 },
    failures: per(sum("failures"), calls, 100),
    denials: per(sum("denials"), calls, 100),
    compactions: per(sum("compactions"), sessions.length),
    components: per(sum("components"), sessions.length),
  };
}

export interface TrendWeek {
  /** Monday 00:00 in local time, epoch ms; `to` is the next one. */
  from: number;
  to: number;
}

/** The last `count` weeks in local time, oldest first; the last one has `now` in it. */
export function trendWeeks(now: number, count: number): TrendWeek[] {
  const today = new Date(now);
  const sinceMonday = (today.getDay() + 6) % 7;
  // By the calendar, not by hours: a week with a change of the clock has one hour more or less.
  const monday = (offset: number) =>
    new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - sinceMonday + offset * 7,
    ).getTime();
  return Array.from({ length: count }, (_, i) => ({
    from: monday(i + 1 - count),
    to: monday(i + 2 - count),
  }));
}

export interface TrendWeekValues {
  sessions: number;
  /** Fewer than `FEW_SESSIONS`, but some. */
  few: boolean;
  values: TrendValues;
}

export function weekValues(
  weeks: readonly TrendWeek[],
  sessions: readonly TrendSession[],
): TrendWeekValues[] {
  return weeks.map(({ from, to }) => {
    const own = sessions.filter((s) => s.start >= from && s.start < to);
    return { sessions: own.length, few: isFew(own.length), values: trendValues(own) };
  });
}

const isFew = (sessions: number): boolean => sessions > 0 && sessions < FEW_SESSIONS;

/** A model or a version of the vendor, and how many sessions ran it. */
export interface TrendShare {
  name: string;
  sessions: number;
}

export interface TrendSide {
  sessions: number;
  few: boolean;
  /** Start of its first and last session, epoch ms. */
  from?: number;
  to?: number;
  values: TrendValues;
  models: TrendShare[];
  versions: TrendShare[];
}

export interface TrendComparison {
  before: TrendSide;
  after: TrendSide;
  /** What else differs between the sides and may be behind a change. */
  alsoChanged: ("model" | "version")[];
}

function shares(names: readonly (string | undefined)[]): TrendShare[] {
  const counts = new Map<string, number>();
  for (const name of names) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  return [...counts]
    .map(([name, sessions]) => ({ name, sessions }))
    .sort((a, b) => b.sessions - a.sessions || a.name.localeCompare(b.name));
}

/** Whether at least a quarter of the sessions ran something else than on the other side. */
function moved(before: readonly TrendShare[], after: readonly TrendShare[]): boolean {
  const total = (side: readonly TrendShare[]) => side.reduce((sum, s) => sum + s.sessions, 0);
  const [b, a] = [total(before), total(after)];
  if (b === 0 || a === 0) return false;
  const part = (side: readonly TrendShare[], name: string, all: number) =>
    (side.find((s) => s.name === name)?.sessions ?? 0) / all;
  const names = new Set([...before, ...after].map((s) => s.name));
  const distance = [...names].reduce(
    (sum, name) => sum + Math.abs(part(before, name, b) - part(after, name, a)),
    0,
  );
  return distance / 2 >= 0.25;
}

function side(sessions: readonly TrendSession[]): TrendSide {
  const starts = sessions.map((s) => s.start);
  return {
    sessions: sessions.length,
    few: isFew(sessions.length),
    ...(starts.length > 0 ? { from: Math.min(...starts), to: Math.max(...starts) } : {}),
    values: trendValues(sessions),
    models: shares(sessions.map((s) => s.model)),
    versions: shares(sessions.map((s) => s.vendorVersion)),
  };
}

/** Two groups of sessions next to each other. It says what differs, not why. */
export function compareSessions(
  before: readonly TrendSession[],
  after: readonly TrendSession[],
): TrendComparison {
  const sides = { before: side(before), after: side(after) };
  return {
    ...sides,
    alsoChanged: [
      ...(moved(sides.before.models, sides.after.models) ? (["model"] as const) : []),
      ...(moved(sides.before.versions, sides.after.versions) ? (["version"] as const) : []),
    ],
  };
}
