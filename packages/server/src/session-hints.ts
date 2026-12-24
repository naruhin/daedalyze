/** Hints on a session outside the UI, from the same model with the same components. */
import type { TraceEvent } from "@daedalyze/ir";
import { hintConfig } from "./hint-config.ts";
import { agentsOf, type Harness } from "./host.ts";
import { type FeedEvent, type Hint, type HintKind, hintText, LiveModel } from "./live-model.ts";
import type { StructureAgent, StructureItem } from "./protocol.ts";

/** A hint in words and figures, for a person and for JSON. */
export interface SessionHint {
  kind: HintKind;
  /** What happened, and what can be done about it. */
  title: string;
  advice: string;
  /** When it was first worth saying, and when it grew last. */
  ts: string;
  lastAt: string;
  /** Index of the event at which it was first worth saying. */
  event: number;
  agentPath: string[];
  /** Component it is about. */
  nodeId?: string;
  path?: string;
  count: number;
  of?: number;
  tokens?: number;
  share?: number;
}

export const agentKey = (vendor: string, agent: string | null): string =>
  agent === null ? `${vendor}:main` : `${vendor}:agent:${agent}`;

/**
 * The part of `structure/get` that decides what a call goes to, without the
 * budgets and the usage: hints do not depend on those.
 */
export function modelStructure(harness: Harness): {
  agents: StructureAgent[];
  items: StructureItem[];
} {
  const agents: StructureAgent[] = [];
  const taken = new Set<string>();
  for (const { adapter, ir } of harness.parts) {
    // Agents of a custom source run in no session of their own: they stay components.
    if (adapter.id === "custom") continue;
    const add = (agent: string | null, nodeId?: string) => {
      agents.push({
        key: agentKey(adapter.id, agent),
        vendor: adapter.id,
        agent,
        ...(nodeId ? { nodeId } : {}),
        total: 0,
        unknown: 0,
      });
      if (nodeId) taken.add(nodeId);
    };
    add(null);
    for (const { name } of agentsOf(ir))
      add(name, ir.nodes.find((n) => n.kind === "agent" && n.name === name)?.id);
  }
  const items: StructureItem[] = harness.ir.nodes
    .filter((n) => n.kind !== "rule" && !taken.has(n.id))
    .map((n) => ({
      nodeId: n.id,
      kind: n.kind,
      name: n.name,
      vendor: n.vendor,
      layer: n.layer,
      load: n.load,
      file: n.source.file,
      tokens: n.tokens?.count ?? null,
      ...(n.kind === "hook"
        ? { event: n.rawEvent, ...(n.matcher ? { matcher: n.matcher } : {}) }
        : {}),
    }));
  return { agents, items };
}

/** Takes the events of a session one by one and says when a hint is new. */
export class HintReader {
  private readonly structure: ConstructorParameters<typeof LiveModel>[0];
  private readonly root: string;
  private model: LiveModel;
  private firstAt = new Map<string, number>();

  constructor(
    harness: Harness,
    private readonly vendor: string,
  ) {
    this.root = harness.repo.root;
    this.structure = { ...modelStructure(harness), links: [], hints: hintConfig(harness.config) };
    this.model = new LiveModel(this.structure, vendor);
  }

  /** Takes one event in; returns the hints it is the first reason for. Events come in time order. */
  take(item: FeedEvent): Hint[] {
    const before = this.model.hints.list.length;
    this.model.fold([item]);
    const fresh = this.model.hints.list.slice(before);
    for (const h of fresh) this.firstAt.set(h.id, item.seq);
    return fresh;
  }

  /** Starts over: an event taken in before has changed. */
  reset(): void {
    this.model = new LiveModel(this.structure, this.vendor);
    this.firstAt = new Map();
  }

  get list(): readonly Hint[] {
    return this.model.hints.list;
  }

  describe(h: Hint): SessionHint {
    const [title, advice] = hintText(this.model, h, this.root);
    const nodeId = h.node && this.model.nodes.get(h.node)?.nodeId;
    return {
      kind: h.kind,
      title,
      advice,
      ts: h.ts,
      lastAt: h.lastAt,
      event: this.firstAt.get(h.id) ?? 0,
      agentPath: h.run.split("/"),
      ...(nodeId ? { nodeId } : {}),
      ...(h.path ? { path: h.path } : {}),
      count: h.count,
      ...(h.of !== undefined ? { of: h.of } : {}),
      ...(h.tokens !== undefined ? { tokens: h.tokens } : {}),
      ...(h.share !== undefined ? { share: h.share } : {}),
    };
  }
}

/** In time order, as the model wants them; `seq` settles equal times. */
export const inOrder = <T extends { seq: number; event: TraceEvent }>(events: readonly T[]): T[] =>
  [...events].sort((a, b) => a.event.ts.localeCompare(b.event.ts) || a.seq - b.seq);

/** Hints on a whole session, in the order in which they came up. `events` are bound to the harness. */
export function sessionHints(
  harness: Harness,
  vendor: string,
  events: readonly TraceEvent[],
): SessionHint[] {
  const reader = new HintReader(harness, vendor);
  for (const item of inOrder(events.map((event, seq) => ({ seq, event })))) reader.take(item);
  return reader.list.map((h) => reader.describe(h));
}
