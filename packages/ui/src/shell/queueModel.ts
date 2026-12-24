/**
 * The Fix queue as data: findings of `findings/list` grouped into tiers that
 * share one unit, ranked inside a tier, each row saying why it ranks there.
 * What needs no fix (`info`) is a note, in a tier of its own after the others.
 * Pure; no React. Screens use it for counts (the TO FIX tile, the item page's
 * fixes); the `FixQueue` component draws it.
 */
import type { Finding, SessionRef } from "@daedalyze/server/protocol";
import { formatNumber, plural } from "../format.ts";
import { vendorLabel } from "../labels.ts";
import type { ContextRef } from "../store.ts";
import type { FileLocation } from "../transport.ts";
import type { LevelName, OriginTagKind } from "../ui/primitives.tsx";

/** `Finding.impact`: what the finding costs in context tokens (see the protocol). */
export interface FindingImpact {
  tokens: number;
  per: "session" | "once";
  sessions?: number;
}

export type Tier = "tokens" | "broken" | "drift" | "notes";
/** What a finding is about; it decides the figure of its row. */
export type Topic = Exclude<Tier, "notes"> | "hygiene";

/** The tiers in queue order; inside a tier, except the notes, every row has the same unit and sort key. */
export const TIERS: readonly { id: Tier; label: string; unit: string }[] = [
  { id: "tokens", label: "Costs tokens", unit: "tokens × session starts, biggest first" },
  { id: "broken", label: "Broken or not in config", unit: "severity, then sessions in the logs" },
  { id: "drift", label: "Drift", unit: "least alike first" },
  { id: "notes", label: "Notes", unit: "topic; nothing here is broken" },
];

export type QueueOrder = "tiers" | "severity" | "tokens";

export interface QueueRow {
  /** Stable key: dismissals are kept by it. */
  id: string;
  /** The findings of the row: one, or several alike (the same ghost in two vendors). */
  findings: Finding[];
  tier: Tier;
  topic: Topic;
  level: Exclude<LevelName, "ok">;
  title: string;
  /** The finding's message in plain English; for a merged ghost, one sentence for all. */
  detail: string;
  /** Its recommendation. */
  fix?: string;
  /** The figure at the right of the row, in the unit of its tier: `−4,120 tok`, `2 sessions`, `96% alike`. */
  impact: string;
  impactTitle: string;
  /** Why it ranks there: `4,120 tok × 30 sessions = 123,600`. */
  reason: string;
  /** Sort key inside the tier, larger first. */
  score: number;
  /** Tokens the row costs per start (0 when not about tokens). */
  tokens: number;
  origin: OriginTagKind;
  nodeId?: string;
  related?: string[];
  location?: FileLocation;
  sessions: NonNullable<Finding["sessions"]>;
  /** Vendors the row concerns. */
  vendors: string[];
  /** For budget findings: the agent (`null`: main agent). */
  agent?: string | null;
}

const LEVEL_RANK: Record<string, number> = { error: 0, warn: 1, info: 2 };
const TIER_RANK: Record<Tier, number> = { tokens: 0, broken: 1, drift: 2, notes: 3 };
const TOPIC_RANK: Record<Topic, number> = { tokens: 0, broken: 1, drift: 2, hygiene: 3 };

export const impactOf = (f: Finding): FindingImpact | undefined =>
  (f as Finding & { impact?: FindingImpact }).impact;

/** The vendor of a node from its stable id `vendor:kind:layer:name`. */
export const vendorOfNode = (nodeId: string): string => nodeId.split(":")[0] ?? "";

/** The tier of a finding: tokens first, then broken things, drift; notes last. */
export const tierOf = (f: Finding): Tier => {
  const topic = topicOf(f);
  return f.level === "info" || topic === "hygiene" ? "notes" : topic;
};

/** What a finding is about, whatever its level. */
export function topicOf(f: Finding): Topic {
  const impact = impactOf(f);
  if ((impact && impact.tokens > 0) || f.source === "budget") return "tokens";
  // Loaded at every start but never used, of unknown size (MCP tool schemas): still a token cost.
  if (f.code === "trace/never-used" && !impact) return "tokens";
  if (f.source === "drift") return "drift";
  if (f.level === "info") return "hygiene";
  return "broken";
}

