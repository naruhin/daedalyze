/**
 * The Vendors comparison as rows: the pairs of `drift/get` for two vendors,
 * grouped by family and ordered as the user asked. Pure; no DOM.
 */
import type { DriftResult } from "@daedalyze/server/protocol";
import { kindLabel } from "../../labels.ts";

export type DriftItem = DriftResult["items"][number];
export type DriftSide = DriftItem["sides"][number];

/** What a row says about the pair; `intended` is an `only` listed in `drift.single`. */
export type PairStatus = "same" | "diverged" | "only" | "intended" | "noCounterpart";

export type RowOrder = "first" | "diff" | "all";

export interface PairRow {
  key: string;
  family: string;
  status: PairStatus;
  /** Side of vendor `a` and of vendor `b`; one is absent for unmatched components. */
  a?: DriftSide;
  b?: DriftSide;
  similarity?: number;
  by?: DriftItem["by"];
}

export interface FamilyGroup {
  family: string;
  title: string;
  rows: PairRow[];
}

export type StatusCounts = Record<PairStatus, number>;

const FAMILY_ORDER = ["instruction", "rule", "skill", "agent", "hook", "mcpServer"];

const FAMILY_TITLE: Record<string, string> = {
  instruction: "Instructions",
  rule: "Rules",
  skill: "Skills & commands",
  agent: "Subagents",
  hook: "Hooks",
  mcpServer: "MCP servers",
};

export const familyTitle = (family: string): string =>
  FAMILY_TITLE[family] ?? kindLabel(family, { plural: true });

/** Differences first: the ones to act on, then the ones to know about, then the matches. */
const RANK: Record<PairStatus, number> = {
  diverged: 0,
  only: 1,
  noCounterpart: 2,
  intended: 3,
  same: 4,
};

export function statusOf(item: DriftItem): PairStatus {
  if (item.status === "no-counterpart") return "noCounterpart";
  if (item.status === "only") return item.intended ? "intended" : "only";
  return item.status;
}

/** Every pair of vendors, in the order of the report: `[a, b]` with `a` first. */
export function vendorPairs(vendors: readonly string[]): [string, string][] {
  const out: [string, string][] = [];
  for (let i = 0; i < vendors.length; i++) {
    for (let j = i + 1; j < vendors.length; j++) {
      const a = vendors[i];
      const b = vendors[j];
      if (a && b) out.push([a, b]);
    }
  }
  return out;
}

/** The rows of the drift report that compare vendors `a` and `b`. */
export function pairRows(drift: DriftResult, a: string, b: string): PairRow[] {
  const rows: PairRow[] = [];
  drift.items.forEach((item, i) => {
    const inPair = item.sides.every((s) => s.vendor === a || s.vendor === b);
    if (!inPair || item.sides.length === 0) return;
    // A one-sided item belongs to this pair only when the vendor it lacks is the other one.
    if (item.sides.length === 1 && item.missingIn && item.missingIn !== a && item.missingIn !== b) {
      return;
    }
    rows.push({
      key: `${i}:${item.sides.map((s) => s.nodeId).join("|")}`,
      family: item.family,
      status: statusOf(item),
      a: item.sides.find((s) => s.vendor === a),
      b: item.sides.find((s) => s.vendor === b),
      ...(item.similarity !== undefined ? { similarity: item.similarity } : {}),
      ...(item.by ? { by: item.by } : {}),
    });
  });
  return rows;
}

export function countStatuses(rows: readonly PairRow[]): StatusCounts {
  const counts: StatusCounts = { same: 0, diverged: 0, only: 0, intended: 0, noCounterpart: 0 };
  for (const r of rows) counts[r.status] += 1;
  return counts;
}

/**
 * Rows grouped by family in a fixed family order. `first`: differences first
 * within a family; `diff`: matches left out; `all`: the report's order.
 */
export function groupRows(rows: readonly PairRow[], order: RowOrder): FamilyGroup[] {
  const shown = order === "diff" ? rows.filter((r) => r.status !== "same") : [...rows];
  const families = [...new Set(shown.map((r) => r.family))].sort((x, y) => {
    const ix = FAMILY_ORDER.indexOf(x);
    const iy = FAMILY_ORDER.indexOf(y);
    return (ix < 0 ? 99 : ix) - (iy < 0 ? 99 : iy) || x.localeCompare(y);
  });
  return families.map((family) => {
    const list = shown.filter((r) => r.family === family);
    if (order !== "all") list.sort((p, q) => RANK[p.status] - RANK[q.status]);
    return { family, title: familyTitle(family), rows: list };
  });
}
