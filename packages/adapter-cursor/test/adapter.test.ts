import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ReadLog, type RepoRef, recordReads } from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { headerOf } from "../src/common.ts";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function write(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-cursor-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const repoOf = (files: Record<string, string>, launchDir?: string): RepoRef => ({
  root: write(files),
  ...(launchDir ? { launchDir } : {}),
});
const withHome = (files: Record<string, string>, home: Record<string, string>): RepoRef => ({
  root: write(files),
  homeDir: write(home),
});

const USER = ["user", "project", "local"] as const;
const skill = (about = "x", more = "") =>
  `---\nname: any\ndescription: ${about}\n${more}---\nBody\n`;
const agent = (name: string) => `---\nname: ${name}\ndescription: x\n---\nBody\n`;
const rule = (header: string, text = "Text.") => `---\n${header}\n---\n${text}\n`;
const start = { phase: "session-start" } as const;

/** What does not load, with the reason. */
const reasonOf = (ir: HarnessIR, file: string) =>
  ir.nodes.find((n) => n.source.file === file && n.kind !== "rule")?.ext?.notLoaded;
const loadOf = (ir: HarnessIR, file: string) => {
  const node = ir.nodes.find((n) => n.source.file === file && n.kind !== "rule");
  return node && [node.load, ...(node.scope?.paths ?? [])];
};
const atStart = (ir: HarnessIR, agent?: string) =>
  adapter
    .resolveContext(ir, { ...start, ...(agent ? { agent } : {}) })
    .map((i) => [i.nodeId.replace(/^cursor:/, ""), i.part, i.origin]);

describe("detect", () => {
  it.each([
    ".cursor/rules/a.mdc",
    ".cursor/skills/a/SKILL.md",
    ".cursor/agents/a.md",
    ".cursor/commands/a.md",
    ".cursor/hooks.json",
    ".cursor/mcp.json",
    ".cursorrules",
  ])("takes %s for a harness of Cursor", async (file) => {
    const found = await adapter.detect(repoOf({ [file]: "{}", "CLAUDE.md": "x" }));
    expect(found?.borrowed).toBeUndefined();
    expect(found?.files).toHaveLength(1);
  });

  it("only borrows the files of other tools", async () => {
    const files = { "AGENTS.md": "x", ".claude/skills/a/SKILL.md": skill(), ".mcp.json": "{}" };
    expect(await adapter.detect(repoOf(files))).toEqual({
      vendor: "cursor",
      files: ["AGENTS.md", ".claude/skills"],
      borrowed: true,
      apart: true,
    });
  });

  it("does not take what else is kept in .cursor", async () => {
    const files = { ".cursor/environment.json": "{}", ".cursor/worktrees.json": "{}" };
    expect(await adapter.detect(repoOf(files))).toBeNull();
  });
});

describe("the header", () => {
  it("is read line by line where YAML refuses it", () => {
    const { data, broken, body } = headerOf(
      rule(
        "description: Tests: how to write them\nglobs: **/*.ts, *.tsx # all\nalwaysApply: false",
      ),
    );
    expect(broken).toBe(true);
    expect(data).toEqual({
      description: "Tests: how to write them",
      globs: "**/*.ts, *.tsx",
      alwaysApply: false,
    });
    expect(body).toBe("Text.\n");
  });

  it("may have a list, quotes and comments", () => {
    const { data } = headerOf(
      rule("# a comment\nglobs:\n  - \"**/*.ts\"\n  - *.css\nmodel: 'fast'"),
    );
    expect(data).toEqual({ globs: ["**/*.ts", "*.css"], model: "fast" });
  });

  it("is not there without the lines around it", () => {
    expect(headerOf("Text.\n")).toMatchObject({ data: {}, present: false, broken: false });
  });
});

describe("rules", () => {
  it("load by their header", async () => {
    const ir = await adapter.parse(
      repoOf({
        ".cursor/rules/always.mdc": rule("description: x\nglobs: a.ts\nalwaysApply: true"),
        ".cursor/rules/files.mdc": rule("description: x\nglobs: /src/**, *.md"),
        ".cursor/rules/deep/er/told.mdc": rule("description: x\nglobs:\nalwaysApply: false"),
        ".cursor/rules/named.mdc": rule("alwaysApply: false"),
        ".cursor/rules/README.md": "About the rules.\n",
      }),
    );
    expect(loadOf(ir, ".cursor/rules/always.mdc")).toEqual(["always"]);
    expect(loadOf(ir, ".cursor/rules/files.mdc")).toEqual(["conditional", "src/**", "*.md"]);
    expect(loadOf(ir, ".cursor/rules/README.md")).toBeUndefined();
    // The one with a description is offered to the model, the one without is not.
    expect(atStart(ir)).toEqual([
      ["instruction:project:.cursor/rules/always.mdc", "full", "computed"],
      ["instruction:project:.cursor/rules/deep/er/told.mdc", "metadata", "computed"],
    ]);
  });

  it("of a directory count for its files, and for all once it is opened", async () => {
    const files = {
      "app/.cursor/rules/a.mdc": rule("alwaysApply: true"),
      "app/.cursor/rules/b.mdc": rule("globs: src/**"),
      "lib/.cursor/rules/c.mdc": rule("alwaysApply: true"),
      ".cursor/rules/top.mdc": rule("alwaysApply: true"),
    };
    const above = await adapter.parse(repoOf(files));
    expect(loadOf(above, "app/.cursor/rules/a.mdc")).toEqual(["conditional", "app/**"]);
    expect(loadOf(above, "app/.cursor/rules/b.mdc")).toEqual(["conditional", "app/src/**"]);
    const inside = await adapter.parse(repoOf(files, "app"));
    expect(loadOf(inside, "app/.cursor/rules/a.mdc")).toEqual(["always"]);
    expect(loadOf(inside, "app/.cursor/rules/b.mdc")).toEqual(["conditional", "src/**"]);
    expect(loadOf(inside, ".cursor/rules/top.mdc")).toEqual(["always"]);
    expect(loadOf(inside, "lib/.cursor/rules/c.mdc")).toBeUndefined();
  });
});

describe("AGENTS.md and CLAUDE.md", () => {
  it("load once when their text is the same, and are not looked for in hidden directories", async () => {
    const ir = await adapter.parse(
      repoOf({
        "AGENTS.md": "- Never x\n",
        "CLAUDE.md": "- Never x\n",
        "CLAUDE.local.md": "Mine\n",
        "app/AGENTS.md": "- Never x\n",
        "app/CLAUDE.md": "- Never y\n",
        ".claude/CLAUDE.md": "- Never z\n",
      }),
    );
    expect(reasonOf(ir, "CLAUDE.md")).toBe("same-text");
    expect(reasonOf(ir, "app/AGENTS.md")).toBe("same-text");
    expect(loadOf(ir, "app/CLAUDE.md")).toEqual(["conditional", "app/**"]);
    expect(loadOf(ir, "CLAUDE.local.md")).toEqual(["always"]);
    expect(loadOf(ir, ".claude/CLAUDE.md")).toBeUndefined();
  });

  it("do not bring what they name with @", async () => {
    const ir = await adapter.parse(repoOf({ "CLAUDE.md": "@docs/a.md\n", "docs/a.md": "A\n" }));
    expect(ir.nodes.map((n) => n.source.file)).toEqual(["CLAUDE.md"]);
  });

  it("are cut after 100 KB", async () => {
    const ir = await adapter.parse(
      repoOf({ "AGENTS.md": "x".repeat(102_401), "CLAUDE.md": "y".repeat(102_400) }),
    );
    expect(adapter.resolveContext(ir, start).map((i) => i.truncate)).toEqual([
      { unit: "bytes", max: 102_400 },
      undefined,
    ]);
  });
});

describe("skills", () => {
  it("of one path in one directory are one, the folder of Cursor first", async () => {
    const ir = await adapter.parse(
      repoOf({
        ".agents/skills/a/SKILL.md": skill(),
        ".codex/skills/a/SKILL.md": skill(),
        ".claude/skills/a/SKILL.md": skill(),
        ".cursor/skills/group/a/SKILL.md": skill(),
        ".codex/skills/.system/b/SKILL.md": skill(),
        ".codex/skills/skill-creator/SKILL.md": skill(),
      }),
    );
    const found = ir.nodes.map((n) => [n.name, n.source.file, n.ext?.notLoaded]);
    expect(found.sort()).toEqual([
      ["a", ".agents/skills/a/SKILL.md", "overridden"],
      ["a", ".claude/skills/a/SKILL.md", undefined],
      ["a", ".codex/skills/a/SKILL.md", "overridden"],
      ["a", ".cursor/skills/group/a/SKILL.md", undefined],
    ]);
  });

  it("are listed at start unless they have files, or are for the user alone", async () => {
    const ir = await adapter.parse(
      repoOf({
        ".cursor/skills/plain/SKILL.md": skill(),
        ".cursor/skills/scoped/SKILL.md": skill("x", 'paths: ["*.py"]\n'),
        ".cursor/skills/manual/SKILL.md": "---\ndisable-model-invocation: true\n---\nBody\n",
        ".cursor/skills/silent/SKILL.md": "---\nname: silent\n---\nBody\n",
        "app/.cursor/skills/near/SKILL.md": skill(),
      }),
    );
    expect(atStart(ir)).toEqual([["skill:project:plain", "metadata", "computed"]]);
    expect(reasonOf(ir, ".cursor/skills/silent/SKILL.md")).toBe("no-metadata");
    const touched = (path: string) =>
      adapter.resolveContext(ir, { phase: "file-access", path }).map((i) => i.nodeId);
    expect(touched("a.py")).toEqual(["cursor:skill:project:scoped"]);
    expect(touched("app/x.ts")).toEqual(["cursor:skill:project:near"]);
  });

  it("have their description cut", async () => {
    const ir = await adapter.parse(
      repoOf({ ".cursor/skills/long/SKILL.md": skill("d".repeat(1600)) }),
    );
    const [item] = adapter.resolveContext(ir, start);
    expect(item?.truncate).toEqual({ unit: "chars", max: "long: ".length + 1536 });
  });
});

describe("subagents", () => {
  const files = {
    "AGENTS.md": "x\n",
    ".cursor/agents/team/review.md": agent("review"),
    ".claude/agents/review.md": agent("review"),
    ".cursor/agents/my_helper.md": "---\ndescription: x\n---\nBody\n",
    ".cursor/agents/empty.md": "---\nname: empty\n---\n",
    ".cursor/agents/README.md": "About them.\n",
  };

  it("are called by their name or their file, the first of a name wins", async () => {
    const ir = await adapter.parse(repoOf(files));
    const agents = ir.nodes.filter((n) => n.kind === "agent");
    expect(agents.map((n) => [n.source.file, n.name, n.ext?.notLoaded]).sort()).toEqual([
      [".claude/agents/review.md", "review", "overridden"],
      [".cursor/agents/empty.md", "empty", "no-text"],
      [".cursor/agents/my_helper.md", "my-helper", undefined],
      [".cursor/agents/team/review.md", "review", undefined],
    ]);
  });

  it("get their text; what else reaches them is not known", async () => {
    const ir = await adapter.parse(repoOf(files));
    expect(atStart(ir, "review")).toEqual([
      ["agent:project:my-helper", "metadata", "unknown"],
      ["agent:project:review", "full", "computed"],
      ["instruction:project:AGENTS.md", "full", "unknown"],
    ]);
    expect(atStart(ir, "nobody")).toEqual([]);
  });
});

describe("the home directory", () => {
  it("adds skills, and loses to the repository with agents and servers but not with commands", async () => {
    const servers = '{"mcpServers":{"db":{"command":"db","env":{"KEY":"s3cret-value"}}}}';
    const files = {
      ".cursor/skills/a/SKILL.md": skill(),
      ".cursor/agents/a.md": agent("a"),
      ".cursor/commands/a.md": "Do it.\n",
      ".cursor/mcp.json": '{"mcpServers":{"db":{"command":"db"}}}',
    };
    const ir = await adapter.parse(
      withHome(files, { ...files, ".cursor/mcp.json": servers }),
      USER,
    );
    const lost = ir.nodes.filter((n) => n.ext?.notLoaded).map((n) => [n.kind, n.layer]);
    expect(lost.sort()).toEqual([
      ["agent", "user"],
      ["command", "project"],
      ["mcpServer", "user"],
    ]);
    expect(JSON.stringify(ir)).not.toContain("s3cret-value");
  });

  it("is read only where components are", async () => {
    const home = {
      ".cursor/mcp.json": "{}",
      ".cursor/cli-config.json": "{}",
      ".cursor/projects/p/agent-transcripts/1/1.jsonl": "{}",
      ".cursor/plugins/cache/x/plugin.json": "{}",
      ".cursor/skills-cursor/a/SKILL.md": skill(),
    };
    const log = new ReadLog();
    const ir = await recordReads(log, () => adapter.parse(withHome({}, home), USER));
    expect(ir.nodes).toEqual([]);
    const read = JSON.stringify([...log.files.keys()]);
    expect(read).toContain("mcp.json");
    expect(read).not.toMatch(/cli-config|projects|cache|skills-cursor/);
  });

  it("brings the plugins of Claude Code that are switched on", async () => {
    const plugin = ".claude/plugins/cache/m/kit/1.0.0";
    const homeDir = write({
      ".claude/settings.json": '{"enabledPlugins":{"kit@m":true,"off@m":false}}',
      [`${plugin}/.claude-plugin/plugin.json`]: '{"name":"kit","version":"1.0.0"}',
      [`${plugin}/skills/lint/SKILL.md`]: skill(),
      [`${plugin}/.mcp.json`]: '{"mcpServers":{"db":{"command":"db"}}}',
    });
    const copy = { scope: "user", installPath: join(homeDir, plugin) };
    writeFileSync(
      join(homeDir, ".claude/plugins/installed_plugins.json"),
      JSON.stringify({ version: 2, plugins: { "kit@m": [copy], "off@m": [copy] } }),
    );
    const root = write({ "AGENTS.md": "x\n" });
    const ids = async () =>
      (await adapter.parse({ root, homeDir }, USER)).nodes.map((n) => n.id).sort();
    expect(await ids()).toEqual([
      "cursor:instruction:project:AGENTS.md",
      "cursor:mcpServer:plugin:plugin-kit-db",
      "cursor:plugin:user:kit@m",
      "cursor:skill:plugin:kit:lint",
    ]);
    // The project may switch it off.
    mkdirSync(join(root, ".claude"));
    writeFileSync(join(root, ".claude/settings.json"), '{"enabledPlugins":{"kit@m":false}}');
    expect(await ids()).toEqual(["cursor:instruction:project:AGENTS.md"]);
  });
});

describe("diagnose", () => {
  it("tells what Cursor leaves out, and what helps", async () => {
    const found = await adapter.diagnose?.(
      repoOf({
        ".cursor/rules/old.md": "x\n",
        ".cursor/rules/bare.mdc": "x\n",
        ".cursor/agents/empty.md": "---\nname: empty\n---\n",
        ".cursor/skills/silent/SKILL.md": "x\n",
        ".cursor/hooks.json":
          '{"version":1,"hooks":{"stop":[{"command":"./gone.sh"}],"sessionEnd":[{"command":"echo"}]}}',
      }),
    );
    expect(found?.map((d) => `${d.code} ${d.message}`).sort()).toEqual([
      "invalid-metadata Cursor does not load agent empty: there is no text below its header",
      "invalid-metadata Cursor does not load rule .cursor/rules/bare.mdc: it has no header",
      "invalid-metadata Cursor does not load rule .cursor/rules/old.md: a rule has to end in .mdc",
      "invalid-metadata Cursor does not load skill silent: its header is missing, has no description or is not valid YAML",
      expect.stringContaining("gone.sh"),
    ]);
  });
});
