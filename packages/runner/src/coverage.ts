import type { HarnessIR, IRNode, SourceRef, TraceEvent } from "@daedalyze/ir";
import picomatch from "picomatch";
import type { LoadedScenario } from "./dataset.ts";
import { nodeLoaded, sameName } from "./grade.ts";
import type { Grader } from "./scenario.ts";

/**
 * Coverage of the harness by the dataset: a matrix of scenario × component
 * over stored runs. A component is expected by a scenario when one of its
 * graders names it, and fired in a run when an event of the run refers to
 * it (instructions: when they were loaded). Rules have their own report.
 */

/** Kinds in the matrix; rules are left to `ruleStatuses`. */
export const RUN_COVERED_KINDS: readonly IRNode["kind"][] = [
  "skill",
  "command",
  "agent",
  "mcpServer",
  "hook",
  "instruction",
  "document",
];

/** One stored run, with its events; baseline runs only (no ablation arm). */
export interface CoverageRun {
  runId: string;
  batchId: string;
  /** When the run's batch started; the newest batch per scenario and vendor wins. */
  batchStartedAt: string;
  dataset: string;
  scenario: string;
  vendor: string;
  status: string;
  score: number | null;
  costUsd?: number;
  events: readonly TraceEvent[];
}

/**
 * - `expected-fired`: every run of the scenarios that expect it fired it.
 * - `expected-missed`: some run of a scenario that expects it did not.
 * - `unexpected`: no scenario expects it, but some run fired it.
 * - `untested`: no scenario expects it and no run fired it.
 */
export type CoverageOutcome = "expected-fired" | "expected-missed" | "unexpected" | "untested";

export interface CoverageCell {
  /** `dataset/scenario`. */
  scenario: string;
  /** Runs of the scenario on the component's vendor. */
  runs: number;
  /** Of those, runs where the component fired. */
  fired: number;
  expected: boolean;
}

export interface ComponentCoverage {
  nodeId: string;
  vendor: string;
  kind: IRNode["kind"];
  name: string;
  layer: IRNode["layer"];
  source: SourceRef;
  /** Scenarios (`dataset/scenario`) with a grader naming it. */
  expectedBy: string[];
  /** Runs of the expecting scenarios on its vendor, and how many fired it. */
  expectedRuns: number;
  expectedFired: number;
  /** Runs of the other scenarios that fired it. */
  unexpectedFired: number;
  outcome: CoverageOutcome;
  /** Only scenarios that ran on its vendor, or expect it. */
  cells: CoverageCell[];
}

export interface ScenarioResult {
  vendor: string;
  runs: number;
  /** Mean score of the runs that could be scored; null when none. */
  score: number | null;
  costUsd: number;
  batchId: string;
  startedAt: string;
}

export interface ScenarioCoverage {
  dataset: string;
  scenario: string;
  /** One entry per vendor it ran on, from the newest batch that ran it there. */
  results: ScenarioResult[];
}

export interface RunCoverageReport {
  /** Runs the report is built from. */
  runs: number;
  vendors: string[];
  scenarios: ScenarioCoverage[];
  /** Scenarios of the dataset with no stored run. */
  notRun: string[];
  components: ComponentCoverage[];
}

const keyOf = (dataset: string, scenario: string) => `${dataset}/${scenario}`;

/** Graders that count as expectations: `not` (an expected absence) and `rule` are left out. */
function positive(graders: readonly Grader[]): Grader[] {
  return graders.filter((g) => g.type !== "not" && g.type !== "rule");
}

