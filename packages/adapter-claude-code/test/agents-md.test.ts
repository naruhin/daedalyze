import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

/** A base directory with `repo/`, `home/` and `managed/`. */
function make(files: Record<string, string>): string {
  const base = mkdtempSync(join(tmpdir(), "dz-agents-"));
  bases.push(base);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(base, file)), { recursive: true });
    writeFileSync(join(base, file), text);
  }
  return base;
}
const refOf = (base: string, launchDir?: string) => ({
  root: join(base, "repo"),
  homeDir: join(base, "home"),
  managedDirs: { "claude-code": join(base, "managed") },
  ...(launchDir ? { launchDir } : {}),
});
const all = ["managed", "user", "project", "local"] as const;
const loads = async (base: string, launchDir?: string) =>
  Object.fromEntries(
    (await adapter.parse(refOf(base, launchDir), [...all])).nodes
      .filter((node) => node.kind === "instruction")
      .map((node) => [node.name, node.load]),
  );
const setting = (mode: string, id = "cc-plugin-agents-md@builtin") =>
  JSON.stringify({ pluginConfigs: { [id]: { options: { instructionFiles: mode } } } });

describe("AGENTS.md in Claude Code", () => {
  it("stands in for a missing CLAUDE.md, with its imports, up and down the tree", async () => {
    const base = make({
      "repo/AGENTS.md": "- Never skip tests.\n@docs/more.md\n",
      "repo/docs/more.md": "x",
      "repo/.claude/AGENTS.md": "x",
      "repo/.claude/rules/style.md": "x",
      "repo/.agents/AGENTS.md": "not read",
      "repo/AGENTS.override.md": "not read",
      "repo/api/AGENTS.md": "x",
      "repo/web/AGENTS.md": "x",
      "repo/web/CLAUDE.md": "x",
      "home/.claude/CLAUDE.md": "does not count",
    });
    expect(await loads(base)).toEqual({
      "AGENTS.md": "always",
      "docs/more.md": "always",
      ".claude/AGENTS.md": "always",
      ".claude/rules/style.md": "always",
      "api/AGENTS.md": "conditional",
      "web/CLAUDE.md": "conditional",
      "~/.claude/CLAUDE.md": "always",
    });
    // Started in web/, the CLAUDE.md there is on the path and switches AGENTS.md off.
    expect(await loads(base, "web")).toEqual({
      ".claude/rules/style.md": "always",
      "web/CLAUDE.md": "always",
      "~/.claude/CLAUDE.md": "always",
    });
  });

  it("is left out next to a CLAUDE.md, also a local one that was not asked for", async () => {
    const base = make({ "repo/AGENTS.md": "x", "repo/CLAUDE.local.md": "x" });
    const { nodes } = await adapter.parse({ root: join(base, "repo") }, ["project"]);
    expect(nodes).toEqual([]);
  });

  it("follows the setting of the user, and the managed one over it", async () => {
    const files = {
      "repo/AGENTS.md": "x",
      "repo/CLAUDE.md": "x",
      "repo/.claude/rules/scoped.md": '---\npaths: ["src/**"]\n---\nx',
      "home/.claude/settings.json": setting("claude-md-and-agents-md", "agents-md@builtin"),
    };
    expect(await loads(make(files))).toMatchObject({
      "AGENTS.md": "always",
      "CLAUDE.md": "always",
    });
    const managed = {
      "managed/managed-settings.json": setting("managed-only"),
      "managed/CLAUDE.md": "x",
    };
    expect(await loads(make({ ...files, ...managed }))).toEqual({
      "CLAUDE.md": "never",
      ".claude/rules/scoped.md": "conditional",
      "managed:claude-code/CLAUDE.md": "always",
    });
    // The project cannot choose, and switching the plugin off leaves CLAUDE.md only.
    const alone = { "repo/AGENTS.md": "x", "repo/.claude/settings.json": setting("claude-md") };
    expect(await loads(make(alone))).toEqual({ "AGENTS.md": "always" });
    const off = JSON.stringify({ enabledPlugins: { "cc-plugin-agents-md@builtin": false } });
    expect(await loads(make({ ...alone, "home/.claude/settings.json": off }))).toEqual({});
  });

  it("is not read twice when CLAUDE.md imports it", async () => {
    const both = { "home/.claude/settings.json": setting("claude-md-and-agents-md") };
    const base = make({ ...both, "repo/AGENTS.md": "x", "repo/CLAUDE.md": "@AGENTS.md\n" });
    const ir = await adapter.parse(refOf(base), [...all]);
    expect(ir.nodes.map((node) => node.name).sort()).toEqual(["AGENTS.md", "CLAUDE.md"]);
  });

  it.skipIf(process.platform === "win32")(
    "is not read twice when CLAUDE.md links to it",
    async () => {
      const base = make({
        "home/.claude/settings.json": setting("claude-md-and-agents-md"),
        "repo/AGENTS.md": "x",
      });
      symlinkSync("AGENTS.md", join(base, "repo/CLAUDE.md"));
      expect(await loads(base)).toEqual({ "CLAUDE.md": "always" });
    },
  );

  it("makes the vendor detected, marked as borrowed when it has no files of its own", async () => {
    const root = (files: Record<string, string>) => ({ root: join(make(files), "repo") });
    expect(await adapter.detect(root({ "repo/AGENTS.md": "x" }))).toEqual({
      vendor: "claude-code",
      files: ["AGENTS.md"],
      borrowed: true,
    });
    const own = await adapter.detect(root({ "repo/AGENTS.md": "x", "repo/.mcp.json": "{}" }));
    expect(own?.borrowed).toBeUndefined();
  });
});
