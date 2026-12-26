import type { HarnessIR } from "@daedalyze/ir";
import { type RuleCheck, ruleStatuses } from "./rules.ts";
import {
  type ArmScenario,
  type CostHistory,
  compareArms,
  estimateCost,
  type Plan,
  type RunRecord,
} from "./run.ts";
import type { ArmVerdict } from "./verdict.ts";

/**
 * One harness on several models: does it work with another model as well as
 * with the first one? The first model is the one the others are measured by.
 */

/** Models of the main agent, as the vendor named them; a subagent may run on another one. */
export function modelsOf(records: readonly Pick<RunRecord, "events">[]): string[] {
  const models = records.flatMap((r) =>
    r.events.flatMap((e) => (e.type === "model.call" && e.agentPath.length <= 1 ? [e.model] : [])),
  );
  return [...new Set(models)].sort();
}

/** How many times as much a plan costs as its runs on the first of its models alone. */
export interface CostGrowth {
  runs: number;
  /** From past runs of every scenario on every model; null when some have none. */
  cost: number | null;
}

export function costGrowth(plan: Plan, history?: CostHistory): CostGrowth {
  const first = { ...plan, runs: plan.runs.filter((r) => r.model === plan.runs[0]?.model) };
  const all = estimateCost(plan, history);
  const one = estimateCost(first, history);
  const known = !all.fromOtherModels && !all.fromVendorAverage;
  return {
    runs: first.runs.length > 0 ? plan.runs.length / first.runs.length : 1,
    cost: known && all.expected !== null && one.expected ? all.expected / one.expected : null,
  };
}

/**
 * How a model did in the scenarios that have a score on every model. Cost,
 * tokens and time are those of a mean run, each scenario with the same
 * weight; null when the vendor reported none. The judge is not in the cost.
 */
export interface ModelTotals {
  model: string;
  /** What the vendor called the model in the runs. */
  ranAs: string[];
  /** Runs these numbers come from. */
  runs: number;
  /** Runs that ended on an error, in any scenario; they count for nothing. */
  broken: number;
  score: number | null;
  costUsd: number | null;
  /** All that the model read, from the cache too; with its subagents. */
  inputTokens: number | null;
  cachedTokens: number | null;
  outputTokens: number | null;
  durationMs: number | null;
}

export interface ModelScenario {
  dataset: string;
  scenario: string;
  /** Mean score on the first model, and on this one. */
  before: number | null;
  after: number | null;
  always?: ArmScenario["always"];
}

/** Verdicts of the checks of one rule, in runs where it was loaded and they applied. */
export interface ModelRule {
  rule: string;
  file: string;
  line: number;
  text: string;
  before: { pass: number; fail: number };
  after: { pass: number; fail: number };
}

export interface ModelChange {
  model: string;
  scenarios: ModelScenario[];
  /** Mean over the scenarios with a score on both: this model minus the first one. */
  delta: number | null;
  /** The first model takes the part of "with": `helps` means that it is the better one. */
  verdict: ArmVerdict;
  /** Rules whose checks gave an answer on both models. */
  rules: ModelRule[];
  /** The other rules of the vendor: nothing is known about them. */
  untested: number;
}

export interface ModelReport {
  vendor: string;
  /** The first model. */
  reference: string;
  /** Scenarios with a score on every model. */
  compared: number;
  /** Scenarios without one, as `dataset/scenario`. */
  left: string[];
  models: ModelTotals[];
  /** Every other model against the first one. */
  changes: ModelChange[];
}

const EPSILON = 1e-9;
const share = ({ pass, fail }: ModelRule["before"]) => pass / (pass + fail);

/** Whether the rule was followed less often than on the first model. */
export const followedLess = (r: ModelRule): boolean => share(r.before) - share(r.after) > EPSILON;
export const followedMore = (r: ModelRule): boolean => share(r.after) - share(r.before) > EPSILON;

const mean = (xs: readonly number[]): number | null =>
  xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

const nameOf = (r: Pick<RunRecord, "dataset" | "scenario">) => `${r.dataset}/${r.scenario}`;

