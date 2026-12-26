import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const all = (kinds: string[], ops: string[]) =>
  kinds.flatMap((kind) => ops.map((op) => `${kind}:${op}`));

writeConformanceSuite(adapter, {
  fixture: join(fixtures, "copilot"),
  keys: { paths: ["applyTo", "paths"] },
  writes: [
    ...all(["instruction", "rule", "skill", "agent"], ["setText", "remove"]),
    ...all(["skill", "agent"], ["description", "create"]),
    "agent:model",
    "agent:tools",
    "instruction:paths",
    "hook:remove",
    "mcpServer:remove",
    "rule:create",
    "hook:create",
    "mcpServer:create",
  ],
});
// Files of Claude Code, which Copilot reads as well.
writeConformanceSuite(adapter, {
  fixture: join(fixtures, "basic"),
  writes: ["command:setText", "command:remove", "hook:remove"],
});

const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-write-"));
  copies.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const nodes = async (root: string) => (await adapter.parse({ root })).nodes;
const idOf = async (root: string, name: string) =>
  (await nodes(root)).find((n) => n.name === name)?.id ?? `no ${name}`;
async function write(root: string, ...ops: IRPatchOp[]): Promise<string> {
  const result = await adapter.write?.(await adapter.parse({ root }), { ops }, { root });
  if (!result) throw new Error("no write");
  if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
  await applyFileEdits(root, result.edits);
  return "written";
}
const read = (root: string, file: string) => readFileSync(join(root, file), "utf8");

describe("Copilot write", () => {
  it("takes out the named hook, in and out of groups, whatever the file is called", async () => {
    const hooks = {
      preToolUse: [
        { bash: "one" },
        { matcher: "bash", hooks: [{ bash: "two" }, { bash: "three" }] },
      ],
    };
    const file = ".github/hooks/v1.0.json";
    const root = repo({ [file]: JSON.stringify({ version: 1, hooks }) });
    const commands = async () =>
      (await nodes(root)).map((n) => (n.raw as { bash: string }).bash).sort();
    expect(
      await write(root, { op: "remove", id: await idOf(root, "preToolUse:bash:v1.0.1.0") }),
    ).toBe("written");
    expect(await commands()).toEqual(["one", "three"]);
    expect(await write(root, { op: "remove", id: await idOf(root, "preToolUse:*:v1.0.0") })).toBe(
      "written",
    );
    expect(await commands()).toEqual(["three"]);
  });

  it("takes out servers that stand directly in the file", async () => {
    const root = repo({ ".mcp.json": '{ "a": { "command": "x" }, "b": { "command": "y" } }' });
    expect(await write(root, { op: "remove", id: await idOf(root, "a") })).toBe("written");
    expect(JSON.parse(read(root, ".mcp.json"))).toEqual({ b: { command: "y" } });
  });

  it("writes patterns under the key the file has", async () => {
    const [own, claude] = [".github/instructions/a.instructions.md", ".claude/rules/b.md"];
    const root = repo({
      [own]: '---\napplyTo: "src/**"\n---\n- A.\n',
      [claude]: '---\npaths: "src/**"\n---\n- B.\n',
    });
    for (const name of [own, claude])
      expect(
        await write(root, {
          op: "setField",
          id: await idOf(root, name),
          field: "paths",
          value: ["lib/**", "*.{ts,tsx}"],
        }),
      ).toBe("written");
    expect(read(root, own)).toContain("applyTo:");
    expect(read(root, claude)).not.toContain("applyTo");
    for (const node of (await nodes(root)).filter((n) => n.kind === "instruction"))
      expect(node.scope?.paths).toEqual(["lib/**", "**/*.{ts,tsx}"]);
  });

  it("creates files of Copilot's own, and refuses what it does not read", async () => {
    const root = repo({ "AGENTS.md": "- Be brief.\n" });
    const make = { op: "create", vendor: "copilot-cli", layer: "project", text: "Do it." } as const;
    const fields = { description: "Does it" };
    const api = ".github/instructions/api.instructions.md";
    expect(
      await write(
        root,
        { ...make, kind: "skill", name: "do-it", fields },
        { ...make, kind: "agent", name: "doer", fields: { ...fields, tools: ["view"] } },
        { ...make, kind: "instruction", name: api, fields: { paths: ["src/api/**", "lib/**"] } },
      ),
    ).toBe("written");
    expect(existsSync(join(root, ".github/skills/do-it/SKILL.md"))).toBe(true);
    expect(existsSync(join(root, ".github/agents/doer.agent.md"))).toBe(true);
    expect(read(root, api)).toBe("---\napplyTo: src/api/**, lib/**\n---\n\nDo it.\n");

    const refused = async (op: Partial<IRPatchOp>) => write(root, { ...make, ...op } as IRPatchOp);
    expect(await refused({ kind: "command", name: "c" })).toMatch(/create a skill/);
    expect(await refused({ kind: "agent", name: "b" })).toMatch(/needs a description/);
    expect(await refused({ kind: "instruction", name: "docs/a.md" })).toMatch(/reads AGENTS\.md/);
    expect(
      await refused({ kind: "instruction", name: "x/AGENTS.md", fields: { paths: ["a"] } }),
    ).toMatch(/limited to paths/);
    expect(
      await refused({ kind: "skill", name: "s", fields: { description: "x".repeat(1025) } }),
    ).toMatch(/more than 1024/);
  });

  it("does not delete code that instructions import", async () => {
    const root = repo({ "AGENTS.md": "- See @src/a.ts\n", "src/a.ts": "export {};\n" });
    expect(await write(root, { op: "remove", id: await idOf(root, "src/a.ts") })).toMatch(/import/);
  });

  it("adds hooks under both kinds of event names, and servers to the file that counts", async () => {
    const make = { op: "create", vendor: "copilot-cli", layer: "project" } as const;
    const hook = { ...make, kind: "hook", command: "node a.mjs" } as const;
    const server = { ...make, kind: "mcpServer", server: { command: "node" } } as const;
    const root = repo({ ".github/x": "" });
    expect(
      await write(
        root,
        { ...hook, event: "pre-tool-use", matcher: "Bash" },
        { ...hook, event: "agentStop" },
        { ...server, name: "a" },
      ),
    ).toBe("written");
    const command = { type: "command", command: "node a.mjs" };
    expect(JSON.parse(read(root, ".github/hooks/hooks.json"))).toEqual({
      version: 1,
      hooks: { PreToolUse: [{ matcher: "Bash", hooks: [command] }], agentStop: [command] },
    });
    expect(JSON.parse(read(root, ".github/mcp.json"))).toEqual({
      mcpServers: { a: { command: "node" } },
    });
    expect((await nodes(root)).map((n) => n.kind).sort()).toEqual(["hook", "hook", "mcpServer"]);

    // `.github/mcp.json` does not count next to this one, whose servers stand directly in it.
    const flat = repo({ ".mcp.json": '{ "b": { "command": "x" } }', ".github/mcp.json": "{}" });
    expect(await write(flat, { ...server, name: "a" })).toBe("written");
    expect(JSON.parse(read(flat, ".mcp.json"))).toEqual({
      b: { command: "x" },
      a: { command: "node" },
    });
    expect(await write(root, { ...hook, event: "stop", matcher: "Bash" })).toMatch(/ignores/);
    expect(await write(root, { ...hook, event: "nope" })).toMatch(/no event/);
  });
});
