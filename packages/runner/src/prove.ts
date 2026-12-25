import type { HarnessIR, IRNode } from "@daedalyze/ir";
import type { LoadedScenario } from "./dataset.ts";
import { type GenerateTarget, generationTargets, targetSlug } from "./generate.ts";
import { expects } from "./grade.ts";
import { checkMatches, type RuleCheck, ruleMatches } from "./rules.ts";
import type { Grader } from "./scenario.ts";

/** Which scenarios can prove a component, for `dz prove`. */

/** What a scenario says about the component: to be used, not to be used, or nothing. */
export type Polarity = "positive" | "negative" | null;

export interface ProofCase {
  scenario: LoadedScenario;
  polarity: Polarity;
  /** Some grader asks for more than whether the component was used. */
  comparable: boolean;
}

/** How many cases and runs `dz prove` takes by default. */
export const PROVE = { cases: 6, runs: 5 } as const;

/** Of `n` cases, those where the component should be used; the rest watch for harm elsewhere. */
export const positiveShare = (n: number): number => Math.ceil((n * 2) / 3);

function polarityOf(
  g: Grader,
  n: IRNode,
  rules: ReadonlyMap<string, RuleCheck>,
  depth = 0,
): Polarity {
  if (depth > 4) return null;
  if (g.type === "not") {
    const inner = polarityOf(g.grader, n, rules, depth + 1);
    return inner === "positive" ? "negative" : inner === "negative" ? "positive" : null;
  }
  if (g.type === "rule") {
    const check = rules.get(g.rule);
    if (n.kind === "rule")
      return (check ? checkMatches(check, n) : ruleMatches(n, g.rule)) ? "positive" : null;
    return check ? polarityOf(check.check, n, rules, depth + 1) : null;
  }
  return expects(g, n) ? "positive" : null;
}

/** The target `dataset generate` has for a component; undefined for kinds it writes no cases for. */
export function targetFor(ir: HarnessIR, n: IRNode): GenerateTarget | undefined {
  const own = generationTargets(ir, { vendor: n.vendor, names: [n.id] })[0];
  if (!own) return undefined;
  // The one with all vendors that share it, so that accepted cases run on each.
  return (
    generationTargets(ir, { kinds: [own.kind] }).find(
      (t) =>
        t.vendors.includes(n.vendor) &&
        (own.kind === "rule" ? t.text === own.text : t.name === own.name),
    ) ?? own
  );
}

/** Accepted cases for a rule have no grader that names it: only their tags and name tell. */
function generatedFor({ scenario }: LoadedScenario, target: GenerateTarget | undefined): Polarity {
  if (target?.kind !== "rule") return null;
  const [origin, kind, polarity] = scenario.tags;
  if (origin !== "generated" || kind !== "rule") return null;
  const rest = scenario.name.startsWith(`${targetSlug(target)}-`)
    ? scenario.name.slice(targetSlug(target).length + 1)
    : "";
  if (!/^(pos|neg)(-\d+)?$/.test(rest)) return null;
  return polarity === "negative" ? "negative" : "positive";
}

/** How one scenario relates to the component. */
export function proofCase(
  scenario: LoadedScenario,
  n: IRNode,
  ir: HarnessIR,
  rules: ReadonlyMap<string, RuleCheck>,
): ProofCase {
  const asked = scenario.scenario.graders.map((g) => polarityOf(g, n, rules));
  return {
    scenario,
    polarity:
      asked.find((p) => p === "positive") ??
      asked.find((p) => p === "negative") ??
      generatedFor(scenario, targetFor(ir, n)),
    // A rule leaves no trace of its use: a check of it is about the result.
    comparable: n.kind === "rule" ? asked.length > 0 : asked.some((p) => p === null),
  };
}

/**
 * At most `limit` cases, in the order of the dataset: two thirds of them
 * where the component should be used, more when there are too few others.
 */
export function pickCases(cases: readonly ProofCase[], limit: number): ProofCase[] {
  const negative = cases.filter((c) => c.polarity === "negative");
  const other = cases.filter((c) => c.polarity !== "negative");
  const fromOther = Math.min(other.length, Math.max(positiveShare(limit), limit - negative.length));
  const picked = new Set([...other.slice(0, fromOther), ...negative.slice(0, limit - fromOther)]);
  return cases.filter((c) => picked.has(c));
}