/** Whether a grader names the node. */
export function expects(g: Grader, n: IRNode): boolean {
  switch (g.type) {
    case "skill_invoked":
      return (n.kind === "skill" || n.kind === "command") && sameName(n.name, g.skill);
    case "agent_spawned":
      return n.kind === "agent" && sameName(n.name, g.agent);
    case "hook_fired": {
      if (n.kind !== "hook") return false;
      const [event, matcher] = g.hook.split(":", 2) as [string, string | undefined];
      return (
        n.id === g.hook ||
        n.name === g.hook ||
        (n.rawEvent === event && (matcher === undefined || n.matcher === matcher))
      );
    }
    case "instruction_loaded":
      return (
        (n.kind === "instruction" || n.kind === "document") &&
        picomatch(g.file, { dot: true })(n.source.file)
      );
    case "tool_used": {
      if (n.kind !== "mcpServer") return false;
      const name = g.tool.replace(/\(.*$/s, "");
      // `mcp__server__tool` (Claude Code), `server.tool` or `server__tool` (Codex).
      return (
        name.startsWith(`mcp__${n.name}__`) ||
        name.startsWith(`${n.name}.`) ||
        name.startsWith(`${n.name}__`)
      );
    }
    default:
      return false;
  }
}

/** Whether the node took part in a run. */
export function fired(n: IRNode, ir: HarnessIR, events: readonly TraceEvent[]): boolean {
  if (n.kind === "instruction" || n.kind === "document") {
    return nodeLoaded(n, { events, ir }).loaded;
  }
  const ids = new Set([n.id]);
  if (n.kind === "mcpServer")
    for (const t of ir.nodes) if (t.kind === "tool" && t.server === n.id) ids.add(t.id);
  return events.some((e) => e.refs.some((id) => ids.has(id)));
}

/**
 * The matrix over the newest batch of each scenario and vendor. Components
 * come from the project and local layers: runs load nothing else.
 */
export function runCoverage(
  ir: HarnessIR,
  scenarios: readonly LoadedScenario[],
  runs: readonly CoverageRun[],
): RunCoverageReport {
  // Newest batch per scenario and vendor.
  const newest = new Map<string, string>();
  for (const r of runs) {
    const key = `${keyOf(r.dataset, r.scenario)}\0${r.vendor}`;
    const seen = newest.get(key);
    if (seen === undefined || r.batchStartedAt > seen) newest.set(key, r.batchStartedAt);
  }
  const used = runs.filter(
    (r) =>
      r.status !== "skipped" &&
      newest.get(`${keyOf(r.dataset, r.scenario)}\0${r.vendor}`) === r.batchStartedAt,
  );

  const byScenario = new Map<string, Map<string, CoverageRun[]>>();
  for (const r of used) {
    const key = keyOf(r.dataset, r.scenario);
    const vendors = byScenario.get(key) ?? new Map<string, CoverageRun[]>();
    byScenario.set(key, vendors);
    vendors.set(r.vendor, [...(vendors.get(r.vendor) ?? []), r]);
  }

  const scenarioList: ScenarioCoverage[] = [...byScenario.entries()]
    .sort(([a], [b]) => a.localeCompare(b, "en"))
    .map(([, vendors]) => {
      const first = [...vendors.values()][0]?.[0] as CoverageRun;
      return {
        dataset: first.dataset,
        scenario: first.scenario,
        results: [...vendors.entries()]
          .sort(([a], [b]) => a.localeCompare(b, "en"))
          .map(([vendor, rs]) => {
            const scores = rs.map((r) => r.score).filter((s): s is number => s !== null);
            return {
              vendor,
              runs: rs.length,
              score: scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : null,
              costUsd: rs.reduce((sum, r) => sum + (r.costUsd ?? 0), 0),
              batchId: (rs[0] as CoverageRun).batchId,
              startedAt: (rs[0] as CoverageRun).batchStartedAt,
            };
          }),
      };
    });

  const graders = new Map(
    scenarios.map((s) => [keyOf(s.dataset, s.scenario.name), positive(s.scenario.graders)]),
  );
  const nodes = ir.nodes.filter(
    (n) => RUN_COVERED_KINDS.includes(n.kind) && (n.layer === "project" || n.layer === "local"),
  );
  const components = nodes.map((n): ComponentCoverage => {
    const expectedBy = [...graders.entries()]
      .filter(([, gs]) => gs.some((g) => expects(g, n)))
      .map(([key]) => key)
      .sort((a, b) => a.localeCompare(b, "en"));
    const cells: CoverageCell[] = [];
    let expectedRuns = 0;
    let expectedFired = 0;
    let unexpectedFired = 0;
    const keys = new Set([...byScenario.keys(), ...expectedBy]);
    for (const key of [...keys].sort((a, b) => a.localeCompare(b, "en"))) {
      const rs = byScenario.get(key)?.get(n.vendor) ?? [];
      const expected = expectedBy.includes(key);
      if (rs.length === 0 && !expected) continue;
      const hits = rs.filter((r) => fired(n, ir, r.events)).length;
      cells.push({ scenario: key, runs: rs.length, fired: hits, expected });
      if (expected) {
        expectedRuns += rs.length;
        expectedFired += hits;
      } else unexpectedFired += hits;
    }
    const outcome: CoverageOutcome =
      expectedRuns > 0
        ? expectedFired === expectedRuns
          ? "expected-fired"
          : "expected-missed"
        : unexpectedFired > 0
          ? "unexpected"
          : "untested";
    return {
      nodeId: n.id,
      vendor: n.vendor,
      kind: n.kind,
      name: n.name,
      layer: n.layer,
      source: n.source,
      expectedBy,
      expectedRuns,
      expectedFired,
      unexpectedFired,
      outcome,
      cells,
    };
  });

  const ran = new Set(byScenario.keys());
  return {
    runs: used.length,
    vendors: [...new Set(used.map((r) => r.vendor))].sort(),
    scenarios: scenarioList,
    notRun: [...graders.keys()].filter((k) => !ran.has(k)).sort((a, b) => a.localeCompare(b, "en")),
    components,
  };
}
