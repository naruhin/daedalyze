import { createHash, randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { bindEvents } from "@daedalyze/engine";
import {
  type Ablation,
  type BatchResult,
  bindRuleChecks,
  type CostHistory,
  type Dataset,
  type Driver,
  dockerExec,
  type Estimate,
  ensureImage,
  estimateCost,
  executePlan,
  llmGraders,
  type MockSet,
  mcpPlan,
  type Plan,
  type PlannedRun,
  planRuns,
  type RuleCheck,
  type RunRecord,
  ruleNodes,
  type Spent,
  spentOn,
  stoppedByUser,
  summarize,
  validateDataset,
} from "@daedalyze/runner";
import { type BatchInput, defaultRunStoreFile, RunStore, takeLock } from "@daedalyze/store";
import {
  ADAPTERS,
  builtinsByVendor,
  type Harness,
  type HarnessOptions,
  loadHarness,
  UsageError,
} from "./host.ts";
import type { RunBatch, RunParams, RunPlan, RunScenario, RunStartParams } from "./protocol.ts";
import {
  prepareSandbox,
  type ResolvedModel,
  type RunHooks,
  resolveModel,
  type Sandbox,
} from "./sandbox.ts";

/**
 * Scenario runs, for `dz run` and for the Tests screen. A run costs money, so
 * both show a plan with its estimate first; the screen starts only the plan
 * whose id it was shown.
 */

// ---------- shared with the CLI ----------

/** Per vendor: MCP servers mocked in the plan's runs, and servers off in some run for want of a mock. */
export function mcpSummary(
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

export function mcpText(summary: ReturnType<typeof mcpSummary>): string {
  const out: string[] = [];
  for (const [vendor, { mocked, off }] of Object.entries(summary)) {
    const parts = [];
    if (mocked.length > 0) parts.push(`mocked ${mocked.join(", ")}`);
    if (off.length > 0) parts.push(`off (no mock) ${off.join(", ")}`);
    out.push(`MCP servers on ${vendor}: ${parts.join("; ")}`);
  }
  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

/** `llm` graders the plan's runs will have judged. */
export function judgeSummary(plan: Plan): { graders: number; runs: number } {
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
export function ruleSummary(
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

export function judgeText(
  summary: { graders: number; runs: number },
  judge: ResolvedModel | undefined,
): string {
  if (summary.graders === 0) return "";
  const graders = `${summary.graders} llm grader${summary.graders === 1 ? "" : "s"}`;
  if (!judge) return `judge: off (--no-judge); ${graders} stay unknown\n`;
  return `judge: ${graders} in ${summary.runs} run${summary.runs === 1 ? "" : "s"}, 2-3 votes each on ${judge.pinned.model} through the ${judge.command} CLI with your login; counted toward the cost limits\n`;
}

/** Runs cost money: a vendor that only borrows files of another one runs on request. */
export const runVendors = (harness: Harness, asked?: string): string[] =>
  harness.parts
    .filter((p) => !p.borrowed || p.adapter.id === asked)
    .map((p) => p.adapter.id)
    .filter((id) => id !== "custom");

/** What past runs cost, for an estimate. */
export const costHistory = (store: RunStore): CostHistory => ({
  average: (vendor, scenario, model) => store.averageCost(vendor, scenario, model),
  vendorAverage: (vendor) => store.averageCost(vendor),
});

/** Vendors whose CLI never tells what a run cost, so that no limit can stop them. */
const neverPriced: ReadonlySet<string> = new Set(
  ADAPTERS.filter((a) => a.headless && !a.headless.supports.reportsCost).map((a) => a.id),
);

/** Stands in a batch until it has ended: seen later, it says that the program went away before. */
const UNFINISHED = "the program ended before the batch did";

export interface BatchWork {
  harness: Harness;
  dataset: Pick<Dataset, "mocks" | "rules">;
  plan: Plan;
  drivers: Readonly<Record<string, Driver>>;
  store: RunStore;
  /** Kept with the batch. */
  options: Record<string, unknown>;
  batchId?: string;
  ablations?: ReadonlyMap<string, Ablation>;
  judge?: ResolvedModel | undefined;
  maxCostUsd?: number | undefined;
  parallel?: number;
  signal: AbortSignal;
  onStart?: (run: PlannedRun) => void;
  onRun?: (record: RunRecord, done: number, total: number) => void;
}

/**
 * Runs a plan in copies of the repository and stores the batch. Every run is
 * stored as it ends: what was paid for is not lost when the program goes away.
 */
export async function runBatch(work: BatchWork): Promise<{ batchId: string; batch: BatchResult }> {
  const { harness, dataset, store, judge, maxCostUsd } = work;
  const { root } = harness.repo;
  const batchId = work.batchId ?? randomUUID();
  const startedAt = new Date().toISOString();
  const builtins = builtinsByVendor();
  const ended: RunRecord[] = [];
  const spent = (): Spent => spentOn(ended);
  const put = (
    result: Pick<BatchInput, "status" | "stopped" | "costUsd">,
    records: readonly RunRecord[],
  ) =>
    store.putBatch(
      {
        batchId,
        root,
        startedAt,
        endedAt: new Date().toISOString(),
        status: result.status,
        ...(result.stopped ? { stopped: result.stopped } : {}),
        costUsd: result.costUsd,
        options: work.options,
      },
      records.map((r) => ({ ...r, batchId })),
    );
  const unfinished = (stopped: string) => ({ status: "partial" as const, stopped, ...spent() });
  let batch: BatchResult;
  try {
    batch = await executePlan(work.plan, {
      root,
      drivers: work.drivers,
      ir: harness.ir,
      mocks: dataset.mocks,
      rules: dataset.rules,
      ...(work.ablations ? { ablations: work.ablations } : {}),
      ...(judge ? { judge: judge.pinned } : {}),
      bind: (events, workdir, ir) =>
        bindEvents(ir ?? harness.ir, events, { root: workdir, builtins }).events,
      ...(maxCostUsd !== undefined ? { maxCostUsd } : {}),
      neverPriced,
      history: costHistory(store),
      parallel: work.parallel ?? 1,
      signal: work.signal,
      ...(work.onStart ? { onStart: work.onStart } : {}),
      onRun: (record, done, total) => {
        ended.push(record);
        if (record.status !== "skipped") {
          try {
            put(unfinished(UNFINISHED), [record]);
          } catch {
            // The database is held by another program: the whole batch is stored at its end.
          }
        }
        work.onRun?.(record, done, total);
      },
    });
  } catch (error) {
    if (spent().costUsd > 0) put(unfinished((error as Error).message), []);
    throw error;
  }
  put(batch, batch.records);
  return { batchId, batch };
}

// ---------- for the Tests screen ----------

interface Prepared {
  answer: RunPlan;
  harness: Harness;
  dataset: Dataset;
  plan: Plan;
  judge: ResolvedModel | undefined;
  sandbox: Sandbox | null;
  drivers: Readonly<Record<string, Driver>>;
}

const nameOf = (s: { dataset: string; scenario: { name: string } }) =>
  `${s.dataset}/${s.scenario.name}`;
const keyOf = (r: { dataset: string; scenario: string; vendor: string }) =>
  `${r.dataset}\0${r.scenario}\0${r.vendor}`;
const adapterOf = (vendor: string) => ADAPTERS.find((a) => a.id === vendor);

/** Different notes kept per scenario; the runs of one mostly fail alike. */
const MAX_NOTES = 5;

export interface ScenarioRunsOptions {
  harness: HarnessOptions;
  /** Default: the user data directory. */
  runStore?: string | undefined;
  hooks?: RunHooks | undefined;
  /** The runs of the repository are other ones now: a batch has started or ended. */
  changed: () => void;
}

/** A plan was asked to start that is not the one shown. */
export class StalePlanError extends Error {}
/** A batch is running here already, or there is none to stop. */
export class BatchBusyError extends Error {}

/** The batch that runs, or the last one that ran, in one repository. */
export class ScenarioRuns {
  private batch: RunBatch | null = null;
  private abort?: AbortController;
  private work: Promise<void> = Promise.resolve();
  /** From the first look at a start until its batch has ended. */
  private busy = false;
  private closed = false;

  constructor(private readonly options: ScenarioRunsOptions) {}

  state(): RunBatch | null {
    return this.batch;
  }

  async plan(params: RunParams): Promise<RunPlan> {
    const { answer } = await this.prepare(params);
    return this.busy ? { ...answer, blocked: [BUSY, ...answer.blocked] } : answer;
  }

  /** Starts exactly the plan that `plan` showed under this id. Does not wait for its runs. */
  async start({ id, ...params }: RunStartParams): Promise<RunBatch> {
    if (this.busy || this.closed) throw new BatchBusyError(BUSY);
    this.busy = true;
    let release: (() => void) | undefined;
    let store: RunStore | undefined;
    try {
      const prepared = await this.prepare(params);
      const { answer } = prepared;
      if (answer.blocked.length > 0 || answer.missingKeys.length > 0)
        throw new UsageError(
          [
            ...answer.blocked,
            ...answer.missingKeys.map((k) => `${k.vendor} needs ${k.variables.join(" or ")}`),
          ].join("; "),
        );
      if (answer.id !== id)
        throw new StalePlanError("the plan is another one now; look at it again. Nothing started");
      const file = this.storeFile();
      release = await this.lock(file, prepared.harness.repo.root);
      store = await RunStore.open(file);
      // Closed meanwhile: nobody would stop the runs any more.
      if (this.closed) throw new BatchBusyError("the server is stopping");
      const batch = this.begin(prepared);
      this.work = this.run(prepared, batch, store, params).finally(() => {
        store?.close();
        release?.();
        this.busy = false;
        this.options.changed();
      });
      this.options.changed();
      return batch;
    } catch (error) {
      store?.close();
      release?.();
      this.busy = false;
      throw error;
    }
  }

  /** Stops the containers. The runs that have ended stay, those that have not started never do. */
  cancel(batchId: string): RunBatch {
    const { batch } = this;
    if (!batch || batch.batchId !== batchId) throw new BatchBusyError("this batch does not run");
    if (batch.phase !== "ended") {
      batch.phase = "stopping";
      this.abort?.abort();
    }
    return batch;
  }

  /** Stops what runs, and waits until its containers are gone and its runs are stored. */
  async close(): Promise<void> {
    this.closed = true;
    this.abort?.abort();
    await this.work;
  }

  private storeFile(): string {
    return this.options.runStore ?? defaultRunStoreFile();
  }

  /** Another window has a server of its own for the same repository. */
  private async lock(store: string, root: string): Promise<(() => void) | undefined> {
    if (store === ":memory:") return undefined;
    const place = resolve(root);
    const hash = createHash("sha256")
      .update(process.platform === "win32" ? place.toLowerCase() : place)
      .digest("hex");
    const release = await takeLock(`${store}.${hash.slice(0, 16)}.lock`);
    if (!release) throw new BatchBusyError("another Daedalyze window runs a batch here");
    return release;
  }

  private async prepare(params: RunParams): Promise<Prepared> {
    // Read anew, like the copies of the runs. The user layer is not in them.
    const harness = await loadHarness({ ...this.options.harness, user: false });
    const { root } = harness.repo;
    const dataset = await validateDataset({ root, ir: harness.ir });
    const wanted = new Set(params.scenarios);
    const scenarios = dataset.scenarios.filter((s) => wanted.has(nameOf(s)));
    const unknown = [...wanted].filter((w) => !scenarios.some((s) => nameOf(s) === w));
    if (unknown.length > 0) throw new UsageError(`no scenario ${unknown.join(", ")}`);
    const vendors = runVendors(harness);
    const plan = planRuns(scenarios, {
      vendors,
      ...(params.vendors ? { only: params.vendors } : {}),
      ...(params.runs !== undefined ? { runs: params.runs } : {}),
    });

    const judged = judgeSummary(plan);
    const checks = ruleSummary(plan, harness.ir, dataset.rules).judged;
    const { hooks = {} } = this.options;
    const judge =
      judged.graders + checks > 0 ? resolveModel(undefined, undefined, hooks.model) : undefined;
    const sandbox = hooks.drivers ? null : await prepareSandbox(plan, hooks.sandbox ?? {});
    const drivers = hooks.drivers ?? sandbox?.drivers ?? {};
    const store = await RunStore.open(this.storeFile());
    let estimate: Estimate;
    try {
      estimate = estimateCost(plan, costHistory(store));
    } finally {
      store.close();
    }

    const errors = dataset.diagnostics.filter((d) => d.level === "error").length;
    const planned = [...new Set(plan.runs.map((r) => r.vendor))];
    const undriven = planned.filter((v) => !drivers[v]);
    const rows = new Map<string, RunPlan["scenarios"][number]>();
    for (const { scenario: s, vendor, model } of plan.runs) {
      const key = keyOf({ dataset: s.dataset, scenario: s.scenario.name, vendor });
      const row = rows.get(key) ?? {
        dataset: s.dataset,
        scenario: s.scenario.name,
        vendor,
        ...(model ? { model } : {}),
        runs: 0,
      };
      row.runs += 1;
      rows.set(key, row);
    }
    const facts: Omit<RunPlan, "id"> = {
      vendors,
      scenarios: [...rows.values()],
      skipped: plan.skipped,
      runs: plan.runs.length,
      estimate,
      maxCostUsd: params.maxCostUsd,
      judge: judge
        ? { ...judged, ruleChecks: checks, model: judge.pinned.model, command: judge.command }
        : null,
      buildsImage: sandbox !== null && sandbox.docker !== null && !sandbox.imageReady,
      blocked: [
        ...(errors > 0
          ? [`the scenario files have ${errors} error${errors === 1 ? "" : "s"}; fix them first`]
          : []),
        ...(plan.runs.length === 0 ? ["none of these scenarios runs on the chosen vendors"] : []),
        ...(undriven.length > 0
          ? [`${undriven.join(" and ")} cannot be run without its user interface yet`]
          : []),
        ...(sandbox && sandbox.docker === null
          ? ["the runs need Docker, which is not running or not installed"]
          : []),
      ],
      missingKeys: Object.entries(sandbox?.missingCredentials ?? {}).map(([vendor, variables]) => {
        const help = adapterOf(vendor)?.headless?.credentialsHelp;
        return { vendor, variables: [...variables], ...(help ? { help } : {}) };
      }),
      warnings: [
        ...(estimate.expected !== null && estimate.expected > params.maxCostUsd
          ? ["the estimate is above the limit: the later runs will probably not start"]
          : []),
        ...(sandbox?.warnings ?? []),
      ],
      notes: mcpText(mcpSummary(plan, dataset.mocks, harness.ir))
        .split("\n")
        .filter(Boolean),
    };
    // What was shown, and what decides how the runs go: the scenarios, mocks and checks in full.
    const id = createHash("sha256")
      .update(
        JSON.stringify([
          facts,
          params.runs ?? null,
          scenarios.map((s) => [s.file, s.scenario]),
          [...dataset.mocks],
          [...dataset.rules],
          sandbox?.image.tag ?? null,
        ]),
      )
      .digest("hex");
    return { answer: { id, ...facts }, harness, dataset, plan, judge, sandbox, drivers };
  }

  private begin({ answer, sandbox }: Prepared): RunBatch {
    this.abort = new AbortController();
    this.batch = {
      batchId: randomUUID(),
      phase: sandbox && !sandbox.imageReady ? "building" : "running",
      startedAt: new Date().toISOString(),
      runs: answer.runs,
      ended: 0,
      costUsd: 0,
      maxCostUsd: answer.maxCostUsd,
      scenarios: answer.scenarios.map((s) => ({
        ...s,
        ended: 0,
        skipped: 0,
        running: false,
        score: null,
        costUsd: 0,
        failed: [],
        notes: [],
      })),
    };
    return this.batch;
  }

  private async run(
    { harness, dataset, plan, judge, sandbox, drivers }: Prepared,
    batch: RunBatch,
    store: RunStore,
    params: RunParams,
  ): Promise<void> {
    const signal = (this.abort as AbortController).signal;
    const rows = new Map(batch.scenarios.map((s) => [keyOf(s), s]));
    const records: RunRecord[] = [];
    try {
      if (sandbox && batch.phase === "building") {
        const exec = this.options.hooks?.sandbox?.exec ?? dockerExec;
        await ensureImage(sandbox.image, { exec, signal });
        if (!signal.aborted) batch.phase = "running";
      }
      const { batch: result } = await runBatch({
        harness,
        dataset,
        plan,
        drivers,
        store,
        batchId: batch.batchId,
        judge,
        maxCostUsd: params.maxCostUsd,
        signal,
        options: {
          threshold: 1,
          parallel: 1,
          from: "ui",
          maxCost: params.maxCostUsd,
          ...(params.runs !== undefined ? { runs: params.runs } : {}),
          ...(judge ? { judge: judge.pinned.model } : {}),
          scenario: params.scenarios,
        },
        onStart: ({ scenario, vendor }) => {
          const row = rows.get(
            keyOf({ dataset: scenario.dataset, scenario: scenario.scenario.name, vendor }),
          );
          if (row) row.running = true;
        },
        onRun: (record, ended) => {
          records.push(record);
          batch.ended = ended;
          const row = rows.get(keyOf(record));
          if (row) take(row, record, records);
          Object.assign(batch, spentOn(records));
        },
      });
      if (result.stopped) batch.stopped = result.stopped;
    } catch (error) {
      batch.stopped = signal.aborted ? "stopped" : (error as Error).message;
    }
    for (const row of batch.scenarios) row.running = false;
    batch.phase = "ended";
    batch.endedAt = new Date().toISOString();
  }
}

const BUSY = "a batch is running here already";

/** Adds an ended run to the line of its scenario. */
function take(row: RunScenario, record: RunRecord, all: readonly RunRecord[]): void {
  row.running = false;
  if (record.status === "skipped") {
    row.skipped += 1;
    return;
  }
  row.ended += 1;
  const [sum] = summarize(all.filter((r) => keyOf(r) === keyOf(record)));
  if (sum) {
    row.score = sum.score;
    row.costUsd = sum.costUsd;
    if (sum.unpriced) row.unpriced = sum.unpriced;
    row.failed = sum.graders
      .filter((g) => g.fail > 0)
      .map((g) => ({ label: g.label, fail: g.fail, runs: g.pass + g.fail }));
  }
  const notes = [
    ...(record.status === "completed"
      ? []
      : stoppedByUser(record)
        ? ["the last run was cut off and has no score"]
        : [`${record.status}${record.error ? `: ${record.error}` : ""}`]),
    ...(record.retried ? [`started again, the first try ended with: ${record.retried}`] : []),
    ...(record.blocked ? [`the sandbox blocked ${record.blocked.join(", ")}`] : []),
  ];
  for (const note of notes)
    if (row.notes.length < MAX_NOTES && !row.notes.includes(note)) row.notes.push(note);
}
