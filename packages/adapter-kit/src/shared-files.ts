import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { sortIR } from "./normalize.ts";

/** Kinds that are the text of their file. */
const TEXT: ReadonlySet<IRNode["kind"]> = new Set([
  "agent",
  "skill",
  "command",
  "instruction",
  "document",
]);

export interface FoldedIR {
  ir: HarnessIR;
  /** Components left out, by id, with the ones that stand for them. */
  folded: ReadonlyMap<string, readonly IRNode[]>;
}

/**
 * Counts a file once when a described source (`described`: its vendors) names
 * files that belong to the layout of another vendor, as with `root: .claude`.
 * The vendor's components stay and take over the links and the unresolved
 * names of the ones left out. A file a vendor only imports is not its own: the
 * source keeps it.
 */
export function foldShared(ir: HarnessIR, described: ReadonlySet<string>): FoldedIR {
  const folded = new Map<string, readonly IRNode[]>();
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const imported = new Set(
    ir.edges
      .filter((e) => e.type === "references" && byId.get(e.from)?.kind === "instruction")
      .map((e) => e.to),
  );
  const own = new Map<string, IRNode[]>();
  const texts = new Map<string, number>();
  for (const node of ir.nodes) {
    if (node.kind === "rule") continue;
    const { file } = node.source;
    if (!described.has(node.vendor)) {
      if (!imported.has(node.id)) own.set(file, [...(own.get(file) ?? []), node]);
    } else if (TEXT.has(node.kind)) {
      const key = `${node.vendor}\u0000${file}`;
      texts.set(key, (texts.get(key) ?? 0) + 1);
    }
  }
  for (const node of ir.nodes) {
    if (!described.has(node.vendor) || node.kind === "rule") continue;
    const same = (own.get(node.source.file) ?? []).filter((other) =>
      TEXT.has(node.kind)
        ? // Several components of the source in one file are more than the vendor sees in it.
          TEXT.has(other.kind) && texts.get(`${node.vendor}\u0000${node.source.file}`) === 1
        : isSame(node, other),
    );
    if (same.length > 0) folded.set(node.id, same);
  }
  if (folded.size === 0) return { ir, folded };

  const dropped = new Set(folded.keys());
  for (const { type, from, to } of ir.edges)
    if (type === "contains" && folded.has(from) && byId.get(to)?.kind === "rule") dropped.add(to);

  const edges = new Map<string, HarnessIR["edges"][number]>();
  for (const edge of ir.edges) {
    const moved = folded.has(edge.from) || folded.has(edge.to);
    if (!moved && (dropped.has(edge.from) || dropped.has(edge.to))) continue;
    if (moved && edge.type === "contains") continue;
    const ends = (id: string) => folded.get(id)?.map((node) => node.id) ?? [id];
    const bothFolded = folded.has(edge.from) && folded.has(edge.to);
    for (const from of ends(edge.from))
      for (const to of ends(edge.to)) {
        if (from === to || (bothFolded && byId.get(from)?.vendor !== byId.get(to)?.vendor))
          continue;
        const key = `${edge.type}\u0000${from}\u0000${to}`;
        if (!edges.has(key)) edges.set(key, moved ? { ...edge, from, to } : edge);
      }
  }

  // Names that led nowhere still do.
  const lists = new Map<string, Record<string, unknown>>();
  for (const [id, same] of folded) {
    const ext = byId.get(id)?.ext;
    if (!ext?.unresolved) continue;
    const { unresolved, unresolvedKinds } = ext;
    for (const node of same)
      if (!node.ext?.unresolved) lists.set(node.id, { unresolved, unresolvedKinds });
  }
  const nodes = ir.nodes
    .filter((node) => !dropped.has(node.id))
    .map((node) => {
      const list = lists.get(node.id);
      return list ? { ...node, ext: { ...node.ext, ...list } } : node;
    });
  const left = new Set(nodes.map((node) => node.vendor));
  const vendors = ir.vendors.filter((vendor) => !described.has(vendor) || left.has(vendor));
  return { ir: sortIR({ ...ir, vendors, nodes, edges: [...edges.values()] }), folded };
}

function isSame(a: IRNode, b: IRNode): boolean {
  if (a.kind === "hook" && b.kind === "hook")
    return (
      a.event === b.event &&
      a.handler.type === "command" &&
      b.handler.type === "command" &&
      a.handler.command === b.handler.command
    );
  return a.kind === b.kind && a.name === b.name;
}
