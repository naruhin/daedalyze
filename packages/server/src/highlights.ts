/**
 * What matters now: the few things worth knowing first about a harness, in
 * plain words, each with one place to go. Pure and without Node imports: the
 * UI ranks the findings the user has not dismissed, the CLI all of them.
 */
import type { NodeKind } from "@daedalyze/ir";
import type { RuleStatusRow } from "@daedalyze/runner";
import type { Finding, SessionRef, SessionStats } from "./protocol.ts";

export const MAX_HIGHLIGHTS = 5;
/** Of the newest session: from this many calls on it is worth a look. */
export const DENIED_CALLS = 3;
export const FAILED_CALLS = 5;

export type HighlightTarget =
  | { to: "import" }
  /** Read the user layer too (`workspace/layers`). */
  | { to: "user-layer" }
  /** The Fix queue; `codes`: what the statement is about. */
  | { to: "queue"; codes: string[] }
  | { to: "component"; nodeId: string }
  | { to: "context"; vendor: string; agent: string | null }
  | { to: "session"; session: SessionRef }
  | { to: "rules" }
  | { to: "vendors" };

export interface Highlight {
  /** Topic; at most one statement of each. */
  code:
    | "no-harness"
    | "no-sessions"
    | "errors"
    | "never-used"
    | "budget"
    | "rules-violated"
    | "hook-blocks"
    | "last-session"
    | "broken"
    | "drift"
    | "user-layer"
    | "healthy";
  level: "error" | "warn" | "info" | "ok";
  text: string;
  /** Absent when there is nothing to do. */
  target?: HighlightTarget;
}

export interface HighlightInput {
  findings: readonly Finding[];
  /** Imported sessions of the repository, and the newest one with its totals. */
  sessions: { total: number; last?: SessionRef & { summary?: SessionStats } };
  /** An adapter of this harness can import session logs. */
  canImport: boolean;
  components: number;
  /** Rows of `rules/get`; empty when no rule was tested. */
  rules?: readonly Pick<RuleStatusRow, "status" | "text">[];
}

const count = (n: number): string => n.toLocaleString("en-US");
const plural = (n: number, one: string, many = `${one}s`): string =>
  `${count(n)} ${n === 1 ? one : many}`;
const upper = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);
/** `a`, `a and b`, `a, b and c`. */
const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? (parts[0] ?? "") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;

const vendorOf = (nodeId: string): string => nodeId.split(":")[0] ?? "";
const kindOf = (nodeId: string): string => nodeId.split(":")[1] ?? "";
const KIND_WORD: Partial<Record<NodeKind, string>> = {
  mcpServer: "MCP server",
  instruction: "instruction file",
};
const kindWord = (kind: string): string => KIND_WORD[kind as NodeKind] ?? kind;

const nameOf = (nodeId: string): string => nodeId.split(":").slice(3).join(":");

/** The message of a finding as a sentence of its own; a budget names its agent. */
function sentence(f: Finding): string {
  if (f.source !== "budget") return upper(f.message);
  const vendor = f.vendor ? ` (${f.vendor})` : "";
  return `${f.agent ? `Agent ${f.agent}` : "Main agent"}${vendor}: ${f.message}`;
}

/** The same thing seen in the logs of two vendors is one thing. */
function distinct(findings: readonly Finding[]): Finding[] {
  const seen = new Set<string>();
  return findings.filter((f) => {
    if (f.nodeId || f.location) return true;
    const key = [f.code, f.message, f.agent ?? "", f.agent === undefined ? "" : f.vendor].join("|");
    return !seen.has(key) && seen.add(key);
  });
}

const codesOf = (findings: readonly Finding[]): string[] => [
  ...new Set(findings.map((f) => f.code)),
];

/** Where one finding leads: its component or agent; several lead to the queue. */
function targetOf(findings: readonly Finding[]): HighlightTarget {
  const [only, ...others] = findings;
  if (only && others.length === 0) {
    if (only.source === "budget" && only.vendor)
      return { to: "context", vendor: only.vendor, agent: only.agent ?? null };
    if (only.nodeId) return { to: "component", nodeId: only.nodeId };
  }
  return { to: "queue", codes: codesOf(findings) };
}

function errors(found: readonly Finding[]): Highlight | undefined {
  const [first] = found;
  if (!first) return undefined;
  const message = sentence(first);
  return {
    code: "errors",
    level: "error",
    text: found.length === 1 ? message : `${plural(found.length, "error")}. The first: ${message}`,
    target: targetOf(found),
  };
}

