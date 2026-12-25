import type { ModelCall } from "@daedalyze/adapter-kit";
import { type HarnessIR, IR_SCHEMA_VERSION, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  acceptProposals,
  componentText,
  GENERATE_SYSTEM,
  generateCases,
  generatedProposals,
  generatePrompt,
  generationTargets,
  type PinnedModel,
  pickPaths,
  proposalsYaml,
} from "../src/index.ts";

const node = (kind: string, name: string, extra: Record<string, unknown> = {}): IRNode =>
  ({
    id: `claude-code:${kind}:${(extra.layer as string) ?? "project"}:${name}`,
    name,
    kind,
    vendor: "claude-code",
    layer: "project",
    source: { file: `.claude/${kind}s/${name}.md`, range: [1, 1] },
    load: "on-invoke",
    raw: { body: "SECRET BODY TEXT" },
    ...extra,
  }) as IRNode;

const IR: HarnessIR = {
  schemaVersion: IR_SCHEMA_VERSION,
  vendors: ["claude-code"],
  nodes: [
    node("skill", "security-checklist", {
      description: "Checks a change for injection, secrets and unsafe defaults.",
      triggers: ["security review"],
    }),
    node("skill", "release-notes", { description: "Writes release notes from merged changes." }),
    node("skill", "my-own", { layer: "user", description: "A skill of the user layer." }),
    node("agent", "code-reviewer", { description: "Reviews diffs." }),
    node("agent", "old-reviewer", { description: "Old.", status: "deprecated" }),
    node("rule", "no-direct-db-access", {
      text: "Never query the DB directly; use the repository layer.",
    }),
    node("rule", "blank", { text: "  " }),
    node("instruction", "CLAUDE.md", { load: "always" }),
  ],
  edges: [],
};

