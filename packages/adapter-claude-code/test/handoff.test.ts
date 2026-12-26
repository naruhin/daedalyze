import type { AgentNode, IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { handsOn } from "../src/handoff.ts";

const agent = (name: string, tools?: string[], raw: Record<string, unknown> = {}): AgentNode => ({
  id: `claude-code:agent:project:${name}`,
  kind: "agent",
  name,
  vendor: "claude-code",
  layer: "project",
  source: { file: `.claude/agents/${name}.md`, range: [1, 5] },
  load: "on-invoke",
  raw,
  ...(tools ? { tools } : {}),
});
const skill = (raw = {}) =>
  ({ ...agent("ship", undefined, raw), kind: "skill" }) as unknown as IRNode;
const to = agent("builder");

describe("handsOn", () => {
  it("needs the tool Agent, by its old name too", () => {
    for (const tools of [
      undefined,
      ["*"],
      ["Read", "Agent"],
      ["Task"],
      ["Agent(builder, planner)"],
    ])
      expect(handsOn(agent("a", tools), to)).toMatchObject({ can: "yes" });
    expect(handsOn(agent("a", ["Read", "AgentX"]), to)).toMatchObject({
      can: "no",
      tools: ["Read", "AgentX", "Agent"],
    });
  });

  it("reads names in brackets that a list with commas cut in two", () => {
    expect(handsOn(agent("a", ["Read", "Agent(planner", "builder)"]), to)).toMatchObject({
      can: "yes",
      reason: expect.stringContaining("has Agent; "),
    });
  });

  it("adds a name to a list of names, which counts for claude --agent alone", () => {
    expect(handsOn(agent("a", ["Read", "Agent(planner)"]), to)).toEqual({
      can: "yes",
      reason: expect.stringContaining("it may only start planner"),
      tools: ["Read", "Agent(planner)", "Agent(builder)"],
    });
  });

  it("knows what forbids it, and what it cannot tell", () => {
    const denied = handsOn(agent("a", ["Agent"], { disallowedTools: "Write, Agent" }), to);
    expect(denied).toMatchObject({ can: "no" });
    expect(denied.tools).toBeUndefined();
    expect(handsOn(skill(), to).can).toBe("yes");
    expect(handsOn(skill({ context: "fork" }), to).can).toBe("unknown");
  });
});
