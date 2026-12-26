/**
 * `run --model <id> --model <id>`: every scenario on several models, and what
 * another model does worse with the same harness.
 */
import type { HarnessIR } from "@daedalyze/ir";
import {
  type CostGrowth,
  followedLess,
  followedMore,
  type LoadedScenario,
  type ModelChange,
  type ModelReport,
  type ModelRule,
  type ModelTotals,
} from "@daedalyze/runner";
import { pad, padStart } from "./common.ts";
import { changeVerdict, isHigher, isLower, scoreText } from "./compare-base.ts";
import { UsageError } from "./harness.ts";
import { usd } from "./model.ts";
import { count, plural, program } from "./page.ts";

/** Collects a repeated `--model`. */
export const modelOption = (value: string, before: string[] | undefined): string[] => [
  ...(before ?? []),
  value,
];

/** The models of `--model`; `other`: another comparison that is asked for too. */
export function askedModels(
  given: readonly string[] | undefined,
  other: string | undefined,
): string[] {
  const models = (given ?? []).map((m) => m.trim());
  if (models.includes("")) throw new UsageError("--model needs the id of a model");
  const twice = models.find((m, i) => models.indexOf(m) !== i);
  if (twice !== undefined) throw new UsageError(`--model ${twice} is named twice`);
  if (models.length > 1 && other)
    throw new UsageError(
      `several models and ${other} are two comparisons; run them one by one, with one --model`,
    );
  return models;
}

// ---------- before the runs ----------

export interface ReplacedModel {
  scenario: string;
  model: string;
}

/** Scenarios that name another model than the ones they run on. */
export const replacedModels = (
  scenarios: readonly LoadedScenario[],
  models: readonly string[],
): ReplacedModel[] =>
  models.length === 0
    ? []
    : scenarios.flatMap(({ dataset, scenario: { name, model } }) =>
        model !== undefined && !(models.length === 1 && models[0] === model)
          ? [{ scenario: `${dataset}/${name}`, model }]
          : [],
      );

/** Agents that name their own model: the vendor starts them on it, whatever the run asks for. */
export const ownModels = (ir: HarnessIR, vendor: string): { agent: string; model: string }[] =>
  ir.nodes.flatMap((n) =>
    n.kind === "agent" &&
    n.vendor === vendor &&
    n.layer !== "user" &&
    n.layer !== "managed" &&
    n.model &&
    n.model !== "inherit"
      ? [{ agent: n.name, model: n.model }]
      : [],
  );

const few = (items: readonly string[]) =>
  `${items.slice(0, 3).join(", ")}${items.length > 3 ? ` and ${items.length - 3} more` : ""}`;

const times = (n: number) => `${Number(n.toFixed(1))} times`;

export function modelPlanText(plan: {
  models: readonly string[];
  replaced: readonly ReplacedModel[];
  own: readonly { agent: string; model: string }[];
  growth: CostGrowth;
}): string {
  const { models, replaced, own, growth } = plan;
  const out: string[] = [];
  if (models.length > 1) {
    const first = models[0] as string;
    out.push(`models: ${models.join(", ")}, all with the same harness, fixtures and judge`);
    out.push(
      growth.cost !== null
        ? `  ${times(growth.runs)} the runs of ${first} alone, and about ${times(growth.cost)} its cost, going by past runs`
        : `  ${times(growth.runs)} the runs of ${first} alone, so about ${times(growth.runs)} its cost if a run costs the same on each; past runs of every model would tell it better`,
    );
    if (own.length > 0)
      out.push(
        `  note: ${plural(own.length, "agent")} may keep ${own.length === 1 ? "its" : "their"} own model on every side: ${few(own.map((o) => `${o.agent} (${o.model})`))}`,
      );
  }
  if (replaced.length > 0)
    out.push(
      `--model replaces the model that ${replaced.length === 1 ? "a scenario names" : `${replaced.length} scenarios name`}: ${few(replaced.map((r) => `${r.scenario} (${r.model})`))}`,
    );
  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

// ---------- after the runs ----------

const orDash = (n: number | null, text: (n: number) => string) => (n === null ? "-" : text(n));
const whole = (n: number) => count(Math.round(n));

function table(models: readonly ModelTotals[]): string[] {
  const rows = [
    ["model", "score", "cost", "tokens in", "from cache", "tokens out", "time", "runs"],
    ...models.map((m) => [
      m.model,
      scoreText(m.score),
      orDash(m.costUsd, usd),
      orDash(m.inputTokens, whole),
      orDash(m.cachedTokens, whole),
      orDash(m.outputTokens, whole),
      orDash(m.durationMs, (ms) => `${whole(ms / 1000)} s`),
      count(m.runs),
    ]),
  ];
  const widths = (rows[0] as string[]).map((_, i) =>
    Math.max(...rows.map((r) => (r[i] as string).length)),
  );
  return rows.map(
    (r) =>
      `  ${r
        .map((cell, i) => (i === 0 ? pad : padStart)(cell, widths[i] as number))
        .join("  ")
        .trimEnd()}`,
  );
}

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 100 ? `${line.slice(0, 99)}…` : line;
};