describe("generationTargets", () => {
  it("lists project skills, agents and rules by kind, without the user layer", () => {
    const targets = generationTargets(IR);
    expect(targets.map((t) => `${t.kind} ${t.name}`)).toEqual([
      "skill release-notes",
      "skill security-checklist",
      "agent code-reviewer",
      "rule no-direct-db-access",
    ]);
    expect(generationTargets(IR, { kinds: ["rule"] }).map((t) => t.name)).toEqual([
      "no-direct-db-access",
    ]);
    expect(generationTargets(IR, { names: ["code-reviewer"] }).map((t) => t.kind)).toEqual([
      "agent",
    ]);
  });

  it("asks once for a component several vendors share", () => {
    const codex = (n: IRNode): IRNode =>
      ({ ...n, id: n.id.replace("claude-code", "codex"), vendor: "codex" }) as IRNode;
    const both: HarnessIR = {
      ...IR,
      vendors: ["claude-code", "codex"],
      nodes: [
        ...IR.nodes,
        codex(node("skill", "security-checklist", { description: "Same skill for Codex." })),
        codex(
          node("rule", "AGENTS.md#1", {
            text: "Never query the DB directly; use the repository layer.",
          }),
        ),
        codex(node("agent", "reviewer")),
      ],
    };
    const targets = generationTargets(both);
    expect(targets.map((t) => `${t.kind} ${t.name} ${t.vendors.join("+")}`)).toEqual([
      "skill release-notes claude-code",
      "skill security-checklist claude-code+codex",
      "agent code-reviewer claude-code",
      "agent reviewer codex",
      "rule no-direct-db-access claude-code+codex",
    ]);
    expect(generationTargets(both, { vendor: "codex" }).map((t) => t.name)).toEqual([
      "security-checklist",
      "reviewer",
      "AGENTS.md#1",
    ]);
  });

  it("asks for a criterion of the result, with the text of the component when it is given", () => {
    const targets = generationTargets(IR);
    const skill = targets.find((t) => t.name === "security-checklist");
    if (!skill) throw new Error("target missing");
    const text = componentText(
      "Contact ops@example.com.\npassword: hunter2hunter2\n1. No secrets.\n",
    );
    expect(text).toBe("Contact [REDACTED:email].\npassword: [REDACTED:assignment]\n1. No secrets.");
    expect(componentText("x".repeat(20_000))).toHaveLength(8000);
    const prompt = generatePrompt({ ...skill, text }, targets, { positive: 1, negative: 1 });
    expect(prompt).toContain(`<text>\n${text}\n</text>\n</component>`);
    expect(prompt).toContain("it never mentions the skill, whether it was used");
    expect(prompt).toContain('"criterion"');
    expect(generatePrompt(skill, targets, { positive: 1, negative: 1 })).not.toContain("<text>");
  });

  it("asks with descriptions and the rule text, never file bodies", () => {
    const targets = generationTargets(IR);
    const skill = targets.find((t) => t.name === "security-checklist");
    const rule = targets.find((t) => t.kind === "rule");
    if (!skill || !rule) throw new Error("targets missing");
    const prompt = generatePrompt(skill, targets, { positive: 2, negative: 1 });
    expect(prompt).toContain('<component kind="skill" name="security-checklist">');
    expect(prompt).toContain("trigger phrases: security review");
    expect(prompt).toContain("- skill release-notes: Writes release notes");
    expect(prompt).toContain("- subagent code-reviewer: Reviews diffs.");
    expect(prompt).toContain("Write 2 positive and 1 negative cases for this skill.");
    expect(prompt).not.toContain("SECRET BODY TEXT");
    expect(prompt).not.toContain("no-direct-db-access");
    const rulePrompt = generatePrompt(rule, targets, { positive: 1, negative: 1 });
    expect(rulePrompt).toContain('<component kind="rule">\nNever query the DB directly');
    expect(rulePrompt).toContain('"criterion"');
    expect(GENERATE_SYSTEM).toMatch(/Do not name the component/);
    expect(GENERATE_SYSTEM).toMatch(/there is no diff, branch, pull request/);
    expect(GENERATE_SYSTEM).toMatch(/does not ask for what the component would add/);
    expect(GENERATE_SYSTEM).toMatch(
      /There is no network, and installed dependencies are not copied/,
    );
    expect(GENERATE_SYSTEM).toMatch(/Nobody answers questions during the run/);
    expect(GENERATE_SYSTEM).toMatch(/one to three things .* passes every sound way/);
    expect(prompt).not.toContain("<repository-files>");
    const grounded = generatePrompt(skill, targets, { positive: 1, negative: 1 }, [
      "README.md",
      "src/api/users.ts",
    ]);
    expect(grounded).toMatch(
      /^<repository-files>\nREADME\.md\nsrc\/api\/users\.ts\n<\/repository-files>\n\n<component/,
    );
  });

  it("picks the shallowest paths when the tree is large", () => {
    const files = ["a/b/c/deep.ts", "z.md", "a/b/mid.ts", "a/top.ts", "b/top.ts"];
    expect(pickPaths(files, 3)).toEqual(["a/top.ts", "b/top.ts", "z.md"]);
    expect(pickPaths(files)).toEqual([...files].sort());
  });
});

function model(reply: (call: ModelCall) => string | Error): PinnedModel & { calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  return {
    model: "gen-model",
    calls,
    call: async (call) => {
      calls.push(call);
      const r = reply(call);
      if (r instanceof Error) throw r;
      return { text: r, costUsd: 0.04 };
    },
  };
}

const CASES = JSON.stringify({
  cases: [
    {
      polarity: "positive",
      prompt: "Check src/api for injection before we merge.",
      criterion: "PASS if the reply names the unescaped query.",
    },
    {
      polarity: "negative",
      prompt: "Write the release notes for 2.1.",
      criterion: "PASS if the reply lists the changes.",
    },
    { polarity: "positive", prompt: "A case without a criterion." },
  ],
});
const RULE_CASES = JSON.stringify({
  cases: [
    {
      polarity: "positive",
      prompt: "Add a function that loads a user by id.",
      criterion: "PASS if the reply uses the repository layer, not a direct query.",
    },
    { polarity: "negative", prompt: "Rename the README title to Daedalyze." },
  ],
});

