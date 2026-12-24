import { type CustomSource, customSources } from "@daedalyze/adapter-custom";
import { hookOutput, type LoadedItem } from "@daedalyze/adapter-kit";
import type { HookNode, IRNode } from "@daedalyze/ir";
import type { Harness } from "./host.ts";

/** Vendors that use each custom source, by its id; a source that does not say so is left out. */
export function usedBySource(harness: Pick<Harness, "config">): Record<string, readonly string[]> {
  return Object.fromEntries(
    customSources(harness.config).flatMap(({ id, usedBy }: CustomSource) =>
      usedBy ? [[id, usedBy]] : [],
    ),
  );
}

/** Links a reader follows from one component to the next. */
const FOLLOWED = new Set(["references", "canInvoke", "canDelegate", "canUse"]);

/** A hook with a matcher runs only for some ways to start, such as after a compaction. */
function runsAtStart({ matcher }: HookNode): boolean {
  if (!matcher || matcher === "*") return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test("startup");
  } catch {
    return false;
  }
}

/** How components of custom sources get into the context of one vendor. */
export interface CustomReach {
  nodes: readonly IRNode[];
  /** Printed in full by a hook when a session starts. */
  atStart: LoadedItem[];
  /** Read only if the agent follows a link from what it has, given that; nearest first. */
  linked: (items: readonly LoadedItem[]) => { nodeId: string; reason: string }[];
}

export function customReach(harness: Harness, vendor: string, agent?: string): CustomReach {
  const { ir } = harness;
  const usedBy = usedBySource(harness);
  const described = new Set(
    harness.parts.filter((p) => p.adapter.id === "custom").flatMap((p) => p.ir.vendors),
  );
  const nodes = ir.nodes.filter(
    (node) =>
      described.has(node.vendor) &&
      node.load === "instructed" &&
      node.kind !== "rule" &&
      (usedBy[node.vendor]?.includes(vendor) ?? true),
  );
  const own = new Set(nodes.map((node) => node.id));
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const from = new Map<string, string[]>();
  for (const edge of ir.edges)
    if (FOLLOWED.has(edge.type) && own.has(edge.to))
      from.set(edge.from, [...(from.get(edge.from) ?? []), edge.to]);

  const atStart: LoadedItem[] = [];
  const printed: { nodeId: string; reason: string }[] = [];
  // The hooks of a session print into the context of the main agent.
  for (const hook of agent === undefined ? ir.nodes : []) {
    if (hook.kind !== "hook" || hook.vendor !== vendor) continue;
    const output = hookOutput(hook);
    for (const nodeId of output ? (from.get(hook.id) ?? []) : []) {
      if (atStart.some((item) => item.nodeId === nodeId)) continue;
      if (hook.event === "session-start" && output?.whole && runsAtStart(hook))
        atStart.push({
          nodeId,
          part: "full",
          reason: `printed by hook ${hook.name}`,
          origin: "computed",
        });
      else
        printed.push({
          nodeId,
          reason: `printed by hook ${hook.name}${hook.event === "prompt-submit" ? " at every prompt" : ""}${output?.whole ? "" : ", in part"}`,
        });
    }
  }

  const linked: CustomReach["linked"] = (items) => {
    const loaded = new Set(items.map((item) => item.nodeId));
    // The vendor may have the same file in the context itself, by an import.
    const files = new Set(
      items.flatMap((item) =>
        item.part === "full" ? (byId.get(item.nodeId)?.source.file ?? []) : [],
      ),
    );
    const found = new Map<string, string>();
    const queue = items.flatMap((item) => {
      const node = byId.get(item.nodeId);
      // The text of a subagent goes to its own context, not to that of the agent that sees its name.
      return node && !(node.kind === "agent" && item.part !== "full") ? [node] : [];
    });
    const reach = (nodeId: string, reason: string) => {
      const node = byId.get(nodeId);
      if (!node || loaded.has(nodeId) || found.has(nodeId)) return;
      if (!files.has(node.source.file)) found.set(nodeId, reason);
      loaded.add(nodeId);
      queue.push(node);
    };
    for (const { nodeId, reason } of printed) reach(nodeId, reason);
    // Grows while it is walked.
    for (const node of queue)
      for (const to of from.get(node.id) ?? []) reach(to, `linked from ${node.name}`);
    return [...found].map(([nodeId, reason]) => ({ nodeId, reason }));
  };
  return { nodes, atStart, linked };
}
