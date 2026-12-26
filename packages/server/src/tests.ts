import type { HarnessIR } from "@daedalyze/ir";
import {
  compareArms,
  componentLabel,
  type GraderResult,
  graderLabel,
  type RuleRunResult,
  type RunRecord,
  ruleStatuses,
  runCoverage,
  validateDataset,
} from "@daedalyze/runner";
import type { RunStore } from "@daedalyze/store";
import type { RulesResult, TestsResult } from "./protocol.ts";

/**
 * The Tests and Rules screens: scenarios, stored runs, coverage, ablation
 * and rule statuses. Read only: runs start in scenario-runs.ts or from the CLI.
 */

const quote = (path: string) => (/[\s"'$`]/.test(path) ? `"${path.replace(/"/g, '\\"')}"` : path);

export async function testsResult(
  root: string,
  ir: HarnessIR,
  store: RunStore,
  batches: number,
  command: string,
): Promise<TestsResult> {
  const dataset = await validateDataset({ root, ir });
  const runs = store
    .baselineRuns(root, batches)
    .map((r) => ({ ...r, events: store.runEvents(r.runId) }));
  const coverage = runCoverage(ir, dataset.scenarios, runs);
  const recent = store.batches(root, batches);

  // Ablation: the newest batch that has arms.
  let ablation: TestsResult["ablation"];
  const armed = recent.find((b) => Array.isArray(b.options.ablate));
  if (armed) {
    // Scores and verdicts are all a comparison needs; rules and events stay out.
    const records = store.runs(armed.batchId).map(
      ({ rules: _rules, ...r }): RunRecord => ({
        ...r,
        status: r.status as RunRecord["status"],
        results: r.results as GraderResult[],
        events: [],
      }),
    );
    const nodes = new Map(ir.nodes.map((n) => [n.id, n]));
    ablation = {
      batchId: armed.batchId,
      startedAt: armed.startedAt,
      arms: compareArms(records).map((a) => {
        const node = nodes.get(a.component);
        return { ...a, label: node ? componentLabel(node) : a.component };
      }),
    };
  }

  const path = quote(root);
  return {
    scenarios: dataset.scenarios.map((s) => ({
      dataset: s.dataset,
      name: s.scenario.name,
      file: s.file,
      ...(s.scenario.description ? { description: s.scenario.description } : {}),
      ...(s.scenario.vendors ? { vendors: s.scenario.vendors } : {}),
      runs: s.scenario.runs,
      graders: s.scenario.graders.map((g) => g.name ?? graderLabel(g)),
    })),
    diagnostics: dataset.diagnostics.map((d) => ({
      level: d.level,
      file: d.file,
      ...(d.line !== undefined ? { line: d.line } : {}),
      message: d.message,
    })),
    batches: recent.map((b) => ({
      batchId: b.batchId,
      startedAt: b.startedAt,
      status: b.status,
      ...(b.stopped ? { stopped: b.stopped } : {}),
      costUsd: b.costUsd,
      ...(b.unpriced ? { unpriced: b.unpriced } : {}),
      runs: b.runs,
      ...(Array.isArray(b.options.ablate) ? { ablated: b.options.ablate.map(String) } : {}),
      ...(Array.isArray(b.options.models) ? { models: b.options.models.map(String) } : {}),
    })),
    coverage,
    ...(ablation ? { ablation } : {}),
    commands: {
      dryRun: `${command} run ${path} --dry-run`,
      run: `${command} run ${path} --runs 1 --max-cost 1`,
      mine: `${command} dataset mine ${path}`,
      validate: `${command} dataset validate ${path}`,
    },
  };
}

export async function rulesResult(
  root: string,
  ir: HarnessIR,
  store: RunStore,
  batches: number,
  threshold: number,
  command: string,
): Promise<RulesResult> {
  const dataset = await validateDataset({ root, ir });
  const runs = store.ruleRuns(root, batches).map((r) => ({
    vendor: r.vendor,
    ...(r.ablated ? { ablated: r.ablated } : {}),
    rules: r.rules as RuleRunResult[],
  }));
  const path = quote(root);
  return {
    threshold,
    batches,
    runs: runs.filter((r) => !r.ablated).length,
    rules: ruleStatuses(ir, dataset.rules, runs, threshold),
    checks: [...dataset.rules.values()].map((c) => ({
      name: c.name,
      rule: c.rule,
      file: c.file,
      check: graderLabel(c.check),
      ...(c.applies ? { applies: graderLabel(c.applies) } : {}),
    })),
    diagnostics: dataset.diagnostics
      .filter((d) => d.file.startsWith(".daedalyze/rules/"))
      .map((d) => ({
        level: d.level,
        file: d.file,
        ...(d.line !== undefined ? { line: d.line } : {}),
        message: d.message,
      })),
    commands: {
      suggest: `${command} rules suggest ${path}`,
      ablate: `${command} run ${path} --ablate <rule>`,
    },
  };
}
