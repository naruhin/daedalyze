import type { Layer, NodeKind } from "@daedalyze/ir";

/** Stable node id. Rules use a content hash instead, see `rulesOf`. */
export function nodeId(vendor: string, kind: NodeKind, layer: Layer, name: string): string {
  return `${vendor}:${kind}:${layer}:${name}`;
}
