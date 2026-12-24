import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode, type TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  type Grader,
  grade,
  gradeRun,
  normalizeGrader,
  type RunEvidence,
  Scenario,
  toolMatcher,
} from "../src/index.ts";

let clock = 0;
const at = () => new Date(Date.UTC(2026, 0, 1, 0, 0, clock++)).toISOString();

type Body = { type: TraceEvent["type"] } & Record<string, unknown>;
const ev = (body: Body, agentPath = ["main"]): TraceEvent =>
  ({
    ts: at(),
    sessionId: "s1",
    agentPath,
    vendor: "claude-code",
    origin: "observed",
    refs: [],
    ...body,
  }) as TraceEvent;

const call = (callId: string, tool: string, extra: Record<string, unknown> = {}) =>
  ev({ type: "tool.call", callId, tool, ...extra });

/** Graders written as in a scenario file. */
const g = (entry: unknown): Grader =>
  Scenario.parse({ name: "x", prompt: "p", graders: [normalizeGrader(entry)] })
    .graders[0] as Grader;

const verdict = (entry: unknown, evidence: RunEvidence) => grade(g(entry), evidence).verdict;

function session(): TraceEvent[] {
  clock = 0;
  return [
    ev({ type: "session.start", from: "log", cwd: "/repo" }),
    ev({ type: "prompt.submitted", bytes: 40 }),
    ev({ type: "model.call", model: "m", inputTokens: 100, outputTokens: 5, cachedTokens: 900 }),
    call("c1", "Read", { paths: ["/repo/src/api/users.ts"] }),
    call("c2", "Bash"),
    ev({ type: "skill.invoked", skill: "plugin:security-checklist", by: "model" }),
    ev({ type: "agent.spawned", agent: "code-reviewer" }),
    call("c3", "Grep", {}),
    ev({
      type: "hook.fired",
      rawEvent: "PreToolUse",
      hookName: "PreToolUse:Bash",
      decision: "none",
    }),
    call("c4", "Bash"),
    call("c5", "Edit", { paths: ["/repo/src/api/users.ts"] }),
    ev({ type: "instruction.loaded", reason: "lazy-path", file: "/repo/src/api/AGENTS.md" }),
    ev({ type: "model.call", model: "m", inputTokens: 50, outputTokens: 5, cachedTokens: 1950 }),
  ];
}

const inputs = new Map<string, unknown>([
  ["c2", { command: "npm test -- api" }],
  ["c4", { command: "git commit -m x" }],
  ["c1", { file_path: "src/api/users.ts" }],
  ["c3", { pattern: "TODO" }],
  ["c5", { file_path: "src/api/users.ts" }],
]);

describe("tool graders", () => {
  it("counts calls of a tool, and decides input_match only with inputs", () => {
    const events = session();
    expect(verdict({ tool_used: "Bash" }, { events })).toBe("pass");
    expect(verdict({ tool_used: { tool: "Bash", min: 3 } }, { events })).toBe("fail");
    expect(verdict({ tool_used: { tool: "WebFetch", min: 0, max: 0 } }, { events })).toBe("pass");
    const tests = { tool_used: { tool: "Bash", input_match: "npm test" } };
    expect(grade(g(tests), { events })).toMatchObject({
      verdict: "unknown",
      detail: "2 calls of Bash, 2 with unknown input; wanted 1..∞",
    });
    expect(verdict(tests, { events, toolInputs: inputs })).toBe("pass");
    // At most one push: with two Bash calls of unknown input, max 0 can still be met or not.
    expect(
      verdict({ tool_used: { tool: "Bash", input_match: "push", max: 0, min: 0 } }, { events }),
    ).toBe("unknown");
    // Without inputs a minimum above the number of calls already fails.
    expect(verdict({ tool_used: { tool: "Bash", input_match: "x", min: 3 } }, { events })).toBe(
      "fail",
    );
  });

  it("reads permission-style argument patterns", () => {
    const m = toolMatcher("Bash(npm test *)");
    expect(m.tool).toBe("Bash");
    expect(m.input?.({ command: "npm test -- api" })).toBe(true);
    expect(m.input?.({ command: "npm run build" })).toBe(false);
    expect(toolMatcher("Bash(*)").input).toBeNull();
    expect(
      toolMatcher({ tool: "Edit", input_match: "users\\.ts" }).input?.({ file_path: "a/users.ts" }),
    ).toBe(true);
  });

  it("orders the first matching calls", () => {
    const events = session();
    const order = (before: unknown, after: unknown, evidence: RunEvidence = { events }) =>
      verdict({ tool_order: { before, after } }, evidence);
    expect(order("Read", "Edit")).toBe("pass");
    expect(order("Edit", "Read")).toBe("fail");
    expect(order("Read", "WebFetch")).toBe("fail");
    expect(order("Bash(npm test *)", "Edit")).toBe("unknown");
    expect(order("Bash(npm test *)", "Edit", { events, toolInputs: inputs })).toBe("pass");
    expect(order("Bash(git commit *)", "Bash(npm test *)", { events, toolInputs: inputs })).toBe(
      "fail",
    );
    // The first Bash call precedes the Edit, whatever its input: still unknown, it may not match.
    expect(order({ tool: "Bash", input_match: "npm" }, "Grep")).toBe("unknown");
  });

  it("puts subagent events in time order", () => {
    clock = 0;
    const late = call("c9", "Edit", {});
    const early = { ...call("c8", "Read", {}), agentPath: ["main", "code-reviewer#1"] };
    (early as { ts: string }).ts = "2025-12-31T23:59:00.000Z";
    expect(
      verdict({ tool_order: { before: "Read", after: "Edit" } }, { events: [late, early] }),
    ).toBe("pass");
  });
});

