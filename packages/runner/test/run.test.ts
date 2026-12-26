import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Driver,
  estimateCost,
  executePlan,
  type FakeScript,
  fakeDriver,
  type LoadedScenario,
  loadDataset,
  planRuns,
  prepareWorkspace,
  summarize,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tmp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

function repo(files: Record<string, string>): string {
  const root = tmp("dz-runner-");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const SCENARIO = `prompt: Review src/api and write a report
runs: 3
max_cost_usd: 0.25
fixture: fixtures/bug
expect:
  - skill_invoked: security-checklist
  - tool_order: { before: "Bash(npm test *)", after: Edit }
  - file_exists: out/report.md
  - regex: { pattern: verdict, target: { source: file, path: out/report.md } }
  - regex: merge
`;

async function scenarios(root: string): Promise<LoadedScenario[]> {
  const { scenarios, diagnostics } = await loadDataset(root);
  expect(diagnostics).toEqual([]);
  return scenarios;
}

const good: FakeScript = {
  costUsd: 0.05,
  actions: [
    { skill: "security-checklist" },
    { tool: "Bash", input: { command: "npm test -- api" } },
    { tool: "Edit", input: { file_path: "src/api/users.ts" } },
    { write: "out/report.md", text: "verdict: merge" },
    { reply: "Safe to merge." },
  ],
};
const bad: FakeScript = {
  costUsd: 0.05,
  actions: [{ tool: "Edit", input: { file_path: "src/api/users.ts" } }, { reply: "Done." }],
};

describe("workspace", () => {
  it("copies the working tree without version control and dependencies, fixture on top", async () => {
    const root = repo({
      "src/a.ts": "a",
      "src/b.ts": "b",
      "fixtures/bug/src/a.ts": "patched",
      ".git/HEAD": "ref",
      "node_modules/x/index.js": "x",
      ".daedalyze/proposals/p.yaml": "secret prompts",
    });
    const ws = await prepareWorkspace(root, { fixture: "fixtures/bug", base: tmp("dz-ws-") });
    expect(readFileSync(join(ws.dir, "src/a.ts"), "utf8")).toBe("patched");
    expect(existsSync(join(ws.dir, ".git"))).toBe(false);
    expect(existsSync(join(ws.dir, "node_modules"))).toBe(false);
    expect(existsSync(join(ws.dir, ".daedalyze/proposals"))).toBe(false);
    writeFileSync(join(ws.dir, "new.txt"), "n");
    writeFileSync(join(ws.dir, "src/a.ts"), "edited");
    expect(await ws.createdFiles()).toEqual(["new.txt"]);
    expect(await ws.changedFiles()).toEqual(["new.txt", "src/a.ts"]);
    expect(await ws.readFile("new.txt")).toBe("n");
    expect(await ws.readFile("../outside")).toBeNull();
    // At the start of the run: with the fixture, and with what was edited before it.
    expect(await ws.startText("src/a.ts")).toBe("patched");
    expect(await ws.startText("new.txt")).toBeNull();
    await ws.settle();
    writeFileSync(join(ws.dir, "src/a.ts"), "edited by the agent");
    expect(await ws.startText("src/a.ts")).toBe("edited");
    // The user goes on working: then the original is no longer what was copied.
    expect(await ws.startText("src/b.ts")).toBe("b");
    writeFileSync(join(root, "src/b.ts"), "b, and more");
    expect(await ws.startText("src/b.ts")).toBeNull();
    await ws.dispose();
    expect(existsSync(ws.dir)).toBe(false);
    expect(readFileSync(join(root, "src/a.ts"), "utf8")).toBe("a");
  });
});

describe("plan and estimate", () => {
  it("plans runs per scenario and vendor, skipping vendors the repository lacks", async () => {
    const root = repo({
      ".daedalyze/scenarios/a.yaml": "prompt: a\nruns: 2\nexpect: [{ skill_invoked: x }]\n",
      ".daedalyze/scenarios/b.yaml":
        "prompt: b\nvendors: [codex, opencode]\nmax_cost_usd: 1\nexpect: [{ skill_invoked: x }]\n",
    });
    const all = await scenarios(root);
    const plan = planRuns(all, { vendors: ["claude-code", "codex"] });
    expect(plan.runs.map((r) => `${r.scenario.scenario.name}/${r.vendor}/${r.index}`)).toEqual([
      "a/claude-code/1",
      "a/claude-code/2",
      "a/codex/1",
      "a/codex/2",
      "b/codex/1",
      "b/codex/2",
      "b/codex/3",
    ]);
    expect(plan.skipped).toEqual([
      { scenario: "b", vendor: "opencode", reason: "no harness of this vendor in the repository" },
    ]);
    expect(
      planRuns(all, { vendors: ["claude-code", "codex"], only: ["codex"], runs: 1 }).runs,
    ).toHaveLength(2);

    expect(estimateCost(plan)).toEqual({
      expected: null,
      fromVendorAverage: 0,
      unknown: 7,
      ceiling: null,
    });
    const history = {
      average: (v: string, s: string) => (v === "codex" && s === "b" ? 0.2 : undefined),
      vendorAverage: (v: string) => (v === "codex" ? 0.1 : v === "claude-code" ? 0.3 : undefined),
    };
    const e = estimateCost(plan, history);
    expect(e.expected).toBeCloseTo(2 * 0.3 + 2 * 0.1 + 3 * 0.2);
    expect(e).toMatchObject({ fromVendorAverage: 4, unknown: 0, ceiling: null });
  });
});

describe("execution", () => {
  const files = {
    ".daedalyze/scenarios/review.yaml": SCENARIO,
    "fixtures/bug/src/api/users.ts": "bug",
    "src/api/users.ts": "ok",
  };

  it("runs in copies, grades with full evidence, and scores per scenario", async () => {
    const root = repo(files);
    const work = tmp("dz-work-");
    const seen: string[] = [];
    const driver = fakeDriver("claude-code", (request, call) => {
      seen.push(readFileSync(join(request.workdir, "src/api/users.ts"), "utf8"));
      return call === 2 ? bad : good;
    });
    const plan = planRuns(await scenarios(root), { vendors: ["claude-code"] });
    const done: string[] = [];
    const batch = await executePlan(plan, {
      root,
      drivers: { "claude-code": driver },
      workBase: work,
      onRun: (r, n, total) => done.push(`${n}/${total} ${r.score?.toFixed(2)}`),
    });
    // Every run saw the fixture, and the original stayed as it was.
    expect(seen).toEqual(["bug", "bug", "bug"]);
    expect(readFileSync(join(root, "src/api/users.ts"), "utf8")).toBe("ok");
    expect(existsSync(join(root, "out"))).toBe(false);
    expect(done).toEqual(["1/3 1.00", "2/3 0.00", "3/3 1.00"]);
    expect(batch).toMatchObject({ status: "completed", costUsd: 0.15000000000000002 });
    const first = batch.records[0];
    expect(first?.results.map((r) => [r.label, r.verdict])).toEqual([
      ["skill_invoked security-checklist", "pass"],
      ["tool_order Bash(npm test *) before Edit", "pass"],
      ["file_exists out/report.md", "pass"],
      ["regex /verdict/", "pass"],
      ["regex /merge/", "pass"],
    ]);
    const [summary] = summarize(batch.records, 0.6);
    expect(summary).toMatchObject({
      scenario: "review",
      vendor: "claude-code",
      runs: 3,
      ran: 3,
      passed: true,
    });
    expect(summary?.score).toBeCloseTo(2 / 3);
    expect(summary?.graders[0]).toEqual({
      label: "skill_invoked security-checklist",
      type: "skill_invoked",
      pass: 2,
      fail: 1,
      unknown: 0,
    });
    expect(summarize(batch.records)[0]?.passed).toBe(false);
    // The working copies are gone.
    expect(readdirSync(work)).toEqual([]);
  });

  it("stops starting runs at the scenario's max_cost_usd and at --max-cost", async () => {
    const root = repo(files);
    const expensive = fakeDriver("claude-code", () => ({ ...good, costUsd: 0.2 }));
    const plan = planRuns(await scenarios(root), { vendors: ["claude-code"] });
    const work = tmp("dz-work-");
    const capped = await executePlan(plan, {
      root,
      drivers: { "claude-code": expensive },
      workBase: work,
    });
    // 0.2 spent, then 0.4 ≥ 0.25: the third run is skipped.
    expect(capped.records.map((r) => r.status)).toEqual(["completed", "completed", "skipped"]);
    expect(capped).toMatchObject({
      status: "partial",
      stopped: "scenario review reached max_cost_usd $0.25",
    });
    const batchCap = await executePlan(plan, {
      root,
      drivers: { "claude-code": expensive },
      workBase: work,
      maxCostUsd: 0.1,
    });
    expect(batchCap.records.map((r) => r.status)).toEqual(["completed", "skipped", "skipped"]);
    expect(batchCap.stopped).toBe("the batch reached --max-cost $0.1");
    expect(summarize(batchCap.records)[0]).toMatchObject({ runs: 3, ran: 1 });
  });

  it("hands each run what is left of the cost limits and binds at the CLI's working dir", async () => {
    const root = repo(files);
    const caps: (number | undefined)[] = [];
    const inner = fakeDriver("claude-code", () => ({ ...good, costUsd: 0.1 }));
    const boxed: Driver = async (request) => {
      caps.push(request.maxCostUsd);
      return { ...(await inner(request)), workdir: "/work" };
    };
    const plan = planRuns(await scenarios(root), { vendors: ["claude-code"] });
    const roots: string[] = [];
    await executePlan(plan, {
      root,
      drivers: { "claude-code": boxed },
      workBase: tmp("dz-work-"),
      maxCostUsd: 1,
      bind: (events, workdir) => {
        roots.push(workdir);
        return events;
      },
    });
    // Scenario cap 0.25 is tighter than the batch's 1: 0.25, 0.15, 0.05 left.
    expect(caps.map((c) => Number(c?.toFixed(2)))).toEqual([0.25, 0.15, 0.05]);
    expect(roots).toEqual(["/work", "/work", "/work"]);
  });

  it("records a driver failure as a run that scored 0, and a timeout", async () => {
    const root = repo({
      ".daedalyze/scenarios/s.yaml":
        "prompt: p\nruns: 1\ntimeout_seconds: 1\nexpect: [{ skill_invoked: x }]\n",
    });
    const failing: Driver = async () => {
      throw new Error("CLI not found");
    };
    const slow: Driver = (request) =>
      new Promise((_, reject) =>
        request.signal?.addEventListener("abort", () => reject(new Error("killed"))),
      );
    const plan = planRuns(await scenarios(root), { vendors: ["a", "b", "c"] });
    const batch = await executePlan(plan, {
      root,
      drivers: { a: failing, b: slow },
      workBase: tmp("dz-work-"),
      parallel: 3,
    });
    expect(batch.records.map((r) => [r.vendor, r.status, r.score, r.error])).toEqual([
      ["a", "error", 0, "CLI not found"],
      ["b", "timeout", 0, "killed"],
      ["c", "skipped", null, "no driver for c"],
    ]);
  });

  describe("a lost connection", () => {
    const LOST = "API Error: Can't reach the API server — check your internet or DNS (EAI_AGAIN)";
    /** One run whose first `lost` attempts end with `error`, at $0.02 each. */
    const batch = async (lost: number, error = LOST, more: object = {}) => {
      const root = repo({
        ".daedalyze/scenarios/s.yaml": "prompt: p\nruns: 1\nexpect: [{ skill_invoked: x }]\n",
      });
      const inner = fakeDriver("a", () => ({ costUsd: 0.02, actions: [{ skill: "x" }] }));
      let calls = 0;
      const driver: Driver = async (request) => {
        const outcome = await inner(request);
        calls += 1;
        return calls <= lost ? { ...outcome, status: "error", error } : outcome;
      };
      const ended = await executePlan(planRuns(await scenarios(root), { vendors: ["a"] }), {
        root,
        drivers: { a: driver },
        workBase: tmp("dz-work-"),
        ...more,
      });
      return { ...ended, run: ended.records[0], calls };
    };

    it("starts the run once more and counts the cost of both", async () => {
      const { run, calls, costUsd } = await batch(1);
      expect(calls).toBe(2);
      expect(run).toMatchObject({ status: "completed", score: 1, retried: LOST });
      expect(run?.error).toBeUndefined();
      expect(run?.costUsd).toBeCloseTo(0.04);
      expect(costUsd).toBeCloseTo(0.04);
    });

    it("gives up after the second one", async () => {
      const { run, calls } = await batch(5);
      expect(calls).toBe(2);
      expect(run).toMatchObject({ status: "error", score: 0, error: LOST, retried: LOST });
    });

    it("does not repeat what the network is not to blame for, or what the limit forbids", async () => {
      expect((await batch(1, "Quota exceeded")).calls).toBe(1);
      expect((await batch(1, "Credit balance is too low")).calls).toBe(1);
      const limited = await batch(1, LOST, { maxCostUsd: 0.02 });
      expect(limited.calls).toBe(1);
      expect(limited.run).toMatchObject({ status: "error", error: LOST });
      expect(limited.run?.retried).toBeUndefined();
    });
  });

  it("scores a run that ends on an API error 0 and keeps its verdicts", async () => {
    const root = repo({
      ".daedalyze/scenarios/s.yaml":
        "prompt: p\nruns: 1\nexpect: [{ not: { tool_used: Edit } }, { skill_invoked: x }]\n",
    });
    const inner = fakeDriver("a", () => ({ actions: [{ reply: "partial" }] }));
    const quota: Driver = async (request) => ({
      ...(await inner(request)),
      status: "error",
      error: "Quota exceeded",
    });
    const batch = await executePlan(planRuns(await scenarios(root), { vendors: ["a"] }), {
      root,
      drivers: { a: quota },
      workBase: tmp("dz-work-"),
    });
    const [run] = batch.records;
    expect(run).toMatchObject({ status: "error", score: 0, error: "Quota exceeded" });
    expect(run?.results.map((r) => r.verdict)).toEqual(["pass", "fail"]);
  });

  it("leaves a run cut off at its cost limit unscored and marks the batch partial", async () => {
    const root = repo({
      ".daedalyze/scenarios/s.yaml": "prompt: p\nruns: 2\nexpect: [{ skill_invoked: x }]\n",
    });
    const inner = fakeDriver("a", () => ({ costUsd: 0.02, actions: [{ skill: "x" }] }));
    let calls = 0;
    const capped: Driver = async (request) => {
      const outcome = await inner(request);
      calls += 1;
      return calls === 2 ? { ...outcome, status: "budget" } : outcome;
    };
    const batch = await executePlan(planRuns(await scenarios(root), { vendors: ["a"] }), {
      root,
      drivers: { a: capped },
      workBase: tmp("dz-work-"),
      maxCostUsd: 1,
    });
    expect(batch.records.map((r) => [r.status, r.score])).toEqual([
      ["completed", 1],
      ["budget", null],
    ]);
    expect(batch).toMatchObject({ status: "partial", stopped: "the batch reached --max-cost $1" });
    expect(summarize(batch.records)[0]).toMatchObject({ runs: 2, ran: 2, score: 1 });
  });

  it("grades changed_files over the files a run created or edited", async () => {
    const root = repo({
      "src/api/users.ts": "export const users = [];\n",
      ".daedalyze/scenarios/s.yaml": [
        "prompt: p",
        "runs: 1",
        "expect:",
        "  - regex: { pattern: problem\\+json, target: changed_files }",
        "  - regex: { pattern: problem\\+json, target: files, match: not_contains }",
        "",
      ].join("\n"),
    });
    const driver = fakeDriver("a", () => ({
      actions: [
        {
          write: "src/api/users.ts",
          text: 'headers: { "content-type": "application/problem+json" }',
        },
      ],
    }));
    const batch = await executePlan(planRuns(await scenarios(root), { vendors: ["a"] }), {
      root,
      drivers: { a: driver },
      workBase: tmp("dz-work-"),
    });
    expect(batch.records[0]?.results.map((r) => [r.verdict, r.detail])).toEqual([
      ["pass", "1 match"],
      ["pass", "0 matches"],
    ]);
  });

  it("stops on abort: the run in flight is cut off, the rest never start", async () => {
    const root = repo(files);
    const controller = new AbortController();
    const driver = fakeDriver("claude-code", () => {
      controller.abort();
      return good;
    });
    const plan = planRuns(await scenarios(root), { vendors: ["claude-code"] });
    const batch = await executePlan(plan, {
      root,
      drivers: { "claude-code": driver },
      workBase: tmp("dz-work-"),
      signal: controller.signal,
    });
    expect(batch.records.map((r) => [r.status, r.error])).toEqual([
      ["error", "stopped"],
      ["skipped", "stopped"],
      ["skipped", "stopped"],
    ]);
    expect(batch.stopped).toBe("stopped");
    // Cut off by the user, not failed by the harness.
    expect(batch.records[0]).toMatchObject({ score: null, failed: 0, results: [] });
    expect(summarize(batch.records)[0]).toMatchObject({ ran: 1, score: null, graders: [] });
  });
});