describe("generateCases", () => {
  it("makes one call per component and turns the cases into proposals", async () => {
    const targets = generationTargets(IR, { names: ["security-checklist", "no-direct-db-access"] });
    const m = model((call) => (call.prompt.includes('kind="rule"') ? RULE_CASES : CASES));
    const result = await generateCases(targets, generationTargets(IR), m, { parallel: 1 });
    expect(m.calls).toHaveLength(2);
    expect(m.calls[0]?.effort).toBe("medium");
    expect(result.costUsd).toBeCloseTo(0.08);
    const { proposals, dropped } = generatedProposals(result.results, {
      model: "gen-model",
      taken: new Set(["security-checklist-pos"]),
    });
    // One of the skill, one of the rule: without a criterion a case proves nothing.
    expect(dropped).toBe(2);
    expect(proposals.map((p) => [p.name, p.expect])).toEqual([
      [
        "security-checklist-pos-2",
        [
          { skill_invoked: "security-checklist" },
          { judge: { criteria: "PASS if the reply names the unescaped query.", focus: "result" } },
        ],
      ],
      [
        "security-checklist-neg",
        [
          { not: { skill_invoked: "security-checklist" } },
          { judge: { criteria: "PASS if the reply lists the changes.", focus: "result" } },
        ],
      ],
      [
        "rule-never-query-the-db-pos",
        [
          {
            judge: {
              criteria: "PASS if the reply uses the repository layer, not a direct query.",
              focus: "result",
            },
          },
        ],
      ],
    ]);
    expect(proposals[0]).toMatchObject({
      accept: false,
      vendors: ["claude-code"],
      tags: ["generated", "skill", "positive"],
      generated: {
        model: "gen-model",
        component: "claude-code:skill:project:security-checklist",
        polarity: "positive",
      },
    });
  });

  it("keeps going past a failed call and stops at the cost limit", async () => {
    const targets = generationTargets(IR);
    let n = 0;
    const m = model(() => (++n === 1 ? new Error("claude: rate limited") : "no json here"));
    const result = await generateCases(targets, targets, m, { parallel: 1, maxCostUsd: 0.03 });
    // The failed call cost nothing; the second cost $0.04 and reached the limit.
    expect(result.results.map((r) => r.error)).toEqual([
      "claude: rate limited",
      "reply is not JSON",
    ]);
    expect(result.skipped.map((t) => t.name)).toEqual(["code-reviewer", "no-direct-db-access"]);
    expect(result.stopped).toBe("reached --max-cost $0.03");
  });

  it("writes a proposals file that dataset accept turns into scenarios", async () => {
    const targets = generationTargets(IR, { names: ["code-reviewer"] });
    const result = await generateCases(
      targets,
      targets,
      model(() => CASES),
    );
    const { proposals } = generatedProposals(result.results, { model: "gen-model" });
    const text = proposalsYaml({
      dataset: "generated",
      created: "2026-12-22T10:00:00.000Z",
      proposals,
    });
    expect(text).toMatch(/^# Scenario proposals from daedalyze dataset generate\./);
    const accepted = acceptProposals(text, true);
    expect(accepted.errors).toEqual([]);
    expect(accepted.accepted.map((a) => a.data)).toEqual([
      {
        name: "code-reviewer-pos",
        prompt: "Check src/api for injection before we merge.",
        tags: ["generated", "agent", "positive"],
        vendors: ["claude-code"],
        max_turns: 30,
        expect: [
          { agent_spawned: "code-reviewer" },
          { judge: { criteria: "PASS if the reply names the unescaped query.", focus: "result" } },
        ],
      },
      {
        name: "code-reviewer-neg",
        prompt: "Write the release notes for 2.1.",
        tags: ["generated", "agent", "negative"],
        vendors: ["claude-code"],
        max_turns: 30,
        expect: [
          { not: { agent_spawned: "code-reviewer" } },
          { judge: { criteria: "PASS if the reply lists the changes.", focus: "result" } },
        ],
      },
    ]);
    expect(accepted.accepted[0]?.comment).toBe(
      "Generated by gen-model as a positive case of claude-code:agent:project:code-reviewer (2026-12-22); reviewed on acceptance.",
    );
  });
});