/** Mean over the scenarios of the mean over their runs, where the value is known. */
function meanRun(
  runs: readonly RunRecord[],
  value: (r: RunRecord) => number | null | undefined,
): number | null {
  const groups = new Map<string, number[]>();
  for (const r of runs) {
    const v = value(r);
    if (v != null) groups.set(nameOf(r), [...(groups.get(nameOf(r)) ?? []), v]);
  }
  return mean([...groups.values()].map((vs) => mean(vs) as number));
}

function tokensOf(r: RunRecord): { input: number; cached: number; output: number } | null {
  const calls = r.events.flatMap((e) => (e.type === "model.call" ? [e] : []));
  if (calls.length === 0) return null;
  const sum = (of: (e: (typeof calls)[number]) => number) => calls.reduce((n, e) => n + of(e), 0);
  return {
    input: sum((e) => e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0)),
    cached: sum((e) => e.cachedTokens ?? 0),
    output: sum((e) => e.outputTokens),
  };
}

/** `records`: one vendor, every run with one of `models`, no ablation arms. */
export function compareModels(
  records: readonly RunRecord[],
  models: readonly string[],
  ir: HarnessIR,
  checks: ReadonlyMap<string, RuleCheck>,
): ModelReport {
  const reference = models[0] as string;
  const ended = records.filter((r) => r.status !== "skipped" && r.status !== "error");
  const names = [...new Set(records.map(nameOf))];
  const compared = new Set(
    names.filter((name) =>
      models.every((m) =>
        ended.some((r) => nameOf(r) === name && r.model === m && r.score !== null),
      ),
    ),
  );
  // Every other model as an arm next to the first one: the same means and the same test.
  const arms = compareArms(
    records.map((r) => (r.model === reference ? r : { ...r, ablated: r.model as string })),
  );
  const rulesOn = (runs: readonly RunRecord[], model: string) =>
    ruleStatuses(
      ir,
      checks,
      runs
        .filter((r) => r.model === model)
        .map((r) => ({ vendor: r.vendor, rules: r.rules ?? [] })),
    ).filter((row) => row.vendor === records[0]?.vendor);
  return {
    vendor: records[0]?.vendor ?? "",
    reference,
    compared: compared.size,
    left: names.filter((name) => !compared.has(name)),
    models: models.map((model): ModelTotals => {
      const own = records.filter((r) => r.model === model);
      const runs = ended.filter((r) => r.model === model && compared.has(nameOf(r)));
      return {
        model,
        ranAs: modelsOf(own),
        runs: runs.length,
        broken: own.filter((r) => r.status === "error").length,
        score: meanRun(runs, (r) => r.score),
        costUsd: meanRun(runs, (r) => r.costUsd),
        inputTokens: meanRun(runs, (r) => tokensOf(r)?.input),
        cachedTokens: meanRun(runs, (r) => tokensOf(r)?.cached),
        outputTokens: meanRun(runs, (r) => tokensOf(r)?.output),
        durationMs: meanRun(runs, (r) => r.durationMs),
      };
    }),
    changes: models.slice(1).flatMap((model): ModelChange[] => {
      const arm = arms.find((a) => a.component === model);
      if (!arm) return [];
      // Only scenarios that ran on both: another set of tasks asks for other rules.
      const both = new Set(
        names.filter((name) =>
          [reference, model].every((m) => ended.some((r) => r.model === m && nameOf(r) === name)),
        ),
      );
      const runs = ended.filter((r) => both.has(nameOf(r)));
      const before = new Map(rulesOn(runs, reference).map((row) => [row.rule, row]));
      const rows = rulesOn(runs, model);
      const rules = rows.flatMap((after): ModelRule[] => {
        const first = before.get(after.rule);
        if (!first || first.pass + first.fail === 0 || after.pass + after.fail === 0) return [];
        return [
          {
            rule: after.rule,
            file: after.file,
            line: after.line,
            text: after.text,
            before: { pass: first.pass, fail: first.fail },
            after: { pass: after.pass, fail: after.fail },
          },
        ];
      });
      return [
        {
          model,
          scenarios: arm.scenarios.map(({ dataset, scenario, with: was, without: is, always }) => ({
            dataset,
            scenario,
            before: was,
            after: is,
            ...(always ? { always } : {}),
          })),
          delta: arm.delta,
          verdict: arm.verdict,
          rules,
          untested: rows.length - rules.length,
        },
      ];
    }),
  };
}
