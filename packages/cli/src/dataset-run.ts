import { randomUUID } from "node:crypto";
import { describeEdit, type HeadlessCli } from "@daedalyze/adapter-kit";
import { bindEvents } from "@daedalyze/engine";
import {
  type Ablation,
  type ArmComparison,
  type ArmScenario,
  type ArmVerdict,
  type BatchResult,
  bindRuleChecks,
  type CostHistory,
  compareArms,
  compareModels,
  costGrowth,
  type DockerExec,
  type Driver,
  dockerDriver,
  dockerExec,
  dockerVersion,
  type Estimate,
  ensureImage,
  estimateCost,
  executePlan,
  type ImageSpec,
  imageExists,
  imageSpec,
  type LoadedScenario,
  llmGraders,
  type MockSet,
  type ModelFn,
  type ModelReport,
  mcpPlan,
  missingCredentials,
  type Plan,
  planRuns,
  prepareAblation,
  type RuleCheck,
  resolveComponents,
  ruleNodes,
  type ScenarioSummary,
  summarize,
  type UseCount,
  validateDataset,
} from "@daedalyze/runner";
import { ADAPTERS, builtinsByVendor } from "@daedalyze/server";
import { defaultRunStoreFile, RunStore } from "@daedalyze/store";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  pad,
  withCommon,
} from "./common.ts";
import {
  type BaseArms,
  baseArms,
  beforeAfter,
  beforeAfterText,
  startRefusals,
} from "./compare-base.ts";
import {
  askedModels,
  modelOption,
  modelPlanText,
  modelsText,
  ownModels,
  type ReplacedModel,
  replacedModels,
} from "./compare-models.ts";
import { type Harness, loadHarness, UsageError } from "./harness.ts";
import { confirm, type ResolvedModel, resolveModel, usd } from "./model.ts";
import { program } from "./page.ts";
import { chanceText, missingText } from "./verdict-text.ts";

const askDoctor = () => `${program()} doctor checks all that a run needs.`;

/** Where `run` starts the vendor CLIs; replaceable in tests. */
export interface SandboxHooks {
  exec?: DockerExec;
  hostEnv?: NodeJS.ProcessEnv;
}

/** The Docker side of a plan: what must exist before the runs can start. */
interface Sandbox {
  docker: string | null;
  image: ImageSpec;
  imageReady: boolean;
  /** Vendor → host variables of which none is set. */
  missingCredentials: Record<string, readonly string[]>;
  warnings: string[];
  drivers: Record<string, Driver>;
}

/**
 * Drivers for the planned vendors: an adapter's own `run`, else its headless
 * CLI in Docker. Checks Docker, the image and the credentials without
 * starting anything.
 */
async function prepareSandbox(
  plan: Pick<Plan, "runs">,
  hooks: SandboxHooks,
  planned: Iterable<string> = plan.runs.map((r) => r.vendor),
): Promise<Sandbox | null> {
  const exec = hooks.exec ?? dockerExec;
  const hostEnv = hooks.hostEnv ?? process.env;
  const drivers: Record<string, Driver> = {};
  const clis = new Map<string, HeadlessCli>();
  for (const vendor of new Set(planned)) {
    const adapter = ADAPTERS.find((a) => a.id === vendor);
    if (adapter?.run) drivers[vendor] = adapter.run.bind(adapter);
    else if (adapter?.headless) clis.set(vendor, adapter.headless);
  }
  if (clis.size === 0) return null;
  // One image with every headless CLI, whatever the plan runs: it is built once.
  const image = imageSpec(ADAPTERS.flatMap((a) => (a.headless ? [a.headless] : [])));
  const docker = await dockerVersion(exec);
  const imageReady = docker !== null && (await imageExists(image.tag, exec));
  const missing: Record<string, readonly string[]> = {};
  const warnings: string[] = [];
  for (const [vendor, cli] of clis) {
    const absent = missingCredentials(cli, hostEnv);
    if (absent) missing[vendor] = absent;
    drivers[vendor] = dockerDriver(cli, { image: image.tag, exec, hostEnv });
    const runs = plan.runs.filter((r) => r.vendor === vendor);
    const toolScoped = new Set(
      runs
        .filter(
          (r) =>
            r.scenario.scenario.allowed_tools.length > 0 ||
            r.scenario.scenario.disallowed_tools.length > 0,
        )
        .map((r) => r.scenario.scenario.name),
    );
    if (!cli.supports.toolLists && toolScoped.size > 0)
      warnings.push(
        `${vendor} cannot restrict tools: allowed_tools and disallowed_tools of ${toolScoped.size} scenarios are ignored`,
      );
    if (!cli.supports.maxTurns)
      warnings.push(`${vendor} has no turn limit: max_turns is not enforced, timeout_seconds is`);
    if (!cli.supports.reportsCost)
      warnings.push(
        `${vendor} does not report cost: its runs do not count toward --max-cost or max_cost_usd`,
      );
  }
  return { docker, image, imageReady, missingCredentials: missing, warnings, drivers };
}

