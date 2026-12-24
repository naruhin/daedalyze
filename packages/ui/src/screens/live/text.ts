/** Words of the Live screen: lines of the feed, durations, paths. Pure; no DOM. */

import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { repoPath } from "@daedalyze/server/words";
import { shortTokens } from "../../format.ts";
import {
  type AgentState,
  type Call,
  callText,
  type LiveModel,
  type LiveNode,
  type NodeKey,
  type Row,
} from "./model.ts";

export { repoPath, shortPath, untoldText } from "@daedalyze/server/words";
export { callText, hintText } from "./model.ts";

/** A hook without a run in the log of a vendor that logs none: whether it ran is not known. */
export const isUntold = (
  n: Pick<LiveNode, "kind" | "uses">,
  session: LiveSessionInfo | undefined,
): boolean => n.kind === "hook" && n.uses === 0 && session?.untold?.includes("hooks") === true;

/** `0.3s`, `12s`, `4m 05s`, `2h 10m`. */
export function duration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** `14:03:21` in local time. */
export function clock(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toTimeString().slice(0, 8);
}

/** `≈2,140` while it is an estimate, `2,140` once the context showed it. */
export const callTokens = (call: Call): string =>
  call.tokens === undefined ? "" : `${call.measured ? "" : "≈"}${shortTokens(call.tokens)}`;

const TINTS = 8;

/** The colour of a working agent; from the ninth on a paler round of the same ones. */
export function tintOf(tint: number, read = (name: string) => `var(${name})`): string {
  const color = read(`--dz-agent-${(tint % TINTS) + 1}`);
  const round = Math.floor(tint / TINTS) % 3;
  if (round === 0) return color;
  return `color-mix(in srgb, ${color} ${round === 1 ? 58 : 34}%, ${read("--dz-fg")})`;
}

/** A call in one short line, with the start of its command when commands are shown. */
export function callLine(model: LiveModel, call: Call, root: string | undefined): string {
  const line = [...callText(model, call, root), call.text].filter(Boolean).join(" ");
  return line.length > 90 ? `${line.slice(0, 89).trimEnd()}…` : line;
}

/** A line of the feed as its name and what it says about it. */
export function rowText(model: LiveModel, row: Row, root: string | undefined): [string, string] {
  const label = (key: NodeKey | undefined) => (key ? (model.nodes.get(key)?.label ?? "") : "");
  const t = row.tokens;
  switch (row.kind) {
    case "call":
      return row.call ? callText(model, row.call, root) : ["Call", ""];
    case "prompt":
      return ["Prompt", ""];
    case "reply":
      return ["Reply", `wrote ${shortTokens(t?.output)}, context ${shortTokens(t?.context)}`];
    case "loaded":
      return ["Loaded", row.text ? repoPath(row.text, root) : label(row.node)];
    case "skill":
      return [label(row.node), row.text ?? ""];
    case "hook":
      return ["Hook", row.text || label(row.node)];
    case "compacted":
      return [
        "Compacted",
        `${shortTokens(t?.before)} → ${t?.after === undefined ? "?" : shortTokens(t.after)}${row.text ? ` (${row.text})` : ""}`,
      ];
    case "denied":
      return ["Denied", row.text ?? ""];
    case "error":
      return ["Error", row.text ?? ""];
    case "start":
      return ["Session started", row.text ?? ""];
    case "end":
      return ["Session ended", ""];
  }
}

/** What a session with the status `waiting` waits for. */
export const waitText = (s: Pick<LiveSessionInfo, "waitingFor">): string =>
  s.waitingFor === "permission"
    ? "needs your permission"
    : s.waitingFor === "answer"
      ? "needs your answer"
      : "waits in a dialog";

export const STATE_TEXT: Record<AgentState, string> = {
  thinking: "thinking",
  calling: "waiting for a call",
  asking: "stopped until you answer",
  idle: "waiting for you",
  off: "not running",
};
