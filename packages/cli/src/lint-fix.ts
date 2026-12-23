import type { IRPatch } from "@daedalyze/adapter-kit";
import type { FindingFix, LintFinding } from "@daedalyze/engine";
import { fixesFor, type Harness, refusalsOf } from "@daedalyze/server";

/**
 * One patch of all fixes that leave nothing to decide, and how many other
 * findings have a fix the user has to choose or complete. Fixes that do not
 * go together with the rest are left for the next run.
 */
export async function mechanicalFixes(
  harness: Harness,
  findings: readonly LintFinding[],
): Promise<{ patch: IRPatch; undecided: number }> {
  const fixesOf = await fixesFor(harness);
  const offered = await Promise.all(findings.map(fixesOf));
  const decided: FindingFix[] = [];
  let undecided = 0;
  for (const fixes of offered) {
    const mechanical = fixes.find((fix) => fix.kind === "mechanical");
    if (mechanical) decided.push(mechanical);
    else if (fixes.length > 0) undecided += 1;
  }
  let together = decided;
  while (together.length > 0) {
    const owner = together.flatMap((fix) => fix.patch.ops.map(() => fix));
    const refused = await refusalsOf(harness, { ops: together.flatMap((fix) => fix.patch.ops) });
    if (refused.length === 0) break;
    const out = new Set(refused.map(({ op }) => owner[op] ?? owner[0]));
    together = together.filter((fix) => !out.has(fix));
  }
  return { patch: { ops: together.flatMap((fix) => fix.patch.ops) }, undecided };
}