function assertReady(sandbox: Sandbox): void {
  if (sandbox.docker === null)
    throw new UsageError(`the runs need Docker; start Docker and try again. ${askDoctor()}`);
  const absent = Object.entries(sandbox.missingCredentials);
  if (absent.length > 0) {
    throw new UsageError(
      `no credentials for ${absent
        .map(([vendor, names]) => `${vendor} (set ${names.join(" or ")})`)
        .join(", ")}. ${askDoctor()}`,
    );
  }
}

/** Throws when runs of the vendor could not start: to know before something else is paid for. */
export async function assertCanRun(vendor: string, hooks: RunHooks): Promise<void> {
  if (hooks.drivers) return;
  const sandbox = await prepareSandbox({ runs: [] }, hooks.sandbox ?? {}, [vendor]);
  if (sandbox) assertReady(sandbox);
}

/** Per vendor: MCP servers mocked in the plan's runs, and servers off in some run for want of a mock. */
function mcpSummary(
  plan: Plan,
  mocks: MockSet,
  ir: Parameters<typeof mcpPlan>[3],
): Record<string, { mocked: string[]; off: string[] }> {
  const out: Record<string, { mocked: Set<string>; off: Set<string> }> = {};
  for (const run of plan.runs) {
    const entry = out[run.vendor] ?? { mocked: new Set<string>(), off: new Set<string>() };
    out[run.vendor] = entry;
    const { mocked, off } = mcpPlan(run.scenario.scenario, run.vendor, mocks, ir);
    for (const name of Object.keys(mocked)) entry.mocked.add(name);
    for (const name of off) entry.off.add(name);
  }
  return Object.fromEntries(
    Object.entries(out)
      .filter(([, v]) => v.mocked.size + v.off.size > 0)
      .map(([vendor, v]) => [vendor, { mocked: [...v.mocked].sort(), off: [...v.off].sort() }]),
  );
}

