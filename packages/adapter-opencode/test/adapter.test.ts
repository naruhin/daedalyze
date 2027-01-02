import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ConfigError, ReadLog, type RepoRef, recordReads } from "@daedalyze/adapter-kit";
import type { AgentNode, HarnessIR, IRNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { headerOf } from "../src/common.ts";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function write(files: Record<string, string | object>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-opencode-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), typeof text === "string" ? text : JSON.stringify(text));
  }
  return root;
}
type Files = Record<string, string | object>;
const V1 = { ".daedalyze/config.yaml": "versions:\n  opencode: 1.19.6\n" };
const repoOf = (files: Files, launchDir?: string): RepoRef => ({
  root: write(files),
  ...(launchDir ? { launchDir } : {}),
});
const withHome = (files: Files, home: Files): RepoRef => ({
  root: write(files),
  homeDir: write(home),
});

const USER = ["user", "project", "local"] as const;
const skill = (name: string, about = "x") =>
  `---\nname: ${name}\ndescription: ${about}\n---\nBody\n`;
const agent = (...fields: string[]) =>
  `---\n${["description: x", ...fields].join("\n")}\n---\nBody\n`;

const nodeOf = (ir: HarnessIR, kind: IRNode["kind"], name: string) =>
  ir.nodes.find((n) => n.kind === kind && n.name === name && n.ext?.notLoaded !== "overridden");
const names = (ir: HarnessIR, kind: IRNode["kind"]) =>
  ir.nodes.filter((n) => n.kind === kind).map((n) => n.name);
const messages = async (repo: RepoRef, layers?: typeof USER) =>
  (await adapter.diagnose?.(repo, layers))?.map((d) => `${d.level ?? "-"} ${d.message}`) ?? [];

describe("detect", () => {
  it.each([
    "opencode.json",
    "opencode.jsonc",
    ".opencode/opencode.json",
    ".opencode/agents/a.md",
    ".opencode/command/a.md",
    ".opencode/modes/a.md",
    ".opencode/skills/a/SKILL.md",
    ".opencode/plugin/a.ts",
    ".opencode/tool/a.ts",
  ])("takes %s for a harness of OpenCode", async (file) => {
    const found = await adapter.detect(repoOf({ [file]: "{}", "CLAUDE.md": "x" }));
    expect(found?.borrowed).toBeUndefined();
    expect(found?.files).toHaveLength(1);
  });

  it("only borrows the files of other tools", async () => {
    const files = { "AGENTS.md": "x", ".claude/skills/a/SKILL.md": skill("a"), ".mcp.json": "{}" };
    expect(await adapter.detect(repoOf(files))).toEqual({
      vendor: "opencode",
      files: ["AGENTS.md", ".claude/skills"],
      borrowed: true,
      apart: true,
    });
  });

  it("counts what the user has set up in the home, when that layer is read", async () => {
    const homeDir = write({
      ".config/opencode/opencode.json": "{}",
      ".config/opencode/plugin/a.js": "",
      ".opencode/bin/opencode": "",
    });
    const repo = { ...repoOf({ "AGENTS.md": "x" }), homeDir };
    expect(await adapter.detect(repo, USER)).toEqual({
      vendor: "opencode",
      files: ["~/.config/opencode/opencode.json", "~/.config/opencode/plugin", "AGENTS.md"],
      borrowed: true,
    });
    expect(await adapter.detect(repo)).toMatchObject({ files: ["AGENTS.md"], apart: true });
    const bare = { ...repoOf({ "README.md": "x" }), homeDir };
    expect(await adapter.detect(bare, USER)).toMatchObject({ borrowed: true });
    expect(await adapter.detect(bare)).toBeNull();
    // The program itself is in ~/.opencode/bin: no setup.
    const installed = { ...bare, homeDir: write({ ".opencode/bin/opencode": "" }) };
    expect(await adapter.detect(installed, USER)).toBeNull();
  });

  it("does not take what OpenCode keeps in .opencode by itself", async () => {
    const files = { ".opencode/package.json": "{}", ".opencode/node_modules/a/index.js": "" };
    expect(await adapter.detect(repoOf(files))).toBeNull();
  });
});

