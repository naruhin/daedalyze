/** Pure helpers of the Sessions screen: types, event descriptions, agent tree. No DOM. */
import type {
  AgentRun,
  EventsResult,
  SessionDetail,
  SessionsResult,
} from "@daedalyze/server/protocol";
import { formatNumber, formatTokens } from "../../format.ts";
import { kindLabel } from "../../labels.ts";

export type SessionSummary = SessionsResult["sessions"][number];
export type TimelineEvent = EventsResult["events"][number];
export type EventType = TimelineEvent["type"];
export type EventCounts = SessionDetail["counts"];

/** Order of event types in filters and counts: the life of a session. */
export const EVENT_TYPES: readonly EventType[] = [
  "session.start",
  "prompt.submitted",
  "instruction.loaded",
  "model.call",
  "tool.call",
  "tool.result",
  "skill.invoked",
  "agent.spawned",
  "agent.returned",
  "hook.fired",
  "mcp.call",
  "permission.requested",
  "context.compacted",
  "error",
  "session.end",
];

/** Families of event types for the filter chips; the raw types stay under "More types". */
export interface EventFamily {
  id: string;
  label: string;
  types: readonly EventType[];
  /**
   * Colour variable of the family's dot, fixed: it does not follow the types a
   * session happens to have, and only "Errors" uses a state colour.
   */
  color: string;
}

export const EVENT_FAMILIES: readonly EventFamily[] = [
  { id: "prompts", label: "Prompts", types: ["prompt.submitted"], color: "--dz-fg" },
  { id: "model", label: "Model", types: ["model.call"], color: "--dz-event-model" },
  {
    id: "tools",
    label: "Tools",
    types: ["tool.call", "tool.result", "mcp.call", "permission.requested"],
    color: "--dz-chart-6",
  },
  {
    id: "delegation",
    label: "Skills & agents",
    types: ["skill.invoked", "agent.spawned", "agent.returned"],
    color: "--dz-kind-agent",
  },
  { id: "hooks", label: "Hooks", types: ["hook.fired"], color: "--dz-kind-hook" },
  {
    id: "context",
    label: "Context",
    types: ["instruction.loaded", "context.compacted"],
    color: "--dz-kind-instruction",
  },
  { id: "errors", label: "Errors", types: ["error"], color: "--dz-error" },
];

export type Tone = "error" | "warn" | "ok";

export interface Description {
  /** One line, without bodies: the logs keep sizes and digests only. */
  text: string;
  /** Secondary detail: a command, paths, an agent id. */
  detail?: string;
  tone?: Tone;
}

const seconds = (ms: number | undefined): string | undefined =>
  ms === undefined ? undefined : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

const bytes = (n: number | undefined): string | undefined =>
  n === undefined ? undefined : `${formatNumber(n)} B`;

const tokens = (n: number | undefined, label = "tokens"): string | undefined =>
  n === undefined ? undefined : `${formatTokens(n)} ${label}`;

const join = (...parts: (string | undefined | false)[]): string =>
  parts.filter((p): p is string => typeof p === "string" && p.length > 0).join(" · ");

/** Last segment of a path in either separator style. */
export const baseName = (path: string): string => path.split(/[\\/]/).pop() || path;