function mcpText(summary: ReturnType<typeof mcpSummary>): string {
  const out: string[] = [];
  for (const [vendor, { mocked, off }] of Object.entries(summary)) {
    const parts = [];
    if (mocked.length > 0) parts.push(`mocked ${mocked.join(", ")}`);
    if (off.length > 0) parts.push(`off (no mock) ${off.join(", ")}`);
    out.push(`MCP servers on ${vendor}: ${parts.join("; ")}`);
  }
  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

function sandboxText(sandbox: Sandbox): string {
  const out: string[] = [];
  out.push(
    sandbox.docker === null
      ? "sandbox: Docker is not running or not installed"
      : `sandbox: Docker ${sandbox.docker}, image ${sandbox.image.tag}${
          sandbox.imageReady
            ? ""
            : ` (built before the first run: node:22-bookworm-slim, ${sandbox.image.packages.join(", ")})`
        }`,
  );
  for (const [vendor, names] of Object.entries(sandbox.missingCredentials))
    out.push(`  no credentials for ${vendor}: set ${names.join(" or ")}`);
  for (const warning of sandbox.warnings) out.push(`  note: ${warning}`);
  return `${out.join("\n")}\n`;
}

function planText(
  plan: Plan,
  estimate: Estimate,
  options: { maxCost?: number; ablations?: readonly Ablation[]; variant?: Variant | undefined },
): string {
  const scenarios = new Set(
    plan.runs.map((r) => `${r.scenario.dataset}/${r.scenario.scenario.name}`),
  );
  const vendors = [...new Set(plan.runs.map((r) => r.vendor))];
  const arms = plan.runs.filter((r) => r.ablate).length;
  const out = [
    `${plan.runs.length} runs: ${scenarios.size} scenarios on ${vendors.join(", ") || "no vendor"}${
      arms > 0
        ? ` (${arms} of them ${options.variant?.share ?? "without a component, for ablation"})`
        : ""
    }`,
  ];
  for (const a of options.ablations ?? []) {
    const runs = plan.runs.filter((r) => r.ablate === a.id).length;
    if (options.variant && runs === 0) continue;
    const what = [
      ...a.edits.slice(0, 3).map(describeEdit),
      ...(a.edits.length > 3 ? [`${a.edits.length - 3} more files`] : []),
      ...(a.mcpOff.length > 0 ? [`no mock for ${a.mcpOff.join(", ")}`] : []),
      ...(options.variant?.differs ? [options.variant.differs] : []),
    ];
    const also = a.removed.size > 1 ? `; takes ${a.removed.size - 1} more nodes with it` : "";
    out.push(
      `  ${options.variant?.arm ?? `without ${a.label}`} on ${a.vendor}: ${runs} runs; ${what.join(", ") || "no edits"}${also}`,
    );
  }
  for (const s of plan.skipped) out.push(`  skipped ${s.scenario} on ${s.vendor}: ${s.reason}`);
  const guessed = [
    ...(estimate.fromVendorAverage
      ? [`${estimate.fromVendorAverage} runs from the vendor's average`]
      : []),
    ...(estimate.fromOtherModels ? [`${estimate.fromOtherModels} runs from other models`] : []),
  ];
  const expected =
    estimate.expected === null
      ? `unknown for ${estimate.unknown} runs without history`
      : `${usd(estimate.expected)}${guessed.length > 0 ? ` (${guessed.join(", ")})` : ""}`;
  out.push(`expected cost: ${expected}`);
  if (estimate.ceiling !== null) out.push(`ceiling from max_cost_usd: ${usd(estimate.ceiling)}`);
  if (options.maxCost !== undefined) out.push(`batch limit (--max-cost): ${usd(options.maxCost)}`);
  return `${out.join("\n")}\n`;
}

/** Whether a skill or agent ran is no part of the scores: without it the answer is known. */
const useText = ({ used, runs }: UseCount) =>
  `used in ${used} of ${runs} run${runs === 1 ? "" : "s"}`;

/** Marks a scenario whose runs all ended alike: it shows no difference. */
export const alwaysText = ({ always }: ArmScenario): string =>
  always ? `, ${always} in every run` : "";

/** Skills and agents are picked by their description; hooks, files and servers are not. */
const pickedByDescription = (id: string) => /^[^:]+:(skill|agent):/.test(id);

const oneCase = ({ onlyIn }: ArmVerdict) => (onlyIn ? ` in one scenario (${onlyIn})` : "");

function verdictText(v: ArmVerdict, component: string): string {
  switch (v.kind) {
    case "helps":
      return `helps${oneCase(v)}: worse without it, ${chanceText(v)}`;
    case "harms":
      return `harms${oneCase(v)}: better without it, ${chanceText(v)}`;
    case "no-difference":
      return `no difference shown in these scenarios, ${chanceText(v)}`;
    case "not-used":
      return `not used in any run${pickedByDescription(component) ? ": its description may not say when to use it" : ""}`;
    case "not-enough-data":
      return `not enough data: ${missingText(v)}`;
  }
}

function armText(arms: readonly ArmComparison[], labels: ReadonlyMap<string, string>): string[] {
  if (arms.length === 0) return [];
  const score = (n: number | null) => (n === null ? "-" : n.toFixed(2));
  const out = ["", "ablation: mean score with the component and without it"];
  for (const a of arms) {
    const label = labels.get(a.component) ?? a.component;
    const delta = a.delta === null ? null : Math.round(a.delta * 100) / 100;
    const verdict =
      a.delta === null && a.verdict.kind !== "not-used"
        ? a.scenarios.some((s) => s.useOnly)
          ? "not comparable: the scenarios only ask whether it was used; add a grader for the result"
          : "not comparable: no scenario scored both ways"
        : verdictText(a.verdict, a.component);
    out.push(
      `  ${label} (${a.vendor}): ${score(a.with)} -> ${score(a.without)}${
        delta === null ? "" : ` (${delta > 0 ? "+" : ""}${delta.toFixed(2)})`
      }  ${verdict}`,
    );
    if (a.use) out.push(`      ${useText(a.use)}`);
    for (const s of a.scenarios) {
      const compared = s.useOnly
        ? "no result to compare"
        : `${score(s.with)} -> ${score(s.without)}`;
      out.push(
        `      ${s.dataset}/${s.scenario}: ${compared}${alwaysText(s)}${s.use ? `, ${useText(s.use)}` : ""}`,
      );
    }
  }
  if (arms.some((a) => a.verdict.kind === "no-difference" || a.verdict.kind === "not-enough-data"))
    out.push("  a small difference shows only in many runs: raise --runs or add scenarios");
  return out;
}

function resultText(
  batch: BatchResult,
  all: ScenarioSummary[],
  threshold: number,
  /** The part about the arms, one line each. */
  arms: readonly string[],
): string {
  const summaries = all.filter((s) => !s.ablated);
  const models = [...new Set(summaries.map((s) => s.model))];
  // Several models are compared on one vendor only.
  const side = (s: ScenarioSummary) => (models.length > 1 && s.model ? s.model : s.vendor);
  const sideWidth = Math.max(12, ...summaries.map((s) => side(s).length));
  const out: string[] = [""];
  const width = Math.min(40, Math.max(8, ...summaries.map((s) => s.scenario.length)));
  for (const s of summaries) {
    const verdict = s.passed === null ? "unknown" : s.passed ? "pass" : "FAIL";
    const score = s.score === null ? "  -  " : s.score.toFixed(2);
    out.push(
      `${pad(verdict, 8)} ${pad(s.scenario, width)} ${pad(side(s), sideWidth)} ${score}  ${s.ran}/${s.runs} runs  ${usd(s.costUsd)}`,
    );
    for (const g of s.graders) {
      if (g.fail === 0 && g.unknown === 0) continue;
      const parts = [`${g.pass}/${g.pass + g.fail} passed`];
      if (g.unknown > 0) parts.push(`${g.unknown} unknown`);
      out.push(`           ${g.label}: ${parts.join(", ")}`);
    }
  }
  out.push(...arms);
  const blocked = new Map<string, number>();
  for (const r of batch.records)
    for (const target of r.blocked ?? []) blocked.set(target, (blocked.get(target) ?? 0) + 1);
  if (blocked.size > 0) {
    out.push(
      "",
      "the sandbox blocked network access (only the vendor's API is open; a tool that needs more fails in runs):",
      ...[...blocked].map(([t, n]) => `  ${t}  in ${n} run${n === 1 ? "" : "s"}`),
    );
  }
  const failing = summaries.filter((s) => s.passed === false).length;
  out.push(
    "",
    models.length > 1
      ? `scenarios at or above ${threshold}: ${models
          .map((m) => {
            const on = summaries.filter((s) => s.model === m);
            return `${on.filter((s) => s.passed !== false).length} of ${on.length} on ${m ?? "the default model"}`;
          })
          .join(", ")}; cost ${usd(batch.costUsd)}`
      : `${summaries.length - failing} of ${summaries.length} scenarios at or above ${threshold}; cost ${usd(batch.costUsd)}`,
  );
  if (batch.stopped) out.push(`partial: ${batch.stopped}`);
  return `${out.join("\n")}\n`;
}

/** `llm` graders the plan's runs will have judged. */
function judgeSummary(plan: Plan): { graders: number; runs: number } {
  const perScenario = new Map<string, number>();
  let runs = 0;
  for (const run of plan.runs) {
    const n = llmGraders(run.scenario.scenario.graders).length;
    if (n === 0) continue;
    runs += 1;
    perScenario.set(run.scenario.file, n);
  }
  return { graders: [...perScenario.values()].reduce((a, b) => a + b, 0), runs };
}

/** Rule checks graded in the plan's runs: bound to rules of the planned vendors. */
function ruleSummary(
  plan: Plan,
  ir: Parameters<typeof bindRuleChecks>[0],
  checks: ReadonlyMap<string, RuleCheck>,
): { rules: number; checks: number; judged: number } {
  const vendors = new Set(plan.runs.map((r) => r.vendor));
  const bound = bindRuleChecks(ir, checks);
  const nodes = ruleNodes(ir).filter((n) => vendors.has(n.vendor));
  const used = new Map<string, RuleCheck>();
  for (const n of nodes) for (const c of bound.get(n.id) ?? []) used.set(c.name, c);
  return {
    rules: nodes.length,
    checks: used.size,
    judged: [...used.values()].filter((c) => llmGraders([c.check]).length > 0).length,
  };
}

function ruleText(summary: { rules: number; checks: number; judged: number }): string {
  if (summary.rules === 0) return "";
  const judged =
    summary.judged > 0
      ? `; ${summary.judged} of them judged by the model in runs where their rule was loaded and applies`
      : "";
  const checks = `${summary.checks} check${summary.checks === 1 ? "" : "s"}`;
  return `rules: ${summary.rules} of the planned vendors, ${checks} from .daedalyze/rules/ graded in every run${judged}\n`;
}

function judgeText(
  summary: { graders: number; runs: number },
  judge: ResolvedModel | undefined,
): string {
  if (summary.graders === 0) return "";
  const graders = `${summary.graders} llm grader${summary.graders === 1 ? "" : "s"}`;
  if (!judge) return `judge: off (--no-judge); ${graders} stay unknown\n`;
  return `judge: ${graders} in ${summary.runs} run${summary.runs === 1 ? "" : "s"}, 2-3 votes each on ${judge.pinned.model} through the ${judge.command} CLI with your login; counted toward the cost limits\n`;
}

export interface RunOptions extends CommonOptions {
  scenario?: string[];
  dataset?: string;
  vendor?: string;
  /** The model of every run, instead of the one its scenario names; several are compared. */
  model?: string[];
  runs?: string;
  ablate?: string[];
  maxCost?: string;
  parallel: string;
  threshold: string;
  judge: boolean;
  judgeModel?: string;
  judgeVia: string;
  dryRun?: boolean;
  yes?: boolean;
  runStore?: string;
}

export interface RunHooks {
  drivers?: Readonly<Record<string, Driver>> | undefined;
  sandbox?: SandboxHooks | undefined;
  model?: ModelFn | undefined;
}

/** Another version to run next to the harness as it is, one arm per vendor. */
export interface Variant {
  arms: readonly Ablation[];
  /** Its runs in the plan: "with the plan applied". */
  share: string;
  /** One run of it: "with the plan". */
  arm: string;
  /** What makes the difference, where the arms have no edits to tell. */
  differs?: string;
  /** Goes to the options of the stored batch. */
  stored: Record<string, unknown>;
  /** Why the runs must not start; the plan is shown all the same. */
  refusals?: (plan: Plan, maxCost: number | undefined) => string[];
}

export interface RunOutcome {
  batchId: string;
  batch: BatchResult;
  summaries: ScenarioSummary[];
  threshold: number;
  labels: ReadonlyMap<string, string>;
  arms: boolean;
  /** Models the scenarios name, or those of `--model`. */
  models: string[];
  /** Scenarios whose own model `--model` replaced. */
  replaced: ReplacedModel[];
  /** With several `--model`: the others against the first one. */
  comparedModels?: ModelReport;
}

export const outcomeJson = ({ batchId, batch, threshold, replaced }: RunOutcome) => ({
  batchId,
  status: batch.status,
  ...(batch.stopped ? { stopped: batch.stopped } : {}),
  costUsd: batch.costUsd,
  threshold,
  ...(replaced.length > 0 ? { replacedModels: replaced } : {}),
});

/** Runs cost money: a vendor that only borrows files of another one runs on request. */
export const runVendors = (harness: Harness, asked?: string): string[] =>
  harness.parts
    .filter((p) => !p.borrowed || p.adapter.id === asked)
    .map((p) => p.adapter.id)
    .filter((id) => id !== "custom");

/** Numeric option, or undefined when it is not given. */
export function numberOption(
  value: string | undefined,
  name: string,
  min: number,
  max = Infinity,
): number | undefined {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max) {
    throw new UsageError(
      `--${name} must be a number from ${min}${max < Infinity ? ` to ${max}` : ""}`,
    );
  }
  return n;
}

