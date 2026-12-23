import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits } from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function copy(): string {
  const dir = mkdtempSync(join(tmpdir(), "dz-write-"));
  copies.push(dir);
  cpSync(fixture, dir, { recursive: true });
  return dir;
}

const ids = (ir: HarnessIR) => ir.nodes.map((n) => n.id).sort();

/** Removes `id` in a copy and parses again: exactly `gone` must be missing. */
async function removeAndParse(pick: (ir: HarnessIR) => string, gone: (ir: HarnessIR) => string[]) {
  const root = copy();
  const before = await adapter.parse({ root }, ["project"]);
  const id = pick(before);
  const write = adapter.write;
  if (!write) throw new Error("no write");
  const result = await write(before, { ops: [{ op: "remove", id }] }, { root });
  if ("refused" in result) throw new Error(result.refused[0]?.reason);
  const { edits } = result;
  await applyFileEdits(root, edits);
  const after = await adapter.parse({ root }, ["project"]);
  expect(ids(after)).toEqual(ids(before).filter((x) => !gone(before).includes(x)));
  return { root, edits };
}

describe("claude-code write: remove", () => {
  it("cuts the lines of one rule", async () => {
    const pick = (ir: HarnessIR) =>
      ir.nodes.find((n) => n.kind === "rule" && n.source.file === "CLAUDE.md")?.id ?? "";
    const { edits } = await removeAndParse(pick, (ir) => [pick(ir)]);
    expect(edits).toHaveLength(1);
    expect(edits[0]).toMatchObject({ file: "CLAUDE.md", newText: "" });
  });

  it("deletes a skill's directory", async () => {
    const id = "claude-code:skill:project:security-checklist";
    const { edits } = await removeAndParse(
      () => id,
      (ir) => ir.nodes.filter((n) => n.source.file.startsWith(".claude/skills/")).map((n) => n.id),
    );
    expect(edits).toEqual([{ file: ".claude/skills/security-checklist/SKILL.md", delete: true }]);
  });

  it("deletes one hook from settings.json and keeps the rest of the file as it was", async () => {
    const id = "claude-code:hook:project:PostToolUse:Edit|Write:0.0";
    const { root } = await removeAndParse(
      () => id,
      () => [id],
    );
    const text = readFileSync(join(root, ".claude/settings.json"), "utf8");
    expect(text).not.toContain("biome format");
    expect(text).toContain('"allow": ["Bash(npm test *)"]');
    expect(JSON.parse(text).hooks.PreToolUse).toHaveLength(1);
  });

  it("refuses what it cannot remove", async () => {
    const root = copy();
    const ir = await adapter.parse({ root }, ["project"]);
    const server = ir.nodes.find((n) => n.kind === "mcpServer");
    expect(
      await adapter.write?.(ir, { ops: [{ op: "remove", id: server?.id ?? "" }] }, { root }),
    ).toEqual({
      refused: [
        { op: 0, reason: expect.stringMatching(/removing a mcpServer is not supported yet/) },
      ],
    });
  });
});
