import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adapter as claudeCode } from "../../packages/adapter-claude-code/src/index.ts";
import { adapter as custom } from "../../packages/adapter-custom/src/index.ts";
import { instructedBy, linkReferences, mergeIR } from "../../packages/adapter-kit/src/index.ts";

const repo = {
  root: join(fileURLToPath(new URL(".", import.meta.url)), "../../fixtures/custom-spec/repo"),
};

describe("vendor instructions linked to a custom layout", () => {
  it("adds references edges from CLAUDE.md to ai-spec nodes after mergeIR", async () => {
    const merged = mergeIR([await claudeCode.parse(repo), await custom.parse(repo)]);
    const ir = await linkReferences(merged, repo);
    const fromClaude = ir.edges
      .filter(
        (e) => e.type === "references" && e.from === "claude-code:instruction:project:CLAUDE.md",
      )
      .map((e) => e.to)
      .sort();
    expect(fromClaude).toEqual([
      "ai-spec:agent:project:implementer",
      "ai-spec:document:project:api-conventions",
      "ai-spec:document:project:project-overview",
      "ai-spec:document:project:refunds",
      "ai-spec:instruction:project:coding-standards",
      "ai-spec:skill:project:release-notes",
    ]);
    expect(instructedBy(ir, "ai-spec:document:project:project-overview").map((n) => n.id)).toEqual([
      "ai-spec:agent:project:planner",
      "claude-code:instruction:project:CLAUDE.md",
    ]);
  });

  it("is idempotent and does not link the index manifest, which is no node", async () => {
    const merged = mergeIR([await claudeCode.parse(repo), await custom.parse(repo)]);
    const once = await linkReferences(merged, repo);
    expect(await linkReferences(once, repo)).toEqual(once);
    expect(once.edges.some((e) => e.to.includes("_index"))).toBe(false);
  });

  it("links a policy body to the file it names by a relative path", async () => {
    const ir = await linkReferences(await custom.parse(repo), repo);
    // `.ai/policies/` holds no reference; the skill body is not an instruction.
    expect(
      ir.edges.filter((e) => e.type === "references" && e.from.includes(":instruction:")),
    ).toEqual([]);
  });
});