describe("the version", () => {
  it("is 2 unless the config says 1", async () => {
    const files = { ".opencode/agents/a.md": agent() };
    expect(nodeOf(await adapter.parse(repoOf(files)), "agent", "a")?.ext?.mode).toBe("primary");
    const old = await adapter.parse(repoOf({ ...files, ...V1 }));
    expect(nodeOf(old, "agent", "a")?.ext?.mode).toBe("all");
  });

  it("is refused when there is none like it", async () => {
    const repo = repoOf({ ".daedalyze/config.yaml": "versions:\n  opencode: 3\n" });
    await expect(adapter.parse(repo)).rejects.toThrow(ConfigError);
  });
});

describe("the header", () => {
  it("is read as text where YAML refuses it", () => {
    expect(headerOf("---\ndescription: Tests: how to\nname: a\n---\nBody\n")).toMatchObject({
      data: { description: "Tests: how to", name: "a" },
      broken: false,
      present: true,
      body: "Body\n",
    });
    expect(headerOf("---\na: [1\n---\n").broken).toBe(true);
    expect(headerOf("Text\n")).toMatchObject({ present: false, broken: false });
  });
});

describe("instructions", () => {
  it("over 512 KB are left out by version 2", async () => {
    const files = { "AGENTS.md": "x".repeat(512 * 1024 + 1) };
    const [node] = (await adapter.parse(repoOf(files))).nodes;
    expect(node).toMatchObject({ load: "never", ext: { notLoaded: "too-large" } });
    expect((await adapter.parse(repoOf({ ...files, ...V1 }))).nodes[0]?.load).toBe("always");
  });

  it("the config names load at start, also below the launch directory", async () => {
    const files = {
      "opencode.json": { instructions: ["lib/AGENTS.md"] },
      "lib/AGENTS.md": "- Never x\n",
    };
    const ir = await adapter.parse(repoOf(files));
    expect(ir.nodes.map((n) => [n.kind, n.load])).toEqual([
      ["instruction", "always"],
      ["rule", "always"],
    ]);
  });

  it("that are missing or in the home are reported", async () => {
    const files = { "opencode.json": { instructions: ["a.md", "~/b.md", "https://x.org/c.md"] } };
    expect(await messages(repoOf(files))).toEqual([
      "- instructions of opencode.json: no file matches a.md",
      "- instructions of opencode.json: ~/b.md is in the home directory, which is not read",
    ]);
  });

  it("do not search the whole home or its private places", async () => {
    const repo = withHome(
      {
        "opencode.json": {
          instructions: ["~/*.md", "~/.ssh/key.md", "~/.local/share/opencode/a.md"],
        },
      },
      { "a.md": "A", ".ssh/key.md": "K", ".local/share/opencode/a.md": "L" },
    );
    expect((await adapter.parse(repo, USER)).nodes).toEqual([]);
  });

  it("outside the repository and the home are not read", async () => {
    const other = write({ "secret.md": "S" }).replaceAll("\\", "/");
    const ir = await adapter.parse(
      repoOf({ "opencode.json": { instructions: [`${other}/*.md`, "../x.md"] } }),
    );
    expect(ir.nodes).toEqual([]);
  });
});

