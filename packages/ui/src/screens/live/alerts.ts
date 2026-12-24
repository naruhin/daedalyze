/**
 * What needs the user in a session: it waits for an answer or a permission, a call runs
 * far longer than usual, or calls of a component keep failing. Pure; no DOM.
 */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { type Call, type LiveModel, type NodeKey, openCalls } from "./model.ts";
import { duration, waitText } from "./text.ts";
import type { Spot, Work } from "./works.ts";

export interface Alert {
  id: string;
  /** `wait`: for the user; `stuck`: it runs too long; `failed`: it keeps failing. */
  level: "wait" | "stuck" | "failed";
  /** Where it is on the graph. */
  key: Spot;
  text: string;
}

/** A call is long at so many times its usual time, */
const LONGER = 5;
/** but never before this, */
const AT_LEAST_MS = 60_000;
/** and after this when nothing is known about it. */
const UNKNOWN_MS = 300_000;
/** Finished calls that make a usual time. */
const KNOWN_AFTER = 3;
/** A subagent works for long as a rule: it is stuck when nothing comes from it. */
const SILENT_MS = 600_000;
/** How long calls that keep failing are worth a look. */
const FAILED_MS = 180_000;

/** The median time of the finished calls like this one, in milliseconds. */
export function usualTime(model: LiveModel, call: Call): number | undefined {
  const took = [...model.calls.values()]
    .filter((c) => c.target === call.target && c.tool === call.tool && c.status === "ok" && c.endTs)
    .map((c) => Date.parse(c.endTs as string) - Date.parse(c.ts))
    .filter((ms) => ms >= 0)
    .sort((a, b) => a - b);
  return took.length < KNOWN_AFTER ? undefined : took[Math.floor((took.length - 1) / 2)];
}

/** Since when nothing came from a subagent. */
function silentFor(model: LiveModel, agent: NodeKey, now: number): number {
  const last = [...model.runs.values()].filter((r) => r.agent === agent && !r.returned);
  return last.length === 0 ? 0 : now - Math.max(...last.map((r) => Date.parse(r.lastAt)));
}

function slow(model: LiveModel, call: Call, now: number): string | undefined {
  const target = model.nodes.get(call.target);
  const name = target?.label ?? call.tool;
  if (target?.kind === "agent") {
    const silent = silentFor(model, call.target, now);
    return silent < SILENT_MS ? undefined : `${name}: silent for ${duration(silent)}`;
  }
  const ms = now - Date.parse(call.ts);
  const usual = usualTime(model, call);
  if (ms < (usual === undefined ? UNKNOWN_MS : Math.max(usual * LONGER, AT_LEAST_MS)))
    return undefined;
  return `${name} runs for ${duration(ms)}${usual === undefined ? "" : `, usually ${duration(usual)}`}`;
}

/** The most urgent first. */
export function alertsOf(
  model: LiveModel,
  session: LiveSessionInfo | undefined,
  now: number,
): Alert[] {
  if (!session?.running) return [];
  const out: Alert[] = [];
  const open = openCalls(model, session, now);
  const own = (call: Call) => model.runs.get(call.run)?.parent === undefined;
  const held = session.status === "waiting" ? open.filter(own) : [];
  if (session.status === "waiting") {
    const [only] = held.length === 1 ? held : [];
    const target = only && model.nodes.get(only.target);
    const words = waitText(session);
    out.push({
      id: `wait:${only?.id ?? ""}`,
      level: "wait",
      key: only?.target ?? model.mainKey,
      text: `${words[0]?.toUpperCase()}${words.slice(1)}${target ? `: ${target.label}` : ""}`,
    });
  }
  for (const call of open) {
    const text = held.includes(call) ? undefined : slow(model, call, now);
    if (text) out.push({ id: `slow:${call.id}`, level: "stuck", key: call.target, text });
  }
  const failing = new Set<NodeKey>();
  for (const h of [...model.hints.list].reverse()) {
    if (h.kind !== "stuck" && h.kind !== "same-failure") continue;
    const key = h.node ?? h.agent;
    if (now - Date.parse(h.ts) > FAILED_MS || failing.has(key)) continue;
    failing.add(key);
    const name = model.nodes.get(key)?.label ?? "A component";
    out.push({ id: `failed:${h.id}`, level: "failed", key, text: `${name} keeps failing` });
  }
  return out;
}

/** The works that wait for the user or failed. */
export const alertsOfWorks = (works: readonly Work[]): Alert[] =>
  works.flatMap((w): Alert[] => {
    const about = { id: `work:${w.id}`, key: `w:${w.id}` } as const;
    if (w.state === "waiting")
      return [{ ...about, level: "wait", text: `${w.label} waits for you` }];
    return w.state === "failed" ? [{ ...about, level: "failed", text: `${w.label} failed` }] : [];
  });
