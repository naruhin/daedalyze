import type { IRNode, Layer, NodeKind } from "@daedalyze/ir";

/** Stable node id. Rules use a content hash instead, see `rulesOf`. */
export function nodeId(vendor: string, kind: NodeKind, layer: Layer, name: string): string {
  return `${vendor}:${kind}:${layer}:${name}`;
}

/** Makes ids that several files give the same differ, in place. */
export function makeUnique(nodes: readonly IRNode[]): void {
  const taken = new Set<string>();
  for (const node of nodes) {
    if (taken.has(node.id)) node.id = `${node.id}@${node.source.file}`;
    taken.add(node.id);
  }
}
