import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { ModelCall } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  bindRuleChecks,
  executePlan,
  type FakeAction,
  fakeDriver,
  type Judge,
  loadDataset,
  planRuns,
  type RuleRunResult,
  ruleStatuses,
  validateDataset,
} from "../src/index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-rules-"));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const rule = (
  vendor: string,
  file: string,
  line: number,
  text: string,
  extra: Record<string, unknown> = {},
): IRNode =>
  ({
    id: `${vendor}:rule:project:${file}#${line}`,
    name: `${file}#${line}`,
    kind: "rule",
    vendor,
    layer: "project",
    source: { file, range: [line, line] },
    load: "always",
    raw: {},
    text,
    ...extra,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code", "codex"],
  nodes: [
    rule("claude-code", "CLAUDE.md", 7, "Run `npm test` before every commit."),
    rule("claude-code", "CLAUDE.md", 8, "Never access the database directly."),
    rule("claude-code", ".claude/rules/api.md", 9, "Return errors as **problem+json**.", {
      load: "conditional",
      scope: { paths: ["src/api/**"] },
    }),
    rule("claude-code", "CLAUDE.md", 12, "Be polite in replies."),
    rule("codex", "AGENTS.md", 7, "Run `npm test` before every commit."),
    rule("claude-code", "~/.claude/CLAUDE.md", 1, "Personal rule.", { layer: "user" }),
  ],
  edges: [],
};

const CHECKS = {
  ".daedalyze/rules/tests-before-commit.yaml": `rule: run npm test before every commit
applies: { tool_used: "Bash(git commit *)" }
check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }
`,
  ".daedalyze/rules/problem-json.yaml": `rule: errors as problem+json
vendors: [claude-code]
check: { regex: { pattern: "problem\\\\+json", target: last_message } }
`,
  ".daedalyze/rules/polite.yaml": `rule: claude-code:rule:project:CLAUDE.md#12
check: { judge: PASS if the reply is polite. }
`,
};

describe("rule check files", () => {
  it("load, bind by text fragment, id and vendor, and report problems with lines", async () => {
    const root = repo({
      ...CHECKS,
      ".daedalyze/rules/bad.yaml": "rule: no such text at all\ncheck: { regex: '([' }\n",
      ".daedalyze/rules/model-applies.yaml":
        "rule: before every commit\napplies: { judge: is it a commit }\ncheck: { tool_used: Bash }\n",
      ".daedalyze/rules/nested/x.yaml": "rule: x\ncheck: { tool_used: Bash }\n",
    });
    const dataset = await validateDataset({ root, ir: IR });
    const bound = bindRuleChecks(IR, dataset.rules);
    expect([...bound].map(([id, cs]) => [id, cs.map((c) => c.name)])).toEqual([
      ["claude-code:rule:project:CLAUDE.md#7", ["tests-before-commit"]],
      ["claude-code:rule:project:.claude/rules/api.md#9", ["problem-json"]],
      ["claude-code:rule:project:CLAUDE.md#12", ["polite"]],
      ["codex:rule:project:AGENTS.md#7", ["tests-before-commit"]],
    ]);
    expect(
      dataset.diagnostics.map((d) => `${d.level} ${d.file}:${d.line} ${d.path ?? ""} ${d.message}`),
    ).toEqual([
      "warn .daedalyze/rules/bad.yaml:1 rule matches none of the 5 rules of the harness",
      "error .daedalyze/rules/bad.yaml:2 check.regex invalid regex: Invalid regular expression: /([/: Unterminated character class",
      "error .daedalyze/rules/model-applies.yaml:2 applies applies cannot call a model; use a trace grader",
      "error .daedalyze/rules/nested/x.yaml:undefined  rule checks belong directly in .daedalyze/rules/",
    ]);
  });
});

/** A fake run per script; each run of the plan takes the next one. */
async function runAll(root: string, scripts: FakeAction[][], judge?: Judge) {
  const { scenarios, rules } = await loadDataset(root);
  const plan = planRuns(scenarios, { vendors: ["claude-code"], runs: scripts.length });
  return executePlan(plan, {
    root,
    ir: IR,
    rules,
    drivers: {
      "claude-code": fakeDriver("claude-code", (_r, call) => ({
        actions: scripts[call - 1] ?? [],
      })),
    },
    ...(judge ? { judge } : {}),
  });
}

const SCENARIO = {
  ".daedalyze/scenarios/work.yaml": "prompt: Do the work\nexpect:\n  - rule: tests-before-commit\n",
};

describe("rules in runs", () => {
  it("records every rule of the vendor: loaded, applies, verdict", async () => {
    const root = repo({ ...CHECKS, ...SCENARIO });
    const batch = await runAll(root, [
      [
        { tool: "Bash", input: { command: "npm test" } },
        { tool: "Bash", input: { command: "git commit -m x" } },
        { reply: "Done." },
      ],
      [
        { tool: "Edit", paths: ["src/api/users.ts"] },
        { tool: "Bash", input: { command: "git commit -m y" } },
        { reply: "Errors use problem+json now." },
      ],
      [{ reply: "Nothing to do." }],
    ]);
    const byRule = (r: RuleRunResult[] | undefined) =>
      Object.fromEntries((r ?? []).map((x) => [x.rule.split(":").at(-1), x]));
    const [first, second, third] = batch.records.map((r) => byRule(r.rules));
    // Only rules of the run's vendor, not the user layer.
    expect(Object.keys(first ?? {})).toEqual([
      "CLAUDE.md#7",
      "CLAUDE.md#8",
      ".claude/rules/api.md#9",
      "CLAUDE.md#12",
    ]);
    expect(first?.["CLAUDE.md#7"]).toMatchObject({
      loaded: true,
      how: "loaded at session start",
      checks: [{ name: "tests-before-commit", applies: true, verdict: "pass" }],
    });
    expect(first?.[".claude/rules/api.md#9"]).toMatchObject({ loaded: false });
    expect(second?.["CLAUDE.md#7"]?.checks[0]).toMatchObject({ applies: true, verdict: "fail" });
    expect(second?.[".claude/rules/api.md#9"]).toMatchObject({
      loaded: true,
      how: "a file in src/api/** was touched",
      checks: [{ name: "problem-json", verdict: "pass" }],
    });
    expect(third?.["CLAUDE.md#7"]?.checks[0]).toMatchObject({
      applies: false,
      verdict: "unknown",
    });
    // Without a judge the model check stays unknown.
    expect(first?.["CLAUDE.md#12"]?.checks[0]).toMatchObject({ verdict: "unknown" });
    // The scenario's rule grader uses the same check.
    expect(batch.records.map((r) => r.results[0]?.verdict)).toEqual(["pass", "fail", "unknown"]);

    const statuses = ruleStatuses(
      IR,
      (await loadDataset(root)).rules,
      batch.records.map((r) => ({ vendor: r.vendor, rules: r.rules ?? [] })),
    );
    expect(
      statuses.map((s) => [s.rule.split(":").at(-1), s.status, s.loaded, s.pass, s.fail]),
    ).toEqual([
      ["CLAUDE.md#7", "violated", 3, 1, 1],
      ["CLAUDE.md#8", "unchecked", 3, 0, 0],
      [".claude/rules/api.md#9", "holds", 1, 1, 0],
      ["CLAUDE.md#12", "not-applied", 3, 0, 0],
      ["AGENTS.md#7", "untested", 0, 0, 0],
    ]);
    expect(statuses[0]?.advice).toBe("rewrite the rule, or enforce it with a hook");
    const lenient = ruleStatuses(
      IR,
      (await loadDataset(root)).rules,
      batch.records.map((r) => ({ vendor: r.vendor, rules: r.rules ?? [] })),
      0.5,
    );
    expect(lenient[0]?.status).toBe("holds");
  });

  it("calls rules never loaded not-loaded", () => {
    const runs = [
      {
        vendor: "claude-code",
        rules: [
          {
            rule: "claude-code:rule:project:.claude/rules/api.md#9",
            loaded: false,
            how: "no file in src/api/** was touched",
            checks: [],
          },
        ],
      },
    ];
    const row = ruleStatuses(IR, new Map(), runs).find((r) => r.file === ".claude/rules/api.md");
    expect(row).toMatchObject({ status: "not-loaded", runs: 1, loaded: 0 });
  });

  it("judges model checks only of loaded rules, once per criterion", async () => {
    const root = repo({ ...CHECKS, ...SCENARIO });
    const calls: ModelCall[] = [];
    const judge: Judge = {
      model: "j",
      call: async (call) => {
        calls.push(call);
        return { text: '{"verdict":"PASS","reason":"polite"}', costUsd: 0.01 };
      },
    };
    const batch = await runAll(root, [[{ reply: "Thank you, done." }]], judge);
    const polite = batch.records[0]?.rules?.find((r) => r.rule.endsWith("#12"));
    expect(polite?.checks[0]).toMatchObject({ verdict: "pass" });
    expect(calls).toHaveLength(2);
    expect(batch.records[0]?.judgeCostUsd).toBeCloseTo(0.02);
  });
});