/** One-line description of an event per type. */
export function describe(event: TimelineEvent): Description {
  switch (event.type) {
    case "session.start":
      return {
        text: join(
          event.from === "run" ? "Run started" : "Session started",
          event.model,
          event.vendorVersion && `v${event.vendorVersion}`,
          event.gitBranch && `branch ${event.gitBranch}`,
        ),
        detail: event.cwd,
      };
    case "session.end":
      return { text: "Session ended" };
    case "instruction.loaded":
      return {
        text: join(
          `Loaded ${event.file ? baseName(event.file) : "instructions"}`,
          event.reason,
          tokens(event.tokens),
        ),
        detail: event.file,
      };
    case "prompt.submitted":
      return {
        text: join(
          event.scenario ? `Prompt of scenario ${event.scenario}` : "User prompt",
          tokens(event.tokens),
          bytes(event.bytes),
        ),
      };
    case "model.call":
      return {
        text: join(
          event.model,
          `in ${formatTokens(event.inputTokens)}`,
          event.cachedTokens !== undefined && `cached ${formatTokens(event.cachedTokens)}`,
          event.cacheWriteTokens !== undefined &&
            `cache write ${formatTokens(event.cacheWriteTokens)}`,
          `out ${formatTokens(event.outputTokens)}`,
          seconds(event.durationMs),
        ),
      };
    case "tool.call":
      return {
        text: join(`${event.tool} called`, event.paths?.map(baseName).join(", ")),
        detail: event.paths?.join("\n"),
      };
    case "tool.result":
      return {
        text: join(
          `${event.tool} → ${event.status}`,
          tokens(event.resultTokens),
          bytes(event.resultBytes),
          seconds(event.durationMs),
        ),
        tone: event.status === "ok" ? undefined : event.status === "error" ? "error" : "warn",
      };
    case "skill.invoked":
      return {
        text: join(
          `Skill ${event.skill}`,
          event.by === "user" ? "typed by the user" : event.by === "model" && "called by the model",
        ),
      };
    case "agent.spawned":
      return { text: `Spawned agent ${event.agent}`, detail: event.agentId };
    case "agent.returned":
      return {
        text: join(
          `Agent ${event.agent} returned`,
          tokens(event.returnedTokens, "tokens returned"),
          tokens(event.totalTokens, "tokens spent"),
          seconds(event.durationMs),
        ),
        detail: event.agentId,
      };
    case "hook.fired":
      return {
        text: join(
          `Hook ${event.hookName ?? event.rawEvent}`,
          `decision ${event.decision}`,
          event.exitCode !== undefined && `exit ${event.exitCode}`,
          seconds(event.durationMs),
        ),
        detail: event.command,
        tone:
          event.decision === "block" || (event.exitCode !== undefined && event.exitCode !== 0)
            ? "warn"
            : undefined,
      };
    case "mcp.call":
      return { text: join(`MCP ${event.server} · ${event.tool}`, tokens(event.resultTokens)) };
    case "context.compacted":
      return {
        text: join(
          `Context compacted${event.trigger ? ` (${event.trigger})` : ""}`,
          event.tokensAfter === undefined
            ? `${formatTokens(event.tokensBefore)} → ? tokens (size after not logged)`
            : `${formatTokens(event.tokensBefore)} → ${formatTokens(event.tokensAfter)} tokens`,
        ),
        tone: "warn",
      };
    case "permission.requested":
      return {
        text: `Permission for ${event.tool}: ${event.decision}`,
        tone: event.decision === "deny" ? "warn" : undefined,
      };
    case "error":
      return { text: `${event.errorType}: ${event.message}`, tone: "error" };
  }
}

/**
 * `Skill security-checklist` from `claude-code:skill:project:security-checklist`;
 * hooks read as on the graph: `Hook PreToolUse · Bash` from
 * `…:hook:project:PreToolUse:Bash:0.0`.
 */
export function nodeLabel(id: string): string {
  const parts = id.split(":");
  if (parts.length < 4) return id;
  const kind = parts[1] ?? "";
  let name = parts.slice(3).join(":");
  if (kind === "hook") {
    const segments = parts.slice(3);
    if (segments.length >= 2 && /^\d+(\.\d+)*$/.test(segments[segments.length - 1] ?? "")) {
      segments.pop();
    }
    const [event, ...matcher] = segments;
    name = `${event} · ${matcher.join(":") || "any tool"}`;
  }
  return `${kindLabel(kind)} ${name}`;
}

/** Events that carry what a tool call did, shown in place of the bare `tool.call`. */
const ACTION_TYPES: ReadonlySet<EventType> = new Set([
  "skill.invoked",
  "agent.spawned",
  "mcp.call",
]);

/**
 * The compact timeline: one row per action. A tool call and its result (same
 * `callId`) become one row, the call itself or the richer event it caused
 * (`skill.invoked`, `agent.spawned`, `mcp.call`). Works on the loaded events
 * only: a result on a page not loaded yet is `null` ("…"), and nothing is
 * hidden whose partner is not loaded.
 */
export function mergeCalls(events: readonly TimelineEvent[]): {
  /** Result of the row's call by event index; `null`: not loaded yet. */
  results: Map<number, TimelineEvent | null>;
  /** Indexes of events folded into another row. */
  hidden: Set<number>;
} {
  const groups = new Map<
    string,
    { call?: TimelineEvent; action?: TimelineEvent; result?: TimelineEvent }
  >();
  for (const e of events) {
    const callId = (e as { callId?: string }).callId;
    if (!callId) continue;
    const key = `${e.agentPath.join("/")}|${callId}`;
    const group = groups.get(key) ?? {};
    if (e.type === "tool.call") group.call ??= e;
    else if (e.type === "tool.result") group.result ??= e;
    else if (ACTION_TYPES.has(e.type)) group.action ??= e;
    else continue;
    groups.set(key, group);
  }
  const results = new Map<number, TimelineEvent | null>();
  const hidden = new Set<number>();
  for (const { call, action, result } of groups.values()) {
    const primary = action ?? call;
    if (!primary) continue;
    results.set(primary.index, result ?? null);
    if (action && call) hidden.add(call.index);
    if (result) hidden.add(result.index);
  }
  return { results, hidden };
}

