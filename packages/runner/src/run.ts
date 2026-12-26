import { randomUUID } from "node:crypto";
import type { RunOutcome, RunRequest } from "@daedalyze/adapter-kit";
import type { HarnessIR, TraceEvent } from "@daedalyze/ir";
import { type Ablation, applyAblation } from "./ablation.ts";
import { CostGuess, runTokens, type Spent, spentOn } from "./cost.ts";
import { type LoadedScenario, mcpServersOf } from "./dataset.ts";
import {
  type ChangedFile,
  type GraderResult,
  gradeRun,
  type RunEvidence,
  type Verdict,
} from "./grade.ts";
import { type Judge, judgeRun, llmGraders } from "./judge.ts";
import type { MockServer, MockSet } from "./mocks.ts";
import {
  checksToJudge,
  evaluateRules,
  type RuleCheck,
  type RuleRunResult,
  ruleCheckLookup,
} from "./rules.ts";
import { type Grader, judgeKey, type Scenario } from "./scenario.ts";
import { type ArmVerdict, type CaseScores, verdictOf } from "./verdict.ts";
import { prepareWorkspace, type Workspace } from "./workspace.ts";

/**
 * The runner core: plan, estimate, execute, aggregate. Vendor CLIs are
 * reached through drivers (the `run` method of an adapter); isolation is
 * the driver's concern. Runs never touch the original repository.
 */

/** Runs one prompt headless; an adapter's `run`, or a fake in tests. */
export type Driver = (request: RunRequest) => Promise<RunOutcome>;

export interface PlannedRun {
  scenario: LoadedScenario;
  vendor: string;
  /** 1-based number of the run among the scenario's runs on this vendor. */
  index: number;
  /** Ablation arm: id of the component taken out; absent for the harness as it is. */
  ablate?: string;
  /** The model asked for; absent: the vendor's default. */
  model?: string;
}

export interface PlanOptions {
  /** Vendors to run on when a scenario names none; default the harness vendors. */
  vendors: readonly string[];
  /** Only these vendors, whatever the scenarios say. */
  only?: readonly string[];
  /** Overrides `runs` of every scenario. */
  runs?: number;
  /** Components to take out, one arm each; an arm runs on its component's vendor only. */
  ablate?: readonly { id: string; vendor: string }[];
  /** Every scenario on each of these models, instead of the one it names. */
  models?: readonly string[];
}

export interface Plan {
  runs: PlannedRun[];
  /** Scenarios that name a vendor outside `only` or outside the harness. */
  skipped: { scenario: string; vendor: string; reason: string }[];
}

export function planRuns(scenarios: readonly LoadedScenario[], options: PlanOptions): Plan {
  const runs: PlannedRun[] = [];
  const skipped: Plan["skipped"] = [];
  for (const loaded of scenarios) {
    const wanted = loaded.scenario.vendors ?? options.vendors;
    for (const vendor of wanted) {
      if (options.only && !options.only.includes(vendor)) continue;
      if (!options.vendors.includes(vendor)) {
        skipped.push({
          scenario: loaded.scenario.name,
          vendor,
          reason: "no harness of this vendor in the repository",
        });
        continue;
      }
      const n = options.runs ?? loaded.scenario.runs;
      const arms = (options.ablate ?? []).filter((arm) => arm.vendor === vendor);
      // What is compared runs one right after the other, so a batch cut short by a cost
      // limit keeps pairs.
      for (const model of options.models ?? [loaded.scenario.model]) {
        const base = { scenario: loaded, vendor, ...(model !== undefined ? { model } : {}) };
        for (let index = 1; index <= n; index++) runs.push({ ...base, index });
        for (const arm of arms)
          for (let index = 1; index <= n; index++) runs.push({ ...base, index, ablate: arm.id });
      }
    }
  }
  return { runs, skipped };
}

/** Average cost of past runs, by vendor and scenario. */
export interface CostHistory {
  /** With a model only over the runs on it. */
  average(vendor: string, scenario: string, model?: string): number | undefined;
  /** Over every scenario of the vendor. */
  vendorAverage(vendor: string): number | undefined;
}

