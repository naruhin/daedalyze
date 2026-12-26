import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode, type TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  type CoverageRun,
  type LoadedScenario,
  normalizeScenario,
  runCoverage,
  Scenario,
} from "../src/index.ts";

const node = (n: Record<string, unknown>): IRNode =>
  ({
    vendor: "claude-code",
    layer: "project",
    source: { file: "x", range: [1, 1] },
    load: "on-invoke",
    raw: {},
    ...n,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code", "codex"],
  nodes: [
    node({ id: "cc:skill:deploy", kind: "skill", name: "deploy" }),
    node({ id: "cc:agent:reviewer", kind: "agent", name: "reviewer" }),
    node({ id: "cc:skill:docs", kind: "skill", name: "docs" }),
    node({ id: "cc:skill:unused", kind: "skill", name: "unused" }),
    node({ id: "cc:mcpServer:tracker", kind: "mcpServer", name: "tracker" }),
    node({
      id: "cc:tool:tracker:create",
      kind: "tool",
      name: "create",
      server: "cc:mcpServer:tracker",
    }),
    node({ id: "cx:skill:deploy", kind: "skill", name: "deploy", vendor: "codex" }),
    node({ id: "cc:skill:mine", kind: "skill", name: "mine", layer: "user" }),
  ],
  edges: [],
};

function scenario(name: string, expect: unknown[]): LoadedScenario {
  const parsed = Scenario.parse(normalizeScenario({ prompt: "p", expect }, name));
  return { dataset: "default", file: `${name}.yaml`, scenario: parsed } as LoadedScenario;
}

const event = (vendor: string, refs: string[]): TraceEvent =>
  ({
    type: "skill.invoked",
    vendor,
    sessionId: "s",
    ts: "2026-01-01T00:00:00Z",
    agentPath: [],
    skill: "x",
    refs,
  }) as unknown as TraceEvent;

let n = 0;
const run = (
  scenario: string,
  vendor: string,
  refs: string[],
  extra: Partial<CoverageRun> = {},
): CoverageRun => ({
  runId: `r${++n}`,
  batchId: "b2",
  batchStartedAt: "2026-01-02",
  dataset: "default",
  scenario,
  vendor,
  status: "completed",
  score: 1,
  events: [event(vendor, refs)],
  ...extra,
});

describe("coverage over runs", () => {
  it("sorts components into the four outcomes, from the newest batch of each scenario", () => {
    const scenarios = [
      scenario("ship", [{ skill_invoked: "deploy" }, { tool_used: "mcp__tracker__create" }]),
      scenario("review", [{ agent_spawned: "reviewer" }, { not: { skill_invoked: "docs" } }]),
      scenario("never", [{ skill_invoked: "deploy" }]),
    ];
    const report = runCoverage(IR, scenarios, [
      run("ship", "claude-code", ["cc:skill:deploy", "cc:tool:tracker:create"]),
      run("ship", "claude-code", ["cc:skill:deploy"]),
      // An older batch of the same scenario is ignored.
      run("ship", "claude-code", [], { batchId: "b1", batchStartedAt: "2026-01-01", score: 0 }),
      run("review", "claude-code", ["cc:skill:docs"], { score: 0.5 }),
      run("ship", "codex", [], { score: 0 }),
    ]);
    const outcome = Object.fromEntries(report.components.map((c) => [c.nodeId, c.outcome]));
    expect(outcome).toEqual({
      "cc:skill:deploy": "expected-fired",
      "cc:agent:reviewer": "expected-missed",
      // Expected not to fire (inside `not`): not an expectation.
      "cc:skill:docs": "unexpected",
      "cc:skill:unused": "untested",
      "cc:mcpServer:tracker": "expected-missed",
      "cx:skill:deploy": "expected-missed",
    });
    const deploy = report.components.find((c) => c.nodeId === "cc:skill:deploy");
    expect(deploy).toMatchObject({
      expectedBy: ["default/never", "default/ship"],
      expectedRuns: 2,
      expectedFired: 2,
      cells: [
        { scenario: "default/never", runs: 0, fired: 0, expected: true },
        { scenario: "default/review", runs: 1, fired: 0, expected: false },
        { scenario: "default/ship", runs: 2, fired: 2, expected: true },
      ],
    });
    expect(report.components.find((c) => c.nodeId === "cc:mcpServer:tracker")).toMatchObject({
      expectedRuns: 2,
      expectedFired: 1,
    });
    expect(report.runs).toBe(4);
    expect(report.vendors).toEqual(["claude-code", "codex"]);
    expect(report.notRun).toEqual(["default/never"]);
    expect(report.scenarios.find((s) => s.scenario === "ship")?.results).toMatchObject([
      { vendor: "claude-code", runs: 2, score: 1 },
      { vendor: "codex", runs: 1, score: 0 },
    ]);
  });

  it("keeps the result before a batch that did not get to the scenario", () => {
    const before = { batchId: "b1", batchStartedAt: "2026-01-01" };
    const report = runCoverage(
      IR,
      [
        scenario("ship", [{ skill_invoked: "deploy" }]),
        scenario("review", [{ skill_invoked: "docs" }]),
      ],
      [
        run("ship", "claude-code", [], { status: "error", error: "stopped", score: null }),
        run("ship", "claude-code", ["cc:skill:deploy"], before),
        run("review", "claude-code", [], { status: "skipped", score: null }),
        run("review", "claude-code", [], { ...before, score: 0.5 }),
      ],
    );
    expect(report.scenarios.map((s) => [s.scenario, s.results[0]?.score])).toEqual([
      ["review", 0.5],
      ["ship", 1],
    ]);
    expect(report.notRun).toEqual([]);
  });
});
