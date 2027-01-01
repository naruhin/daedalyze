/**
 * What the Live screen asks of the model of a session. The model itself is in
 * the server package, where the CLI and the session page get the same one.
 */
import {
  type Call,
  isActive,
  type LiveModel,
  type LiveNode,
  type NodeKey,
  type Run,
} from "@daedalyze/server/live-model";
import type { CompactionLimit, LiveSessionInfo } from "@daedalyze/server/protocol";

export * from "@daedalyze/server/live-model";

/**
 * `thinking`: works on a reply; `calling`: waits for a tool; `asking`: stopped until
 * the user answers; `idle`: waits for the next prompt.
 */
export type AgentState = "thinking" | "asking" | "calling" | "idle" | "off";

/** Runs of one agent that are all shown; of more only those that go on. */
const RUNS = 40;

/** The runs to show around an agent, each on a place it keeps; none for a lone run without a name. */
export function runsAround(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): Run[] {
  if (key === model.mainKey) return [];
  const all = [...model.runs.values()].filter((r) => r.agent === key);
  if (all.length < 2 && !all[0]?.name) return [];
  return all.length > RUNS ? all.filter((r) => isActive(r, session, now)) : all;
}

const restOf = (session: LiveSessionInfo | undefined): AgentState =>
  session?.status === "waiting" ? "asking" : "idle";

/** What an agent does now, over all its runs. */
export function agentState(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): { state: AgentState; runs: number } {
  let state: AgentState = "off";
  let runs = 0;
  for (const run of model.runs.values()) {
    if (run.agent !== key || !isActive(run, session, now)) continue;
    runs += 1;
    // The status is the main agent's; a background subagent works on while it is idle.
    // Where it is not told, an open call says that the session works.
    const works =
      session?.status === "busy" || (session?.status === "unknown" && run.pending.size > 0);
    const own: AgentState =
      run.parent === undefined && !works
        ? restOf(session)
        : run.pending.size > 0
          ? "calling"
          : "thinking";
    if (own === "thinking" || (own === "calling" && state !== "thinking") || state === "off")
      state = own;
  }
  // Attached before its first event.
  if (runs === 0 && key === model.mainKey && session?.running) {
    return { state: session.status === "busy" ? "thinking" : restOf(session), runs: 1 };
  }
  return { state, runs };
}

/** The run whose context an agent's node shows: the fullest that goes on, else the last. */
export function shownRun(
  model: LiveModel,
  key: NodeKey,
  session: LiveSessionInfo | undefined,
  now: number,
): Run | undefined {
  const runs = [...model.runs.values()].filter((r) => r.agent === key);
  const active = runs.filter((r) => isActive(r, session, now));
  return active.length > 0
    ? active.reduce((a, b) => ((b.context ?? 0) > (a.context ?? 0) ? b : a))
    : runs.at(-1);
}

/** Calls without a result yet, of the runs that go on. */
export function openCalls(
  model: LiveModel,
  session: LiveSessionInfo | undefined,
  now: number,
): Call[] {
  const out: Call[] = [];
  for (const run of model.runs.values()) {
    if (run.pending.size === 0 || !isActive(run, session, now)) continue;
    if (run.parent === undefined && session?.status === "idle") continue;
    for (const id of run.pending) {
      const call = model.calls.get(id);
      if (call) out.push(call);
    }
  }
  return out;
}

/** A call of the main agent stands while the session waits for the user. */
export const isHeld = (
  call: Call,
  model: LiveModel,
  session: LiveSessionInfo | undefined,
): boolean => session?.status === "waiting" && model.runs.get(call.run)?.parent === undefined;

export interface ContextPart {
  key: "start" | "results" | "replies" | "other";
  label: string;
  tokens: number;
  /** From the log, or worked out from it. */
  exact: boolean;
}

/** Room of a context until it is compacted, as far as earlier compactions tell. */
export interface Headroom {
  /** Where contexts of its model were compacted. */
  limit: number;
  /** Compactions that say so, and whether they are of this session. */
  compactions: number;
  own: boolean;
  /** Not below 0. */
  left: number;
  /** Requests it is enough for at the pace of the last ones. */
  requests?: number;
}

/** Steps that make a pace. */
const PACE_AFTER = 5;

/** `undefined` with too few compactions of the model: the log does not have the limit. */
export function headroomOf(
  model: LiveModel,
  run: Run | undefined,
  limits: readonly CompactionLimit[],
): Headroom | undefined {
  if (run?.context === undefined || !run.model) return undefined;
  const seen = model.compactions
    .filter((c) => c.model === run.model)
    .map((c) => c.tokens)
    .sort((a, b) => a - b);
  const past = limits.find((l) => l.model === run.model);
  // Two of its own say more than those of other sessions, which may have had other settings.
  const own = seen.length >= 2;
  const limit = own ? seen[Math.floor((seen.length - 1) / 2)] : past?.tokens;
  if (!limit) return undefined;
  const left = Math.max(limit - run.context, 0);
  const pace = run.growth.reduce((sum, g) => sum + g, 0) / Math.max(run.growth.length, 1);
  return {
    limit,
    own,
    compactions: own ? seen.length : (past?.compactions ?? 0),
    left,
    ...(run.growth.length >= PACE_AFTER && pace > 0 ? { requests: Math.floor(left / pace) } : {}),
  };
}

/** A context this full, of the size where it is usually compacted, is close to a compaction. */
export const CLOSE = 0.9;

/** How full the context of the main agent is, 0..1; 0 also when nobody knows the limit. */
export function fullness(
  model: LiveModel,
  session: LiveSessionInfo | undefined,
  now: number,
  limits: readonly CompactionLimit[],
): number {
  const room = headroomOf(model, shownRun(model, model.mainKey, session, now), limits);
  return room ? 1 - room.left / room.limit : 0;
}

/** The components whose last answered call failed, each with that call. */
export function lastFailed(model: LiveModel): Map<NodeKey, string> {
  const failed = new Map<NodeKey, string>();
  for (const call of model.calls.values()) {
    if (call.status === "error") failed.set(call.target, call.id);
    else if (call.status === "ok") failed.delete(call.target);
  }
  return failed;
}

/** What the context of a run is made of. The parts add up to `run.context`. */
export function contextParts(run: Run | undefined): ContextPart[] {
  if (run?.context === undefined || run.base === undefined) return [];
  const grown = run.context - run.base;
  const replies = Math.min(run.replies, Math.max(grown, 0));
  const held = [...run.held.values()].reduce((a, b) => a + b, 0);
  const results = Math.min(held, Math.max(grown - replies, 0));
  const other = Math.max(grown - replies - results, 0);
  const parts: ContextPart[] = [
    { key: "start", label: "First request", tokens: run.base, exact: true },
    { key: "results", label: "Call results", tokens: results, exact: false },
    { key: "replies", label: "Replies", tokens: replies, exact: true },
    { key: "other", label: "Prompts and the rest", tokens: other, exact: false },
  ];
  return parts.filter((p) => p.tokens > 0);
}

/**
 * Here, but neither used nor in context. An agent that worked has a tint, also when no
 * call names it.
 */
export const isQuiet = (n: LiveNode): boolean =>
  n.uses === 0 && n.tint === undefined && !n.loaded && !n.main;
