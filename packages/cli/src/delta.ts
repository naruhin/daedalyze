import type { BudgetLine } from "@daedalyze/engine";
import type { NodeKind } from "@daedalyze/ir";
import { agentOf, type VendorReport } from "@daedalyze/server";

export interface DeltaLine {
  nodeId: string;
  kind: NodeKind;
  name: string;
  change: "added" | "removed" | "changed";
  base: number | null;
  head: number | null;
  delta: number;
}

export interface DeltaEntry {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  base: number | null;
  head: number | null;
  delta: number;
  lines: DeltaLine[];
}

export interface BudgetDelta {
  ref: string;
  commit: string;
  entries: DeltaEntry[];
}

/** Per vendor and agent: totals of both sides and the lines that appeared, went or changed size. */
export function budgetDelta(base: VendorReport[], head: VendorReport[]): { entries: DeltaEntry[] } {
  const key = (r: VendorReport) => `${r.vendor}\u0000${agentOf(r.report) ?? ""}`;
  const baseBy = new Map(base.map((r) => [key(r), r]));
  const headBy = new Map(head.map((r) => [key(r), r]));
  const keys = [...new Set([...head.map(key), ...base.map(key)])];
  const entries: DeltaEntry[] = [];
  for (const k of keys) {
    const b = baseBy.get(k);
    const h = headBy.get(k);
    const any = (h ?? b) as VendorReport;
    const tokens = (r: VendorReport | undefined) =>
      new Map((r?.report.lines ?? []).map((line) => [line.nodeId, line]));
    const bl = tokens(b);
    const hl = tokens(h);
    const lines: DeltaLine[] = [];
    for (const id of new Set([...hl.keys(), ...bl.keys()])) {
      const before = bl.get(id);
      const after = hl.get(id);
      const line = (after ?? before) as BudgetLine;
      const bt = before?.tokens ?? null;
      const ht = after?.tokens ?? null;
      const change = !before ? "added" : !after ? "removed" : "changed";
      const delta = (ht ?? 0) - (bt ?? 0);
      if (change === "changed" && delta === 0) continue;
      lines.push({
        nodeId: id,
        kind: line.kind,
        name: line.name,
        change,
        base: bt,
        head: ht,
        delta,
      });
    }
    lines.sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta) || x.name.localeCompare(y.name));
    const bt = b ? b.report.total : null;
    const ht = h ? h.report.total : null;
    entries.push({
      vendor: any.vendor,
      agent: agentOf(any.report),
      base: bt,
      head: ht,
      delta: (ht ?? 0) - (bt ?? 0),
      lines,
    });
  }
  return { entries };
}