describe("skills", () => {
  it("of version 1 need a name, and any of one name may win", async () => {
    const repo = repoOf({
      ...V1,
      ".opencode/skills/a/SKILL.md": skill("same"),
      ".claude/skills/b/SKILL.md": skill("same"),
      ".opencode/skills/c/SKILL.md": "---\ndescription: x\n---\n",
      ".opencode/skills/flat.md": skill("flat"),
    });
    const ir = await adapter.parse(repo);
    expect(names(ir, "skill")).toEqual(["c", "same", "same"]);
    expect(nodeOf(ir, "skill", "c")?.ext?.notLoaded).toBe("no-metadata");
    expect(await messages(repo)).toEqual([
      "warn 2 skills are called same, and OpenCode 1 loads any of them, a different one from start to start: .claude/skills/b/SKILL.md, .opencode/skills/a/SKILL.md",
      "- OpenCode does not load skill c: its header is not valid YAML or a value in it has the wrong type",
    ]);
  });

  it("without a description are there and not listed", async () => {
    const ir = await adapter.parse(repoOf({ ".opencode/skills/a/SKILL.md": "Body\n" }));
    expect(nodeOf(ir, "skill", "a")).toMatchObject({
      load: "on-invoke",
      ext: { notListed: "no-description" },
    });
    expect(adapter.resolveContext(ir, { phase: "session-start" })).toEqual([]);
    expect(adapter.resolveContext(ir, { phase: "skill-invoke", skill: "a" })).toHaveLength(1);
  });

  it("deeper than six levels are not found by version 2", async () => {
    const files = {
      ".opencode/skills/1/2/3/4/5/6/SKILL.md": skill("x"),
      ".opencode/skills/1/2/3/4/5/7/8/SKILL.md": skill("x"),
      ".opencode/skills/.hidden/SKILL.md": skill("x"),
      ".opencode/skills/6/SKILL.md": skill("x"),
      ".opencode/skills/6/in/SKILL.md": skill("x"),
    };
    expect(names(await adapter.parse(repoOf(files)), "skill")).toEqual(["6", "6"]);
  });
});

describe("agents", () => {
  it("without a mode are told about in version 2 only", async () => {
    const files = { ".opencode/agents/a.md": agent() };
    expect(await messages(repoOf(files))).toEqual([
      "info agent a has no mode, so in OpenCode 2 only a person can choose it; the model is not offered it as a subagent",
    ]);
    expect(await messages(repoOf({ ...files, ...V1 }))).toEqual([]);
  });

  it("with a header of Claude Code do not load, and stop version 1", async () => {
    const files = { ".opencode/agents/a.md": agent("mode: subagent", "tools: Read, Grep") };
    expect(await messages(repoOf(files))).toEqual([
      "- OpenCode does not load agent a: its header is not valid YAML or a value in it has the wrong type",
    ]);
    expect(await messages(repoOf({ ...files, ...V1 }))).toEqual([
      "error OpenCode 1 does not start because of agent a: a value in its header has the wrong type, or the header is not valid YAML",
    ]);
  });

  it("take their text from a file only where files are read", async () => {
    const text = (path: string) => ({
      mode: "subagent",
      description: "x",
      prompt: `{file:${path}}`,
    });
    const other = write({ "secret.txt": "S" }).replaceAll("\\", "/");
    const repo = withHome(
      {
        ".opencode/opencode.json": {
          agent: {
            near: text("./near.txt"),
            up: text("../up.txt"),
            home: text("~/home.txt"),
            key: text("~/.ssh/id_rsa"),
            out: text(`${other}/secret.txt`),
          },
        },
        ".opencode/near.txt": "N",
        "up.txt": "U",
      },
      { "home.txt": "H", ".ssh/id_rsa": "K" },
    );
    const ir = await adapter.parse(repo, USER);
    const files = ["near", "up", "home", "key", "out"].map(
      (name) => nodeOf(ir, "agent", name)?.ext?.textFile,
    );
    expect(files).toEqual([".opencode/near.txt", "up.txt", "~/home.txt", undefined, undefined]);
  });

  it("start others by their mode, their permissions and the depth", async () => {
    const can = async (files: Files, from: string, to: string) => {
      const ir = await adapter.parse(repoOf(files));
      return adapter.handsOn?.(
        nodeOf(ir, "agent", from) as IRNode,
        nodeOf(ir, "agent", to) as AgentNode,
      ).can;
    };
    const files = {
      ".opencode/agents/a.md": agent("mode: subagent"),
      ".opencode/agents/b.md": agent("mode: subagent", "permission:", "  task: deny"),
      ".opencode/agents/p.md": agent("mode: primary"),
    };
    expect(await can(files, "a", "b")).toBe("yes");
    expect(await can(files, "b", "a")).toBe("no");
    expect(await can(files, "a", "p")).toBe("no");
    expect(
      await can({ ...files, "opencode.json": { experimental: { subagent_depth: 1 } } }, "a", "b"),
    ).toBe("no");
    expect(await can({ ...files, ...V1 }, "a", "b")).toBe("no");
    const allowed = { subagent_depth: 2, permission: { task: "allow" } };
    expect(await can({ ...files, ...V1, "opencode.json": allowed }, "a", "b")).toBe("yes");
  });
});

