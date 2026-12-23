/**
 * The text filter of `sessions/events`. Pure and without Node imports: the demo
 * of the UI and its tests answer the call with the same code.
 */
import type { TraceEvent, TraceEventType } from "@daedalyze/ir";

/** What people call an event on screen; the event's own values are added to it. */
const WORDS: Record<TraceEventType, string> = {
  "session.start": "Session started Run started branch",
  "session.end": "Session ended",
  "instruction.loaded": "Loaded instructions tokens",
  "prompt.submitted": "User prompt Prompt of scenario tokens",
  "model.call": "Model call in cached cache write out",
  "tool.call": "Tool called",
  "tool.result": "Tool result tokens",
  "skill.invoked": "Skill",
  "agent.spawned": "Spawned agent",
  "agent.returned": "Agent returned tokens spent",
  "hook.fired": "Hook decision exit",
  "mcp.call": "MCP tokens",
  "context.compacted": "Context compacted tokens",
  "permission.requested": "Permission for",
  error: "Error",
};

/** Kinds of components as shown, where the id spells them differently. */
const KINDS: Record<string, string> = { mcpServer: "MCP server" };

/** Fields that say nothing a person would search for. */
const SKIPPED = new Set([
  "type",
  "ts",
  "sessionId",
  "turn",
  "agentPath",
  "vendor",
  "origin",
  "refs",
  "source",
  "callId",
  "inputDigest",
  "index",
]);

const grouped = new Intl.NumberFormat("en-US");

const duration = (ms: number): string =>
  ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;

/** Everything the filter looks at, lower case. */
export function searchText(event: TraceEvent): string {
  const parts: string[] = [event.type, WORDS[event.type]];
  for (const [key, value] of Object.entries(event)) {
    if (SKIPPED.has(key) || value === undefined) continue;
    if (key === "durationMs") parts.push(duration(value as number));
    else if (key === "resultBytes" || key === "bytes") {
      parts.push(`${value} B`, `${grouped.format(value as number)} B`);
    } else if (typeof value === "number") parts.push(String(value), grouped.format(value));
    else if (Array.isArray(value)) parts.push(...value.map(String));
    else parts.push(String(value));
  }
  if (event.type === "session.start" && event.vendorVersion) parts.push(`v${event.vendorVersion}`);
  if (event.type === "skill.invoked" && event.by) {
    parts.push(event.by === "user" ? "typed by the user" : "called by the model");
  }
  for (const ref of event.refs) {
    parts.push(ref);
    const kind = KINDS[ref.split(":")[1] ?? ""];
    if (kind) parts.push(kind);
  }
  return parts.join("\n").toLowerCase();
}

/** The words of a query, lower case; signs between the figures of a row (`·`, `→`) are not words. */
export const searchWords = (query: string): string[] =>
  query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));

/** Whether an event contains every word. */
export function matchesSearch(event: TraceEvent, words: readonly string[]): boolean {
  if (words.length === 0) return true;
  const text = searchText(event);
  return words.every((word) => text.includes(word));
}