export interface Estimate {
  /** Expected cost from history; null when some run has no history at all. */
  expected: number | null;
  /** Runs without history of their scenario, estimated from the vendor's average. */
  fromVendorAverage: number;
  /** Runs estimated from their scenario's runs on other models; absent when none are. */
  fromOtherModels?: number;
  /** Runs without any history. */
  unknown: number;
  /** Upper bound from the scenarios' `max_cost_usd`; null when one has none. */
  ceiling: number | null;
}

export function estimateCost(plan: Plan, history?: CostHistory): Estimate {
  let expected = 0;
  let fromVendorAverage = 0;
  let fromOtherModels = 0;
  let unknown = 0;
  let ceiling: number | null = 0;
  const perScenario = new Map<string, number>();
  for (const run of plan.runs) {
    const name = run.scenario.scenario.name;
    const same = run.model ? history?.average(run.vendor, name, run.model) : undefined;
    const own = same ?? history?.average(run.vendor, name);
    const vendor = own === undefined ? history?.vendorAverage(run.vendor) : undefined;
    if (own !== undefined) {
      expected += own;
      if (run.model && same === undefined) fromOtherModels += 1;
    } else if (vendor !== undefined) {
      expected += vendor;
      fromVendorAverage += 1;
    } else unknown += 1;
    const cap = run.scenario.scenario.max_cost_usd;
    const key = capKey(run);
    if (cap === undefined) ceiling = null;
    else perScenario.set(key, cap);
  }
  if (ceiling !== null) ceiling = [...perScenario.values()].reduce((a, b) => a + b, 0);
  return {
    expected: unknown > 0 ? null : expected,
    fromVendorAverage,
    ...(fromOtherModels > 0 ? { fromOtherModels } : {}),
    unknown,
    ceiling,
  };
}

/** What `max_cost_usd` of a scenario counts for: each arm and each model on its own. */
const capKey = (run: PlannedRun) =>
  [run.vendor, run.scenario.file, run.ablate ?? "", run.model ?? ""].join("\0");

// ---------- execution ----------

export interface RunRecord {
  runId: string;
  scenario: string;
  dataset: string;
  file: string;
  vendor: string;
  index: number;
  /** Ablation arm: id of the component taken out. */
  ablated?: string;
  /** The model asked for; absent: the vendor's default. */
  model?: string;
  /** `skipped`: not started, because a cost limit was reached or the batch was stopped. */
  status: RunOutcome["status"] | "skipped";
  error?: string;
  /** Why a first attempt was lost: this record is of the second one, with the cost of both. */
  retried?: string;
  startedAt: string;
  durationMs: number;
  costUsd?: number;
  /**
   * The vendor did not tell the cost, or only that of one of two attempts:
   * `costUsd`, when it is there, is then too low.
   */
  costUnknown?: true;
  /** What the judge's votes on the `llm` graders cost; counted toward the cost limits. */
  judgeCostUsd?: number;
  score: number | null;
  passed: number;
  failed: number;
  unknown: number;
  results: GraderResult[];
  /** Every rule of the vendor in this run: loaded or not, and its checks. Needs the IR. */
  rules?: RuleRunResult[];
  /** Network targets the sandbox refused during the run. */
  blocked?: string[];
  events: TraceEvent[];
}

export interface ExecuteOptions {
  root: string;
  drivers: Readonly<Record<string, Driver>>;
  ir?: HarnessIR;
  /** Binds events to the IR (fills `refs`); the engine's `bindEvents` in the CLI. */
  bind?: (events: TraceEvent[], workdir: string, ir: HarnessIR | undefined) => TraceEvent[];
  /** Rule checks of the repository (`.daedalyze/rules/`), graded in every run. */
  rules?: ReadonlyMap<string, RuleCheck>;
  /** Stops starting runs once the batch has cost this much. */
  maxCostUsd?: number;
  /**
   * Vendors that never tell a cost: their runs count for nothing in the
   * limits. A run of another vendor without one counts by an estimate.
   */
  neverPriced?: ReadonlySet<string>;
  /** For that estimate, when the batch has no run to learn from. */
  history?: CostHistory;
  /** Runs at once; default 1. */
  parallel?: number;
  signal?: AbortSignal;
  /** Parent directory of the working copies. */
  workBase?: string;
  /** MCP mocks of the repository (`.daedalyze/mocks/`); a scenario's own mocks win. */
  mocks?: MockSet;
  /** Arms by component id; every `ablate` of the plan must have one. */
  ablations?: ReadonlyMap<string, Ablation>;
  /** Judges `llm` graders; without one they stay unknown. */
  judge?: Judge;
  /** Called before a run starts; not for one that is skipped. */
  onStart?: (run: PlannedRun) => void;
  /** Called as each run ends, in completion order. */
  onRun?: (record: RunRecord, done: number, total: number) => void;
}

