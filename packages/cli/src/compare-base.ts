/**
 * `run --base <ref>`: the scenarios on the version before a change and on the
 * one after it, and what `report --scenarios` reads of the result.
 */
import { readFileSync } from "node:fs";
import {
  type Ablation,
  type ArmVerdict,
  type BatchResult,
  compareArms,
  type Plan,
  type Spent,
  summarize,
} from "@daedalyze/runner";
import { ADAPTERS } from "@daedalyze/server";
import { type BaseCopy, baseCopy } from "./base-copy.ts";
import { type Harness, UsageError } from "./harness.ts";
import { spentText } from "./model.ts";
import { plural } from "./page.ts";
import { chanceText, missingText } from "./verdict-text.ts";

/** One expectation of a scenario, over the runs in which it had an answer. */
export interface ExpectationChange {
  label: string;
  before: { met: number; of: number };
  after: { met: number; of: number };
}

/** Mean scores of one scenario on one vendor; `null` when it has none. */
export interface ScenarioChange {
  vendor: string;
  dataset: string;
  scenario: string;
  before: number | null;
  after: number | null;
  /** Expectations met less often after the change; a result of 0.4.0 has none of this. */
  lost?: ExpectationChange[];
}

export interface BeforeAfter extends Spent {
  base: { ref: string; commit: string };
  /** Files that differ between the two versions. */
  changed: string[];
  status: BatchResult["status"];
  stopped?: string;
  maxCostUsd?: number;
  models: string[];
  /** Runs that ran, on both versions. */
  runs: number;
  /** Runs that ended on an error, which says nothing about the change. */
  broken: number;
  /** Graders that gave no answer in some run, e.g. `judge` without a judge. */
  unanswered: number;
  scenarios: ScenarioChange[];
  /** By vendor, over its scenarios. `delta`: after minus before. */
  vendors: {
    vendor: string;
    before: number | null;
    after: number | null;
    delta: number | null;
    verdict: ArmVerdict;
  }[];
}

/** What `report --scenarios` reads: a result, or why there is none. */
export type ScenarioReport = BeforeAfter | { error: string };

/** Means of thirds are not exact. */
const EPSILON = 1e-9;
export const isLower = (s: Pick<ScenarioChange, "before" | "after">): boolean =>
  s.before !== null && s.after !== null && s.before - s.after > EPSILON;
export const isHigher = (s: Pick<ScenarioChange, "before" | "after">): boolean =>
  s.before !== null && s.after !== null && s.after - s.before > EPSILON;

// ---------- before the runs ----------

export interface BaseArms {
  copy: BaseCopy;
  arms: Ablation[];
}

/** The version of `ref` as one arm per vendor, bound and graded against its own harness. */
export async function baseArms(
  harness: Harness,
  ref: string,
  vendors: readonly string[],
  load: (dir: string) => Promise<Harness>,
): Promise<BaseArms> {
  const copy = await baseCopy(harness.repo.root, ref);
  try {
    if (copy.changed.length === 0)
      throw new UsageError(
        `nothing to compare: the files that a run gets are the same as in ${ref}`,
      );
    const { ir } = await load(copy.dir);
    const label = `the version of ${ref}`;
    const arms = vendors.map((vendor) => ({
      id: `base:${vendor}`,
      vendor,
      label,
      edits: [],
      removed: new Set<string>(),
      mcpOff: [],
      ir,
      root: copy.dir,
    }));
    return { copy, arms };
  } catch (error) {
    await copy.cleanup();
    throw error;
  }
}

/** `sonnet` or `…-latest` is another model tomorrow. */
const movesOn = (model: string) => !/\d/.test(model) || /latest/i.test(model);

/**
 * Why the runs of a comparison must not start, one line each. `asked`: a
 * person has seen the plan and agrees to it.
 */
export function startRefusals(
  plan: Pick<Plan, "runs">,
  maxCost: number | undefined,
  asked: boolean,
): string[] {
  const out: string[] = [];
  if (maxCost === undefined)
    out.push("--base runs every scenario twice: set a limit with --max-cost <usd>");
  const scenarios = [...new Map(plan.runs.map((r) => [r.scenario.file, r])).values()];
  const open = scenarios.filter((r) => r.model === undefined).map((r) => r.scenario.scenario.name);
  if (open.length > 0)
    out.push(
      `name the model with --model <id>, or as \`model\` in ${open.slice(0, 3).join(", ")}${open.length > 3 ? ` and ${open.length - 3} more` : ""}: scores of two models cannot be compared`,
    );
  const moving = new Set(scenarios.flatMap((r) => (r.model && movesOn(r.model) ? r.model : [])));
  for (const model of moving)
    out.push(`${model} stands for a new model now and then: give the full id of one version`);
  if (!asked) {
    const free = new Set(
      plan.runs
        .map((r) => r.vendor)
        .filter(
          (id) => ADAPTERS.find((a) => a.id === id)?.headless?.supports.reportsCost === false,
        ),
    );
    for (const vendor of free)
      out.push(
        `${vendor} reports no cost, so --max-cost cannot stop it: start it without --yes, or choose another --vendor`,
      );
  }
  return out;
}

// ---------- after the runs ----------

