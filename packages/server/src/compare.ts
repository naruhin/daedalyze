import type { SourceRef } from "@daedalyze/ir";

/** What findings of every analysis have in common. */
interface Finding {
  code: string;
  message: string;
  nodeId?: string;
  related?: readonly string[];
  /** See `LintFinding.subject`. */
  subject?: string;
  source?: SourceRef | string;
  location?: SourceRef;
}

export interface FindingChange<F extends Finding> {
  /** In the head, not in the base. */
  added: F[];
  /** In the base, not in the head. */
  fixed: F[];
  /** In the head, also in the base. */
  kept: F[];
}

const where = (f: Finding) => {
  const at = f.location ?? f.source;
  return typeof at === "object" ? `${at.file}:${at.range[0]}` : "";
};
const nodeOf = (f: Finding) => f.nodeId ?? where(f);

/**
 * Splits findings into added, fixed and kept. A finding is the same on both
 * sides when its code, node and message match; failing that, when its code,
 * node and related nodes match (the message may carry a size that changed). What
 * a policy finding is about must match too: under the same name another server is
 * another finding.
 */
export function compareFindings<F extends Finding>(
  base: readonly F[] | null,
  head: readonly F[],
): FindingChange<F> {
  if (base === null) return { added: [], fixed: [], kept: [...head] };
  const exact = (f: F) => `${f.code}\u0000${nodeOf(f)}\u0000${f.message}\u0000${f.subject ?? ""}`;
  const loose = (f: F) =>
    `${f.code}\u0000${nodeOf(f)}\u0000${[...(f.related ?? [])].sort()}\u0000${f.subject ?? ""}`;
  const left = [...base];
  const kept: F[] = [];
  const unmatched: F[] = [];
  for (const f of head) {
    const i = left.findIndex((b) => exact(b) === exact(f));
    if (i >= 0) {
      kept.push(f);
      left.splice(i, 1);
    } else {
      unmatched.push(f);
    }
  }
  const added: F[] = [];
  for (const f of unmatched) {
    const i = left.findIndex((b) => loose(b) === loose(f));
    if (i >= 0) {
      kept.push(f);
      left.splice(i, 1);
    } else {
      added.push(f);
    }
  }
  return { added, fixed: left, kept };
}
