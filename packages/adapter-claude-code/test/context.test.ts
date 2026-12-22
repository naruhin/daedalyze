import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const repo = {
  root: join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo"),
};
const parts = (items: { nodeId: string; part: string }[]) =>
  Object.fromEntries(items.map((item) => [item.nodeId.replace("claude-code:", ""), item.part]));

describe("claude-code resolveContext", () => {
  it("main agent: instructions in full, listings, MCP by name only", async () => {
    const ir = await adapter.parse(repo);
    const items = adapter.resolveContext(ir, { phase: "session-start" });
    expect(parts(items)).toEqual({
      "agent:project:code-reviewer": "metadata",
      "instruction:project:CLAUDE.md": "full",
      "mcpServer:project:tracker": "name",
      "skill:project:security-checklist": "metadata",
    });
    const skill = items.find((i) => i.nodeId.endsWith("security-checklist"));
    expect(skill?.truncate).toEqual({ unit: "chars", max: "security-checklist".length + 2 + 1536 });
  });

  it("leaves out a command with disable-model-invocation", async () => {
    const ir = await adapter.parse(repo);
    const ids = adapter.resolveContext(ir, { phase: "session-start" }).map((i) => i.nodeId);
    expect(ids).not.toContain("claude-code:command:project:release-notes");
  });

  it("subagent: its body, the CLAUDE.md chain and its preloaded skills", async () => {
    const ir = await adapter.parse(repo);
    const items = adapter.resolveContext(ir, { phase: "session-start", agent: "code-reviewer" });
    expect(parts(items)).toEqual({
      "agent:project:code-reviewer": "full",
      "instruction:project:CLAUDE.md": "full",
      "mcpServer:project:tracker": "name",
      "skill:project:security-checklist": "full",
    });
    expect(items.every((i) => i.origin === "computed")).toBe(true);
    expect(adapter.resolveContext(ir, { phase: "session-start", agent: "nobody" })).toEqual([]);
  });

  it("marks the undocumented skill listing of a subagent as unknown", async () => {
    const ir = await adapter.parse(repo);
    const agent = ir.nodes.find((n) => n.kind === "agent");
    if (!agent) throw new Error("no agent");
    const plain = { ...ir, nodes: ir.nodes.map((n) => (n === agent ? { ...n, raw: {} } : n)) };
    const items = adapter.resolveContext(plain, { phase: "session-start", agent: "code-reviewer" });
    const skill = items.find((i) => i.nodeId.endsWith("security-checklist"));
    expect(skill).toMatchObject({ part: "metadata", origin: "unknown" });
  });
});