/** What each scenario expects and gets less often after the change, worst first. */
function lostExpectations(
  records: BatchResult["records"],
): (s: Pick<ScenarioChange, "vendor" | "dataset" | "scenario">) => ExpectationChange[] {
  // A run without a score says nothing about the change, as in the means.
  const sides = summarize(records.filter((r) => r.score !== null));
  return ({ vendor, dataset, scenario }) => {
    const own = sides.filter(
      (s) => s.vendor === vendor && s.dataset === dataset && s.scenario === scenario,
    );
    const before = own.find((s) => s.ablated)?.graders ?? [];
    const after = own.find((s) => !s.ablated)?.graders ?? [];
    const share = (c: { met: number; of: number }) => c.met / c.of;
    const drop = (e: ExpectationChange) => share(e.before) - share(e.after);
    return after
      .flatMap((now) => {
        const then = before.find((g) => g.label === now.label);
        if (!then) return [];
        const e: ExpectationChange = {
          label: now.label,
          before: { met: then.pass, of: then.pass + then.fail },
          after: { met: now.pass, of: now.pass + now.fail },
        };
        return e.before.of > 0 && e.after.of > 0 && drop(e) > EPSILON ? [e] : [];
      })
      .sort((a, b) => drop(b) - drop(a));
  };
}

export const lostText = ({ before, after }: ExpectationChange): string =>
  `${before.met} of ${before.of} -> ${after.met} of ${after.of}`;

export function beforeAfter(
  batch: BatchResult,
  copy: Pick<BaseCopy, "ref" | "commit" | "changed">,
  plan: { models: readonly string[]; maxCostUsd?: number },
): BeforeAfter {
  const ran = batch.records.filter((r) => r.status !== "skipped");
  const compared = compareArms(batch.records);
  const lostOf = lostExpectations(batch.records);
  return {
    base: { ref: copy.ref, commit: copy.commit },
    changed: copy.changed,
    status: batch.status,
    ...(batch.stopped ? { stopped: batch.stopped } : {}),
    costUsd: batch.costUsd,
    ...(batch.unpriced ? { unpriced: batch.unpriced } : {}),
    ...(plan.maxCostUsd !== undefined ? { maxCostUsd: plan.maxCostUsd } : {}),
    models: [...plan.models],
    runs: ran.length,
    broken: ran.filter((r) => r.status === "error").length,
    unanswered: new Set(
      ran.flatMap((r) =>
        r.results
          .filter((g) => g.verdict === "unknown")
          .map((g) => `${r.vendor}\0${r.dataset}\0${r.scenario}\0${g.label}`),
      ),
    ).size,
    scenarios: compared.flatMap((arm) =>
      arm.scenarios.map(({ dataset, scenario, with: after, without: before }) => ({
        vendor: arm.vendor,
        dataset,
        scenario,
        before,
        after,
        lost: lostOf({ vendor: arm.vendor, dataset, scenario }),
      })),
    ),
    vendors: compared.map((arm) => ({
      vendor: arm.vendor,
      before: arm.without,
      after: arm.with,
      delta: arm.delta === null ? null : -arm.delta,
      verdict: arm.verdict,
    })),
  };
}

export const scoreText = (n: number | null): string => (n === null ? "-" : n.toFixed(2));

/**
 * Whether the difference is more than chance. In the comparison "with" is the
 * version after; with `than`, "without" is the one judged against it.
 */
export function changeVerdict(v: ArmVerdict, than?: string): string {
  const only = v.onlyIn ? `, but only in one scenario (${v.onlyIn})` : "";
  const better = `better than ${than ?? "before"}`;
  const worse = `worse than ${than ?? "before"}`;
  switch (v.kind) {
    case "helps":
      return `${than ? worse : better} by more than chance, ${chanceText(v)}${only}`;
    case "harms":
      return `${than ? better : worse} by more than chance, ${chanceText(v)}${only}`;
    case "no-difference":
      return `no difference shown in these scenarios, ${chanceText(v)}`;
    default:
      return `too little to tell a difference from chance: ${missingText(v) || "no scenario has a score on both sides"}`;
  }
}

/** What a reader must know to weigh the scores. */
export function caveats(r: BeforeAfter): string[] {
  return [
    ...(r.stopped ? [`The runs stopped early: ${r.stopped}.`] : []),
    ...(r.broken > 0
      ? [`${plural(r.broken, "run")} ended on an error and count for nothing.`]
      : []),
    ...(r.unanswered > 0
      ? [`${plural(r.unanswered, "grader")} gave no answer in some run and did not count there.`]
      : []),
  ];
}

export function beforeAfterText(r: BeforeAfter): string {
  const out = ["", `mean score before the change (${r.base.commit.slice(0, 10)}) and after it`];
  for (const s of r.scenarios)
    out.push(
      `  ${isLower(s) ? "LOWER " : isHigher(s) ? "higher" : s.before === null || s.after === null ? "?     " : "same  "}  ${s.dataset}/${s.scenario} (${s.vendor}): ${scoreText(s.before)} -> ${scoreText(s.after)}`,
      ...(s.lost ?? []).map((e) => `            ${e.label}: met in ${lostText(e)} runs`),
    );
  out.push("");
  for (const v of r.vendors) out.push(`${v.vendor}: ${changeVerdict(v.verdict)}`);
  out.push(...caveats(r));
  out.push(`${plural(r.runs, "run")} on ${r.models.join(", ")}; cost ${spentText(r)}`);
  return `${out.join("\n")}\n`;
}

const list = (value: unknown): value is unknown[] => Array.isArray(value);

/** The file that `run --base --format json` wrote, or one with only an `error`. */
export function readScenarioReport(file: string): ScenarioReport {
  let data: { error?: unknown; comparison?: Partial<BeforeAfter> };
  try {
    data = JSON.parse(readFileSync(file, "utf8")) ?? {};
  } catch (error) {
    throw new UsageError(`--scenarios ${file}: ${(error as Error).message}`);
  }
  if (typeof data.error === "string") return { error: data.error };
  const { comparison } = data;
  if (
    !comparison?.base ||
    ![comparison.scenarios, comparison.vendors, comparison.models, comparison.changed].every(list)
  )
    throw new UsageError(
      `--scenarios ${file}: not a result of \`daedalyze run --base <ref> --format json\``,
    );
  return comparison as BeforeAfter;
}