describe("the config", () => {
  it("in version 1 the .opencode of the root is stronger than a closer one", async () => {
    const files = {
      ".opencode/commands/a.md": "Root\n",
      "x/.opencode/commands/a.md": "Near\n",
    };
    const winner = async (more: Files) =>
      nodeOf(await adapter.parse(repoOf({ ...files, ...more }, "x")), "command", "a")?.source.file;
    expect(await winner({})).toBe("x/.opencode/commands/a.md");
    expect(await winner(V1)).toBe(".opencode/commands/a.md");
  });

  it("that is broken is reported by what it does in the version", async () => {
    const files = { "opencode.json": '{ "mcp": ' };
    expect(await messages(repoOf(files))).toEqual([
      "error opencode.json is not valid JSON: OpenCode 2 leaves the whole file out",
    ]);
    expect(await messages(repoOf({ ...files, ...V1 }))).toEqual([
      "error opencode.json is not valid JSON: OpenCode 1 does not start with it",
    ]);
  });

  it("of version 2 stops version 1 when it has permissions", async () => {
    const files = { "opencode.json": { permissions: [] } };
    expect(await messages(repoOf(files))).toEqual([]);
    expect(await messages(repoOf({ ...files, ...V1 }))).toHaveLength(1);
  });
});

describe("servers", () => {
  it("that are not whole are reported", async () => {
    const files = {
      "opencode.json": {
        mcp: { a: { command: "npx x" }, b: { enabled: false }, servers: { c: { type: "remote" } } },
      },
    };
    expect((await adapter.parse(repoOf(files))).nodes).toEqual([]);
    expect(await messages(repoOf(files))).toEqual([
      expect.stringContaining("MCP server a of opencode.json: it needs"),
      expect.stringContaining("MCP server b of opencode.json: OpenCode 2 leaves out"),
      expect.stringContaining("MCP server c of opencode.json: it needs"),
    ]);
  });

  it("may be called servers", async () => {
    const files = { "opencode.json": { mcp: { servers: { type: "local", command: ["x"] } } } };
    expect(names(await adapter.parse(repoOf(files)), "mcpServer")).toEqual(["servers"]);
  });
});

