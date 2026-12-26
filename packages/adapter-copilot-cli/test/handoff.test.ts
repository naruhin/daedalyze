import type { AgentNode, IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { handsOn } from "../src/handoff.ts";

const agent = (name: string, raw: Record<string, unknown> = {}): AgentNode => ({
  id: `copilot-cli:agent:project:${name}`,
  kind: "agent",
  name,
  vendor: "copilot-cli",
  layer: "project",
  source: { file: `.github/agents/${name}.agent.md`, range: [1, 5] },
  load: "on-invoke",
  raw,
  ...(Array.isArray(raw.tools) ? { tools: raw.tools } : {}),
});
const skill = { ...agent("ship"), kind: "skill" } as unknown as IRNode;

describe("handsOn", () => {
  it("needs the tool agent in a list of tools", () => {
    expect(handsOn(agent("a"), agent("b")).can).toBe("yes");
    expect(handsOn(agent("a", { tools: ["read", "agent"] }), agent("b")).can).toBe("yes");
    expect(handsOn(agent("a", { tools: ["read"] }), agent("b"))).toMatchObject({
      can: "no",
      tools: ["read", "agent"],
    });
  });

  it("an agent kept from the model is started by nobody but the user", () => {
    const hidden = agent("b", { "disable-model-invocation": true });
    expect(handsOn(skill, agent("b")).can).toBe("yes");
    expect(handsOn(skill, hidden)).toMatchObject({ can: "no" });
    expect(handsOn(skill, hidden).tools).toBeUndefined();
  });
});