export interface BatchResult extends Spent {
  status: "completed" | "partial";
  /** Why the batch stopped early. */
  stopped?: string;
  records: RunRecord[];
}

/**
 * The MCP servers of one run: each server the vendor would start from the
 * repository is mocked (the scenario's mock, else the repository's) or off.
 * Without an IR every available mock is used.
 */
export function mcpPlan(
  scenario: Scenario,
  vendor: string,
  mocks: MockSet | undefined,
  ir: HarnessIR | undefined,
  /** Servers taken out for ablation: off whatever mocks exist. */
  removed: readonly string[] = [],
): { mocked: Record<string, MockServer>; off: string[] } {
  const find = (name: string) => scenario.mocks[name] ?? mocks?.get(name);
  const names = ir
    ? mcpServersOf(ir, vendor)
    : [...new Set([...(mocks?.keys() ?? []), ...Object.keys(scenario.mocks)])].sort();
  const mocked: Record<string, MockServer> = {};
  const off: string[] = [];
  for (const name of names) {
    const mock = removed.includes(name) ? undefined : find(name);
    if (mock) mocked[name] = mock;
    else off.push(name);
  }
  return { mocked, off };
}

/** `{ source: file, path }` targets of graders, read from the workspace before grading. */
function fileTargets(graders: readonly Grader[]): string[] {
  const out: string[] = [];
  for (const g of graders) {
    if (g.type === "not") out.push(...fileTargets([g.grader]));
    else if (g.type === "regex" && typeof g.target === "object") out.push(g.target.path);
    else if (g.type === "llm" && typeof g.focus === "object") out.push(g.focus.path);
  }
  return out;
}

function skippedRecord(run: PlannedRun, reason: string): RunRecord {
  return {
    runId: randomUUID(),
    scenario: run.scenario.scenario.name,
    dataset: run.scenario.dataset,
    file: run.scenario.file,
    vendor: run.vendor,
    index: run.index,
    ...(run.ablate ? { ablated: run.ablate } : {}),
    ...(run.model ? { model: run.model } : {}),
    status: "skipped",
    error: reason,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    score: null,
    passed: 0,
    failed: 0,
    unknown: 0,
    results: [],
    events: [],
  };
}

const STOPPED = "stopped";

/** The user stopped the batch while this run was going: it was cut off and says nothing. */
export const stoppedByUser = (r: { status: string; error?: string }): boolean =>
  r.status === "error" && r.error === STOPPED;

/** Text of one changed file and of all of them, as `changed_files` sees it; in memory only. */
const CHANGED_FILE_MAX = 100_000;
const CHANGED_TOTAL_MAX = 1_000_000;

async function changedText(ws: Workspace): Promise<ChangedFile[]> {
  const out: ChangedFile[] = [];
  let total = 0;
  for (const path of await ws.changedFiles()) {
    const text = await ws.readFile(path);
    if (text === null) continue;
    const body = text.includes("\0")
      ? "(binary)"
      : text.length > CHANGED_FILE_MAX
        ? `${text.slice(0, CHANGED_FILE_MAX)}\n… (cut at ${CHANGED_FILE_MAX} characters)`
        : text;
    if (total + body.length > CHANGED_TOTAL_MAX) {
      out.push({ path, text: "(left out: the changed files exceed the size limit)" });
      continue;
    }
    total += body.length;
    // Only of a text that is there in full: else the cut would look like the agent's work.
    const before = body === text ? await ws.startText(path) : null;
    out.push({ path, text: body, ...(before === null ? {} : { before }) });
  }
  return out;
}

