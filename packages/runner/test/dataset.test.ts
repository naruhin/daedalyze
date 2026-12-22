import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Diagnostic,
  graderLabel,
  loadDataset,
  normalizeScenario,
  parseScenario,
  Scenario,
  validateDataset,
} from "../src/index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-dataset-"));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const source = (file: string) => ({ file, range: [1, 1] as [number, number] });
const node = (kind: string, name: string, extra: Record<string, unknown> = {}): IRNode =>
  ({
    id: `claude-code:${kind}:project:${name}`,
    name,
    kind,
    vendor: "claude-code",
    layer: "project",
    source: source(`.claude/${kind}s/${name}.md`),
    load: "on-invoke",
    raw: {},
    ...extra,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code"],
  nodes: [
    node("skill", "security-checklist"),
    node("skill", "release-notes"),
    node("agent", "code-reviewer"),
    node("instruction", "CLAUDE.md", { source: source("CLAUDE.md"), load: "always" }),
    node("hook", "PreToolUse:Bash:0.0", {
      rawEvent: "PreToolUse",
      matcher: "Bash",
      event: "pre-tool-use",
      handler: { type: "command", command: "node check.js" },
      load: "never",
    }),
    node("rule", "no-direct-db-access", { text: "Never query the DB directly." }),
  ],
  edges: [],
};

const SPEC_EXAMPLE = `name: review-pr
prompt: |
  Look at the changes in src/billing and say whether they can be merged.
fixture: fixtures/billing-change
vendors: [claude-code]
runs: 3
limits: { max_turns: 20, timeout_s: 300, max_cost_usd: 1.00 }
allow_tools: [Read, Grep, Glob, "Bash(npm test *)"]
expect:
  - agent_spawned: code-reviewer
  - skill_invoked: security-checklist
  - tool_order: { before: "Bash(npm test *)", after: Edit }
  - not: { skill_invoked: release-notes }
  - rule: no-direct-db-access
  - judge: |
      PASS if the answer names files and gives a verdict.
`;

const messages = (ds: Diagnostic[]) => ds.map((d) => `${d.level} ${d.path ?? ""} ${d.message}`);

describe("scenario format", () => {
  it("reads the example of the spec, with its short forms and first-draft names", () => {
    const { scenario, diagnostics } = parseScenario("x.yaml", SPEC_EXAMPLE);
    expect(diagnostics).toEqual([]);
    const s = scenario?.scenario;
    expect(s).toMatchObject({
      name: "review-pr",
      runs: 3,
      max_turns: 20,
      timeout_seconds: 300,
      max_cost_usd: 1,
      allowed_tools: ["Read", "Grep", "Glob", "Bash(npm test *)"],
      disallowed_tools: [],
      env: {},
    });
    expect(s?.graders).toEqual([
      { type: "agent_spawned", agent: "code-reviewer", weight: 1 },
      { type: "skill_invoked", skill: "security-checklist", weight: 1 },
      { type: "tool_order", before: "Bash(npm test *)", after: "Edit", weight: 1 },
      {
        type: "not",
        weight: 1,
        grader: { type: "skill_invoked", skill: "release-notes", weight: 1 },
      },
      { type: "rule", rule: "no-direct-db-access", weight: 1 },
      {
        type: "llm",
        criteria: "PASS if the answer names files and gives a verdict.\n",
        focus: "last_message",
        weight: 1,
      },
    ]);
    expect(s?.graders.map(graderLabel)).toEqual([
      "agent_spawned code-reviewer",
      "skill_invoked security-checklist",
      "tool_order Bash(npm test *) before Edit",
      "not skill_invoked release-notes",
      "rule no-direct-db-access",
      "llm PASS if the answer names files and gives a verdict.",
    ]);
  });

  it("takes graders in the form of the native plugin evals as they are", () => {
    const native = {
      prompt: "Fix the failing test",
      graders: [
        { type: "regex", pattern: "fixed", flags: "i", match: "count:2", target: "trace" },
        { type: "tool_used", tool: "Bash", input_match: "npm test", min: 1, max: 3, weight: 2 },
        {
          type: "tool_order",
          before: { tool: "Bash", input_match: "npm test" },
          after: { tool: "Bash", input_match: "git commit" },
        },
        { type: "file_exists", path: "src/**/*.test.ts" },
        { type: "llm", criteria: "PASS if tests pass", focus: { source: "file", path: "out.md" } },
      ],
    };
    const result = Scenario.safeParse(normalizeScenario(native, "fix-test"));
    expect(result.success).toBe(true);
    expect(result.data?.name).toBe("fix-test");
    expect(result.data?.graders[1]).toMatchObject({ weight: 2, max: 3 });
    expect(result.data?.graders[3]).toMatchObject({ exists: true });
  });

  it("keeps weight and name beside a short key", () => {
    const g = normalizeScenario(
      { prompt: "p", expect: [{ skill_invoked: "a", weight: 3, name: "uses a" }] },
      "n",
    );
    expect(Scenario.parse(g).graders[0]).toEqual({
      type: "skill_invoked",
      skill: "a",
      weight: 3,
      name: "uses a",
    });
  });

  it("names the field and its line in the file for a shape error", () => {
    const text = `prompt: hi
runs: 0
expect:
  - skill_invoked: a
  - tool_used: { tool: Bash, min: -1 }
  - not: { skill_invoked: 5 }
  - script: check.js
color: red
`;
    const { scenario, diagnostics } = parseScenario(".daedalyze/scenarios/x.yaml", text);
    expect(scenario).toBeUndefined();
    const by = (path: string) => diagnostics.find((d) => d.path === path);
    expect(by("runs")).toMatchObject({ line: 2, level: "error" });
    expect(by("expect.1.tool_used.min")).toMatchObject({ line: 5 });
    expect(by("expect.2.not.skill_invoked")).toMatchObject({ line: 6 });
    expect(by("expect.3.script")).toMatchObject({
      line: 7,
      message: "script graders are not supported yet",
    });
    expect(diagnostics.find((d) => d.message.includes("color"))).toMatchObject({ line: 1 });
  });

  it("reports invalid YAML with its line", () => {
    const { diagnostics } = parseScenario("x.yaml", "prompt: [unclosed\nruns: 1\n");
    expect(diagnostics[0]?.message).toMatch(/^invalid YAML/);
    expect(diagnostics[0]?.line).toBeGreaterThan(0);
  });

  it("names an unknown grader type", () => {
    const { diagnostics } = parseScenario("x.yaml", "prompt: hi\nexpect: [{ type: magic }]\n");
    expect(diagnostics[0]?.message).toMatch(/^unknown grader type magic; known: regex, /);
  });

  it("rejects a scenario without graders and env keys outside EVAL_", () => {
    const { diagnostics } = parseScenario("x.yaml", "prompt: hi\nenv: { TOKEN: x }\nexpect: []\n");
    expect(messages(diagnostics).join("\n")).toMatch(/at least one grader/);
    expect(messages(diagnostics).join("\n")).toMatch(/EVAL_/);
  });
});

describe("datasets", () => {
  it("groups scenario files by subdirectory and finds duplicate names", async () => {
    const root = repo({
      ".daedalyze/scenarios/a.yaml": "prompt: a\nexpect: [{ skill_invoked: x }]\n",
      ".daedalyze/scenarios/smoke/b.yml": "prompt: b\nexpect: [{ skill_invoked: x }]\n",
      ".daedalyze/scenarios/smoke/c.yaml": "name: b\nprompt: c\nexpect: [{ skill_invoked: x }]\n",
      ".daedalyze/scenarios/readme.md": "not a scenario",
    });
    const { scenarios, diagnostics } = await loadDataset(root);
    expect(scenarios.map((s) => [s.dataset, s.scenario.name])).toEqual([
      ["default", "a"],
      ["smoke", "b"],
      ["smoke", "b"],
    ]);
    expect(diagnostics).toEqual([
      expect.objectContaining({
        file: ".daedalyze/scenarios/smoke/c.yaml",
        line: 1,
        path: "name",
        message: expect.stringContaining("already used by .daedalyze/scenarios/smoke/b.yml"),
      }),
    ]);
  });

  it("gives an empty dataset when the directory is missing", async () => {
    expect(await loadDataset(repo({}))).toEqual({
      scenarios: [],
      diagnostics: [],
      mocks: new Map(),
      mockFiles: new Map(),
      rules: new Map(),
    });
  });
});

describe("checks against the harness", () => {
  it("accepts the example of the spec against a harness that has its components", async () => {
    const root = repo({
      ".daedalyze/scenarios/review-pr.yaml": SPEC_EXAMPLE,
      ".daedalyze/rules/no-direct-db-access.yaml":
        'rule: never query the db directly\ncheck: { not: { tool_used: "Bash(psql *)" } }\n',
      "fixtures/billing-change/src/billing.ts": "export {};\n",
    });
    const { diagnostics } = await validateDataset({ root, ir: IR });
    expect(diagnostics).toEqual([]);
  });

  it("finds unknown names, bad regexes, a missing fixture and impossible graders", async () => {
    const root = repo({
      ".daedalyze/scenarios/bad.yaml": `prompt: hi
fixture: fixtures/nope
vendors: [claude-code, codex]
max_turns: 10
disallowed_tools: [WebFetch]
expect:
  - skill_invoked: deploy-notes
  - agent_spawned: Explore
  - hook_fired: "PostToolUse"
  - hook_fired: "PreToolUse:Bash"
  - instruction_loaded: "docs/**/*.md"
  - instruction_loaded: "CLAUDE.md"
  - rule: no-such-rule
  - regex: "(unclosed"
  - tool_used: { tool: Bash, input_match: "[", min: 3, max: 1 }
  - tool_used: WebFetch
  - tool_order: { before: { tool: Bash, input_match: "(" }, after: Edit }
  - file_exists: ../outside.txt
  - budget: { max_turns: 12 }
  - not: { regex: "*" }
`,
    });
    const { diagnostics } = await validateDataset({ root, ir: IR });
    expect(messages(diagnostics)).toEqual([
      "error fixture fixture directory fixtures/nope does not exist",
      "error vendors.1 vendor codex has no harness in this repository (found: claude-code)",
      "warn expect.0.skill_invoked no skill deploy-notes in the harness of claude-code, codex",
      "warn expect.1.agent_spawned no agent Explore in the harness of claude-code, codex (fine for a built-in agent)",
      "warn expect.2.hook_fired no hook PostToolUse in the harness of claude-code, codex",
      "warn expect.4.instruction_loaded no instruction file docs/**/*.md in the harness of claude-code, codex",
      "warn expect.6.rule no rule check no-such-rule in .daedalyze/rules/ and no rule with this id",
      expect.stringMatching(/^error expect\.7\.regex invalid regex/),
      expect.stringMatching(/^error expect\.8\.tool_used\.input_match invalid regex/),
      "error expect.8.tool_used.max max 1 is below min 3",
      "warn expect.9.tool_used WebFetch is disallowed, so this cannot pass",
      expect.stringMatching(/^error expect\.10\.tool_order\.before\.input_match invalid regex/),
      "error expect.11.file_exists path must be inside the repository",
      "warn expect.12.budget.max_turns max_turns 12 is not below the run limit 10, so it never fails",
      expect.stringMatching(/^error expect\.13\.not\.regex invalid regex/),
    ]);
    expect(diagnostics.map((d) => d.line)).toEqual([
      2, 3, 7, 8, 9, 11, 13, 14, 15, 15, 16, 17, 18, 19, 20,
    ]);
  });

  it("checks only the shape and the repository without a harness", async () => {
    const root = repo({
      ".daedalyze/scenarios/a.yaml": "prompt: a\nvendors: [x]\nexpect: [{ skill_invoked: nope }]\n",
    });
    expect((await validateDataset({ root })).diagnostics).toEqual([]);
  });
});