/** Of the vendor where the unused components cost most: tokens and sessions of two do not add up. */
function neverUsed(found: readonly Finding[]): Highlight | undefined {
  const byVendor = new Map<string, Finding[]>();
  for (const f of found) {
    if (!f.nodeId || kindOf(f.nodeId) === "hook") continue;
    const vendor = vendorOf(f.nodeId);
    byVendor.set(vendor, [...(byVendor.get(vendor) ?? []), f]);
  }
  const tokensOf = (group: readonly Finding[]) =>
    group.reduce((sum, f) => sum + (f.impact?.tokens ?? 0), 0);
  const [group] = [...byVendor.values()].sort(
    (a, b) => tokensOf(b) - tokensOf(a) || b.length - a.length,
  );
  if (!group) return undefined;
  const kinds = new Set(group.map((f) => kindOf(f.nodeId ?? "")));
  const [kind] = kinds;
  const name = nameOf(group[0]?.nodeId ?? "");
  const what =
    group.length === 1 && kind && name
      ? `${upper(kindWord(kind))} ${name}`
      : plural(group.length, kinds.size === 1 && kind ? kindWord(kind) : "component");
  const searched = Math.min(...group.flatMap((f) => f.searched ?? []));
  const sessions = Number.isFinite(searched) ? ` in ${plural(searched, "session")}` : "";
  const tokens = tokensOf(group);
  // A warning without a size: loaded at every start, but how much is not known.
  const unknown = group.filter((f) => f.level === "warn" && !f.impact).length;
  const cost =
    tokens > 0
      ? `, and cost${group.length === 1 ? "s" : ""} ${count(tokens)} tokens at every start${
          unknown > 0 ? ` (${count(unknown)} of unknown size not counted)` : ""
        }`
      : unknown > 0
        ? `, but ${unknown === group.length ? (unknown === 1 ? "is" : "are") : `${count(unknown)} ${unknown === 1 ? "is" : "are"}`} loaded at every start`
        : "";
  return {
    code: "never-used",
    level: tokens > 0 || unknown > 0 ? "warn" : "info",
    text: `${what} ${group.length === 1 ? "was" : "were"} never used${sessions}${cost}`,
    target: targetOf(group),
  };
}

function budget(found: readonly Finding[]): Highlight | undefined {
  const [first] = found;
  if (!first) return undefined;
  return {
    code: "budget",
    level: "warn",
    text:
      found.length === 1
        ? sentence(first)
        : `${plural(found.length, "context")} are over their token budget`,
    target: targetOf(found),
  };
}

function rulesViolated(rules: HighlightInput["rules"] = []): Highlight | undefined {
  const broken = rules.filter((r) => r.status === "violated");
  const [first] = broken;
  if (!first) return undefined;
  const text = first.text.replace(/\s+/g, " ").trim();
  return {
    code: "rules-violated",
    level: "warn",
    text:
      broken.length === 1
        ? `A rule is broken in test runs: ${text.length > 80 ? `${text.slice(0, 79)}…` : text}`
        : `${plural(broken.length, "rule")} are broken in test runs`,
    target: { to: "rules" },
  };
}

function hookBlocks(found: readonly Finding[]): Highlight | undefined {
  const [first] = found;
  if (!first) return undefined;
  return {
    code: "hook-blocks",
    level: "info",
    text:
      found.length === 1
        ? upper(first.message)
        : `${plural(found.length, "hook")} block at least half of their runs`,
    target: targetOf(found),
  };
}

function lastSession(last: HighlightInput["sessions"]["last"]): Highlight | undefined {
  const totals = last?.summary;
  if (!last || !totals) return undefined;
  const parts: string[] = [];
  if (totals.denied >= DENIED_CALLS) parts.push(`${plural(totals.denied, "call")} denied`);
  if (totals.toolFailures >= FAILED_CALLS)
    parts.push(`${plural(totals.toolFailures, "call")} failed`);
  const calls = parts.length > 0;
  if (totals.compactions > 0) parts.push(plural(totals.compactions, "context compaction"));
  if (parts.length === 0) return undefined;
  return {
    code: "last-session",
    level: calls ? "warn" : "info",
    text: `The last session had ${listed(parts)}`,
    target: { to: "session", session: { vendor: last.vendor, sessionId: last.sessionId } },
  };
}

