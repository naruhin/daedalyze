import type { HarnessIR } from "@daedalyze/ir";

const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Canonical ordering of an IR, so that two parses of the same repository are
 * byte-identical and golden files produce small diffs.
 */
export function sortIR(ir: HarnessIR): HarnessIR {
  return {
    schemaVersion: ir.schemaVersion,
    vendors: [...ir.vendors].sort(byText),
    nodes: [...ir.nodes].sort((a, b) => byText(a.id, b.id)),
    edges: [...ir.edges].sort(
      (a, b) => byText(a.type, b.type) || byText(a.from, b.from) || byText(a.to, b.to),
    ),
  };
}

/** Merges per-vendor IRs of one repository into a single IR. */
export function mergeIR(parts: HarnessIR[]): HarnessIR {
  const first = parts[0];
  if (!first) throw new Error("mergeIR needs at least one IR");
  return sortIR({
    schemaVersion: first.schemaVersion,
    vendors: [...new Set(parts.flatMap((part) => part.vendors))],
    nodes: parts.flatMap((part) => part.nodes),
    edges: parts.flatMap((part) => part.edges),
  });
}