/**
 * Plans the runs, shows plan and cost, asks, runs them in copies and stores
 * the batch. The one way of the CLI to start paid runs. `own`: these
 * scenarios instead of the dataset's, which need not be files yet.
 */
export async function runScenarios(
  harness: Harness,
  options: RunOptions,
  io: IO,
  hooks: RunHooks,
  variant?: Variant,
  own?: readonly LoadedScenario[],
): Promise<RunOutcome | { dryRun: object }> {
  const runs = numberOption(options.runs, "runs", 1, 50);
  const maxCost = numberOption(options.maxCost, "max-cost", 0);
  const parallel = numberOption(options.parallel, "parallel", 1, 16) ?? 1;
  const threshold = numberOption(options.threshold, "threshold", 0, 1) ?? 1;

  const root = harness.repo.root;
  const dataset = await validateDataset({ root, ir: harness.ir });
  const errors = dataset.diagnostics.filter((d) => d.level === "error");
  if (errors.length > 0) {
    throw new UsageError(
      `${errors.length} errors in the scenarios; see daedalyze dataset validate`,
    );
  }
  let scenarios = own ? [...own] : dataset.scenarios;
  if (options.dataset) scenarios = scenarios.filter((s) => s.dataset === options.dataset);
  if (options.scenario) {
    const wanted = options.scenario;
    const unknown = wanted.filter(
      (w) =>
        !scenarios.some((s) => s.scenario.name === w || `${s.dataset}/${s.scenario.name}` === w),
    );
    if (unknown.length > 0) throw new UsageError(`no scenario ${unknown.join(", ")}`);
    scenarios = scenarios.filter((s) =>
      wanted.some((w) => s.scenario.name === w || `${s.dataset}/${s.scenario.name}` === w),
    );
  }
  if (scenarios.length === 0) throw new UsageError("no scenarios to run");
  const models = askedModels(
    options.model,
    options.ablate ? "--ablate" : variant ? "--base" : undefined,
  );

  const vendors = runVendors(harness, options.vendor);
  const ablations = new Map<string, Ablation>();
  for (const query of options.ablate ?? []) {
    const found = resolveComponents(harness.ir, query, options.vendor ? [options.vendor] : vendors);
    if ("error" in found) throw new UsageError(found.error);
    for (const node of found.nodes) {
      const part = harness.parts.find((p) => p.adapter.id === node.vendor);
      if (!part) throw new UsageError(`no adapter for ${node.vendor}`);
      try {
        ablations.set(node.id, await prepareAblation(harness.ir, node, part.adapter, harness.repo));
      } catch (error) {
        throw new UsageError(`--ablate ${query}: ${(error as Error).message}`);
      }
    }
  }
  for (const arm of variant?.arms ?? []) ablations.set(arm.id, arm);
  const labels = new Map([...ablations.values()].map((a) => [a.id, a.label]));
  const plan = planRuns(scenarios, {
    vendors,
    ...(options.vendor
      ? { only: [options.vendor] }
      : variant
        ? { only: variant.arms.map((a) => a.vendor) }
        : {}),
    ...(runs !== undefined ? { runs } : {}),
    ...(models.length > 0 ? { models } : {}),
    ablate: [...ablations.values()].map((a) => ({ id: a.id, vendor: a.vendor })),
  });
  const planned = [...new Set(plan.runs.map((r) => r.vendor))];
  if (models.length > 0 && planned.length > 1)
    throw new UsageError(
      `--model names the model of one vendor; choose it with --vendor ${planned.join(" or ")}`,
    );
  const replaced = replacedModels([...new Set(plan.runs.map((r) => r.scenario))], models);
  const ownAgents = models.length > 1 ? ownModels(harness.ir, planned[0] ?? "") : [];
  const refusals = variant?.refusals?.(plan, maxCost) ?? [];
  const judged = judgeSummary(plan);
  const judgedRules = ruleSummary(plan, harness.ir, dataset.rules).judged;
  const judge =
    options.judge && judged.graders + judgedRules > 0
      ? resolveModel(options.judgeVia, options.judgeModel, hooks.model)
      : undefined;
  const sandbox = hooks.drivers ? null : await prepareSandbox(plan, hooks.sandbox ?? {});
  const available = hooks.drivers ?? sandbox?.drivers ?? {};
  const store = await RunStore.open(options.runStore ?? defaultRunStoreFile());
  try {
    const history: CostHistory = {
      average: (vendor, scenario, model) => store.averageCost(vendor, scenario, model),
      vendorAverage: (vendor) => store.averageCost(vendor),
    };
    const estimate = estimateCost(plan, history);
    const growth = costGrowth(plan, history);
    const missing = [...new Set(plan.runs.map((r) => r.vendor))].filter((v) => !available[v]);
    const mcp = mcpSummary(plan, dataset.mocks, harness.ir);
    if (options.dryRun || options.format === "text") {
      io.stderr(
        planText(plan, estimate, {
          ...(maxCost !== undefined ? { maxCost } : {}),
          ablations: [...ablations.values()],
          variant,
        }),
      );
      io.stderr(modelPlanText({ models, replaced, own: ownAgents, growth }));
      io.stderr(mcpText(mcp));
      io.stderr(judgeText(judged, judge));
      io.stderr(ruleText(ruleSummary(plan, harness.ir, dataset.rules)));
      if (sandbox) io.stderr(sandboxText(sandbox));
    }
    if (options.dryRun) {
      if (missing.length > 0) {
        io.stderr(`no headless driver yet for ${missing.join(", ")}\n`);
      }
      for (const why of refusals) io.stderr(`would not start: ${why}\n`);
      return {
        dryRun: {
          plan: plan.runs.map((r) => ({
            scenario: r.scenario.scenario.name,
            dataset: r.scenario.dataset,
            vendor: r.vendor,
            index: r.index,
            ...(r.ablate ? { ablated: r.ablate } : {}),
            ...(r.model ? { model: r.model } : {}),
          })),
          ...(models.length > 1
            ? { models: { ids: models, growth, agentsWithOwn: ownAgents } }
            : {}),
          ...(replaced.length > 0 ? { replacedModels: replaced } : {}),
          skipped: plan.skipped,
          ablation: [...ablations.values()].map((a) => ({
            id: a.id,
            vendor: a.vendor,
            label: a.label,
            edits: a.edits.map(describeEdit),
            removed: [...a.removed],
            mcpOff: a.mcpOff,
          })),
          estimate,
          missingDrivers: missing,
          mcp,
          judge:
            judged.graders === 0
              ? null
              : {
                  ...judged,
                  ...(judge ? { model: judge.pinned.model, via: judge.via } : { off: true }),
                },
          ...(sandbox
            ? {
                sandbox: {
                  docker: sandbox.docker,
                  image: sandbox.image.tag,
                  imageReady: sandbox.imageReady,
                  packages: sandbox.image.packages,
                  missingCredentials: sandbox.missingCredentials,
                  warnings: sandbox.warnings,
                },
              }
            : {}),
        },
      };
    }
    if (plan.runs.length === 0) throw new UsageError("the plan has no runs");
    if (refusals.length > 0) throw new UsageError(refusals.join("\n"));
    if (missing.length > 0) {
      throw new UsageError(
        `no headless driver yet for ${missing.join(", ")}; use --vendor, or --dry-run for the plan`,
      );
    }
    if (sandbox) assertReady(sandbox);
    if (!options.yes && !(await confirm("start these runs? [y/N] "))) {
      throw new UsageError("not started: confirm with --yes, or answer y");
    }
    if (sandbox && !sandbox.imageReady) {
      io.stderr(`building ${sandbox.image.tag}; the first build takes a few minutes\n`);
      await ensureImage(sandbox.image, { exec: hooks.sandbox?.exec ?? dockerExec });
    }

    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once("SIGINT", stop);
    const startedAt = new Date().toISOString();
    const builtins = builtinsByVendor();
    let batch: BatchResult;
    try {
      batch = await executePlan(plan, {
        root,
        drivers: available,
        ir: harness.ir,
        mocks: dataset.mocks,
        rules: dataset.rules,
        ablations,
        ...(judge ? { judge: judge.pinned } : {}),
        bind: (events, workdir, ir) =>
          bindEvents(ir ?? harness.ir, events, { root: workdir, builtins }).events,
        ...(maxCost !== undefined ? { maxCostUsd: maxCost } : {}),
        parallel,
        signal: controller.signal,
        onRun: (r, done, total) => {
          const score = r.score === null ? "-" : r.score.toFixed(2);
          const cost =
            (r.costUsd !== undefined ? ` ${usd(r.costUsd)}` : "") +
            (r.judgeCostUsd !== undefined ? ` + judge ${usd(r.judgeCostUsd)}` : "");
          const why =
            r.status === "completed" ? "" : ` ${r.status}${r.error ? `: ${r.error}` : ""}`;
          const arm = r.ablated
            ? ` ${variant?.arm ?? `without ${labels.get(r.ablated) ?? r.ablated}`}`
            : "";
          const on = models.length > 1 ? ` on ${r.model}` : "";
          const again = r.retried ? `; second try, the first ended with: ${r.retried}` : "";
          const blocked = r.blocked ? `; sandbox blocked ${r.blocked.join(", ")}` : "";
          io.stderr(
            `[${done}/${total}] ${r.dataset}/${r.scenario} ${r.vendor}${arm}${on} #${r.index} score ${score}${cost}${why}${again}${blocked}\n`,
          );
        },
      });
    } finally {
      process.removeListener("SIGINT", stop);
    }
    const batchId = randomUUID();
    store.putBatch(
      {
        batchId,
        root,
        startedAt,
        endedAt: new Date().toISOString(),
        status: batch.status,
        ...(batch.stopped ? { stopped: batch.stopped } : {}),
        costUsd: batch.costUsd,
        options: {
          threshold,
          parallel,
          ...(maxCost !== undefined ? { maxCost } : {}),
          ...(runs !== undefined ? { runs } : {}),
          ...(options.vendor ? { vendor: options.vendor } : {}),
          ...(options.dataset ? { dataset: options.dataset } : {}),
          ...(judge ? { judge: judge.pinned.model } : {}),
          ...(options.scenario ? { scenario: options.scenario } : {}),
          ...(models.length > 1 ? { models } : models.length === 1 ? { model: models[0] } : {}),
          ...(variant
            ? variant.stored
            : ablations.size > 0
              ? { ablate: [...ablations.keys()] }
              : {}),
        },
      },
      batch.records.map((r) => ({ ...r, batchId })),
    );
    const summaries = summarize(batch.records, threshold);
    return {
      batchId,
      batch,
      summaries,
      threshold,
      labels,
      arms: ablations.size > 0,
      models: [...new Set(plan.runs.flatMap((r) => r.model ?? []))],
      replaced,
      ...(models.length > 1
        ? { comparedModels: compareModels(batch.records, models, harness.ir, dataset.rules) }
        : {}),
    };
  } finally {
    store.close();
  }
}