const humanize = (code: string) => {
  const tail = code.split("/").at(-1) ?? code;
  const text = tail.replace(/[-_]+/g, " ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** A short title: `Not in config: skill deploy-prod`, `Diverged: CLAUDE.md`, else the message. */
export function titleOf(f: Finding, nameOf: (nodeId: string) => string | undefined): string {
  const ghost = /^(\S+) (.+?) was used in /.exec(f.message);
  if (f.code === "trace/unknown-component" && ghost)
    return `Not in config: ${ghost[1]} ${ghost[2]}`;
  if (f.source === "budget") {
    const who = f.agent ? f.agent : "Main agent";
    return `Over the ${f.level === "error" ? "fail" : "warn"} limit: ${who}`;
  }
  const name = f.nodeId ? nameOf(f.nodeId) : undefined;
  if (name) return `${humanize(f.code)}: ${name}`;
  return f.message;
}

/** `used in 1 session(s)` → `used in 1 session`: the server's counted nouns in plain English. */
export const plainCounts = (text: string): string =>
  text.replace(/\b(\d+) ([a-z]+)\(s\)/gi, (_, n: string, noun: string) => plural(Number(n), noun));

/**
 * The sentence of a row: the finding's message, except for a ghost seen in
 * several vendors, whose sentence is built from all of them (`Used in 2
 * sessions (Codex, Claude Code) but not in your config.`).
 */
export function detailOf(group: readonly Finding[], sessions: readonly SessionRef[]): string {
  const f = group[0] as Finding;
  if (f.code !== "trace/unknown-component") return plainCounts(f.message);
  let count = sessions.length;
  if (count === 0) {
    for (const g of group) count += Number(/in (\d+) session/.exec(g.message)?.[1] ?? 0);
  }
  const vendors = [...new Set(sessions.map((s) => s.vendor))].map(vendorLabel);
  const where = vendors.length > 0 ? ` (${vendors.join(", ")})` : "";
  const used = count > 0 ? `Used in ${plural(count, "session")}${where}` : "Used in the logs";
  return `${used} but not in your config.`;
}

/** Stable id of a finding (no id in the protocol): code, node, place and message. */
export function findingKey(f: Finding): string {
  const at = f.location ? `${f.location.file}:${f.location.range[0]}` : "";
  return [f.code, f.nodeId ?? "", f.vendor ?? "", f.agent ?? "", at, f.message].join("|");
}

function rowOf(
  group: Finding[],
  id: string,
  nameOf: (nodeId: string) => string | undefined,
): QueueRow {
  const f = group[0] as Finding;
  const tier = tierOf(f);
  const topic = topicOf(f);
  const impact = impactOf(f);
  const seen = new Set<string>();
  const sessions = group
    .flatMap((g) => g.sessions ?? [])
    .filter((s) => {
      const key = `${s.vendor}/${s.sessionId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  const vendors = [
    ...new Set(
      [
        f.vendor,
        f.nodeId ? vendorOfNode(f.nodeId) : undefined,
        ...sessions.map((s) => s.vendor),
      ].filter((v): v is string => !!v),
    ),
  ];
  let display = f.level as string;
  let reason = f.level as string;
  let score = 0;
  let tokens = 0;
  let impactTitle = "Level of the finding";
  if (topic === "tokens" && impact) {
    tokens = impact.tokens;
    const n = impact.sessions ?? 0;
    const per = impact.per === "session";
    display = `${f.source === "budget" ? "+" : "−"}${formatNumber(impact.tokens)} tok`;
    impactTitle = per ? "Tokens at every session start (estimate)" : "Tokens, once (estimate)";
    score = per ? impact.tokens * Math.max(n, 1) : impact.tokens;
    reason = per
      ? n > 0
        ? `${formatNumber(impact.tokens)} tok × ${plural(n, "start")} = ${formatNumber(impact.tokens * n)}`
        : `${formatNumber(impact.tokens)} tok at every start`
      : `${formatNumber(impact.tokens)} tok once`;
  } else if (topic === "tokens" && f.code === "trace/never-used") {
    display = "? tok";
    impactTitle = "Size unknown: MCP tool schemas need tools/list from the running server";
    reason = "size unknown · loaded at every start, never used";
    // After the rows whose cost is known: there is nothing to compare it with.
    score = -1;
  } else if (topic === "drift") {
    const sim = /similarity ([\d.]+)/.exec(f.message);
    const pct = sim ? Math.round(Number(sim[1]) * 100) : undefined;
    impactTitle = "Text similarity of the pair";
    if (pct !== undefined) {
      display = `${pct}% alike`;
      reason = `${f.level} · ${pct}% alike`;
      score = 200 - pct;
    } else {
      display = humanize(f.code).toLowerCase();
      reason = `${f.level} · ${display}`;
      score = 1;
    }
  } else if (sessions.length > 0) {
    display = plural(sessions.length, "session");
    impactTitle = "Sessions in the logs";
    reason = `${f.level} · ${plural(sessions.length, "session")}`;
    score = sessions.length;
  }
  return {
    id,
    findings: group,
    tier,
    topic,
    level: f.level,
    title: titleOf(f, nameOf),
    detail: detailOf(group, sessions),
    fix: f.recommendation,
    impact: display,
    impactTitle,
    reason,
    score,
    tokens,
    // The origin of the number shown: impact tokens are counted locally (an estimate).
    origin: topic === "tokens" && impact ? "est" : f.source === "trace" ? "logs" : "config",
    nodeId: f.nodeId,
    related: f.related,
    location: f.location ? { file: f.location.file, line: f.location.range[0] } : undefined,
    sessions,
    vendors,
    agent: f.source === "budget" ? (f.agent ?? null) : undefined,
  };
}

/**
 * The queue rows of `findings/list`, in tier order (tier, then level, then
 * score). Findings from the logs without a node or a place (the same ghost
 * seen in two vendors) are merged into one row, and so are the copies of one
 * duplicated rule: its fix offers a choice of which one goes. `nameOf` names a node for
 * titles (`nodeDisplayName` of the IR node).
 */
export function buildQueue(
  findings: readonly Finding[],
  nameOf: (nodeId: string) => string | undefined = () => undefined,
): QueueRow[] {
  const groups = new Map<string, Finding[]>();
  for (const f of findings) {
    const key =
      !f.nodeId && !f.location
        ? `${f.code}|${f.message}`
        : f.code === "context/duplicate-rule" && f.nodeId
          ? `${f.code}|${[f.nodeId, ...(f.related ?? [])].sort().join("|")}`
          : findingKey(f);
    const group = groups.get(key);
    if (group) group.push(f);
    else groups.set(key, [f]);
  }
  return sortQueue(
    [...groups].map(([key, group]) => rowOf(group, key, nameOf)),
    "tiers",
  );
}

/** Re-orders rows: by `tiers` (default), `severity` first, or `tokens` first. */
export function sortQueue(rows: readonly QueueRow[], order: QueueOrder): QueueRow[] {
  const byTier = (a: QueueRow, b: QueueRow) => TIER_RANK[a.tier] - TIER_RANK[b.tier];
  const byLevel = (a: QueueRow, b: QueueRow) =>
    (LEVEL_RANK[a.level] ?? 3) - (LEVEL_RANK[b.level] ?? 3);
  const byScore = (a: QueueRow, b: QueueRow) => b.score - a.score;
  const byTitle = (a: QueueRow, b: QueueRow) => a.title.localeCompare(b.title);
  const out = [...rows];
  if (order === "severity") out.sort((a, b) => byLevel(a, b) || byTier(a, b) || byScore(a, b));
  else if (order === "tokens")
    out.sort((a, b) => b.tokens * 1e6 + b.score - (a.tokens * 1e6 + a.score) || byLevel(a, b));
  else
    out.sort(
      (a, b) =>
        byTier(a, b) ||
        TOPIC_RANK[a.topic] - TOPIC_RANK[b.topic] ||
        (a.tier === "tokens" ? 0 : byLevel(a, b)) ||
        byScore(a, b) ||
        byTitle(a, b),
    );
  return out;
}

/**
 * Does a row concern an agent? Budget rows name their agent; rows about a
 * node concern the agents that carry it at start (`carried`: node ids of
 * `context/get` for that agent), the subagent's own node (`agentNodeId`), and
 * the main agent of the node's vendor; rows from the logs concern the main
 * agent of the vendors of their sessions.
 */
export function rowConcerns(
  row: QueueRow,
  agent: ContextRef,
  carried: ReadonlySet<string> = new Set(),
  agentNodeId?: string,
): boolean {
  if (row.agent !== undefined) {
    return row.vendors.includes(agent.vendor) && row.agent === agent.agent;
  }
  if (row.nodeId) {
    if (carried.has(row.nodeId) || row.nodeId === agentNodeId) return true;
    return agent.agent === null && vendorOfNode(row.nodeId) === agent.vendor;
  }
  return agent.agent === null && row.vendors.includes(agent.vendor);
}

/**
 * The two numbers the UI shows of a list of rows, the same everywhere: what
 * is to fix (errors and warnings), and the notes.
 */
export function countToFix(rows: readonly QueueRow[]): { toFix: number; notes: number } {
  const { error, warn, info } = countLevels(rows);
  return { toFix: error + warn, notes: info };
}

/** Counts of a list of rows by level, for badges: `{ error, warn, info }`. */
export function countLevels(rows: readonly QueueRow[]): Record<"error" | "warn" | "info", number> {
  const counts = { error: 0, warn: 0, info: 0 };
  for (const r of rows) counts[r.level] += 1;
  return counts;
}
