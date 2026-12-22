import { describe, expect, it } from "vitest";
import { buildTree, compactCount, tokenText } from "../src/tree.ts";
import { recorded } from "./recorded.ts";

describe("buildTree", () => {
  const tree = buildTree(recorded("workspace/ir"));

  it("groups the recorded IR of fixtures/basic by vendor and kind", () => {
    expect(tree.map((v) => [v.vendor, v.count])).toEqual([
      ["claude-code", 8],
      ["codex", 6],
    ]);
    expect(tree[0]?.children.map((k) => k.label)).toEqual([
      "Instructions",
      "Skills",
      "Agents",
      "Commands",
      "Hooks",
      "MCP servers",
    ]);
  });

  it("describes a component with tokens, origin and source", () => {
    const agents = tree[0]?.children.find((k) => k.kind === "agent");
    expect(agents?.children[0]).toEqual({
      type: "component",
      id: "claude-code:agent:project:code-reviewer",
      kind: "agent",
      label: "code-reviewer",
      description: "≈22 tokens",
      tooltip: [
        "code-reviewer (agent, claude-code)",
        ".claude/agents/code-reviewer.md:1",
        "Layer: project · Load: on-invoke",
        "Tokens: 22 (approximate, local estimate)",
        "Reviews a change for correctness and style. Use after code was modified.",
      ].join("\n"),
      location: { file: ".claude/agents/code-reviewer.md", line: 1 },
    });
  });

  it("sorts components by name and keeps vendors without nodes", () => {
    const instructions = tree[0]?.children.find((k) => k.kind === "instruction");
    expect(instructions?.children.map((c) => c.label)).toEqual([
      ".claude/rules/api.md",
      "CLAUDE.md",
    ]);
    expect(buildTree({ vendors: ["custom"], nodes: [] })).toEqual([
      { type: "vendor", id: "custom", vendor: "custom", count: 0, children: [] },
    ]);
  });

  it("shows layers other than project", () => {
    const ir = recorded("workspace/ir");
    const node = ir.nodes[0];
    if (!node) throw new Error("no node");
    node.layer = "user";
    node.tokens = { count: 1500, method: "api" };
    const item = buildTree({ vendors: ir.vendors, nodes: [node] })[0]?.children[0]?.children[0];
    expect(item?.description).toBe("1.5k tokens · user");
    expect(item?.tooltip).toContain("counted by the provider API");
  });
});

describe("token text", () => {
  it("is compact and marks the local estimate", () => {
    expect(compactCount(950)).toBe("950");
    expect(compactCount(1000)).toBe("1k");
    expect(compactCount(1234)).toBe("1.2k");
    expect(compactCount(34_567)).toBe("35k");
    expect(compactCount(1_500_000)).toBe("1.5M");
    expect(tokenText({ count: 22, method: "local" })).toBe("≈22 tokens");
    expect(tokenText({ count: 22, method: "api" })).toBe("22 tokens");
    expect(tokenText(undefined)).toBeUndefined();
  });
});