export function registerRunCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: RunHooks = {},
): void {
  withCommon(
    root
      .command("run")
      .description(
        "run scenarios with the real vendor harness in a copy of the repository, and grade them",
      ),
    ["text", "json"],
  )
    .option("--scenario <names...>", "only these scenarios (name or dataset/name)")
    .option("--dataset <name>", "only this dataset")
    .option("--vendor <id>", "only this vendor")
    .option(
      "--model <id>",
      "model of the runs, instead of the one each scenario names; repeat it to compare models",
      modelOption,
    )
    .option(
      "--base <ref>",
      "also run every scenario on the version of a git ref, e.g. origin/main; needs --max-cost and a model",
    )
    .option("--runs <n>", "runs per scenario and vendor, instead of each scenario's runs")
    .option(
      "--ablate <components...>",
      "also run every scenario without each component (id, name, or a fragment of a rule's text)",
    )
    .option("--max-cost <usd>", "stop starting runs once the batch has cost this much")
    .option("--parallel <n>", "runs at once", "1")
    .option("--threshold <score>", "a scenario passes when its mean score is at least this", "1")
    .option("--judge-model <id>", "model of the judge for llm graders (default: the pinned one)")
    .option(
      "--judge-via <vendor>",
      "vendor CLI on this machine that answers the judge",
      "claude-code",
    )
    .option("--no-judge", "leave llm graders unknown; no judge calls")
    .option("--dry-run", "show the plan and the cost estimate, run nothing")
    .option("--yes", "start without asking for confirmation")
    .addOption(
      new Option(
        "--run-store <file>",
        "run results database (default: in the user data directory)",
      ),
    )
    .action(async (path: string, options: RunOptions & { base?: string }) => {
      const harness = await loadHarness(harnessOptions(path, options));
      if (options.base && options.ablate)
        throw new UsageError("--base and --ablate are two comparisons; run them one by one");
      let base: BaseArms | undefined;
      try {
        if (options.base)
          base = await baseArms(harness, options.base, runVendors(harness, options.vendor), (dir) =>
            loadHarness(harnessOptions(dir, options)),
          );
        const ran = await runScenarios(
          harness,
          options,
          io,
          hooks,
          base && baseVariant(base, options.yes === true),
        );
        if ("dryRun" in ran) {
          if (options.format === "json") io.stdout(json(ran.dryRun));
          onExit(EXIT.ok);
          return;
        }
        const { batch, summaries, threshold, labels } = ran;
        const maxCostUsd = numberOption(options.maxCost, "max-cost", 0);
        const comparison =
          base &&
          beforeAfter(batch, base.copy, {
            models: ran.models,
            ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
          });
        if (options.format === "json") {
          io.stdout(
            json({
              ...outcomeJson(ran),
              ...(comparison ? { comparison } : {}),
              ...(ran.comparedModels ? { models: ran.comparedModels } : {}),
              scenarios: summaries,
              ...(ran.arms && !comparison ? { arms: compareArms(batch.records) } : {}),
              runs: batch.records.map(({ events, ...r }) => ({ ...r, events: events.length })),
            }),
          );
        } else {
          const arms = comparison
            ? beforeAfterText(comparison).trimEnd().split("\n")
            : ran.comparedModels
              ? modelsText(ran.comparedModels).split("\n")
              : armText(compareArms(batch.records), labels);
          io.stdout(resultText(batch, summaries, threshold, arms));
        }
        // Arms are expected to do worse; only the harness as it is decides the exit code.
        const failing = summaries.some((s) => !s.ablated && s.passed === false);
        onExit(failing ? EXIT.findings : batch.status === "partial" ? EXIT.partial : EXIT.ok);
      } finally {
        await base?.copy.cleanup();
      }
    });
}

/** The version of the base next to the present one. */
function baseVariant({ copy, arms }: BaseArms, unasked: boolean): Variant {
  const { ref, commit, changed, left } = copy;
  const more = changed.length > 3 ? ` and ${changed.length - 3} more` : "";
  return {
    arms,
    share: `on the version of ${ref}, ${commit.slice(0, 10)}`,
    arm: `before the change`,
    differs: `other in ${changed.slice(0, 3).join(", ")}${more}${left.length > 0 ? `; as now, since git LFS holds them: ${left.join(", ")}` : ""}`,
    stored: { base: { ref, commit } },
    refusals: (plan, maxCost) => startRefusals(plan, maxCost, !unasked),
  };
}