async function executeOne(
  run: PlannedRun,
  options: ExecuteOptions,
  maxCostUsd: number | undefined,
): Promise<RunRecord> {
  const { scenario } = run.scenario;
  const driver = options.drivers[run.vendor];
  if (!driver) return skippedRecord(run, `no driver for ${run.vendor}`);
  const ablation = run.ablate ? options.ablations?.get(run.ablate) : undefined;
  if (run.ablate && !ablation) return skippedRecord(run, `no ablation prepared for ${run.ablate}`);
  const ir = ablation?.ir ?? options.ir;
  const runId = randomUUID();
  const startedAt = new Date();
  const ws = await prepareWorkspace(ablation?.root ?? options.root, {
    // Both versions of a repository get the same task.
    ...(scenario.fixture ? { fixture: scenario.fixture, fixtureRoot: options.root } : {}),
    ...(options.workBase ? { base: options.workBase } : {}),
  });
  try {
    if (ablation) {
      await applyAblation(ws.dir, ablation);
      // Else a judge would take the cut in an instruction file for the agent's work.
      await ws.settle();
    }
    const timeout = AbortSignal.timeout(scenario.timeout_seconds * 1000);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let outcome: RunOutcome;
    try {
      outcome = await driver({
        runId,
        prompt: scenario.prompt,
        workdir: ws.dir,
        prepared: () => ws.settle(),
        ...(run.model ? { model: run.model } : {}),
        maxTurns: scenario.max_turns,
        ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
        timeoutSeconds: scenario.timeout_seconds,
        allowedTools: scenario.allowed_tools,
        disallowedTools: scenario.disallowed_tools,
        env: scenario.env,
        mcpMocks: mcpPlan(scenario, run.vendor, options.mocks, ir, ablation?.mcpOff).mocked,
        signal,
      });
    } catch (error) {
      outcome = {
        status: timeout.aborted ? "timeout" : "error",
        events: [],
        // Stopped by the user: the run was cut off, whatever the driver says.
        error: options.signal?.aborted ? STOPPED : (error as Error).message,
      };
    }
    const files = new Map<string, string | null>();
    for (const path of fileTargets(scenario.graders)) files.set(path, await ws.readFile(path));
    // Paths in events are the ones the CLI saw (inside a container they differ from ws.dir).
    const events = options.bind
      ? options.bind(outcome.events, outcome.workdir ?? ws.dir, ir)
      : outcome.events;
    const evidence: RunEvidence = {
      events,
      ...(ir ? { ir } : {}),
      root: outcome.workdir ?? ws.dir,
      createdFiles: await ws.createdFiles(),
      changedFiles: await changedText(ws),
      readFile: (path) => files.get(path) ?? null,
      ...(outcome.toolInputs ? { toolInputs: outcome.toolInputs } : {}),
      ...(outcome.lastMessage !== undefined ? { lastMessage: outcome.lastMessage } : {}),
      ...(outcome.transcript !== undefined ? { transcript: outcome.transcript } : {}),
      ...(outcome.costUsd !== undefined ? { costUsd: outcome.costUsd } : {}),
      ...(options.rules ? { ruleCheck: ruleCheckLookup(ir, options.rules) } : {}),
      ...(ablation ? { removed: ablation.removed } : {}),
    };
    // A run cut off at its cost limit, or by the user, says nothing about the
    // harness: it gets no score, no votes and no rule results.
    const halted = stoppedByUser(outcome);
    const cut = outcome.status === "budget" || halted;
    // A run that ended on an error scores 0 whatever the judge says: no votes for it.
    let judgeCostUsd: number | undefined;
    if (options.judge && outcome.events.length > 0 && outcome.status !== "error" && !cut) {
      const judged = await judgeRun(scenario.graders, evidence, options.judge, options.signal);
      evidence.judgements = judged.judgements;
      if (judged.calls > 0) judgeCostUsd = judged.costUsd;
    }
    let rules: RuleRunResult[] | undefined;
    if (ir && outcome.events.length > 0 && !cut) {
      const checks = options.rules ?? new Map<string, RuleCheck>();
      if (options.judge && outcome.status !== "error") {
        const known = evidence.judgements ?? new Map();
        // Criteria the scenario's graders already had judged are not asked again.
        const pending = llmGraders(checksToJudge(ir, checks, run.vendor, evidence)).filter(
          (g) => !known.has(judgeKey(g)),
        );
        const judged = await judgeRun(pending, evidence, options.judge, options.signal);
        const merged = new Map(known);
        for (const [key, verdict] of judged.judgements)
          if (!merged.has(key)) merged.set(key, verdict);
        evidence.judgements = merged;
        if (judged.calls > 0) judgeCostUsd = (judgeCostUsd ?? 0) + judged.costUsd;
      }
      rules = evaluateRules(ir, checks, run.vendor, evidence);
    }
    // A run that ends on an error scores 0, like the native evals; the verdicts it
    // got that far are kept for the report.
    const graded =
      outcome.events.length === 0 || halted
        ? { score: 0, passed: 0, failed: 0, unknown: 0, results: [] }
        : gradeRun(scenario.graders, evidence);
    const score = cut
      ? { ...graded, score: null }
      : outcome.status === "error"
        ? { ...graded, score: 0 }
        : graded;
    return {
      runId,
      scenario: scenario.name,
      dataset: run.scenario.dataset,
      file: run.scenario.file,
      vendor: run.vendor,
      index: run.index,
      ...(run.ablate ? { ablated: run.ablate } : {}),
      ...(run.model ? { model: run.model } : {}),
      status: outcome.status,
      ...(outcome.error ? { error: outcome.error } : {}),
      startedAt: startedAt.toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      ...(outcome.costUsd !== undefined
        ? { costUsd: outcome.costUsd }
        : wasPaidFor(outcome)
          ? { costUnknown: true as const }
          : {}),
      ...(judgeCostUsd !== undefined ? { judgeCostUsd } : {}),
      ...score,
      ...(rules ? { rules } : {}),
      ...(outcome.blocked && outcome.blocked.length > 0 ? { blocked: outcome.blocked } : {}),
      events,
    };
  } finally {
    await ws.dispose();
  }
}

