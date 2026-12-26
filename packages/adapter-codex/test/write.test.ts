import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { applyFileEdits, type IRPatchOp } from "@daedalyze/adapter-kit";
import { writeConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/basic/repo");
const copies: string[] = [];
afterEach(() => {
  for (const dir of copies.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("codex write: remove", () => {
  it("removes a hook from hooks.json, an agent file and AGENTS.md rules", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-write-"));
    copies.push(root);
    cpSync(fixture, root, { recursive: true });
    const before = await adapter.parse({ root }, ["project"]);
    const hook = "codex:hook:project:PreToolUse:^Bash$:0.0";
    const agent = before.nodes.find((n) => n.kind === "agent")?.id ?? "";
    const rule = before.nodes.find((n) => n.kind === "rule" && n.source.file === "AGENTS.md");
    const write = adapter.write;
    if (!write) throw new Error("no write");
    const result = await write(
      before,
      { ops: [hook, agent, rule?.id ?? ""].map((id) => ({ op: "remove" as const, id })) },
      { root },
    );
    if ("refused" in result) throw new Error(result.refused[0]?.reason);
    await applyFileEdits(root, result.edits);
    const after = await adapter.parse({ root }, ["project"]);
    const gone = before.nodes
      .map((n) => n.id)
      .filter((id) => !after.nodes.some((n) => n.id === id));
    expect(gone.sort()).toEqual([agent, hook, rule?.id].sort());
    expect(
      JSON.parse(readFileSync(join(root, ".codex/hooks.json"), "utf8")).hooks.PreToolUse,
    ).toEqual([{ matcher: "^Bash$", hooks: [] }]);
  });
});

/** Parse, write, parse again on every fixture with a harness of this vendor. */
const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
for (const [name, writes] of [
  [
    "basic",
    [
      ...["rule", "instruction", "skill", "agent"].flatMap((k) => [`${k}:setText`, `${k}:remove`]),
      "skill:description",
      "agent:description",
      "agent:model",
      "hook:remove",
      "mcpServer:remove",
      ...["skill", "agent", "rule", "hook", "mcpServer"].map((k) => `${k}:create`),
    ],
  ],
  ["codex-plugins", ["mcpServer:remove", "mcpServer:create"]],
] as const)
  writeConformanceSuite(adapter, { fixture: join(fixtures, name), writes });

describe("codex write: config.toml and new files", () => {
  const repo = (files: Record<string, string>) => {
    const root = mkdtempSync(join(tmpdir(), "dz-write-"));
    copies.push(root);
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  };
  const write = async (root: string, ops: IRPatchOp[], launchDir?: string) => {
    const at = { root, ...(launchDir ? { launchDir } : {}) };
    const result = await adapter.write?.(await adapter.parse(at, ["project"]), { ops }, at);
    if (!result) throw new Error("no write");
    if ("refused" in result) return result.refused.map((r) => r.reason).join("; ");
    await applyFileEdits(root, result.edits);
    return "written";
  };

  it("removes hooks of config.toml by the id the parser gives them", async () => {
    const root = repo({
      ".codex/config.toml": [
        "[[hooks.Stop]]",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "one"',
        "",
        "[[hooks.Stop.hooks]]",
        'type = "command"',
        'command = "two"',
        "",
      ].join("\n"),
    });
    const hooks = async () =>
      (await adapter.parse({ root }, ["project"])).nodes.filter((n) => n.kind === "hook");
    const [first] = await hooks();
    expect(first?.id).toMatch(/0\.0@config\.toml$/);
    expect(await write(root, [{ op: "remove", id: first?.id ?? "" }])).toBe("written");
    expect((await hooks()).map((h) => (h.raw as { command: string }).command)).toEqual(["two"]);
  });

  it("creates files Codex reads, and refuses the rest", async () => {
    const root = repo({ "app/x": "" });
    const make = {
      op: "create",
      vendor: "codex",
      layer: "project",
      text: "Do\\it\n\nnow",
    } as const;
    const fields = { description: 'say "hi"' };
    expect(await write(root, [{ ...make, kind: "agent", name: "a", fields }], "app")).toBe(
      "written",
    );
    expect(readFileSync(join(root, "app/.codex/agents/a.toml"), "utf8")).toBe(
      "name = \"a\"\ndescription = \"say \\\"hi\\\"\"\ndeveloper_instructions = '''\nDo\\it\n\nnow\n'''\n",
    );
    expect(await write(root, [{ ...make, kind: "instruction", name: "app/AGENTS.md" }])).toBe(
      "written",
    );
    expect(await write(root, [{ ...make, kind: "instruction", name: "a.md" }])).toMatch(
      /only AGENTS/,
    );
    expect(await write(root, [{ ...make, kind: "command", name: "c" }])).toMatch(/no commands/);
    expect(await write(root, [{ ...make, kind: "agent", name: "b" }])).toMatch(/description/);
    const tools = { ...fields, tools: ["Read"] };
    expect(await write(root, [{ ...make, kind: "agent", name: "b", fields: tools }])).toMatch(
      /no tools/,
    );
  });

  const hook = {
    op: "create",
    vendor: "codex",
    layer: "project",
    kind: "hook",
    event: "pre-tool-use",
    matcher: "Bash",
    command: 'node "a b.mjs"',
  } as const;
  const server = {
    op: "create",
    vendor: "codex",
    layer: "project",
    kind: "mcpServer",
    name: "docs",
  } as const;

  it("puts a hook where the directory has its hooks", async () => {
    const root = repo({
      ".codex/config.toml":
        '[[hooks.PreToolUse]]\n[[hooks.PreToolUse.hooks]]\ntype = "command"\ncommand = "one" # ours\n',
    });
    expect(await write(root, [hook, { ...hook, event: "Stop", matcher: undefined }])).toBe(
      "written",
    );
    const text = readFileSync(join(root, ".codex/config.toml"), "utf8");
    expect(text).toContain('command = "one" # ours\n\n[[hooks.PreToolUse]]\nmatcher = "Bash"\n');
    const { nodes } = await adapter.parse({ root }, ["project"]);
    expect(nodes.map((n) => n.name)).toEqual([
      "PreToolUse:*:0.0@config.toml",
      "PreToolUse:Bash:1.0@config.toml",
      "Stop:*:0.0@config.toml",
    ]);
    // Only a switch for hooks that stand elsewhere.
    const other = repo({ ".codex/config.toml": '[hooks.state."x:stop:0:0"]\nenabled = false\n' });
    expect(await write(other, [hook])).toBe("written");
    expect(JSON.parse(readFileSync(join(other, ".codex/hooks.json"), "utf8"))).toEqual({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: 'node "a b.mjs"' }] }],
      },
    });
  });

  it("writes a server by names of variables, and refuses what Codex would take literally", async () => {
    const root = repo({ "app/x": "" });
    const url = "https://x.example/mcp";
    expect(
      await write(root, [{ ...server, server: { url, bearerVar: "DOCS_TOKEN" } }], "app"),
    ).toBe("written");
    expect(readFileSync(join(root, "app/.codex/config.toml"), "utf8")).toBe(
      `[mcp_servers.docs]\nurl = "${url}"\nbearer_token_env_var = "DOCS_TOKEN"\n`,
    );
    // biome-ignore lint/suspicious/noTemplateCurlyInString: variable syntax of other vendors
    const variable = { command: "node", args: ["${HOME}/x.mjs"] };
    expect(await write(root, [{ ...server, server: variable }])).toMatch(/does not say/);
    const inline = repo({ ".codex/config.toml": "mcp_servers = { a = { command = 'x' } }\n" });
    expect(await write(inline, [{ ...server, server: { command: "node" } }])).toMatch(/inline/);
    expect(await write(root, [{ ...hook, event: "Notification" }])).toMatch(/no event/);
    expect(await write(root, [{ ...hook, event: "stop" }])).toMatch(/ignores a matcher/);
    expect(await write(root, [{ ...hook, layer: "local" }])).toMatch(/no local layer/);
  });
});
