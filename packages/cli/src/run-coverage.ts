import type { HarnessIR } from "@daedalyze/ir";
import {
  type CoverageOutcome,
  loadDataset,
  type RunCoverageReport,
  runCoverage,
} from "@daedalyze/runner";
import type { RunStore } from "@daedalyze/store";
import { pad } from "./common.ts";

/**
 * Coverage of the harness by the dataset, over stored runs:
 * `daedalyze coverage --source runs`.
 */

export async function runCoverageReport(
  root: string,
  ir: HarnessIR,
  store: RunStore,
  batches: number,
): Promise<RunCoverageReport> {
  const dataset = await loadDataset(root);
  const runs = store
    .baselineRuns(root, batches)
    .map((r) => ({ ...r, events: store.runEvents(r.runId) }));
  return runCoverage(ir, dataset.scenarios, runs);
}

const ORDER: readonly CoverageOutcome[] = [
  "expected-missed",
  "expected-fired",
  "unexpected",
  "untested",
];

const score = (n: number | null | undefined) =>
  n === null || n === undefined ? "-" : n.toFixed(2);

export function runCoverageText(report: RunCoverageReport, batches: number): string {
  const out: string[] = [];
  if (report.runs === 0) {
    out.push(`no stored runs in the last ${batches} batches; run scenarios with daedalyze run`, "");
  } else {
    out.push(
      `coverage over ${report.runs} runs of ${report.scenarios.length} scenarios on ${report.vendors.join(", ")}; the newest batch of each scenario and vendor`,
      "",
    );
  }
  const expected = report.components.filter((c) => c.expectedBy.length > 0);
  const rest = report.components.filter((c) => c.expectedBy.length === 0);
  const width = Math.min(32, Math.max(8, ...report.components.map((c) => c.name.length)));
  const sorted = [...expected].sort(
    (a, b) =>
      ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) || a.name.localeCompare(b.name, "en"),
  );
  for (const c of sorted) {
    out.push(
      `${pad(c.outcome, 16)} ${pad(c.kind, 12)} ${pad(c.name, width)} ${pad(c.vendor, 12)} ${c.expectedRuns > 0 ? `${c.expectedFired}/${c.expectedRuns} runs` : "not run on this vendor"}  expected by ${c.expectedBy.join(", ")}`,
    );
  }
  if (rest.length > 0) {
    out.push(
      "",
      `${rest.length} components no scenario expects (a gap in the dataset, not in the harness):`,
    );
    for (const c of [...rest].sort(
      (a, b) =>
        ORDER.indexOf(a.outcome) - ORDER.indexOf(b.outcome) || a.name.localeCompare(b.name, "en"),
    )) {
      const note =
        c.outcome === "unexpected" ? `fired in ${c.unexpectedFired} runs` : "never fired";
      out.push(`  ${pad(c.kind, 12)} ${pad(c.name, width)} ${pad(c.vendor, 12)} ${note}`);
    }
  }
  if (report.vendors.length > 1) {
    const w = Math.min(
      40,
      Math.max(8, ...report.scenarios.map((s) => s.dataset.length + s.scenario.length + 1)),
    );
    out.push("", `${pad("scenario", w)}  ${report.vendors.map((v) => pad(v, 12)).join(" ")}`);
    for (const s of report.scenarios) {
      const cells = report.vendors.map((v) => {
        const r = s.results.find((x) => x.vendor === v);
        return pad(r ? `${score(r.score)} (${r.runs})` : "not run", 12);
      });
      out.push(`${pad(`${s.dataset}/${s.scenario}`, w)}  ${cells.join(" ")}`);
    }
  }
  if (report.notRun.length > 0) out.push("", `not run yet: ${report.notRun.join(", ")}`);
  return `${out.join("\n")}\n`;
}
