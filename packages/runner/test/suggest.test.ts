import type { ModelCall } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  acceptRuleProposals,
  type PinnedModel,
  type RuleCheck,
  ruleFragment,
  ruleProposalsYaml,
  SUGGEST_SYSTEM,
  suggestChecks,
  suggestPrompt,
  uncheckedRules,
} from "../src/index.ts";

const rule = (vendor: string, line: number, text: string): Extract<IRNode, { kind: "rule" }> =>
  ({
    id: `${vendor}:rule:project:CLAUDE.md#${line}`,
    name: `CLAUDE.md#${line}`,
    kind: "rule",
    vendor,
    layer: "project",
    source: { file: vendor === "codex" ? "AGENTS.md" : "CLAUDE.md", range: [line, line] },
    load: "always",
    raw: {},
    text,
  }) as Extract<IRNode, { kind: "rule" }>;

const TESTS = rule("claude-code", 7, "Run `npm test` before every commit.");
const DB = rule("claude-code", 8, "Never access the database directly.");
const API = rule("claude-code", 9, "Keep public API changes backwards compatible.");
const CODEX_TESTS = rule("codex", 7, "Run `npm test` before every commit.");
const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code", "codex"],
  nodes: [TESTS, DB, API, CODEX_TESTS],
  edges: [],
};

const TOOLS = [
  { name: "Bash", shell: true, about: "runs a shell command" },
  { name: "Edit", about: "edits a file" },
];

function model(answer: (call: ModelCall) => string | Error): PinnedModel & { calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  return {
    model: "m",
    calls,
    call: async (call) => {
      calls.push(call);
      const a = answer(call);
      if (a instanceof Error) throw a;
      return { text: a, costUsd: 0.01 };
    },
  };
}

describe("rules suggest", () => {
  it("asks about rules without a check, with the grader catalogue and the vendor's tools", () => {
    const checks = new Map<string, RuleCheck>([
      [
        "db",
        {
          name: "db",
          file: "x",
          rule: "database directly",
          check: { type: "tool_used", tool: "Bash", min: 1, weight: 1 },
        },
      ],
    ]);
    expect(uncheckedRules(IR, checks).map((n) => n.id)).toEqual([TESTS.id, API.id, CODEX_TESTS.id]);
    expect(uncheckedRules(IR, checks, { vendor: "codex" })).toEqual([CODEX_TESTS]);
    expect(uncheckedRules(IR, checks, { all: true })).toHaveLength(4);
    const prompt = suggestPrompt(TESTS, TOOLS);
    expect(prompt).toMatch(
      /^<rule file="CLAUDE.md">\nRun `npm test` before every commit\.\n<\/rule>/,
    );
    expect(prompt).toContain('{"tool_order": {"before": "<tool ref>", "after": "<tool ref>"}}');
    expect(prompt).toContain("- Bash: runs a shell command (shell; use the command pattern)");
    expect(SUGGEST_SYSTEM).toMatch(/add "applies"/);
  });

  it("turns answers into proposals, skips and errors", async () => {
    const m = model((call) => {
      if (call.prompt.includes("backwards compatible")) {
        return '{"skip": "compatibility cannot be seen in one run"}';
      }
      if (call.prompt.includes("codex"))
        return '{"check": {"tool_used": {"tool": "Bash", "min": -1}}}';
      return JSON.stringify({
        applies: { tool_used: "Bash(git commit *)" },
        check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } },
        why: "Tests must run before the commit.",
      });
    });
    const result = await suggestChecks([TESTS, API, CODEX_TESTS], () => TOOLS, m, {
      taken: new Set(["run-npm-test-before-every"]),
    });
    expect(m.calls.map((c) => c.effort)).toEqual(["medium", "medium", "medium"]);
    expect(result.costUsd).toBeCloseTo(0.03);
    const [tests, api, codex] = result.results;
    expect(tests?.proposal).toEqual({
      accept: false,
      name: "run-npm-test-before-every-2",
      rule: "Run `npm test` before every commit.",
      vendors: ["claude-code"],
      why: "Tests must run before the commit.",
      applies: { tool_used: "Bash(git commit *)" },
      check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } },
      generated: { model: "m", rule: TESTS.id },
    });
    expect(api?.skipped).toBe("compatibility cannot be seen in one run");
    expect(codex?.error).toMatch(/^the proposed check is not valid: check\.min:/);
  });

  it("stops at the cost limit", async () => {
    const result = await suggestChecks(
      [TESTS, API],
      () => [],
      model(() => '{"skip": "no"}'),
      {
        maxCostUsd: 0.005,
      },
    );
    expect(result.results).toHaveLength(1);
    expect(result.notAsked).toEqual([API]);
  });

  it("cuts long rule texts at a word for the fragment", () => {
    const long = `Always ${"write small focused functions ".repeat(8)}please.`;
    const fragment = ruleFragment(long);
    expect(fragment.length).toBeLessThanOrEqual(100);
    expect(long.startsWith(fragment)).toBe(true);
    expect(fragment.endsWith(" ")).toBe(false);
  });

  it("accepts reviewed proposals into check files and keeps the rest", async () => {
    const result = await suggestChecks(
      [TESTS, DB],
      () => TOOLS,
      model((call) =>
        call.prompt.includes("database")
          ? '{"check": {"not": {"tool_used": "Bash(psql *)"}}, "why": "no psql"}'
          : '{"check": {"tool_used": "Bash(npm test *)"}}',
      ),
    );
    const proposals = result.results.flatMap((r) => (r.proposal ? [r.proposal] : []));
    const text = ruleProposalsYaml({ created: "2026-12-22T12:00:00.000Z", proposals });
    expect(text).toMatch(/^# Rule check proposals from daedalyze rules suggest\./);
    const edited = text.replace("accept: false", "accept: true");
    const accepted = acceptRuleProposals(edited);
    expect(accepted.errors).toEqual([]);
    expect(accepted.accepted.map((a) => [a.name, a.data])).toEqual([
      [
        "run-npm-test-before-every",
        {
          rule: "Run `npm test` before every commit.",
          vendors: ["claude-code"],
          check: { tool_used: "Bash(npm test *)" },
        },
      ],
    ]);
    expect(accepted.accepted[0]?.comment).toBe(
      `Suggested by m for ${TESTS.id} (2026-12-22); reviewed on acceptance.`,
    );
    expect(accepted.rest.proposals.map((p) => p.name)).toEqual([
      "never-access-the-database-directly",
    ]);
    const broken = edited.replace("name: never-access-the-database-directly", "name: bad name!");
    expect(acceptRuleProposals(broken, true).errors).toEqual([
      { name: "bad name!", message: "bad name! is not a usable check name" },
    ]);
  });
});
