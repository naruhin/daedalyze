import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { z } from "zod";
import { type BoundCheck, grade, nodeLoaded, type RunEvidence, type Verdict } from "./grade.ts";
import { Grader, graderLabel, MODEL_GRADERS, normalizeGrader } from "./scenario.ts";

/**
 * Rule checks (`.daedalyze/rules/<name>.yaml`): a grader bound to rules of
 * the harness. Every run grades the checks of the rules its vendor has, so a
 * rule gets a status across runs: not loaded, unchecked, holds, violated.
 * A rule is found by a fragment of its text, so a check survives edits of
 * the surrounding file; or by its IR id.
 */

export const RULES_DIR = ".daedalyze/rules";
export const RULE_CHECK_NAME = /^[a-z0-9][a-z0-9._-]*$/i;

const usesModel = (g: Grader): boolean =>
  MODEL_GRADERS.has(g.type) || (g.type === "not" && usesModel(g.grader));

export const RuleCheckFile = z.strictObject({
  description: z.string().optional(),
  /** A fragment of the rule's text (case and spacing ignored), or a rule id. */
  rule: z.string().trim().min(3),
  /** Only rules of these vendors; default every vendor whose rule matches. */
  vendors: z.array(z.string().min(1)).min(1).optional(),
  /** The check counts only in runs where this passes. Deterministic only. */
  applies: Grader.refine((g) => !usesModel(g), "applies cannot call a model; use a trace grader")
    .refine((g) => g.type !== "rule", "applies cannot refer to another rule")
    .optional(),
  check: Grader.refine((g) => g.type !== "rule", "a check cannot refer to another rule"),
});

export interface RuleCheck {
  /** The file name without extension. */
  name: string;
  /** Repo-relative file. */
  file: string;
  description?: string;
  rule: string;
  vendors?: string[];
  applies?: Grader;
  check: Grader;
}

/** Normalises the short forms of `applies` and `check`. */
export function normalizeRuleCheck(data: unknown): unknown {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const out = { ...(data as Record<string, unknown>) };
  if ("check" in out) out.check = normalizeGrader(out.check);
  if ("applies" in out) out.applies = normalizeGrader(out.applies);
  return out;
}

// ---------- binding ----------

/** Rules a check can be bound to: the vendor's own, not the user's or the organisation's. */
export function ruleNodes(ir: HarnessIR): Extract<IRNode, { kind: "rule" }>[] {
  return ir.nodes.filter(
    (n): n is Extract<IRNode, { kind: "rule" }> =>
      n.kind === "rule" && n.layer !== "user" && n.layer !== "managed",
  );
}

const plain = (text: string) =>
  text.toLowerCase().replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();

/** A rule by its id, or a fragment of its text with case, spacing and emphasis ignored. */
export function ruleMatches(n: IRNode & { kind: "rule" }, text: string): boolean {
  return n.id === text || plain(n.text).includes(plain(text));
}

export function checkMatches(check: RuleCheck, n: IRNode & { kind: "rule" }): boolean {
  if (check.vendors && !check.vendors.includes(n.vendor)) return false;
  return ruleMatches(n, check.rule);
}

/** Rule id → the checks bound to it. */
export function bindRuleChecks(
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
): Map<string, RuleCheck[]> {
  const out = new Map<string, RuleCheck[]>();
  for (const n of ruleNodes(ir)) {
    const bound = [...checks.values()].filter((c) => checkMatches(c, n));
    if (bound.length > 0) out.set(n.id, bound);
  }
  return out;
}

/** For the `rule:` grader of a scenario: a check by its name, or the first bound to a rule id. */
export function ruleCheckLookup(
  ir: HarnessIR | undefined,
  checks: ReadonlyMap<string, RuleCheck>,
): (rule: string) => BoundCheck | undefined {
  const bound = ir ? bindRuleChecks(ir, checks) : new Map<string, RuleCheck[]>();
  return (rule) => {
    const check = checks.get(rule) ?? bound.get(rule)?.[0];
    if (!check) return undefined;
    return { check: check.check, ...(check.applies ? { applies: check.applies } : {}) };
  };
}

// ---------- one run ----------

export interface RuleCheckResult {
  name: string;
  /** false: `applies` did not pass, the check was not graded. */
  applies: boolean;
  verdict: Verdict;
  detail: string;
}

export interface RuleRunResult {
  /** Rule id. */
  rule: string;
  loaded: boolean;
  /** How it was known to be loaded, or why not. */
  how: string;
  /** Taken out of the run for ablation: its checks tell whether it holds without it. */
  removed?: true;
  checks: RuleCheckResult[];
}

/** The checks of a rule in one run; judge verdicts come in through `ev.judgements`. */
function gradeChecks(checks: readonly RuleCheck[], ev: RunEvidence): RuleCheckResult[] {
  return checks.map((c) => {
    if (c.applies) {
      const applies = grade(c.applies, ev);
      if (applies.verdict !== "pass") {
        return {
          name: c.name,
          applies: false,
          verdict: "unknown",
          detail: `does not apply (${graderLabel(c.applies)}: ${applies.detail})`,
        };
      }
    }
    const r = grade(c.check, ev);
    return { name: c.name, applies: true, verdict: r.verdict, detail: r.detail };
  });
}

