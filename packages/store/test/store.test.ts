import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { type RunInput, RunStore, TraceStore } from "../src/index.ts";

const base = {
  sessionId: "s1",
  agentPath: ["main"],
  vendor: "v",
  origin: "observed" as const,
  refs: [],
};
const events: TraceEvent[] = [
  {
    ...base,
    ts: "2026-12-01T10:00:00Z",
    type: "session.start",
    from: "log",
    model: "m",
    vendorVersion: "2.1",
  },
  { ...base, ts: "2026-12-01T10:00:01Z", type: "tool.call", callId: "c1", tool: "Read" },
  { ...base, ts: "2026-12-01T10:00:02Z", type: "skill.invoked", skill: "review" },
];
const sources = [{ path: "/logs/s1.jsonl", size: 10, mtimeMs: 1 }];
const tmp = mkdtempSync(join(tmpdir(), "dz-store-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("TraceStore", () => {
  it("stores sessions and returns events in order, filtered by type", async () => {
    const store = await TraceStore.open(":memory:");
    store.putSession({ vendor: "v", sessionId: "s1", cwd: "C:\\repo\\api\\", sources, events });
    const [session] = store.sessions();
    expect(session).toMatchObject({
      sessionId: "s1",
      cwd: "C:/repo/api",
      model: "m",
      vendorVersion: "2.1",
      startedAt: "2026-12-01T10:00:00Z",
      endedAt: "2026-12-01T10:00:02Z",
      events: 3,
    });
    expect(store.events("v", "s1").map((e) => e.type)).toEqual([
      "session.start",
      "tool.call",
      "skill.invoked",
    ]);
    expect(store.events("v", "s1", { types: ["skill.invoked"] })).toHaveLength(1);
    store.close();
  });

  it("replaces a session on re-import and knows when the sources are unchanged", async () => {
    const store = await TraceStore.open(":memory:");
    store.putSession({ vendor: "v", sessionId: "s1", sources, events });
    expect(store.isCurrent("v", "s1", sources)).toBe(true);
    expect(store.isCurrent("v", "s1", [{ path: "/logs/s1.jsonl", size: 11, mtimeMs: 1 }])).toBe(
      false,
    );
    expect(store.isCurrent("v", "other", sources)).toBe(false);
    // A newer importer re-imports unchanged logs.
    expect(store.isCurrent("v", "s1", sources, "2")).toBe(false);
    store.putSession({ vendor: "v", sessionId: "s1", sources, importer: "2", events });
    expect(store.isCurrent("v", "s1", sources, "2")).toBe(true);
    expect(store.isCurrent("v", "s1", sources, "3")).toBe(false);
    store.putSession({ vendor: "v", sessionId: "s1", sources, events: events.slice(0, 1) });
    expect(store.events("v", "s1")).toHaveLength(1);
    expect(store.sessions()).toHaveLength(1);
  });

  it("filters sessions by vendor and directory", async () => {
    const store = await TraceStore.open(":memory:");
    store.putSession({ vendor: "v", sessionId: "a", cwd: "/r/app", sources, events: [] });
    store.putSession({ vendor: "v", sessionId: "b", cwd: "/r/app/sub", sources, events: [] });
    store.putSession({ vendor: "v", sessionId: "c", cwd: "/r/apple", sources, events: [] });
    store.putSession({ vendor: "w", sessionId: "d", cwd: "/r/app", sources, events: [] });
    expect(
      store
        .sessions({ under: "/r/app" })
        .map((s) => s.sessionId)
        .sort(),
    ).toEqual(["a", "b", "d"]);
    expect(
      store
        .sessions({ under: "/r/app", vendor: "v" })
        .map((s) => s.sessionId)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(store.deleteSessions({ vendor: "w" })).toBe(1);
    expect(store.sessions()).toHaveLength(3);
  });

  it("rejects events that do not match the schema and keeps the old data", async () => {
    const store = await TraceStore.open(":memory:");
    store.putSession({ vendor: "v", sessionId: "s1", sources, events });
    const bad = { ...base, ts: "x", type: "tool.call" } as unknown as TraceEvent;
    expect(() =>
      store.putSession({ vendor: "v", sessionId: "s1", sources, events: [bad] }),
    ).toThrow();
    expect(store.events("v", "s1")).toHaveLength(3);
  });

  it("persists to a file", async () => {
    const file = join(tmp, "nested/store.sqlite");
    const first = await TraceStore.open(file);
    first.putSession({ vendor: "v", sessionId: "s1", sources, events });
    first.close();
    const second = await TraceStore.open(file);
    expect(second.sessions()).toHaveLength(1);
    second.close();
  });
});

describe("run store", () => {
  const event = (runId: string): TraceEvent =>
    ({
      type: "session.start",
      ts: "2026-01-01T00:00:00.000Z",
      sessionId: runId,
      agentPath: ["main"],
      vendor: "claude-code",
      origin: "observed",
      refs: [],
      from: "run",
    }) as TraceEvent;
  const run = (runId: string, scenario: string, costUsd?: number): RunInput => ({
    runId,
    batchId: "b1",
    scenario,
    dataset: "default",
    file: `.daedalyze/scenarios/${scenario}.yaml`,
    vendor: "claude-code",
    index: 1,
    status: "completed",
    startedAt: "2026-01-01T00:00:00.000Z",
    durationMs: 1200,
    ...(costUsd !== undefined ? { costUsd } : {}),
    score: 0.5,
    passed: 1,
    failed: 1,
    unknown: 0,
    results: [{ label: "skill_invoked x", verdict: "pass" }],
    events: [event(runId)],
  });

  it("keeps batches, runs and their events, and averages costs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-runs-"));
    try {
      const file = join(dir, "runs.sqlite");
      const store = await RunStore.open(file);
      store.putBatch(
        {
          batchId: "b1",
          root: "C:\\work\\repo\\",
          startedAt: "2026-01-01T00:00:00.000Z",
          endedAt: "2026-01-01T00:01:00.000Z",
          status: "partial",
          stopped: "limit",
          costUsd: 0.3,
          options: { threshold: 1 },
        },
        [
          run("r1", "a", 0.1),
          run("r2", "a", 0.2),
          run("r3", "b"),
          // The judge is paid for as well.
          { ...run("r4", "judged", 0.1), judgeCostUsd: 0.05 },
        ],
      );
      store.close();
      // Reopened: results survive; they are not a cache.
      const again = await RunStore.open(file);
      const [batch] = again.batches("C:/work/repo");
      expect(batch).toMatchObject({ batchId: "b1", status: "partial", stopped: "limit", runs: 4 });
      expect(again.runs("b1").map((r) => [r.runId, r.costUsd ?? null, r.results])).toEqual([
        ["r1", 0.1, [{ label: "skill_invoked x", verdict: "pass" }]],
        ["r2", 0.2, [{ label: "skill_invoked x", verdict: "pass" }]],
        ["r3", null, [{ label: "skill_invoked x", verdict: "pass" }]],
        ["r4", 0.1, [{ label: "skill_invoked x", verdict: "pass" }]],
      ]);
      expect(again.runEvents("r2")).toEqual([event("r2")]);
      expect(again.averageCost("claude-code", "a")).toBeCloseTo(0.15);
      expect(again.averageCost("claude-code", "b")).toBeUndefined();
      expect(again.averageCost("claude-code")).toBeCloseTo(0.15);
      expect(again.averageCost("claude-code", "judged")).toBeCloseTo(0.15);
      expect(again.averageCost("codex")).toBeUndefined();
      again.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("tells a cost that is not known from no cost, also in an older database", async () => {
    const store = await RunStore.open(":memory:");
    const batch = (batchId: string) => ({
      batchId,
      root: "/w/repo",
      startedAt: "2026-01-01T00:00:00Z",
      endedAt: "2026-01-01T00:00:00Z",
      status: "completed" as const,
      costUsd: 0.3,
      options: {},
    });
    store.putBatch(batch("b1"), [
      run("r1", "a", 0.2),
      // A second try after one whose cost was lost.
      { ...run("r2", "a", 0.1), costUnknown: true },
      { ...run("r3", "a"), status: "timeout", costUnknown: true },
      { ...run("r4", "a"), status: "error", error: "no image" },
      { ...run("r5", "a"), status: "skipped" },
    ]);
    const unknown = () => store.runs("b1").flatMap((r) => (r.costUnknown ? [r.runId] : []));
    expect(store.batches("/w/repo")[0]).toMatchObject({ runs: 5, unpriced: 2 });
    expect(unknown()).toEqual(["r2", "r3"]);
    expect(store.baselineRuns("/w/repo").filter((r) => r.costUnknown)).toHaveLength(2);
    // A lower bound is no cost to learn from.
    expect(store.averageCost("claude-code", "a")).toBeCloseTo(0.2);
    // As stored before version 6.
    (store as unknown as { db: { exec(sql: string): void } }).db.exec(
      "UPDATE runs SET cost_unknown = NULL",
    );
    expect(unknown()).toEqual(["r3"]);
    store.close();
  });

  it("adds the newer columns to an older database and keeps rule results and arms", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dz-runs-"));
    try {
      const file = join(dir, "runs.sqlite");
      // A version 1 database: runs without judge_cost_usd and rules.
      const { DatabaseSync } = await import("node:sqlite");
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE runs (run_id TEXT PRIMARY KEY, batch_id TEXT NOT NULL,
        scenario TEXT NOT NULL, dataset TEXT NOT NULL, file TEXT NOT NULL, vendor TEXT NOT NULL,
        idx INTEGER NOT NULL, status TEXT NOT NULL, error TEXT, started_at TEXT NOT NULL,
        duration_ms INTEGER NOT NULL, cost_usd REAL, score REAL, passed REAL NOT NULL,
        failed REAL NOT NULL, unknown REAL NOT NULL, results TEXT NOT NULL);
        PRAGMA user_version = 1;`);
      old.close();
      const store = await RunStore.open(file);
      const batch = (batchId: string, startedAt: string) => ({
        batchId,
        root: "/w/repo",
        startedAt,
        endedAt: startedAt,
        status: "completed" as const,
        costUsd: 0,
        options: {},
      });
      const rules = [{ rule: "r1", loaded: true, how: "x", checks: [] }];
      try {
        store.putBatch(batch("b1", "2026-01-01T00:00:00Z"), [
          { ...run("r1", "a"), judgeCostUsd: 0.004, rules },
          { ...run("r2", "a"), batchId: "b1" },
        ]);
        store.putBatch(batch("b2", "2026-01-02T00:00:00Z"), [
          {
            ...run("r3", "a"),
            batchId: "b2",
            rules: [],
            ablated: "cc:skill:deploy",
            blocked: ["registry.npmjs.org:443"],
          },
        ]);
        expect(store.runs("b1")[0]).toMatchObject({ judgeCostUsd: 0.004, rules });
        expect(store.runs("b1")[1]).not.toHaveProperty("rules");
        expect(store.ruleRuns("/w/repo").map((r) => r.rules)).toEqual([[], rules]);
        expect(store.ruleRuns("/w/repo").map((r) => r.ablated)).toEqual([
          "cc:skill:deploy",
          undefined,
        ]);
        expect(store.runs("b2")[0]).toMatchObject({
          ablated: "cc:skill:deploy",
          blocked: ["registry.npmjs.org:443"],
        });
        expect(store.runs("b1")[0]).not.toHaveProperty("ablated");
        expect(store.runs("b1")[0]).not.toHaveProperty("blocked");
        expect(store.ruleRuns("/w/repo", 1).map((r) => r.rules)).toEqual([[]]);
        // A run of an older version has no model; the cost of a model counts its own runs only.
        store.putBatch(batch("b3", "2026-01-03T00:00:00Z"), [
          { ...run("r4", "a", 0.5), batchId: "b3", model: "m2" },
        ]);
        expect(store.runs("b3")[0]).toMatchObject({ model: "m2" });
        expect(store.runs("b1")[0]).not.toHaveProperty("model");
        expect(store.averageCost("claude-code", "a", "m2")).toBeCloseTo(0.5);
        expect(store.averageCost("claude-code", "a", "m1")).toBeUndefined();
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
