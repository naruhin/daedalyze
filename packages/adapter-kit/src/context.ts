import type { HarnessIR, IRNode } from "@daedalyze/ir";
import picomatch from "picomatch";
import type { ContextPoint, LoadedItem } from "./adapter.ts";

/**
 * Context resolution driven only by the `load` and `scope` fields of the IR.
 *
 * Adapters start from this and override it where the vendor differs: layer
 * precedence, deferred tool schemas, per-agent tool lists and so on. Every
 * item is `computed`: nothing here was seen in a trace.
 *
 * Nodes with `load: "instructed"` are left out in every phase: the harness
 * never loads them, the model may read them when told to. See `instructedBy`.
 */
export function defaultResolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[] {
  const items: LoadedItem[] = [];

  for (const node of ir.nodes) {
    if (node.kind === "rule") continue; // rules travel with their instruction
    if (node.load === "instructed") continue; // only a model's own read brings it in

    if (at.phase === "session-start") {
      if (node.load === "always") {
        items.push({ nodeId: node.id, part: "full", reason: "always loaded", origin: "computed" });
      } else if (
        node.load === "on-invoke" &&
        (node.kind === "skill" || node.kind === "agent" || node.kind === "command")
      ) {
        items.push({
          nodeId: node.id,
          part: "metadata",
          reason: "name and description are listed for selection",
          origin: "computed",
        });
      }
      continue;
    }

    if (at.phase === "file-access") {
      if (node.load !== "conditional" || !node.scope) continue;
      if (!picomatch(node.scope.paths, { dot: true })(at.path)) continue;
      const listed = node.kind === "skill" || node.kind === "agent" || node.kind === "command";
      items.push({
        nodeId: node.id,
        // A discovered skill is listed for selection; its body still loads on invoke.
        part: listed ? "metadata" : "full",
        reason: `path matches ${node.scope.paths.join(", ")}`,
        origin: "computed",
      });
      continue;
    }

    if (at.phase === "skill-invoke" && node.kind === "skill" && node.name === at.skill) {
      items.push({ nodeId: node.id, part: "full", reason: "skill invoked", origin: "computed" });
    }
  }

  return items.sort((a, b) => (a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0));
}

/**
 * Nodes that point at `nodeId` with a `references` edge: the instructions,
 * agents or skills whose text tells the model to read the node's file.
 * Sorted by id.
 */
export function instructedBy(ir: HarnessIR, nodeId: string): IRNode[] {
  const from = new Set(
    ir.edges.filter((edge) => edge.type === "references" && edge.to === nodeId).map((e) => e.from),
  );
  return ir.nodes
    .filter((node) => from.has(node.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
