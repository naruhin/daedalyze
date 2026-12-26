import {
  applyFileEdits,
  type FileEdit,
  type HarnessAdapter,
  type RepoRef,
  refusalText,
} from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { ruleMatches } from "./rules.ts";
import { ruleFragment } from "./suggest.ts";

/**
 * Selective ablation: a component is taken out of the run's copy of the
 * repository, through the vendor adapter's `write`, and the same scenarios
 * run without it. The original is never written to.
 */

/** One arm: a component taken out, and what that does to the copy. */
export interface Ablation {
  /** Id of the component. */
  id: string;
  vendor: string;
  /** For people: `skill deploy`, `rule "run npm test before..."`. */
  label: string;
  /** Edits to the copy, computed against the original. */
  edits: FileEdit[];
  /** Nodes gone with it: the component, and whatever lived in its files or lines. */
  removed: ReadonlySet<string>;
  /** MCP servers that get no mock (runs reach MCP servers only through mocks). */
  mcpOff: string[];
  /**
   * The harness as it is with the edits, for an arm that changes more than it
   * takes out: its runs are bound and graded against this one.
   */
  ir?: HarnessIR;
  /** Another version of the repository to copy instead of the one under test. */
  root?: string;
}

const REMOVABLE_LAYERS = new Set(["project", "local"]);

export function componentLabel(n: IRNode): string {
  return n.kind === "rule" ? `rule "${ruleFragment(n.text, 60)}"` : `${n.kind} ${n.name}`;
}

/**
 * The components a `--ablate` value names: a node id, `kind:name`, a name,
 * or a fragment of a rule's text. One per vendor; several of one vendor, or
 * of different kinds, are ambiguous.
 */
export function resolveComponents(
  ir: HarnessIR,
  query: string,
  vendors?: readonly string[],
): { nodes: IRNode[] } | { error: string } {
  const candidates = ir.nodes.filter(
    (n) => REMOVABLE_LAYERS.has(n.layer) && (!vendors || vendors.includes(n.vendor)),
  );
  const byId = candidates.filter((n) => n.id === query);
  const byName = candidates.filter(
    (n) => n.kind !== "rule" && (n.name === query || `${n.kind}:${n.name}` === query),
  );
  const byText = candidates.filter(
    (n): n is Extract<IRNode, { kind: "rule" }> => n.kind === "rule" && ruleMatches(n, query),
  );
  const found = byId.length > 0 ? byId : byName.length > 0 ? byName : byText;
  if (found.length === 0)
    return {
      error: `no component "${query}" in the project or local layer${vendors ? ` of ${vendors.join(", ")}` : ""}`,
    };
  const kinds = new Set(found.map((n) => n.kind));
  const perVendor = new Map<string, number>();
  for (const n of found) perVendor.set(n.vendor, (perVendor.get(n.vendor) ?? 0) + 1);
  if (kinds.size > 1 || [...perVendor.values()].some((c) => c > 1)) {
    const list = found
      .slice(0, 8)
      .map((n) => `  ${n.id}`)
      .join("\n");
    return { error: `"${query}" names ${found.length} components; give an id:\n${list}` };
  }
  return { nodes: found };
}

/** Nodes that go with `node` when `edits` are applied. */
export function removedBy(ir: HarnessIR, node: IRNode, edits: readonly FileEdit[]): Set<string> {
  const removed = new Set([node.id]);
  // A deleted path is a file, or a link to a directory.
  const deleted = edits.filter((e) => "delete" in e).map((e) => e.file);
  const isDeleted = (file: string) =>
    deleted.some((path) => file === path || file.startsWith(`${path}/`));
  const cuts = edits.filter(
    (e): e is Extract<FileEdit, { range: unknown }> => "range" in e && e.newText === "",
  );
  for (const n of ir.nodes) {
    if (n.vendor !== node.vendor) continue;
    if (isDeleted(n.source.file)) removed.add(n.id);
    else if (
      cuts.some(
        (c) =>
          c.file === n.source.file &&
          c.range[0] <= n.source.range[0] &&
          n.source.range[1] <= c.range[1],
      )
    )
      removed.add(n.id);
  }
  // Tools of a removed server.
  for (const n of ir.nodes)
    if (n.kind === "tool" && n.server && removed.has(n.server)) removed.add(n.id);
  return removed;
}

/**
 * The arm of one component. An MCP server needs no file edits: runs reach
 * servers only through mocks, so it simply gets none. Everything else is
 * the adapter's `write`; it throws when the adapter cannot remove it.
 */
export async function prepareAblation(
  ir: HarnessIR,
  node: IRNode,
  adapter: Pick<HarnessAdapter, "id" | "write">,
  repo: RepoRef,
): Promise<Ablation> {
  const base = { id: node.id, vendor: node.vendor, label: componentLabel(node) };
  if (!REMOVABLE_LAYERS.has(node.layer)) {
    throw new Error(`${node.id} is in the ${node.layer} layer, which runs never load`);
  }
  if (node.kind === "mcpServer") {
    return { ...base, edits: [], removed: removedBy(ir, node, []), mcpOff: [node.name] };
  }
  if (!adapter.write) throw new Error(`the ${adapter.id} adapter cannot remove components yet`);
  const result = await adapter.write(ir, { ops: [{ op: "remove", id: node.id }] }, repo);
  if ("refused" in result) throw new Error(refusalText(result.refused));
  const { edits } = result;
  return { ...base, edits, removed: removedBy(ir, node, edits), mcpOff: [] };
}

/** Takes the component out of a working copy. */
export function applyAblation(dir: string, ablation: Ablation): Promise<void> {
  return applyFileEdits(dir, ablation.edits);
}
