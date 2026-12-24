/** Names shown for kinds and nodes, the same on every screen. Pure; no DOM. */

const KIND: Record<string, [one: string, many: string]> = {
  instruction: ["Instruction", "Instructions"],
  rule: ["Rule", "Rules"],
  document: ["Document", "Documents"],
  skill: ["Skill", "Skills"],
  command: ["Command", "Commands"],
  agent: ["Agent", "Agents"],
  hook: ["Hook", "Hooks"],
  mcpServer: ["MCP server", "MCP servers"],
  tool: ["Tool", "Tools"],
  permission: ["Permission", "Permissions"],
  plugin: ["Plugin", "Plugins"],
};

/** `MCP server`, or `MCP servers` with `plural`; an unknown kind as it is. */
export function kindLabel(kind: string, options: { plural?: boolean } = {}): string {
  const names = KIND[kind];
  if (!names) return kind;
  return options.plural ? names[1] : names[0];
}

/** The fields of a node a display name needs; any IR node has them. */
export interface NamedNode {
  kind: string;
  name: string;
  rawEvent?: string;
  matcher?: string;
}

/**
 * A readable name: hooks as `PreToolUse · ^Bash$` (`any tool` without a
 * matcher) instead of their id-like name `PreToolUse:^Bash$:0.0`. Keep the raw
 * name in a `title` or the details. Other kinds keep their name.
 */
export function nodeDisplayName(node: NamedNode): string {
  if (node.kind !== "hook" || !node.rawEvent) return node.name;
  return `${node.rawEvent} · ${node.matcher || "any tool"}`;
}

/**
 * Fixed three-letter codes of the kinds, for tags that must never truncate
 * (`SUB` is a subagent). Unknown kinds take their first three letters.
 */
const KIND_CODE: Record<string, string> = {
  instruction: "INS",
  rule: "RUL",
  document: "DOC",
  skill: "SKL",
  command: "CMD",
  agent: "SUB",
  hook: "HOK",
  mcpServer: "MCP",
  tool: "TOL",
  permission: "PRM",
  plugin: "PLG",
};

export const kindCode = (kind: string): string => KIND_CODE[kind] ?? kind.slice(0, 3).toUpperCase();

const VENDOR: Record<string, [name: string, mono: string]> = {
  "claude-code": ["Claude Code", "CC"],
  codex: ["Codex", "CX"],
  opencode: ["OpenCode", "OC"],
  cursor: ["Cursor", "CU"],
  custom: ["Custom", "CU"],
};

/** `Claude Code` for `claude-code`; an unknown vendor id as it is. */
export const vendorLabel = (vendor: string): string => VENDOR[vendor]?.[0] ?? vendor;

/** Two letters for the agent emblem: `CC`, `CX`. */
export const vendorMono = (vendor: string): string =>
  VENDOR[vendor]?.[1] ?? vendor.slice(0, 2).toUpperCase();

/** `Main agent` for the main agent (`null`), else the subagent's name. */
export const agentLabel = (agent: string | null | undefined): string => agent ?? "Main agent";

/** The fields of a session its name and facts need: `SessionSummary` and the optional fields the server may add. */
export interface TitledSession {
  vendor: string;
  sessionId: string;
  startedAt: string | null;
  model: string | null;
  /** Git branch at the start, when the log records it. */
  branch?: string | null;
  /** Totals of `sessions/list`: the branch and the most used skill, when logged. */
  summary?: { name?: string; branch?: string };
  /** Own name of the user. */
  label?: { name?: string };
}

const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `Dec 2, 10:00` in local time; `—` without a time. */
export function shortDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${months[d.getMonth()]} ${d.getDate()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The name a session has without an own one: from its files, tools and times, else its facts. */
export const automaticName = (session: TitledSession): string =>
  session.summary?.name || sessionFacts(session);

/** The name of a session: the user's own, else the automatic one. */
export const sessionName = (session: TitledSession): string =>
  session.label?.name || automaticName(session);

/** Name and facts in one line, for screen readers and tooltips. */
export function sessionTitle(session: TitledSession): string {
  const name = sessionName(session);
  const facts = sessionFacts(session);
  return name === facts ? facts : `${name}, ${facts}`;
}

/**
 * The second line under the name of a session: `Codex · Dec 2, 10:00 · main ·
 * gpt-5.1-codex` (vendor, start, branch when known, model when known).
 */
export function sessionFacts(session: TitledSession): string {
  return [
    vendorLabel(session.vendor),
    session.startedAt ? shortDateTime(session.startedAt) : session.sessionId,
    session.branch || session.summary?.branch || undefined,
    session.model || undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}
