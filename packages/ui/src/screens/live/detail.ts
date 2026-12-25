/**
 * How much of the harness the graph of a session shows. A harness has far more
 * components than a session needs: the level says how strict the graph is, from everything
 * down to the few that matter most. What works now, asks or was asked for is shown at every
 * level. Pure; no DOM.
 */
import type { LiveModel, LiveNode, NodeKey } from "./model.ts";
import { isQuiet } from "./model.ts";

export type Level = "all" | "used" | "often" | "main";

/** From the least strict to the strictest: the stops of the slider. */
export const LEVELS: readonly { value: Level; label: string; title: string }[] = [
  { value: "all", label: "Everything", title: "Also what was not used in this session" },
  { value: "used", label: "In use", title: "What was used, or is in the context" },
  {
    value: "often",
    label: "Used a lot",
    title: "Without the light ones: used once or twice, and next to nothing in the context",
  },
  { value: "main", label: "Main only", title: "The few that did most of the work" },
];

export interface Detail {
  level: Level;
  /** Components the user has taken off the graph, by the name they have in every session. */
  off: ReadonlySet<string>;
}

/** What the graph shows until the user chooses. */
export const USUAL: Detail = { level: "used", off: new Set() };

/** Calls from which on a component is not a light one. */
const OFTEN = 3;
/** So is one that put this share of all tokens into the context. */
const HEAVY = 0.01;
/** Components at the strictest level. */
const MAIN = 8;

/** The name a component keeps from session to session; an agent's own colour does not matter. */
export const lasting = (n: LiveNode): string => n.nodeId ?? n.key;

/** Its share of the calls and of the tokens of the session. */
function weights(nodes: readonly LiveNode[]): (n: LiveNode) => { tokens: number; both: number } {
  const calls = nodes.reduce((sum, n) => sum + n.uses, 0) || 1;
  const tokens = nodes.reduce((sum, n) => sum + n.tokens, 0) || 1;
  return (n) => ({ tokens: n.tokens / tokens, both: n.uses / calls + n.tokens / tokens });
}

/** Shown at every level: what works now, and what the user or a trouble points at. */
export interface Always {
  /** Not when the user has taken it off the graph. */
  works?: Iterable<string>;
  /** In any case. */
  asked?: Iterable<string>;
}

export function visible(
  model: LiveModel,
  { level, off }: Detail,
  { works = [], asked = [] }: Always = {},
): Set<NodeKey> {
  const nodes = [...model.nodes.values()].filter((n) => !n.main);
  const weight = weights(nodes);
  const [working, wanted] = [new Set<string>(works), new Set<string>(asked)];
  const often = (n: LiveNode) => !isQuiet(n) && (n.uses >= OFTEN || weight(n).tokens >= HEAVY);
  const heaviest = new Set(
    nodes
      .filter((n) => often(n) && !off.has(lasting(n)))
      .sort((a, b) => weight(b).both - weight(a).both || a.key.localeCompare(b.key))
      .slice(0, MAIN)
      .map((n) => n.key),
  );
  const fits = (n: LiveNode): boolean => {
    if (wanted.has(n.key)) return true;
    if (off.has(lasting(n))) return false;
    if (level === "all" || working.has(n.key)) return true;
    if (level === "used") return !isQuiet(n);
    return level === "often" ? often(n) : heaviest.has(n.key);
  };
  const shown = new Set<NodeKey>([model.mainKey]);
  for (const n of nodes) if (fits(n)) shown.add(n.key);
  // A component does not hang in the air: an agent that used it comes with it, or, when
  // the user has taken all of those off the graph, it goes with them.
  const users = new Map<NodeKey, LiveNode[]>();
  for (const e of model.edges.values()) {
    const agent = model.nodes.get(e.from);
    if (agent && e.from !== e.to) users.set(e.to, [...(users.get(e.to) ?? []), agent]);
  }
  for (const key of shown) {
    const agents = users.get(key) ?? [];
    if (agents.length === 0 || agents.some((n) => shown.has(n.key))) continue;
    const agent = agents.find((n) => !off.has(lasting(n)));
    // A set that grows while it is walked: the agent of the agent comes too.
    if (agent) shown.add(agent.key);
    else if (!wanted.has(key)) shown.delete(key);
  }
  return shown;
}

/** Components by a part of their name or kind; the start of a name counts most. */
export function find(
  model: LiveModel,
  text: string,
  kindOf: (kind: string) => string,
  most = 8,
): LiveNode[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const rank = (n: LiveNode): number => {
    const label = n.label.toLowerCase();
    const all = `${label} ${kindOf(n.kind).toLowerCase()}`;
    if (!words.every((w) => all.includes(w))) return -1;
    const [first = ""] = words;
    const end = label.slice(label.lastIndexOf("/") + 1);
    const place =
      label.startsWith(first) || end.startsWith(first) ? 2 : label.includes(first) ? 1 : 0;
    return place * 2 + (isQuiet(n) ? 0 : 1);
  };
  return [...model.nodes.values()]
    .map((n) => ({ n, at: rank(n) }))
    .filter(({ at }) => at >= 0)
    .sort((a, b) => b.at - a.at || b.n.uses - a.n.uses || a.n.label.localeCompare(b.n.label))
    .slice(0, most)
    .map(({ n }) => n);
}

// ---------- what was chosen last ----------

const LEVEL_KEY = "daedalyze.live.level";
const OFF_KEY = "daedalyze.live.off";

export function storedDetail(): Detail {
  let level: Level = "used";
  let off: string[] = [];
  try {
    const name = globalThis.localStorage?.getItem(LEVEL_KEY);
    level = LEVELS.find((l) => l.value === name)?.value ?? level;
    const list: unknown = JSON.parse(globalThis.localStorage?.getItem(OFF_KEY) ?? "[]");
    if (Array.isArray(list)) off = list.filter((v) => typeof v === "string");
  } catch {
    // Storage blocked or broken: the usual level.
  }
  return { level, off: new Set(off) };
}

export function storeDetail({ level, off }: Detail): void {
  try {
    globalThis.localStorage?.setItem(LEVEL_KEY, level);
    globalThis.localStorage?.setItem(OFF_KEY, JSON.stringify([...off]));
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}