function broken(found: readonly Finding[]): Highlight | undefined {
  const [first] = found;
  if (!first) return undefined;
  const target = targetOf(found);
  if (found.length === 1) {
    return { code: "broken", level: "warn", text: upper(first.message), target };
  }
  const of = (code: string) => found.filter((f) => f.code === code).length;
  const ghosts = of("trace/unknown-component");
  const links = of("references/unresolved");
  const rest = found.length - ghosts - links;
  const parts = [
    ...(ghosts > 0 ? [`${count(ghosts)} used but not in the config`] : []),
    ...(links > 0 ? [plural(links, "broken reference")] : []),
    ...(rest > 0 ? [plural(rest, "other warning")] : []),
  ];
  const text =
    rest === found.length
      ? `${plural(found.length, "warning")} about the config`
      : ghosts === found.length
        ? `${count(ghosts)} components were used in sessions but are not in the config`
        : links === found.length
          ? `${count(links)} references in the config are broken`
          : `${plural(found.length, "thing")} look broken: ${listed(parts)}`;
  return { code: "broken", level: "warn", text, target };
}

/**
 * Used in sessions, not in the repository, and the user layer was not read: the
 * engine reports these as `info`, since they may well be the user's own.
 */
function userLayer(found: readonly Finding[]): Highlight | undefined {
  if (found.length === 0) return undefined;
  return {
    code: "user-layer",
    level: "info",
    text: `${plural(found.length, "component")} used in sessions ${found.length === 1 ? "is" : "are"} not in this repository. Your personal settings, which are not counted, may hold ${found.length === 1 ? "it" : "them"}`,
    target: { to: "user-layer" },
  };
}

function drift(found: readonly Finding[]): Highlight | undefined {
  if (found.length === 0) return undefined;
  return {
    code: "drift",
    level: "warn",
    text: `${plural(found.length, "component differs", "components differ")} between the vendors`,
    target: { to: "vendors" },
  };
}

/**
 * Up to `MAX_HIGHLIGHTS` statements, the most important first; never none.
 * `info` findings are left to the queue, except unused components and hooks
 * that block.
 */
export function highlights(input: HighlightInput): Highlight[] {
  const { sessions, canImport, components, rules } = input;
  const all = distinct(input.findings);
  const urgent = all.filter((f) => f.level === "error");
  const others = all.filter((f) => f.level !== "error");
  const warnings = others.filter((f) => f.level === "warn");
  const own = new Set(["trace/never-used", "trace/hook-blocks"]);
  const unused = neverUsed(others.filter((f) => f.code === "trace/never-used"));
  const free = unused?.level === "info";

  const ranked: (Highlight | undefined)[] = [
    canImport && sessions.total === 0
      ? {
          code: "no-sessions",
          level: "info",
          text: "No session is imported yet. Import your logs to see what is used and what only costs tokens",
          target: { to: "import" },
        }
      : undefined,
    errors(urgent),
    free ? undefined : unused,
    budget(warnings.filter((f) => f.source === "budget")),
    rulesViolated(rules),
    hookBlocks(others.filter((f) => f.code === "trace/hook-blocks")),
    lastSession(sessions.last),
    broken(
      warnings.filter((f) => f.source !== "budget" && f.source !== "drift" && !own.has(f.code)),
    ),
    drift(warnings.filter((f) => f.source === "drift")),
    free ? unused : undefined,
    userLayer(others.filter((f) => f.code === "trace/unknown-component" && f.level === "info")),
  ];
  // The order above holds inside a level; the import is the one thing that goes before all.
  const urgency = (h: Highlight) =>
    h.code === "no-sessions" ? -1 : ["error", "warn", "info"].indexOf(h.level);
  const found = ranked
    .filter((h) => h !== undefined)
    .sort((a, b) => urgency(a) - urgency(b))
    .slice(0, MAX_HIGHLIGHTS);
  if (found.length > 0) return found;

  if (components === 0) {
    return [
      { code: "no-harness", level: "info", text: "No agent harness was found in this repository" },
    ];
  }
  const checked = [
    plural(components, "component"),
    ...(sessions.total > 0 ? [plural(sessions.total, "session")] : []),
  ];
  const notes = all.length;
  return [
    {
      code: "healthy",
      level: "ok",
      text: `Nothing needs your attention: ${listed(checked)} checked${
        notes > 0 ? `, ${plural(notes, "small note")} in the fix queue` : ""
      }`,
      ...(notes > 0 ? { target: { to: "queue" as const, codes: codesOf(all) } } : {}),
    },
  ];
}