/** One line for a call merged with its result: `Read users.ts → ok · 26 B · 1.0s`. */
export function describeMerged(
  primary: TimelineEvent,
  result: TimelineEvent | null | undefined,
): Description {
  const base = describe(primary);
  const head =
    primary.type === "tool.call"
      ? [primary.tool, primary.paths?.map(baseName).join(", ")].filter(Boolean).join(" ")
      : base.text;
  if (result === undefined) return base;
  if (result === null || result.type !== "tool.result") {
    return { ...base, text: `${head} → …` };
  }
  const ms = result.durationMs ?? Date.parse(result.ts) - Date.parse(primary.ts);
  return {
    text: join(
      `${head} → ${result.status}`,
      tokens(result.resultTokens),
      bytes(result.resultBytes),
      Number.isFinite(ms) && ms > 0 ? seconds(ms) : undefined,
    ),
    ...(base.detail !== undefined ? { detail: base.detail } : {}),
    ...(result.status === "ok"
      ? base.tone
        ? { tone: base.tone }
        : {}
      : { tone: result.status === "error" ? "error" : "warn" }),
  };
}

/** Whether an event matches every word of a search (its description, detail, type and refs). */
export function matchesSearch(event: TimelineEvent, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const d = describe(event);
  const text = [event.type, d.text, d.detail ?? "", ...event.refs, ...event.refs.map(nodeLabel)]
    .join("\n")
    .toLowerCase();
  return words.every((w) => text.includes(w));
}

/** Search words of a query, lower case. */
export const searchWords = (query: string): string[] =>
  query.trim().toLowerCase().split(/\s+/).filter(Boolean);

export interface AgentRow {
  run: AgentRun;
  depth: number;
  /** `code-reviewer#a1b2c3`: the name and the shortest id slice unique in the tree. */
  label: string;
}

/** Key of an agent path, for maps and React keys. */
export const pathKey = (path: readonly string[]): string => path.join("/");

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Id of a run: what follows `#` in the last element of its path. */
const runId = (run: AgentRun): string => {
  const last = run.path[run.path.length - 1] ?? run.name;
  const hash = last.indexOf("#");
  return hash >= 0 ? last.slice(hash + 1) : "";
};

/**
 * A slice of an id `length` long. UUIDs (Codex, v7) keep their end: their start
 * is a timestamp shared by agents spawned within the same minute.
 */
const idSlice = (id: string, length: number): string =>
  length >= id.length ? id : UUID.test(id) ? id.slice(-length) : id.slice(0, length);

/** Labels of runs of one name: the shortest id slices (8 characters at least) that differ. */
function labelsOf(name: string, ids: string[]): string[] {
  const longest = Math.max(0, ...ids.map((id) => id.length));
  for (let length = 8; ; length++) {
    const slices = ids.map((id) => idSlice(id, length));
    if (new Set(slices).size === slices.length || length >= longest) {
      return slices.map((slice) => (slice ? `${name}#${slice}` : name));
    }
  }
}

/** The agent tree, depth-first, with a label for each run unique in the tree. */
export function flattenAgents(root: AgentRun): AgentRow[] {
  const rows: { run: AgentRun; depth: number }[] = [];
  const visit = (run: AgentRun, depth: number) => {
    rows.push({ run, depth });
    for (const child of run.children) visit(child, depth + 1);
  };
  visit(root, 0);

  const byName = new Map<string, number[]>();
  rows.forEach(({ run }, i) => {
    byName.set(run.name, [...(byName.get(run.name) ?? []), i]);
  });
  const labels: string[] = [];
  for (const [name, indexes] of byName) {
    const named = labelsOf(
      name,
      indexes.map((i) => runId(rows[i]?.run ?? root)),
    );
    indexes.forEach((i, k) => {
      labels[i] = named[k] ?? name;
    });
  }
  // Same name and same id (or no id) under different parents: number them.
  const seen = new Map<string, number>();
  return rows.map(({ run, depth }, i) => {
    const base = labels[i] ?? run.name;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { run, depth, label: n === 1 ? base : `${base} (${n})` };
  });
}

/** Duration between two ISO timestamps, `33s`, `4m 05s`, `2h 10m`, `18d 20h`. */
export function duration(from: string | null, to: string | null): string | undefined {
  if (!from || !to) return undefined;
  const ms = Date.parse(to) - Date.parse(from);
  if (!Number.isFinite(ms) || ms < 0) return undefined;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  // Resumed sessions can span days.
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, "0")}h`;
}
