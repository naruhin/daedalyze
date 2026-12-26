import { describe, expect, it } from "vitest";
import { compareBatches, type RepeatRun, sharesScenarios } from "../src/repeat.ts";

const run = (
  scenario: string,
  score: number | null,
  extra: Partial<RepeatRun> = {},
): RepeatRun => ({
  dataset: "default",
  scenario,
  vendor: "claude-code",
  status: score === null ? "error" : "completed",
  score,
  ...extra,
});

describe("compareBatches", () => {
  it("compares mean scores per scenario, vendor and arm against the tolerance", () => {
    const a = [
      run("review", 1),
      run("review", 0.5),
      run("commit", 1),
      run("commit", 1),
      run("commit", 1, { ablated: "rule-x" }),
      run("old", 1),
    ];
    const b = [
      run("review", 0.5),
      run("review", 0.5),
      run("commit", 0),
      run("commit", 1),
      run("commit", 1, { ablated: "rule-x" }),
      run("new", null),
      run("new", 1, { status: "skipped" }),
    ];
    const report = compareBatches(a, b, 0.25);
    const row = (scenario: string, ablated?: string) =>
      report.rows.find((r) => r.scenario === scenario && r.ablated === ablated);
    expect(row("review")).toMatchObject({
      a: { runs: 2, scored: 2, score: 0.75, min: 0.5, max: 1 },
      b: { score: 0.5, min: 0.5, max: 0.5 },
      delta: -0.25,
      within: true,
    });
    expect(row("commit")).toMatchObject({ delta: -0.5, within: false });
    expect(row("commit", "rule-x")).toMatchObject({ delta: 0, within: true });
    expect(row("old")).toMatchObject({ b: null, delta: null, within: null });
    expect(row("new")).toMatchObject({
      a: null,
      b: { runs: 1, scored: 0, score: null },
      within: null,
    });
    expect(report).toMatchObject({ compared: 3, outside: 1, maxDelta: 0.5, tolerance: 0.25 });
  });

  it("tells whether two batches ran a common scenario", () => {
    expect(sharesScenarios([run("a", 1)], [run("a", 0)])).toBe(true);
    expect(sharesScenarios([run("a", 1)], [run("a", 0, { vendor: "codex" })])).toBe(false);
    expect(sharesScenarios([run("a", 1)], [run("a", 0, { ablated: "x" })])).toBe(false);
    expect(sharesScenarios([run("a", 1)], [run("a", 0, { model: "m" })])).toBe(false);
  });
});
