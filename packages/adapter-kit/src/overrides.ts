import type { Edge, IRNode } from "@daedalyze/ir";

/** Why a component is in the files but not in the session, in `ext.notLoaded`. */
export const OVERRIDDEN = "overridden";

/** Marks a node that the vendor leaves out of the session. */
export function markNotLoaded(
  node: IRNode,
  reason: string,
  more: Record<string, unknown> = {},
): void {
  node.load = "never";
  node.ext = { ...node.ext, notLoaded: reason, ...more };
}

/**
 * `overrides` edges among components that answer to one name. Which of them
 * wins is the vendor's rule, so the adapter passes them strongest first. Each
 * gets an edge to the next weaker one. The weaker ones do not load
 * (`load: "never"`, `ext.notLoaded: "overridden"`, `ext.overriddenBy`), unless
 * `keepLoad` is set: for entries that are never context by themselves.
 */
export function overrideChain(
  strongestFirst: readonly IRNode[],
  options: { keepLoad?: boolean } = {},
): Edge[] {
  const [winner, ...weaker] = strongestFirst;
  if (!winner) return [];
  return weaker.map((node, i) => {
    if (!options.keepLoad) markNotLoaded(node, OVERRIDDEN, { overriddenBy: winner.id });
    return { type: "overrides", from: (strongestFirst[i] as IRNode).id, to: node.id };
  });
}

/** Groups nodes by a key, in order of appearance; nodes without a key are left out. */
export function groupNodes<T extends IRNode>(
  nodes: readonly T[],
  keyOf: (node: T) => string | undefined,
): T[][] {
  const groups = new Map<string, T[]>();
  for (const node of nodes) {
    const key = keyOf(node);
    if (key === undefined) continue;
    groups.set(key, [...(groups.get(key) ?? []), node]);
  }
  return [...groups.values()];
}