describe("plugins", () => {
  const PLUGIN =
    'import { Plugin } from "@opencode/plugin";\nctx.shell.hook("create.before", f);\n';

  it("given by a path are a directory in version 2", async () => {
    const files = {
      "opencode.json": { plugin: ["./one.ts", "./two", "./three"] },
      "one.ts": PLUGIN,
      "two/index.ts": PLUGIN,
    };
    const repo = repoOf(files);
    const ir = await adapter.parse(repo);
    expect(names(ir, "plugin")).toEqual(["two"]);
    expect(names(ir, "hook")).toEqual(["two:shell.create.before"]);
    expect(await messages(repo)).toEqual([
      "- plugin ./one.ts of opencode.json: OpenCode 2 takes a directory here and leaves out a file",
      "- plugin ./three of opencode.json: there is no plugin at this path",
    ]);
  });

  it("written for both versions are loaded in both", async () => {
    const both = [
      "/** Needs no @opencode-ai/plugin. Was: 'tool.execute.before': f */",
      "const api = 'https://example.com'; // @opencode/plugin",
      "const Old = async () => ({ 'chat.message': async () => {} });",
      "async function setup(ctx) { await ctx.session.hook('prompt', f); }",
      "export default { id: 'both', server: Old, setup };",
    ].join("\n");
    const hooksOf = async (version: 1 | 2, text: string) => {
      const files = {
        ".opencode/plugins/a.js": text,
        ".daedalyze/config.yaml": `versions: { opencode: ${version} }\n`,
      };
      const ir = await adapter.parse(repoOf(files));
      return [nodeOf(ir, "plugin", "a")?.ext?.notLoaded, names(ir, "hook")];
    };
    expect(await hooksOf(1, both)).toEqual([undefined, ["a:chat.message"]]);
    expect(await hooksOf(2, both)).toEqual([undefined, ["a:session.prompt"]]);

    // A `setup` of something else says nothing about the version.
    const old = "export default { id: 'a', server: async () => { const x = { setup }; } };";
    expect((await hooksOf(2, old))[0]).toBe("other-version");
    const recent = "export default Plugin.define({ id: 'a', async setup(ctx) {} })";
    expect((await hooksOf(1, recent))[0]).toBe("other-version");
    expect((await hooksOf(2, recent))[0]).toBeUndefined();
  });

  it("are taken out by a minus", async () => {
    const files = {
      "opencode.json": { plugins: ["-guard", { package: "@team/other@2.0.0", options: { a: 1 } }] },
      ".opencode/plugins/guard.ts": PLUGIN,
    };
    const ir = await adapter.parse(repoOf(files));
    expect(ir.nodes.map((n) => [n.name, n.ext?.notLoaded])).toEqual([
      ["guard:shell.create.before", "disabled"],
      ["@team/other", undefined],
      ["guard", "disabled"],
    ]);
  });
});

describe("what only OpenCode understands", () => {
  const ownOf = (ir: HarnessIR, kind: IRNode["kind"], name: string, text = "") => {
    const node = nodeOf(ir, kind, name);
    return node && adapter.ownParts?.(node, text);
  };

  it("of an agent: mode, rights and tools, from every file that defines it", async () => {
    const files = {
      "opencode.json": { agent: { a: { permission: { edit: "deny" }, description: "Old" } } },
      ".opencode/agents/a.md": agent("mode: all", "model: a/b", "tools: { bash: false }"),
    };
    const ir = await adapter.parse(repoOf(files));
    expect(ownOf(ir, "agent", "a")).toEqual({
      fields: ["mode", "tools", "permission"],
      syntax: [],
    });
  });

  it("of a command: arguments, output of commands and files", async () => {
    const template =
      "Fix $1 of $ARGUMENTS, see !`git log -1` and @docs/a.md. Costs $0; mail a@b.com";
    const files = { "opencode.json": { command: { c: { template, subtask: true } } } };
    expect(ownOf(await adapter.parse(repoOf(files)), "command", "c", template)).toEqual({
      fields: ["subtask"],
      syntax: ["$1", "$ARGUMENTS", "!`git log -1`", "@docs/a.md"],
    });
  });
});

it("opens no private file of the home", async () => {
  const repo = withHome(
    { "opencode.json": "{}" },
    {
      ".config/opencode/opencode.json": "{}",
      ".local/share/opencode/auth.json": "{}",
      ".local/share/opencode/opencode.db": "",
      ".local/state/opencode/service.json": "{}",
    },
  );
  const log = new ReadLog();
  await recordReads(log, () => adapter.parse(repo, USER));
  expect([...log.files.keys()].filter((file) => file.includes(".local"))).toEqual([]);
});
