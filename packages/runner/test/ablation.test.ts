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
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import {
  type Ablation,
  applyAblation,
  compareArms,
  estimateCost,
  executePlan,
  fakeDriver,
  loadDataset,
  planRuns,
  prepareAblation,
  prepareWorkspace,
  resolveComponents,
  ruleStatuses,
  summarize,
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

    const arms = compareArms(summarize(batch.records));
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
