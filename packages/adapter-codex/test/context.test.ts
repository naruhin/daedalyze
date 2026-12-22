import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
const parts = (items: { nodeId: string; part: string }[]) =>
  Object.fromEntries(items.map((item) => [item.nodeId.replace("codex:", ""), item.part]));

describe("codex resolveContext", () => {
  it("main agent: AGENTS.md chain, skills by name, agents by description, MCP by name", async () => {
    const ir = await adapter.parse({ root });
    expect(parts(adapter.resolveContext(ir, { phase: "session-start" }))).toEqual({
      "agent:project:reviewer": "metadata",
      "instruction:project:AGENTS.md": "full",
      "mcpServer:project:tracker": "name",
      "skill:project:security-checklist": "name",
    });
  });

  it("custom agent: its instructions plus the inherited context", async () => {
    const ir = await adapter.parse({ root });
    expect(
      parts(adapter.resolveContext(ir, { phase: "session-start", agent: "reviewer" })),
    ).toEqual({
      "agent:project:reviewer": "full",
      "instruction:project:AGENTS.md": "full",
      "mcpServer:project:tracker": "name",
      "skill:project:security-checklist": "name",
    });
  });

  it("cuts the AGENTS.md chain at project_doc_max_bytes, dropping the deepest file", async () => {
    const copy = mkdtempSync(join(tmpdir(), "dz-codex-"));
    try {
      cpSync(root, copy, { recursive: true });
      writeFileSync(join(copy, ".codex/config.toml"), "project_doc_max_bytes = 100\n");
      const ir = await adapter.parse({ root: copy, launchDir: "src/api" });
      const node = (file: string) =>
        ir.nodes.find((n) => n.id === `codex:instruction:project:${file}`);
      expect(node("AGENTS.md")).toMatchObject({
        load: "always",
        ext: { truncatedToBytes: 100, maxBytes: 100 },
      });
      expect(node("src/api/AGENTS.md")).toMatchObject({
        load: "never",
        ext: { notLoaded: "size-budget", maxBytes: 100 },
      });
      const items = adapter.resolveContext(ir, { phase: "session-start" });
      expect(
        items.find((i) => i.nodeId === "codex:instruction:project:AGENTS.md")?.truncate,
      ).toEqual({
        unit: "bytes",
        max: 100,
      });
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  });
});