/** Every rule of the run's vendor: loaded or not, and its checks graded. */
export function evaluateRules(
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
  vendor: string,
  ev: RunEvidence,
): RuleRunResult[] {
  const bound = bindRuleChecks(ir, checks);
  return ruleNodes(ir)
    .filter((n) => n.vendor === vendor)
    .map((n) => {
      const load = nodeLoaded(n, ev);
      return {
        rule: n.id,
        loaded: load.loaded,
        how: load.detail,
        ...(ev.removed?.has(n.id) ? { removed: true as const } : {}),
        checks: gradeChecks(bound.get(n.id) ?? [], ev),
      };
    });
}

/**
 * The checks a judge must see in a run: model graders of the checks of
 * loaded rules whose `applies` passed. Checks of rules that were not in the
 * context are not worth paying for, unless the rule was taken out for
 * ablation: then they are the point of the run.
 */
export function checksToJudge(
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
  vendor: string,
  ev: RunEvidence,
): Grader[] {
  const bound = bindRuleChecks(ir, checks);
  const out: Grader[] = [];
  for (const n of ruleNodes(ir)) {
    if (n.vendor !== vendor) continue;
    if (!ev.removed?.has(n.id) && !nodeLoaded(n, ev).loaded) continue;
    for (const c of bound.get(n.id) ?? []) {
      if (!usesModel(c.check)) continue;
      if (c.applies && grade(c.applies, ev).verdict !== "pass") continue;
      out.push(c.check);
    }
  }
  return out;
}

// ---------- statuses ----------

export type RuleStatus =
  "not-loaded" | "unchecked" | "untested" | "not-applied" | "holds" | "violated" | "redundant";

export const RULE_ADVICE: Record<RuleStatus, string> = {
  "not-loaded": "never in the context: check its path scope and its layer",
  unchecked: `write a check in ${RULES_DIR}/, or rephrase the rule so one can be written`,
  untested: "run scenarios on this vendor to see whether it holds",
  "not-applied": "its checks never applied: add a scenario where the rule matters",
  holds: "",
  violated: "rewrite the rule, or enforce it with a hook",
  redundant: "it holds without the rule too: drop it to save context, or keep it on purpose",
};

export interface RuleStatusRow {
  rule: string;
  vendor: string;
  file: string;
  line: number;
  text: string;
  checks: string[];
  /** Runs on the rule's vendor with rule results. */
  runs: number;
  /** Of those, runs where the rule was in the context. */
  loaded: number;
  /** Verdicts of its checks in runs where it was loaded and they applied. */
  pass: number;
  fail: number;
  /** Ablation: verdicts of its checks in runs it was taken out of. */
  without?: { runs: number; pass: number; fail: number };
  status: RuleStatus;
  advice: string;
}

/**
 * Statuses of the rules over stored runs. A rule holds when its checks pass
 * in at least `threshold` of the decided cases, and is redundant when it
 * also holds in the ablation runs it was taken out of. Ablation runs do not
 * count toward the other statuses: their harness is not the one under test.
 */
export function ruleStatuses(
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
  runs: readonly { vendor: string; ablated?: string; rules: readonly RuleRunResult[] }[],
  threshold = 1,
): RuleStatusRow[] {
  const bound = bindRuleChecks(ir, checks);
  const meets = (pass: number, fail: number) =>
    // 1e-9: a share of thirds must still meet a threshold of 1.
    pass + fail > 0 && pass / (pass + fail) + 1e-9 >= threshold;
  return ruleNodes(ir).map((n) => {
    const removed = runs
      .filter((r) => r.vendor === n.vendor && r.ablated !== undefined)
      .flatMap((r) => r.rules.filter((x) => x.rule === n.id && x.removed));
    const off = removed.flatMap((x) => x.checks.filter((c) => c.applies));
    const without = {
      runs: removed.length,
      pass: off.filter((c) => c.verdict === "pass").length,
      fail: off.filter((c) => c.verdict === "fail").length,
    };
    const own = runs.filter((r) => r.vendor === n.vendor && r.ablated === undefined);
    const results = own.flatMap((r) => r.rules.filter((x) => x.rule === n.id));
    const loaded = results.filter((x) => x.loaded);
    const verdicts = loaded.flatMap((x) => x.checks.filter((c) => c.applies));
    const pass = verdicts.filter((c) => c.verdict === "pass").length;
    const fail = verdicts.filter((c) => c.verdict === "fail").length;
    const names = (bound.get(n.id) ?? []).map((c) => c.name);
    let status: RuleStatus;
    if (results.length > 0 && loaded.length === 0) status = "not-loaded";
    else if (names.length === 0) status = "unchecked";
    else if (results.length === 0) status = "untested";
    else if (pass + fail === 0) status = "not-applied";
    else if (!meets(pass, fail)) status = "violated";
    else status = meets(without.pass, without.fail) ? "redundant" : "holds";
    return {
      rule: n.id,
      vendor: n.vendor,
      file: n.source.file,
      line: n.source.range[0],
      text: n.text.trim(),
      checks: names,
      runs: results.length,
      loaded: loaded.length,
      pass,
      fail,
      ...(without.runs > 0 ? { without } : {}),
      status,
      advice: RULE_ADVICE[status],
    };
  });
}