const node = (kind: string, name: string, extra: Record<string, unknown> = {}): IRNode =>
  ({
    id: `claude-code:${kind}:project:${name}`,
    name,
    kind,
    vendor: "claude-code",
    layer: "project",
    source: { file: `.claude/${kind}s/${name}.md`, range: [1, 1] },
    load: "on-invoke",
    raw: {},
    ...extra,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code"],
  nodes: [
    node("instruction", "CLAUDE.md", {
      source: { file: "CLAUDE.md", range: [1, 1] },
      load: "always",
    }),
    node("instruction", "api", {
      source: { file: ".claude/rules/api.md", range: [1, 1] },
      load: "conditional",
      scope: { paths: ["src/api/**"] },
    }),
    node("instruction", "web", {
      source: { file: ".claude/rules/web.md", range: [1, 1] },
      load: "conditional",
      scope: { paths: ["src/web/**"] },
    }),
    node("hook", "guard", {
      rawEvent: "Stop",
      handler: { type: "command", command: "x" },
      load: "never",
    }),
  ],
  edges: [],
};

describe("component graders", () => {
  it("finds skills, agents and hooks by name", () => {
    const events = session();
    expect(verdict({ skill_invoked: "security-checklist" }, { events })).toBe("pass");
    expect(verdict({ skill_invoked: "release-notes" }, { events })).toBe("fail");
    expect(verdict({ not: { skill_invoked: "release-notes" } }, { events })).toBe("pass");
    expect(verdict({ agent_spawned: "code-reviewer" }, { events })).toBe("pass");
    expect(verdict({ hook_fired: "PreToolUse" }, { events })).toBe("pass");
    expect(verdict({ hook_fired: "PreToolUse:Bash" }, { events })).toBe("pass");
    expect(verdict({ hook_fired: "PreToolUse:Edit" }, { events })).toBe("fail");
    expect(verdict({ hook_fired: "Stop" }, { events })).toBe("fail");
  });

  it("finds a hook through the event's binding to a hook node", () => {
    const fired = {
      ...ev({ type: "hook.fired", rawEvent: "x", decision: "none" }),
      refs: [IR.nodes[3]?.id ?? ""],
    };
    expect(verdict({ hook_fired: "guard" }, { events: [fired], ir: IR })).toBe("pass");
  });

  it("decides instruction loads from the log, tool reads and the vendor load rules", () => {
    const events = session();
    const evidence = { events, ir: IR, root: "/repo" };
    expect(grade(g({ instruction_loaded: "src/api/AGENTS.md" }), evidence)).toMatchObject({
      verdict: "pass",
      detail: "loaded, as logged",
    });
    expect(grade(g({ instruction_loaded: "CLAUDE.md" }), evidence)).toMatchObject({
      verdict: "pass",
      computed: true,
    });
    expect(grade(g({ instruction_loaded: ".claude/rules/api.md" }), evidence)).toMatchObject({
      verdict: "pass",
      detail: "in scope of a touched file (.claude/rules/api.md)",
    });
    expect(verdict({ instruction_loaded: ".claude/rules/web.md" }, evidence)).toBe("fail");
    // A command that prints a file does not bring in the rules for its directory.
    const shell = events.map((e) => (e.type === "tool.call" ? { ...e, tool: "Bash" } : e));
    expect(
      verdict({ instruction_loaded: ".claude/rules/api.md" }, { ...evidence, events: shell }),
    ).toBe("fail");
    expect(grade(g({ instruction_loaded: "src/api/*.ts" }), evidence)).toMatchObject({
      verdict: "pass",
      detail: "read with Read",
    });
  });
});

describe("text, file and budget graders", () => {
  it("needs the reply, the transcript or the workspace, or says unknown", () => {
    const events = session();
    expect(grade(g({ regex: "merge" }), { events })).toMatchObject({
      verdict: "unknown",
      detail: "no reply text",
    });
    const ev2 = { events, lastMessage: "Safe to merge. Merge after tests." };
    expect(verdict({ regex: "merge" }, ev2)).toBe("pass");
    expect(verdict({ regex: { pattern: "merge", flags: "i", match: "count:2" } }, ev2)).toBe(
      "pass",
    );
    expect(verdict({ regex: { pattern: "merge", match: "count:2" } }, ev2)).toBe("fail");
    expect(verdict({ regex: { pattern: "reject", match: "not_contains" } }, ev2)).toBe("pass");
    expect(verdict({ regex: { pattern: "x", target: "trace" } }, ev2)).toBe("unknown");

    const ws: RunEvidence = {
      events,
      createdFiles: ["out/report.md"],
      readFile: (p) => (p === "out/report.md" ? "verdict: ok" : null),
    };
    expect(verdict({ file_exists: "out/*.md" }, ws)).toBe("pass");
    expect(verdict({ file_exists: { path: "out/*.json", exists: false } }, ws)).toBe("pass");
    expect(verdict({ file_exists: "out/*.md" }, { events })).toBe("unknown");
    const inFile = (path: string, match = "contains") => ({
      regex: { pattern: "verdict", match, target: { source: "file", path } },
    });
    expect(verdict(inFile("out/report.md"), ws)).toBe("pass");
    expect(verdict(inFile("missing.md"), ws)).toBe("fail");
    expect(verdict(inFile("missing.md", "not_contains"), ws)).toBe("pass");
    expect(verdict({ regex: { pattern: "x", target: "files" } }, ws)).toBe("fail");
  });

  it("checks the peak context, turns, tool calls and cost of the main agent", () => {
    const events = session();
    expect(grade(g({ budget: { max_peak_context: 1500 } }), { events })).toMatchObject({
      verdict: "fail",
      detail: "peak context 2000/1500",
    });
    expect(verdict({ budget: { max_turns: 2, max_tool_calls: 5 } }, { events })).toBe("pass");
    expect(verdict({ budget: { max_tool_calls: 4 } }, { events })).toBe("fail");
    expect(verdict({ budget: { max_cost_usd: 0.5 } }, { events })).toBe("unknown");
    expect(grade(g({ budget: { max_cost_usd: 0.5 } }), { events, costUsd: 0.25 })).toMatchObject({
      verdict: "pass",
      detail: "cost $0.25/$0.5",
    });
  });
});

describe("rules, judges and scores", () => {
  it("grades a rule with its bound check, or leaves it unknown", () => {
    const events = session();
    const ruleCheck = (rule: string) =>
      rule === "tests-first"
        ? { check: g({ tool_order: { before: "Read", after: "Edit" } }) }
        : rule === "commit-tests"
          ? { applies: g({ tool_used: "Bash(git commit *)" }), check: g({ tool_used: "Bash" }) }
          : undefined;
    expect(grade(g({ rule: "tests-first" }), { events, ruleCheck })).toMatchObject({
      verdict: "pass",
      detail: "tool_order Read before Edit: call 1 precedes call 5",
    });
    expect(verdict({ rule: "other" }, { events, ruleCheck })).toBe("unknown");
    // A check that does not apply in the run decides nothing.
    expect(grade(g({ rule: "commit-tests" }), { events, ruleCheck })).toMatchObject({
      verdict: "unknown",
      detail: expect.stringMatching(/^does not apply \(tool_used Bash\(git commit \*\): /),
    });
    expect(verdict({ judge: "PASS if good" }, { events })).toBe("unknown");
  });

  it("scores the decided graders by weight and reports unknown weight apart", () => {
    const events = session();
    const score = gradeRun(
      [
        g({ skill_invoked: "security-checklist", weight: 3 }),
        g({ skill_invoked: "release-notes" }),
        g({ judge: "PASS if good", weight: 2 }),
      ],
      { events },
    );
    expect(score).toMatchObject({ score: 0.75, passed: 3, failed: 1, unknown: 2 });
    expect(gradeRun([g({ judge: "x" })], { events }).score).toBeNull();
  });

  it("makes a grader with a broken regex unknown instead of throwing", () => {
    const broken = {
      type: "regex",
      pattern: "(",
      weight: 1,
      match: "contains",
      target: "last_message",
    } as Grader;
    expect(grade(broken, { events: [], lastMessage: "x" }).verdict).toBe("unknown");
  });
});
