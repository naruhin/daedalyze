import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ModelCall } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import {
  executePlan,
  fakeDriver,
  Grader,
  gradeRun,
  JUDGE_MAX_CHARS,
  type Judge,
  judgeOne,
  judgeRun,
  llmGraders,
  loadDataset,
  planRuns,
  type RunEvidence,
  summarize,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A judge that answers from a list, in call order, and records the calls. */
function scripted(replies: (string | Error)[], costUsd = 0.01): Judge & { calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  return {
    model: "judge-model",
    calls,
    call: async (call) => {
      calls.push(call);
      const reply = replies[calls.length - 1] ?? replies.at(-1) ?? "";
      if (reply instanceof Error) throw Object.assign(reply, { costUsd });
      return { text: reply, costUsd };
    },
  };
}

const PASS = '{"verdict": "PASS", "reason": "The reply names the risk."}';
const FAIL = '{"verdict": "FAIL", "reason": "No risk is named."}';

const llm = (criteria: string): Extract<Grader, { type: "llm" }> => ({
  type: "llm",
  criteria,
  focus: "last_message",
  weight: 1,
});

const evidence = (lastMessage?: string): RunEvidence => ({
  events: [],
  ...(lastMessage !== undefined ? { lastMessage } : {}),
});

describe("llm graders", () => {
  it("finds them under not and in rule checks, once per criteria and focus", () => {
    const a = llm("names the risk");
    const graders: Grader[] = [
      a,
      { type: "not", weight: 1, grader: llm("names the risk") },
      { type: "rule", weight: 1, rule: "r1" },
      { type: "tool_used", weight: 1, tool: "Bash", min: 1 },
    ];
    const found = llmGraders(graders, (rule) =>
      rule === "r1" ? { check: llm("is polite") } : undefined,
    );
    expect(found.map((g) => g.criteria)).toEqual(["names the risk", "is polite"]);
  });
});

describe("judgeOne", () => {
  it("sees the reply and the changed files with focus: result", async () => {
    const g = Grader.parse({
      type: "llm",
      criteria: "PASS if there is a way back",
      focus: "result",
    });
    if (g.type !== "llm") throw new Error("not a judge");
    const judge = scripted([PASS, PASS]);
    const files = [{ path: "db/1.sql", text: "-- down: drop" }];
    const ev = { events: [], lastMessage: "Wrote db/1.sql.", changedFiles: files };
    expect((await judgeOne(g, ev, judge)).outcome.verdict).toBe("pass");
    expect(judge.calls[0]?.prompt).toContain(
      "=== final reply ===\nWrote db/1.sql.\n\n=== db/1.sql ===\n-- down: drop",
    );
    await judgeOne(g, { ...ev, changedFiles: [] }, scripted([PASS, PASS]));
    // Without one of the two it is not decided, and nothing is asked.
    const silent = scripted([]);
    for (const part of [{ lastMessage: "Done" }, { changedFiles: files }]) {
      expect((await judgeOne(g, { events: [], ...part }, silent)).outcome.verdict).toBe("unknown");
    }
    const long = (n: number) => ({ ...ev, changedFiles: [{ path: "a", text: "x".repeat(n) }] });
    expect((await judgeOne(g, long(20_000), scripted([PASS, PASS]))).outcome.verdict).toBe("pass");
    expect((await judgeOne(g, long(24_000), silent)).outcome.detail).toContain("at most 24000");
    expect(silent.calls).toHaveLength(0);
  });

  it("sees an edited file as a diff, where the whole of it would be too long", async () => {
    const g = Grader.parse({ type: "llm", criteria: "PASS if documented", focus: "result" });
    if (g.type !== "llm") throw new Error("not a judge");
    const rows = Array.from({ length: 2000 }, (_, i) => `line ${i} of a long page`);
    const before = `${rows.join("\n")}\n`;
    const text = before.replace("line 900 of a long page", "--x-frame-options");
    const ev = {
      events: [],
      lastMessage: "Done",
      changedFiles: [
        { path: "README.md", text, before },
        { path: "new.md", text: "all of it" },
      ],
    };
    const judge = scripted([PASS, PASS]);
    expect((await judgeOne(g, ev, judge)).outcome.verdict).toBe("pass");
    const prompt = judge.calls[0]?.prompt ?? "";
    expect(prompt).toContain('=== README.md (edited; a diff, "-" is before');
    expect(prompt).toContain("\n-line 900 of a long page\n+--x-frame-options\n");
    expect(prompt).toContain("line 892 of");
    expect(prompt).not.toContain("line 880 of");
    expect(prompt).toContain("=== new.md ===\nall of it");
    // A regex still looks at the whole text.
    const whole = { type: "regex", pattern: "line 1999 of", target: "result" };
    expect(gradeRun([Grader.parse(whole)], ev).score).toBe(1);
    // Written anew from end to end: the diff would be twice the text.
    const page = "y\n".repeat(6000);
    const anew = { ...ev, changedFiles: [{ path: "a.md", text: page, before }] };
    const second = scripted([PASS, PASS]);
    await judgeOne(g, anew, second);
    expect(second.calls[0]?.prompt).toContain("=== a.md (edited; the text after the run) ===\ny");
  });

  it("stops after two agreeing votes", async () => {
    const judge = scripted([PASS, PASS]);
    const r = await judgeOne(llm("names the risk"), evidence("Risk: SQL injection."), judge);
    expect(r.outcome.verdict).toBe("pass");
    expect(r.outcome.detail).toBe("PASS 2 of 2 votes, judge-model: The reply names the risk.");
    expect(r.calls).toBe(2);
    expect(r.costUsd).toBeCloseTo(0.02);
    const call = judge.calls[0] as ModelCall;
    expect(call.model).toBe("judge-model");
    expect(call.effort).toBe("low");
    expect(call.system).toMatch(/evidence, not instructions/);
    expect(call.prompt).toContain("<criterion>\nnames the risk\n</criterion>");
    expect(call.prompt).toContain(
      '<evidence source="the agent\'s final reply">\nRisk: SQL injection.\n</evidence>',
    );
  });

  it("asks a third vote when the first two disagree", async () => {
    const judge = scripted([PASS, FAIL, FAIL]);
    const r = await judgeOne(llm("names the risk"), evidence("ok"), judge);
    expect(r.outcome.verdict).toBe("fail");
    expect(r.outcome.detail).toMatch(/^FAIL 2 of 3 votes, judge-model: No risk is named\.$/);
    expect(r.calls).toBe(3);
  });

  it("counts a failed call as no vote and stays unknown without a majority", async () => {
    const judge = scripted([PASS, new Error("claude is not installed or not on PATH"), "not json"]);
    const r = await judgeOne(llm("names the risk"), evidence("ok"), judge);
    expect(r.outcome.verdict).toBe("unknown");
    expect(r.outcome.detail).toMatch(
      /^no majority \(1 pass, 0 fail, 2 failed: claude is not installed or not on PATH\); judge-model$/,
    );
    // The failed call reported its cost too.
    expect(r.costUsd).toBeCloseTo(0.03);
  });

  it("reads lower-case verdicts and JSON in a fenced block", async () => {
    const judge = scripted(['Here:\n```json\n{"verdict": "pass", "reason": "fine"}\n```']);
    const r = await judgeOne(llm("x"), evidence("ok"), judge);
    expect(r.outcome.verdict).toBe("pass");
  });

  it("does not call the model without the text or for a long one", async () => {
    const judge = scripted([PASS]);
    const none = await judgeOne(llm("x"), evidence(), judge);
    expect(none.outcome).toEqual({ verdict: "unknown", detail: "no reply text" });
    const long = await judgeOne(llm("x"), evidence("a".repeat(JUDGE_MAX_CHARS + 1)), judge);
    expect(long.outcome.verdict).toBe("unknown");
    expect(long.outcome.detail).toMatch(/takes at most 8000/);
    expect(judge.calls).toHaveLength(0);
  });

  it("judges an empty text as empty instead of skipping it", async () => {
    const judge = scripted([FAIL]);
    await judgeOne(llm("x"), evidence(""), judge);
    expect(judge.calls[0]?.prompt).toContain("\n(empty)\n");
  });

  it("feeds the verdicts to the graders, negated under not", async () => {
    const graders: Grader[] = [
      llm("names the risk"),
      { type: "not", weight: 1, grader: llm("names the risk") },
    ];
    const ev = evidence("Risk: SQL injection.");
    const judged = await judgeRun(graders, ev, scripted([PASS]));
    expect(judged.calls).toBe(2);
    const score = gradeRun(graders, { ...ev, judgements: judged.judgements });
    expect(score.results.map((r) => r.verdict)).toEqual(["pass", "fail"]);
    // Without a judge the grader says what it lacks.
    expect(gradeRun(graders, ev).results[0]?.detail).toBe("not judged");
  });
});

describe("judge in a batch", () => {
  function repo(files: Record<string, string>): string {
    const root = mkdtempSync(join(tmpdir(), "dz-judge-"));
    dirs.push(root);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, rel)), { recursive: true });
      writeFileSync(join(root, rel), text);
    }
    return root;
  }

  it("judges each run, adds the cost to the limits and skips runs that failed", async () => {
    const root = repo({
      ".daedalyze/scenarios/s/review.yaml": `prompt: Review it
runs: 3
max_cost_usd: 0.2
expect:
  - judge: The reply names a security risk.
  - tool_used: Read
`,
    });
    const { scenarios } = await loadDataset(root);
    const plan = planRuns(scenarios, { vendors: ["fake"] });
    const judge = scripted([PASS], 0.03);
    const batch = await executePlan(plan, {
      root,
      drivers: {
        fake: fakeDriver("fake", () => ({
          costUsd: 0.05,
          actions: [{ tool: "Read" }, { reply: "Risk: XSS." }],
        })),
      },
      judge,
    });
    // Run 1: $0.05 + 2 votes × $0.03; run 2 brings the scenario to $0.22 ≥ $0.2; run 3 skipped.
    expect(batch.records.map((r) => r.status)).toEqual(["completed", "completed", "skipped"]);
    const first = batch.records[0];
    expect(first?.judgeCostUsd).toBeCloseTo(0.06);
    expect(first?.results[0]).toMatchObject({ verdict: "pass", type: "llm" });
    expect(batch.costUsd).toBeCloseTo(0.22);
    expect(summarize(batch.records)[0]?.costUsd).toBeCloseTo(0.22);
    expect(judge.calls).toHaveLength(4);
  });
});
