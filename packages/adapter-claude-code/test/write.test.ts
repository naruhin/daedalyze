import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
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

/** Parse, write, parse again on every fixture with a harness of this vendor. */
const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const AGENT = ["agent:setText", "agent:description", "agent:model", "agent:tools", "agent:remove"];
for (const [name, writes] of [
  [
    "basic",
    [
      ...AGENT,
      ...["rule", "instruction", "skill", "command"].flatMap((k) => [
        `${k}:setText`,
        `${k}:remove`,
      ]),
      "instruction:paths",
      "skill:description",
      "command:model",
      "hook:remove",
    ],
  ],
  ["managed", [...AGENT, "skill:setText", "command:setText"]],
  ["workspace", ["rule:setText", "instruction:setText", "skill:description"]],
] as const)
  writeConformanceSuite(adapter, { fixture: join(fixtures, name), writes });

describe("claude-code write: text and fields", () => {
  async function apply(files: Record<string, string>, pick: string, ...ops: object[]) {
    const root = mkdtempSync(join(tmpdir(), "dz-write-"));
    copies.push(root);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    const ir = await adapter.parse({ root }, ["project"]);
    const id = ir.nodes.find((n) => n.id.includes(pick))?.id ?? pick;
    const patch = { ops: ops.map((op) => ({ id, ...op }) as IRPatchOp) };
    const result = await adapter.write?.(ir, patch, { root });
    if (!result) throw new Error("no write");
    if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
    await applyFileEdits(root, result.edits);
    return readFileSync(join(root, Object.keys(files)[0] ?? ""), "utf8");
  }
  const set = (field: string, value: unknown) => ({ op: "setField", field, value });

  it("writes tools the way the file has them", async () => {
    const file = ".claude/agents/a.md";
    const agent = (tools: string) => ({
      [file]: `---\nname: a\ndescription: d\n${tools}---\nBody\n`,
    });
    const tools = async (old: string, value: unknown) =>
      (await apply(agent(old), ":agent:", set("tools", value))).split("\n").slice(3, -3).join("\n");
    expect(await tools("tools: Read, Grep # few\n", ["Read", "Bash"])).toBe(
      "tools: Read, Bash # few",
    );
    expect(await tools("tools: [Read, Grep]\n", ["Bash"])).toBe("tools: [Bash]");
    expect(await tools("", ["Read", "Bash"])).toBe("tools: Read, Bash");
    // A comma inside a rule of Bash would split it.
    expect(await tools("tools: Read\n", ["Bash(a, b)"])).toBe("tools:\n  - Bash(a, b)");
    expect(await tools("tools:\n  - Read # why\n  # soon gone\n  - Grep\n", ["Bash", "Read"])).toBe(
      "tools:\n  - Bash\n  - Read # why",
    );
  });

  it("limits a rules file to paths and back, relative to its directory", async () => {
    const files = { "app/.claude/rules/r.md": "- Never skip.\n" };
    const at = "app/.claude/rules";
    const scoped = await apply(files, at, set("paths", ["app/src/**", "app/*.ts"]));
    expect(scoped).toBe('---\npaths:\n  - src/**\n  - "*.ts"\n---\n- Never skip.\n');
    expect(await apply({ "app/.claude/rules/r.md": scoped }, at, set("paths", null))).toBe(
      "- Never skip.\n",
    );
    expect(await apply(files, at, set("paths", ["src/**"]))).toMatch(/always inside app\//);
  });

  it("does several things to one file at once", async () => {
    const files = {
      ".claude/agents/a.md": "---\nname: a\ndescription: d # keep\n---\n\nOld\n",
    };
    expect(
      await apply(
        files,
        ":agent:",
        { op: "setText", text: "New" },
        set("description", "e: f"),
        set("model", "opus"),
      ),
    ).toBe('---\nname: a\ndescription: "e: f" # keep\nmodel: opus\n---\n\nNew\n');
  });

  it("refuses with a reason", async () => {
    const claude = { "CLAUDE.md": "- Never a.\n- Never b.\n" };
    const agent = { ".claude/agents/a.md": "---\nname: a\ndescription: d\n---\nB\n" };
    const text = (value: string) => ({ op: "setText", text: value });
    expect(await apply(claude, ":instruction:", set("paths", ["x"]))).toMatch(/only files of/);
    expect(await apply(claude, ":instruction:", set("description", "x"))).toMatch(/no description/);
    expect(await apply(claude, ":rule:", text("a\n\n- b"))).toMatch(/not one list item/);
    expect(await apply(claude, ":rule:", text(" "))).toMatch(/empty/);
    expect(await apply(claude, ":rule:", text("Never c"), { op: "remove" })).toMatch(
      /operations 1 and 2 change the same lines/,
    );
    expect(await apply(agent, ":agent:", text("x"), { op: "remove" })).toMatch(
      /deleted by the same/,
    );
    expect(await apply(agent, ":agent:", set("description", null))).toMatch(/needs a description/);
    expect(await apply(agent, ":agent:", set("tools", "Read"))).toMatch(/takes a list/);
    expect(await apply(agent, ":agent:", set("tools", []))).toMatch(/delete the field/);
    expect(await apply(agent, ":agent:", set("model", "a\nb"))).toMatch(/line break/);
    const bad = { ".claude/agents/a.md": "---\nname: [a\n---\nB\n" };
    expect(await apply(bad, ":agent:", set("model", "opus"))).toMatch(/not valid YAML/);
  });

  it("removes a component named twice once", async () => {
    const claude = { "CLAUDE.md": "- Never a.\n- Never b.\n" };
    expect(await apply(claude, ":rule:", { op: "remove" }, { op: "remove" })).toBe("- Never b.\n");
  });
});
