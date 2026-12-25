import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type IRPatch, patchEdits, type Removal } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode, type TraceEvent } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Ablation,
  applyAblation,
  compareArms,
  estimateCost,
  executePlan,
  fakeDriver,
  Grader,
  gradeRun,
  loadDataset,
  normalizeGrader,
  planRuns,
  prepareAblation,
  prepareWorkspace,
  type RunRecord,
  resolveComponents,
  ruleStatuses,
} from "../src/index.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-ablate-"));
  roots.push(root);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), text);
  }
  return root;
}

const node = (n: Partial<IRNode> & Pick<IRNode, "id" | "kind" | "name">): IRNode =>
  ({
    vendor: "claude-code",
    layer: "project",
    source: { file: "CLAUDE.md", range: [1, 1] },
    load: "always",
    raw: {},
    ...n,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code"],
  nodes: [
    node({
      id: "cc:instruction:CLAUDE.md",
      kind: "instruction",
      name: "CLAUDE.md",
      source: { file: "CLAUDE.md", range: [1, 4] },
    }),
    node({
      id: "cc:rule:tests",
      kind: "rule",
      name: "CLAUDE.md#3",
      source: { file: "CLAUDE.md", range: [3, 3] },
      text: "Run `npm test` before every commit.",
    } as Partial<IRNode> & Pick<IRNode, "id" | "kind" | "name">),
    node({
      id: "cc:rule:polite",
      kind: "rule",
      name: "CLAUDE.md#4",
      source: { file: "CLAUDE.md", range: [4, 4] },
      text: "Be polite.",
    } as Partial<IRNode> & Pick<IRNode, "id" | "kind" | "name">),
    node({
      id: "cc:skill:deploy",
      kind: "skill",
      name: "deploy",
      load: "on-invoke",
      source: { file: ".claude/skills/deploy/SKILL.md", range: [1, 3] },
    }),
    node({
      id: "cc:mcpServer:github",
      kind: "mcpServer",
      name: "github",
      load: "on-invoke",
      source: { file: ".mcp.json", range: [1, 1] },
    } as Partial<IRNode> & Pick<IRNode, "id" | "kind" | "name">),
    node({
      id: "cc:tool:github:create_issue",
      kind: "tool",
      name: "create_issue",
      load: "on-invoke",
      server: "cc:mcpServer:github",
      source: { file: ".mcp.json", range: [1, 1] },
    } as Partial<IRNode> & Pick<IRNode, "id" | "kind" | "name">),
    node({
      id: "cc:skill:mine",
      kind: "skill",
      name: "mine",
      layer: "user",
      source: { file: "~/.claude/skills/mine/SKILL.md", range: [1, 1] },
    }),
  ],
  edges: [],
};

const FILES = {
  "CLAUDE.md": "# Rules\n\n- Run `npm test` before every commit.\n- Be polite.\n",
  ".claude/skills/deploy/SKILL.md": "---\nname: deploy\n---\n",
  ".claude/skills/deploy/scripts/run.sh": "echo deploy\n",
  ".mcp.json": '{ "mcpServers": { "github": { "command": "gh-mcp" } } }\n',
  ".daedalyze/rules/tests.yaml": `rule: run npm test before every commit
applies: { tool_used: "Bash(git commit *)" }
check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }
`,
  ".daedalyze/scenarios/work.yaml": "prompt: Do the work\nexpect:\n  - tool_used: Bash\n",
};

/** A Claude-Code-like removal: files, skill directories, rule lines. */
const adapter = {
  id: "claude-code",
  write: (ir: HarnessIR, patch: IRPatch, r: { root: string }) =>
    patchEdits(ir, patch, r, {
      vendor: "claude-code",
      remove: (n): Removal | { cannot: string } =>
        n.kind === "rule"
          ? "lines"
          : n.kind === "skill"
            ? "dir"
            : n.kind === "instruction"
              ? "file"
              : { cannot: `no ${n.kind}` },
    }),
};

describe("components to ablate", () => {
  it("are found by id, name, kind:name or rule text, in the project and local layers only", () => {
    const ids = (q: string) => {
      const r = resolveComponents(IR, q);
      return "error" in r ? r.error : r.nodes.map((n) => n.id);
    };
    expect(ids("cc:skill:deploy")).toEqual(["cc:skill:deploy"]);
    expect(ids("deploy")).toEqual(["cc:skill:deploy"]);
    expect(ids("mcpServer:github")).toEqual(["cc:mcpServer:github"]);
    expect(ids("run NPM test")).toEqual(["cc:rule:tests"]);
    expect(ids("mine")).toMatch(/no component "mine" in the project or local layer/);
    expect(ids("e")).toMatch(/names 2 components; give an id/);
  });

  it("go with what lived in their files or lines, and are removed only in the copy", async () => {
    const root = repo(FILES);
    const skill = await prepareAblation(IR, IR.nodes[3] as IRNode, adapter, { root });
    expect(skill.edits.map((e) => e.file)).toEqual([
      ".claude/skills/deploy/SKILL.md",
      ".claude/skills/deploy/scripts/run.sh",
    ]);
    const instruction = await prepareAblation(IR, IR.nodes[0] as IRNode, adapter, { root });
    expect([...instruction.removed].sort()).toEqual([
      "cc:instruction:CLAUDE.md",
      "cc:rule:polite",
      "cc:rule:tests",
    ]);
    const rule = await prepareAblation(IR, IR.nodes[1] as IRNode, adapter, { root });
    expect(rule.edits).toEqual([{ file: "CLAUDE.md", range: [3, 3], newText: "" }]);
    expect([...rule.removed]).toEqual(["cc:rule:tests"]);
    const server = await prepareAblation(IR, IR.nodes[4] as IRNode, adapter, { root });
    expect(server).toMatchObject({ edits: [], mcpOff: ["github"] });
    expect([...server.removed].sort()).toEqual([
      "cc:mcpServer:github",
      "cc:tool:github:create_issue",
    ]);
    await expect(prepareAblation(IR, IR.nodes[6] as IRNode, adapter, { root })).rejects.toThrow(
      /user layer/,
    );
    const command = { ...IR.nodes[3], id: "cc:command:x", kind: "command", name: "x" } as IRNode;
    const ir = { ...IR, nodes: [...IR.nodes, command] };
    await expect(prepareAblation(ir, command, adapter, { root })).rejects.toThrow(
      /^cannot remove cc:command:x: no command$/,
    );
  });
});

it("takes a linked skill out of the copy and never follows the link to the original", async () => {
  const { ".claude/skills/deploy/SKILL.md": skill, ...rest } = FILES;
  const root = repo({ ...rest, "shared/deploy/SKILL.md": skill });
  rmSync(join(root, ".claude/skills"), { recursive: true, force: true });
  mkdirSync(join(root, ".claude/skills"));
  // An absolute link: taken as it is, it would lead from the copy to the original.
  symlinkSync(join(root, "shared/deploy"), join(root, ".claude/skills/deploy"), "junction");
  const ablation = await prepareAblation(IR, IR.nodes[3] as IRNode, adapter, { root });
  expect(ablation.edits).toEqual([{ file: ".claude/skills/deploy", delete: true }]);
  expect([...ablation.removed]).toEqual(["cc:skill:deploy"]);

  const workspace = await prepareWorkspace(root);
  try {
    await applyAblation(workspace.dir, ablation);
    expect(existsSync(join(workspace.dir, ".claude/skills/deploy"))).toBe(false);
    expect(existsSync(join(root, ".claude/skills/deploy/SKILL.md"))).toBe(true);
    // A link made since that does lead there is refused.
    const edits = [{ file: "l/SKILL.md", range: [1, 1] as [number, number], newText: "" }];
    symlinkSync(join(root, "shared/deploy"), join(workspace.dir, "l"), "junction");
    await expect(applyAblation(workspace.dir, { ...ablation, edits })).rejects.toThrow(/outside/);
  } finally {
    await workspace.dispose();
  }
});

describe("ablation runs", () => {
  it("run each arm after its baseline, without the component, and compare", async () => {
    const root = repo(FILES);
    const { scenarios, rules } = await loadDataset(root);
    const rule = await prepareAblation(IR, IR.nodes[1] as IRNode, adapter, { root });
    const skill = await prepareAblation(IR, IR.nodes[3] as IRNode, adapter, { root });
    const ablations = new Map<string, Ablation>([
      [rule.id, rule],
      [skill.id, skill],
    ]);
    const plan = planRuns(scenarios, {
      vendors: ["claude-code"],
      runs: 2,
      ablate: [
        { id: rule.id, vendor: "claude-code" },
        { id: skill.id, vendor: "claude-code" },
        { id: "codex:rule:x", vendor: "codex" },
      ],
    });
    expect(plan.runs.map((r) => `${r.ablate ?? "-"}#${r.index}`)).toEqual([
      "-#1",
      "-#2",
      "cc:rule:tests#1",
      "cc:rule:tests#2",
      "cc:skill:deploy#1",
      "cc:skill:deploy#2",
    ]);
    const seen: string[] = [];
    const batch = await executePlan(plan, {
      root,
      ir: IR,
      rules,
      ablations,
      drivers: {
        "claude-code": fakeDriver("claude-code", (r) => {
          const claude = readFileSync(join(r.workdir, "CLAUDE.md"), "utf8");
          const hasSkill = existsSync(join(r.workdir, ".claude/skills/deploy/SKILL.md"));
          seen.push(`${claude.includes("npm test")} ${hasSkill}`);
          // The agent follows the rule even without it; without the skill it does nothing.
          return {
            actions: hasSkill
              ? [
                  { tool: "Bash", input: { command: "npm test" } },
                  { tool: "Bash", input: { command: "git commit -m x" } },
                ]
              : [{ reply: "Cannot deploy." }],
          };
        }),
      },
    });
    expect(seen).toEqual([
      "true true",
      "true true",
      "false true",
      "false true",
      "true false",
      "true false",
    ]);
    // The original is untouched.
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toBe(FILES["CLAUDE.md"]);
    expect(batch.records.map((r) => r.ablated ?? "-")).toEqual(
      plan.runs.map((r) => r.ablate ?? "-"),
    );
    const removed = batch.records[2]?.rules?.find((x) => x.rule === "cc:rule:tests");
    expect(removed).toMatchObject({
      loaded: false,
      how: "removed for ablation",
      removed: true,
      checks: [{ verdict: "pass" }],
    });

    const arms = compareArms(batch.records);
    expect(arms.map((a) => [a.component, a.with, a.without, a.delta])).toEqual([
      ["cc:rule:tests", 1, 1, 0],
      ["cc:skill:deploy", 1, 0, -1],
    ]);

    const statuses = ruleStatuses(
      IR,
      rules,
      batch.records.map((r) => ({
        vendor: r.vendor,
        ...(r.ablated ? { ablated: r.ablated } : {}),
        rules: r.rules ?? [],
      })),
    );
    expect(statuses.find((s) => s.rule === "cc:rule:tests")).toMatchObject({
      status: "redundant",
      // Baseline counts leave the arms out.
      runs: 2,
      pass: 2,
      without: { runs: 2, pass: 2, fail: 0 },
    });
  });
});

describe("compareArms", () => {
  const SKILL = "cc:skill:deploy";
  type Result = RunRecord["results"][number];
  const called = (used: boolean, wanted = true, ids = [SKILL]): Result => ({
    label: `${wanted ? "" : "not "}skill_invoked deploy`,
    type: wanted ? "skill_invoked" : "not",
    weight: 1,
    verdict: used === wanted ? "pass" : "fail",
    detail: "",
    use: { ids, used },
  });
  const judged = (verdict: Result["verdict"]): Result => ({
    label: "llm good",
    type: "llm",
    weight: 1,
    verdict,
    detail: "",
  });
  const ran = (results: Result[], more: Partial<RunRecord> = {}): RunRecord => {
    const count = (v: Result["verdict"]) => results.filter((r) => r.verdict === v).length;
    const decided = count("pass") + count("fail");
    return {
      runId: "r",
      scenario: "ship",
      dataset: "default",
      file: "f",
      vendor: "claude-code",
      index: 1,
      status: "completed",
      startedAt: "",
      durationMs: 1,
      score: decided > 0 ? count("pass") / decided : null,
      passed: count("pass"),
      failed: count("fail"),
      unknown: count("unknown"),
      results,
      events: [],
      ...more,
    } as RunRecord;
  };
  const without = { ablated: SKILL };

  it("compares the result only, and counts the use of the component apart", () => {
    const [arm] = compareArms([
      ran([called(true), judged("pass")]),
      ran([called(false), judged("pass")]),
      ran([called(false), judged("pass")], without),
      ran([called(false), judged("pass")], without),
      // A negative case: the skill was used where it should not be.
      ran([called(true, false), judged("pass")], { scenario: "typo" }),
      ran([called(false, false), judged("fail")], { scenario: "typo", ...without }),
    ]);
    expect(arm).toEqual({
      component: SKILL,
      vendor: "claude-code",
      scenarios: [
        {
          dataset: "default",
          scenario: "ship",
          with: 1,
          without: 1,
          always: "passed",
          use: { used: 1, runs: 2 },
        },
        { dataset: "default", scenario: "typo", with: 1, without: 0, use: { used: 1, runs: 1 } },
      ],
      with: 1,
      without: 0.5,
      delta: -0.5,
      use: { used: 2, runs: 3 },
      verdict: { kind: "not-enough-data", p: expect.any(Number), cases: 2, runs: 1 },
    });
  });

  it("does not compare a scenario that only asks whether the component was used", () => {
    const [arm] = compareArms([
      ran([called(true)]),
      ran([called(false)], without),
      ran([called(false)], { ...without, status: "error", score: 0 }),
    ]);
    expect(arm).toMatchObject({ with: null, without: null, delta: null });
    expect(arm?.scenarios[0]).toMatchObject({ useOnly: true, use: { used: 1, runs: 1 } });
  });

  it("tells a useful, a useless and a harmful component apart, and one nobody uses", () => {
    /** Three cases of five runs; how many of the five pass with the component and without it. */
    const verdict = (withIt: number, without: number, used = true, wanted = true) => {
      const side = (passed: number, own: boolean) =>
        ["a", "b", "c"].flatMap((scenario) =>
          Array.from({ length: 5 }, (_, i) =>
            ran([called(own && used, wanted), judged(i < passed ? "pass" : "fail")], {
              scenario,
              ...(own ? {} : without_),
            }),
          ),
        );
      const records = [...side(withIt, true), ...side(without, false)];
      const [arm] = compareArms(records);
      // The order in which runs end does not matter.
      expect(compareArms(records.reverse())[0]?.verdict).toEqual(arm?.verdict);
      return arm?.verdict.kind;
    };
    const without_ = without;
    expect(verdict(5, 1)).toBe("helps");
    expect(verdict(4, 4)).toBe("no-difference");
    expect(verdict(1, 5)).toBe("harms");
    expect(verdict(5, 1, false)).toBe("not-used");
    // Not used where it should not be: no reason to say so.
    expect(verdict(4, 4, false, false)).toBe("no-difference");
  });

  it("keeps the use of other components, and leaves out a run that ended on an error", () => {
    const other = (used: boolean) => called(used, true, ["cc:skill:other"]);
    const [arm] = compareArms([
      ran([other(true), judged("pass")]),
      ran([other(false), judged("pass")], without),
      ran([called(true), judged("pass")], { scenario: "ends" }),
      ran([called(false), judged("pass")], {
        scenario: "ends",
        ...without,
        status: "error",
        score: 0,
      }),
    ]);
    expect(arm?.scenarios.map((s) => [s.with, s.without])).toEqual([
      [1, 0.5],
      [1, null],
    ]);
    // Only the second scenario asks for the component itself.
    expect(arm?.use).toEqual({ used: 1, runs: 1 });
  });

  it("has no score for a scenario whose runs all broke, and no use from a broken run", () => {
    const broke = { status: "error" as const, score: 0 };
    const [arm] = compareArms([
      ran([called(false), judged("fail")], broke),
      ran([called(false), judged("fail")], { ...without, ...broke }),
    ]);
    expect(arm?.scenarios).toEqual([
      { dataset: "default", scenario: "ship", with: null, without: null },
    ]);
    expect(arm?.verdict).toEqual({ kind: "not-enough-data", p: null, cases: 0, runs: 0 });
  });

  it("marks a scenario that ended alike in every run on both sides", () => {
    const pair = (scenario: string, withIt: "pass" | "fail", other: "pass" | "fail") => [
      ran([judged(withIt)], { scenario }),
      ran([judged(withIt)], { scenario }),
      ran([judged(other)], { scenario, ...without }),
    ];
    const [arm] = compareArms([
      ...pair("hard", "fail", "fail"),
      ...pair("easy", "pass", "pass"),
      ...pair("telling", "pass", "fail"),
      // One run of four ended another way.
      ...pair("mixed", "fail", "fail"),
      ran([judged("pass")], { scenario: "mixed" }),
      // Nothing on the other side.
      ran([judged("fail")], { scenario: "half" }),
      ran([judged("fail")], { scenario: "half", ...without, status: "error", score: 0 }),
    ]);
    expect(arm?.scenarios.map((s) => [s.scenario, s.always])).toEqual([
      ["hard", "failed"],
      ["easy", "passed"],
      ["telling", undefined],
      ["mixed", undefined],
      ["half", undefined],
    ]);
  });

  it("knows when a hook, a file or a server is all a grader asks about", () => {
    const node = (id: string, kind: string, extra: object) => ({
      ...IR.nodes[0],
      id,
      kind,
      name: id,
      vendor: "claude-code",
      ...extra,
    });
    const file = (path: string) => ({ source: { file: path, range: [1, 1] } });
    const ir = {
      ...IR,
      nodes: [
        node("stop", "hook", { rawEvent: "Stop", matcher: "*" }),
        node("pre-a", "hook", { rawEvent: "PreToolUse", matcher: "Bash" }),
        node("pre-b", "hook", { rawEvent: "PreToolUse", matcher: "Edit" }),
        node("api", "instruction", { load: "conditional", ...file("src/api/CLAUDE.md") }),
        node("tracker", "mcpServer", {}),
      ],
    } as unknown as HarnessIR;
    const events = [
      {
        type: "tool.call",
        tool: "mcp__tracker__create",
        callId: "1",
        ts: "2026-01-01T00:00:00Z",
        refs: [],
        agentPath: ["main"],
        vendor: "claude-code",
      },
    ] as unknown as TraceEvent[];
    const use = (grader: unknown) =>
      gradeRun([Grader.parse(normalizeGrader(grader))], { ir, events }).results[0]?.use;
    expect(use({ hook_fired: "Stop" })).toEqual({ ids: ["stop"], used: false });
    // Taking one of two away does not decide it.
    expect(use({ hook_fired: "PreToolUse" })).toBeUndefined();
    expect(use({ hook_fired: "PreToolUse:Bash" })).toEqual({ ids: ["pre-a"], used: false });
    expect(use({ instruction_loaded: "src/api/*.md" })).toEqual({ ids: ["api"], used: false });
    expect(use({ tool_used: { tool: "mcp__tracker__create", min: 3 } })).toEqual({
      ids: ["tracker"],
      used: true,
    });
    expect(use({ tool_used: "Bash" })).toBeUndefined();
  });

  it("knows the component behind not, and leaves the score of the scenario as it was", () => {
    const evidence = {
      ir: IR,
      events: [
        {
          type: "skill.invoked",
          skill: "deploy",
          ts: "2026-01-01T00:00:00Z",
          refs: [],
          agentPath: ["main"],
        },
      ] as never,
    };
    const run = gradeRun(
      [
        { type: "not", weight: 1, grader: { type: "skill_invoked", skill: "deploy", weight: 1 } },
        { type: "skill_invoked", skill: "nowhere", weight: 1 },
      ] as never,
      evidence,
    );
    expect(run.results.map((r) => r.use)).toEqual([{ ids: [SKILL], used: true }, undefined]);
    expect(run.score).toBe(0);
  });
});

describe("ablation costs", () => {
  it("give each arm its own max_cost_usd", async () => {
    const root = repo({
      ".daedalyze/scenarios/work.yaml":
        "prompt: Do it\nmax_cost_usd: 0.5\nexpect:\n  - tool_used: Bash\n",
    });
    const { scenarios } = await loadDataset(root);
    const plan = planRuns(scenarios, {
      vendors: ["claude-code"],
      runs: 1,
      ablate: [{ id: "cc:skill:deploy", vendor: "claude-code" }],
    });
    expect(estimateCost(plan).ceiling).toBe(1);
    const batch = await executePlan(plan, {
      root,
      ablations: new Map([
        [
          "cc:skill:deploy",
          {
            id: "cc:skill:deploy",
            vendor: "claude-code",
            label: "skill deploy",
            edits: [],
            removed: new Set(["cc:skill:deploy"]),
            mcpOff: [],
          },
        ],
      ]),
      drivers: { "claude-code": fakeDriver("claude-code", () => ({ costUsd: 0.5, actions: [] })) },
    });
    expect(batch.records.map((r) => r.status)).toEqual(["completed", "completed"]);
  });
});

describe("what the agent changed", () => {
  it.each([
    ["the cut of the ablation", false],
    ["what the driver prepared", true],
  ])("does not hold %s", async (_what, prepares) => {
    const root = repo({
      "CLAUDE.md": "# Shop\n\n- Always answer in one sentence.\n- Never edit generated files.\n",
      "settings.json": "{}",
      ".daedalyze/scenarios/one.yaml":
        "prompt: Do it\nexpect:\n  - { judge: { criteria: PASS if done, focus: result } }\n",
    });
    const seen: string[] = [];
    const file = "CLAUDE.md";
    const plan = planRuns((await loadDataset(root)).scenarios, {
      vendors: ["claude-code"],
      runs: 1,
      ablate: [{ id: "rule", vendor: "claude-code" }],
    });
    const fake = fakeDriver("claude-code", () => ({
      actions: [{ write: "src/a.ts", text: "export {};" }, { reply: "Done" }],
    }));
    await executePlan(plan, {
      root,
      drivers: {
        "claude-code": async (request) => {
          if (prepares) {
            writeFileSync(join(request.workdir, "settings.json"), '{"changed": "by the driver"}');
            await request.prepared?.();
          }
          return fake(request);
        },
      },
      ablations: new Map([
        [
          "rule",
          {
            id: "rule",
            vendor: "claude-code",
            label: "rule",
            edits: [{ file, range: [3, 3], newText: "" }],
            removed: new Set(["rule"]),
            mcpOff: [],
          },
        ],
      ]),
      judge: {
        model: "j",
        call: async ({ prompt }) => {
          seen.push(prompt);
          return { text: '{"verdict":"PASS","reason":"r"}' };
        },
      },
    });
    expect(seen).toHaveLength(4);
    for (const prompt of seen) {
      expect(prompt).toContain("=== src/a.ts ===\nexport {};");
      expect(prompt).not.toContain("CLAUDE.md");
      expect(prompt).not.toContain("settings.json");
    }
  });
});