/** Whether a run that told no cost had one: a CLI that never came to the model had none. */
const wasPaidFor = (outcome: RunOutcome): boolean =>
  outcome.status !== "error" || stoppedByUser(outcome) || runTokens(outcome.events) !== null;

/**
 * A connection that broke, in the words of Node, of Docker and of the vendor
 * CLIs. A refusal (quota, login, limit) is an answer and does not match.
 */
const CONNECTION_LOST =
  /\b(EAI_AGAIN|ENOTFOUND|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENETUNREACH|EHOSTUNREACH|EPIPE)\b|socket hang up|fetch failed|connection (error|reset|refused|closed|lost|timed out)|(can't|cannot|could not|unable to) (reach|connect)/i;

/** Whether a run was lost to the network, which says nothing about the harness. */
export const connectionLost = (r: Pick<RunRecord, "status" | "error">): boolean =>
  r.status === "error" && CONNECTION_LOST.test(r.error ?? "");

/** Judge calls in a row that fail before a batch stops: all votes of two graders. */
const JUDGE_FAILURES = 6;

/** Reports once when the judge does not answer: no login, no credit, no network. */
function watched(judge: Judge, broken: (reason: string) => void): Judge {
  let failures = 0;
  return {
    ...judge,
    call: async (call, signal) => {
      try {
        const reply = await judge.call(call, signal);
        failures = 0;
        return reply;
      } catch (error) {
        if (!signal?.aborted) failures += 1;
        if (failures === JUDGE_FAILURES) broken((error as Error).message);
        throw error;
      }
    },
  };
}

/**
 * Executes a plan. Before each run starts, the batch's spent cost is checked
 * against `maxCostUsd` and the scenario's spent cost against its
 * `max_cost_usd`; runs past a limit are recorded as skipped and the batch is
 * partial. Runs already in flight finish, so a parallel batch can overshoot
 * the limit by up to `parallel - 1` runs. A judge that does not answer stops
 * the batch too: the runs would be paid for and get no score. A run that lost
 * its connection is started once more, when the limits leave room for it. A run
 * that ended without telling its cost counts by an estimate (`CostGuess`).
 */
export async function executePlan(plan: Plan, given: ExecuteOptions): Promise<BatchResult> {
  const records: RunRecord[] = new Array(plan.runs.length);
  const perScenario = new Map<string, number>();
  /** What counts toward the limits, with the estimates. */
  let spent = 0;
  const guess = new CostGuess();
  let guessed = 0;
  let guessedRuns = 0;
  const reached = (limit: string) =>
    `${limit}${guessedRuns > 0 ? `, with $${guessed.toFixed(2)} assumed for ${guessedRuns} run${guessedRuns === 1 ? "" : "s"} that ended without telling a cost` : ""}`;
  let stopped: string | undefined;
  let next = 0;
  let done = 0;
  let judgeBroken = false;
  const options: ExecuteOptions = given.judge
    ? {
        ...given,
        judge: watched(given.judge, (reason) => {
          judgeBroken = true;
          stopped ??= `the judge does not answer: ${reason}`;
        }),
      }
    : given;
  const parallel = Math.max(1, options.parallel ?? 1);

  const worker = async () => {
    while (next < plan.runs.length) {
      const i = next++;
      const run = plan.runs[i] as PlannedRun;
      const key = capKey(run);
      const cap = run.scenario.scenario.max_cost_usd;
      /** Runs it within what is left of both limits, and counts its cost. */
      const attempt = async (): Promise<RunRecord> => {
        // The limit caps the run itself, where the vendor CLI can enforce it.
        const left = [
          options.maxCostUsd !== undefined ? options.maxCostUsd - spent : undefined,
          cap !== undefined ? cap - (perScenario.get(key) ?? 0) : undefined,
        ].filter((n): n is number => n !== undefined);
        const limit = left.length > 0 ? Math.min(...left) : undefined;
        const ended = await executeOne(run, options, limit);
        if (ended.status === "budget") {
          stopped ??=
            options.maxCostUsd !== undefined && limit === options.maxCostUsd - spent
              ? reached(`the batch reached --max-cost $${options.maxCostUsd}`)
              : reached(`scenario ${run.scenario.scenario.name} reached max_cost_usd $${cap}`);
        }
        let cost = (ended.costUsd ?? 0) + (ended.judgeCostUsd ?? 0);
        if (ended.costUsd !== undefined) guess.learn(run.vendor, ended.costUsd, ended.events);
        else if (
          ended.costUnknown &&
          limit !== undefined &&
          !options.neverPriced?.has(run.vendor)
        ) {
          const { name } = run.scenario.scenario;
          const average =
            (run.model ? options.history?.average(run.vendor, name, run.model) : undefined) ??
            options.history?.average(run.vendor, name);
          const assumed = guess.of(run.vendor, ended.events, average, Math.max(0, limit));
          guessed += assumed;
          guessedRuns += 1;
          cost += assumed;
        }
        spent += cost;
        perScenario.set(key, (perScenario.get(key) ?? 0) + cost);
        return ended;
      };
      const roomLeft = () =>
        (options.maxCostUsd === undefined || spent < options.maxCostUsd) &&
        (cap === undefined || (perScenario.get(key) ?? 0) < cap);
      let record: RunRecord;
      if (options.signal?.aborted) {
        stopped ??= "stopped";
        record = skippedRecord(run, "stopped");
      } else if (judgeBroken) {
        record = skippedRecord(run, "the judge does not answer");
      } else if (options.maxCostUsd !== undefined && spent >= options.maxCostUsd) {
        stopped ??= reached(`the batch reached --max-cost $${options.maxCostUsd}`);
        record = skippedRecord(run, `batch cost limit $${options.maxCostUsd} reached`);
      } else if (cap !== undefined && (perScenario.get(key) ?? 0) >= cap) {
        stopped ??= reached(`scenario ${run.scenario.scenario.name} reached max_cost_usd $${cap}`);
        record = skippedRecord(run, `scenario cost limit $${cap} reached`);
      } else {
        options.onStart?.(run);
        record = await attempt();
        if (connectionLost(record) && !options.signal?.aborted && !judgeBroken && roomLeft()) {
          const lost = record;
          const again = await attempt();
          const costUsd = (lost.costUsd ?? 0) + (again.costUsd ?? 0);
          record = {
            ...again,
            retried: lost.error as string,
            ...(costUsd > 0 ? { costUsd } : {}),
            ...(lost.costUnknown ? { costUnknown: true as const } : {}),
          };
        }
      }
      records[i] = record;
      done += 1;
      options.onRun?.(record, done, plan.runs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(parallel, plan.runs.length) }, worker));
  return {
    status: stopped ? "partial" : "completed",
    ...(stopped ? { stopped } : {}),
    ...spentOn(records),
    records,
  };
}

// ---------- aggregation ----------

export interface GraderSummary {
  label: string;
  type: Grader["type"];
  pass: number;
  fail: number;
  unknown: number;
}

export interface ScenarioSummary extends Spent {
  scenario: string;
  dataset: string;
  file: string;
  vendor: string;
  /** Ablation arm: id of the component taken out. */
  ablated?: string;
  model?: string;
  runs: number;
  /** Runs that ran (not skipped). */
  ran: number;
  /** Mean of the run scores that could be computed; null when none. */
  score: number | null;
  passed: boolean | null;
  graders: GraderSummary[];
}

/**
 * Per scenario, vendor, model and ablation arm: mean score against the threshold,
 * and how each grader fared.
 */
export function summarize(records: readonly RunRecord[], threshold = 1): ScenarioSummary[] {
  const groups = new Map<string, RunRecord[]>();
  for (const r of records) {
    const key = [r.dataset, r.scenario, r.vendor, r.ablated ?? "", r.model ?? ""].join("\0");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  return [...groups.values()].map((runs) => {
    const first = runs[0] as RunRecord;
    const ran = runs.filter((r) => r.status !== "skipped");
    const scores = ran.map((r) => r.score).filter((s): s is number => s !== null);
    const score = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null;
    const graders = new Map<string, GraderSummary>();
    for (const r of ran) {
      for (const g of r.results) {
        const summary = graders.get(g.label) ?? {
          label: g.label,
          type: g.type,
          pass: 0,
          fail: 0,
          unknown: 0,
        };
        const v: Verdict = g.verdict;
        summary[v === "pass" ? "pass" : v === "fail" ? "fail" : "unknown"] += 1;
        graders.set(g.label, summary);
      }
    }
    return {
      scenario: first.scenario,
      dataset: first.dataset,
      file: first.file,
      vendor: first.vendor,
      ...(first.ablated ? { ablated: first.ablated } : {}),
      ...(first.model ? { model: first.model } : {}),
      runs: runs.length,
      ran: ran.length,
      score,
      // 1e-9: a mean of thirds must still meet a threshold of 1.
      passed: score === null ? null : score + 1e-9 >= threshold,
      ...spentOn(ran),
      graders: [...graders.values()],
    };
  });
}

/** In how many of the runs that asked for it a skill or agent was used. */
export interface UseCount {
  used: number;
  runs: number;
}

export interface ArmScenario {
  dataset: string;
  scenario: string;
  with: number | null;
  without: number | null;
  /** The scenario only asks whether the component was used: no result to compare. */
  useOnly?: true;
  /**
   * Every run on both sides failed, or every one passed: the scenario shows no
   * difference. One that always fails may be too hard to show any.
   */
  always?: "failed" | "passed";
  /** With the component there; only where a grader asks for it. */
  use?: UseCount;
}

export interface ArmComparison {
  /** Id of the component taken out. */
  component: string;
  vendor: string;
  scenarios: ArmScenario[];
  /** Mean scores over the scenarios scored both with and without it; null when none were. */
  with: number | null;
  without: number | null;
  /** `without - with`: negative when the harness does worse without the component. */
  delta: number | null;
  /** Over all its scenarios; only where a grader asks for it. */
  use?: UseCount;
  /** Whether the difference is more than chance. */
  verdict: ArmVerdict;
}

const mean = (xs: readonly number[]): number | null =>
  xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : null;

const asksForUse = (r: GraderResult, component: string): boolean =>
  r.use?.ids.includes(component) ?? false;

/** The score of a run over the graders that do not just ask whether the component was used. */
export function resultScore(r: RunRecord, component: string): number | null {
  // A lost connection on one side would look like the work of the component.
  if (r.status === "error") return null;
  const rest = r.results.filter((g) => !asksForUse(g, component));
  // Nothing left out, or a run cut off at a limit.
  if (rest.length === r.results.length || r.score === null) return r.score;
  const weight = (v: Verdict) =>
    rest.filter((g) => g.verdict === v).reduce((n, g) => n + g.weight, 0);
  const passed = weight("pass");
  const decided = passed + weight("fail");
  return decided > 0 ? passed / decided : null;
}

function useCount(runs: readonly RunRecord[], component: string): UseCount | undefined {
  // A run that broke says nothing about what the agent would have picked.
  const asked = runs
    .filter((r) => r.status !== "error")
    .flatMap((r) => r.results.find((g) => asksForUse(g, component))?.use ?? []);
  if (asked.length === 0) return undefined;
  return { used: asked.filter((u) => u.used).length, runs: asked.length };
}

/**
 * Per ablation arm: each scenario's mean score with the component and without
 * it. Graders that ask whether that component was used are left out on both
 * sides: without it they are decided beforehand.
 */
export function compareArms(records: readonly RunRecord[]): ArmComparison[] {
  const keyOf = (r: RunRecord) => `${r.dataset}\0${r.scenario}\0${r.vendor}`;
  const add = (map: Map<string, RunRecord[]>, key: string, r: RunRecord) =>
    map.set(key, [...(map.get(key) ?? []), r]);
  const base = new Map<string, RunRecord[]>();
  const arms = new Map<string, Map<string, RunRecord[]>>();
  for (const r of records) {
    if (r.ablated === undefined) {
      add(base, keyOf(r), r);
      continue;
    }
    const key = `${r.vendor}\0${r.ablated}`;
    const scenarios = arms.get(key) ?? new Map<string, RunRecord[]>();
    arms.set(key, scenarios);
    add(scenarios, keyOf(r), r);
  }
  return [...arms.values()].map((byScenario): ArmComparison => {
    const first = [...byScenario.values()][0]?.[0] as RunRecord;
    const component = first.ablated as string;
    const before: RunRecord[] = [];
    const cases: CaseScores[] = [];
    const scenarios = [...byScenario].map(([key, without]): ArmScenario => {
      const own = (base.get(key) ?? []).filter((r) => r.status !== "skipped");
      const other = without.filter((r) => r.status !== "skipped");
      before.push(...own);
      const { dataset, scenario } = without[0] as RunRecord;
      const graded = [...own, ...other].filter((r) => r.results.length > 0);
      const useOnly =
        graded.length > 0 && graded.every((r) => r.results.every((g) => asksForUse(g, component)));
      const scores = (runs: readonly RunRecord[]) =>
        useOnly ? [] : runs.map((r) => resultScore(r, component)).filter((s) => s !== null);
      const sides = { with: scores(own), without: scores(other) };
      cases.push({ name: `${dataset}/${scenario}`, ...sides });
      const use = useCount(own, component);
      const all = sides.with.length > 0 && sides.without.length > 0 ? Object.values(sides) : [];
      const every = (score: number) =>
        all.length > 0 && all.flat().every((s) => Math.abs(s - score) < 1e-9);
      const always = every(0) ? "failed" : every(1) ? "passed" : undefined;
      return {
        dataset,
        scenario,
        with: mean(sides.with),
        without: mean(sides.without),
        ...(useOnly ? { useOnly } : {}),
        ...(always ? { always } : {}),
        ...(use ? { use } : {}),
      };
    });
    const both = scenarios.flatMap((s) =>
      s.with !== null && s.without !== null ? [{ with: s.with, without: s.without }] : [],
    );
    const withIt = mean(both.map((s) => s.with));
    const withoutIt = mean(both.map((s) => s.without));
    const use = useCount(before, component);
    // A case that wants it not to be used says nothing by the lack of it.
    const wanted = before.some((r) =>
      r.results.some((g) => g.type !== "not" && asksForUse(g, component)),
    );
    return {
      component,
      vendor: first.vendor,
      scenarios,
      with: withIt,
      without: withoutIt,
      delta: withIt !== null && withoutIt !== null ? withoutIt - withIt : null,
      ...(use ? { use } : {}),
      verdict: verdictOf(cases, wanted && use?.used === 0),
    };
  });
}