const followed = ({ pass, fail }: ModelRule["before"]) => `${pass} of ${pass + fail}`;

function ruleLines(title: string, rules: readonly ModelRule[]): string[] {
  if (rules.length === 0) return [];
  return [
    `  ${title}`,
    ...rules.map(
      (r) =>
        `    ${r.file}:${r.line}  ${oneLine(r.text)}  ${followed(r.before)} -> ${followed(r.after)}`,
    ),
  ];
}

function changeLines(change: ModelChange, reference: string): string[] {
  const drop = (s: ModelChange["scenarios"][number]) => (s.before ?? 0) - (s.after ?? 0);
  const moved = change.scenarios
    .filter((s) => isLower(s) || isHigher(s))
    .sort((a, b) => drop(b) - drop(a));
  const same = change.scenarios.filter(
    (s) => s.before !== null && s.after !== null && !isLower(s) && !isHigher(s),
  );
  const less = change.rules.filter(followedLess);
  const more = change.rules.filter(followedMore);
  return [
    "",
    `${change.model} against ${reference}: ${changeVerdict(change.verdict, `on ${reference}`)}`,
    ...moved.map(
      (s) =>
        `  ${isLower(s) ? "LOWER " : "higher"}  ${s.dataset}/${s.scenario}: ${scoreText(s.before)} -> ${scoreText(s.after)}`,
    ),
    ...(same.length > 0 ? [`  same score in ${plural(same.length, "scenario")}`] : []),
    ...ruleLines("rules followed less often, by the checks in the runs:", less),
    ...ruleLines("rules followed more often:", more),
    ...(less.length === 0 && change.rules.length > 0
      ? [
          `  no rule followed less often, of the ${change.rules.length} whose checks gave an answer on both`,
        ]
      : []),
    ...(change.untested > 0
      ? [
          `  nothing is known about ${plural(change.untested, "rule")}: no check, not loaded, or it did not apply; see ${program()} rules`,
        ]
      : []),
  ];
}

export function modelsText(r: ModelReport): string {
  const out = [""];
  out.push(
    r.compared > 0
      ? `models, per run on average over the ${plural(r.compared, "scenario")} with a score on every model; the cost is without the judge`
      : "models: no scenario has a score on every model",
    ...table(r.models),
  );
  for (const m of r.models) {
    const other = m.ranAs.filter((name) => name !== m.model);
    if (other.length > 0) out.push(`  ${m.model} ran as ${other.join(", ")}`);
    if (m.broken > 0)
      out.push(
        `  ${m.model}: ${plural(m.broken, "run")} ended on an error and count for nothing here`,
      );
  }
  for (const m of r.models)
    if (m.unpriced)
      out.push(
        `  ${m.model}: the cost of ${plural(m.unpriced, "run")} is not known and not in its average`,
      );
  if (r.left.length > 0 && r.compared > 0)
    out.push(`  left out, without a score on every model: ${few(r.left)}`);
  for (const change of r.changes) out.push(...changeLines(change, r.reference));
  return out.join("\n");
}
