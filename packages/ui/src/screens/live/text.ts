/** Words of the Live screen: lines of the feed, durations, paths. Pure; no DOM. */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { shortTokens } from "../../format.ts";
import { toolShort } from "../session/events.ts";
import type { Hint } from "./hints.ts";
import type { AgentState, Call, LiveModel, NodeKey, Row } from "./model.ts";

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

/** A logged path as the repository names it: relative to its root, with forward slashes. */
export function repoPath(path: string, root: string | undefined): string {
  const file = path.replaceAll("\\", "/");
  const base = root?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!base) return file;
  // Windows logs differ in the case of the drive letter.
  return file.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    ? file.slice(base.length + 1)
    : file;
}

/** The end of a long path, which names the file: `…/screens/live/index.tsx`. */
export function shortPath(path: string, max = 30): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  let out = parts.pop() as string;
  while (parts.length > 0 && out.length + (parts.at(-1) as string).length + 3 <= max) {
    out = `${parts.pop()}/${out}`;
  }
  return `…/${out}`;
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

/** What a call is: its tool, and the component it goes to when that says more. */
export function callText(model: LiveModel, call: Call, root: string | undefined): [string, string] {
  const target = model.nodes.get(call.target);
  const path = call.path ? repoPath(call.path, root) : "";
  if (path) return [call.tool, path];
  if (target && target.kind !== "tool" && target.kind !== "mcpServer") {
    return [call.tool, target.label];
  }
  return [toolShort(call.tool), ""];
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

/** A hint as what happened and what can be done about it. */
export function hintText(model: LiveModel, h: Hint, root: string | undefined): [string, string] {
  const [tool, what] = h.call ? callText(model, h.call, root) : ["", ""];
  const call = [tool, shortPath(what, 40)].filter(Boolean).join(" ");
  const node = h.node ? (model.nodes.get(h.node)?.label ?? "") : "";
  const tokens = `${h.call?.measured ? "" : "≈"}${shortTokens(h.tokens)}`;
  switch (h.kind) {
    case "reread":
      return [
        `${call}: the same part ${h.count} times`,
        `The result was the same size each time. The repeats put ≈${shortTokens(h.tokens)} tokens into the context, which already had it.`,
      ];
    case "same-failure":
      return [
        `${call} failed ${h.count} times with the same input`,
        "If there is a right way to call it here, a line in the instructions saves the tries.",
      ];
    case "stuck":
      return [
        `Nothing worked for ${h.count} replies in a row`,
        `The last call was ${call}. Every try stays in the context; a word from you may be cheaper.`,
      ];
    case "heavy":
      return [
        `${call} took ${Math.round((h.share ?? 0) * 100)}% of the context`,
        `${tokens} tokens in one result, sent again with every request. ${
          h.agent === model.mainKey
            ? "A part of it, or a subagent that reads it, costs less."
            : "A part of it may have been enough."
        }`,
      ];
    case "denied":
      return [
        `${node || tool} was denied ${h.count} times`,
        "Allow it in the settings, or say in the instructions what to use instead.",
      ];
    case "hook-blocks":
      return [
        `Hook ${node} blocked ${h.count} of ${h.of} runs`,
        "Every block costs a reply. State the rule in the instructions, so that the agent knows it up front.",
      ];
    case "refilled":
      return [
        `Context full again ${h.count} replies after a compaction`,
        "Look under By tokens at what came in since.",
      ];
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
