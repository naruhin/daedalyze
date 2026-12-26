import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hookOutput, ReadLog, type RepoRef, recordReads } from "@daedalyze/adapter-kit";
import type { HarnessIR } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

function repoOf(files: Record<string, string>, launchDir?: string): RepoRef {
  const root = mkdtempSync(join(tmpdir(), "dz-copilot-"));
  bases.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return { root, ...(launchDir ? { launchDir } : {}) };
}

const skill = (name: string, about = "x") =>
  `---\nname: ${name}\ndescription: ${about}\n---\nBody\n`;
const start = { phase: "session-start" } as const;

describe("detect", () => {
  it.each([
    ".github/copilot-instructions.md",
    ".github/instructions/a.instructions.md",
    ".github/agents/a.agent.md",
    ".github/skills/a/SKILL.md",
    ".github/hooks/a.json",
    ".github/copilot/settings.json",
    ".github/mcp.json",
  ])("takes %s for a harness of Copilot", async (file) => {
    const found = await adapter.detect(repoOf({ [file]: "{}", "CLAUDE.md": "x" }));
    expect(found?.borrowed).toBeUndefined();
    expect(found?.files).toHaveLength(1);
  });

  it("only borrows the files of other tools", async () => {
    const files = { "AGENTS.md": "x", ".claude/skills/a/SKILL.md": skill("a"), ".mcp.json": "{}" };
    expect(await adapter.detect(repoOf(files))).toEqual({
      vendor: "copilot-cli",
      files: ["AGENTS.md", ".mcp.json", ".claude/skills"],
      borrowed: true,
      apart: true,
    });
  });

  it("does not take what GitHub or VS Code keep there", async () => {
    const files = {
      ".github/workflows/ci.yml": "x",
      ".vscode/mcp.json": "{}",
      ".github/a.md": "x",
    };
    expect(await adapter.detect(repoOf(files))).toBeNull();
  });
});

describe("instructions", () => {
  it("names the file whose text a copy repeats", async () => {
    const ir = await adapter.parse(
      repoOf({ "AGENTS.md": "- Never x\n", "CLAUDE.md": "- Never x\n" }),
    );
    const copy = ir.nodes.find((n) => n.name === "CLAUDE.md");
    expect(copy).toMatchObject({
      load: "never",
      ext: { notLoaded: "same-text", sameAs: "copilot-cli:instruction:project:AGENTS.md" },
    });
    // Its rules do not load either.
    expect(ir.nodes.flatMap((n) => (n.kind === "rule" ? [n.load] : [])).sort()).toEqual([
      "always",
      "never",
    ]);
  });

  it("counts an imported file once for every file that brings it", async () => {
    const ir = await adapter.parse(repoOf({ "AGENTS.md": "a\n", "CLAUDE.md": "@AGENTS.md\n" }));
    const items = adapter.resolveContext(ir, start);
    expect(items.map((i) => [i.nodeId.split(":").at(-1), i.reason])).toEqual([
      ["AGENTS.md", "loaded at start"],
      ["AGENTS.md", "imported by CLAUDE.md"],
      ["CLAUDE.md", "loaded at start"],
    ]);
  });

  it("keeps a comma inside braces in one pattern", async () => {
    const text = '---\napplyTo: "src/**/*.{ts,js}, lib/*"\n---\nx\n';
    const ir = await adapter.parse(repoOf({ ".github/instructions/a.instructions.md": text }));
    expect(ir.nodes[0]?.scope?.paths).toEqual(["src/**/*.{ts,js}", "lib/*"]);
  });

  it("says why a scoped file of a nested directory never loads", async () => {
    const text = '---\napplyTo: "src/**"\n---\nx\n';
    const ir = await adapter.parse(repoOf({ "a/.github/instructions/a.instructions.md": text }));
    expect(ir.nodes[0]).toMatchObject({
      load: "never",
      ext: { notLoaded: "pattern-outside-directory" },
    });
  });
});

describe("diagnose", () => {
  const messages = async (repo: RepoRef) =>
    ((await adapter.diagnose?.(repo)) ?? []).map((d) => `${d.code} ${d.source.file}`);

  it("reports components that do not load because of their header", async () => {
    const files = {
      ".github/skills/a/SKILL.md": "---\nname: a\ndescription: Use when: asked\n---\nx\n",
      ".github/skills/b/SKILL.md": skill("b/c"),
      ".github/skills/c/SKILL.md": skill("c", "x".repeat(1025)),
      ".github/skills/d/SKILL.md": skill("d"),
      ".github/agents/a.agent.md": "---\nname: a\n---\nx\n",
      ".github/agents/README.md": "# About\n",
    };
    expect(await messages(repoOf(files))).toEqual([
      "invalid-metadata .github/skills/a/SKILL.md",
      "invalid-metadata .github/skills/b/SKILL.md",
      "invalid-metadata .github/skills/c/SKILL.md",
      "invalid-metadata .github/agents/a.agent.md",
    ]);
  });

  it("reports imports that lead nowhere, and not mentions", async () => {
    const files = { "AGENTS.md": "@gone.md\n@alice @types/node @~/own.md\n@../up.md\n" };
    expect(await messages(repoOf(files))).toEqual([
      "unread-link AGENTS.md",
      "unread-link AGENTS.md",
    ]);
  });

  it("reports hooks whose script is not there", async () => {
    const hooks = (bash: object) => JSON.stringify({ version: 1, hooks: { sessionEnd: [bash] } });
    const files = {
      ".github/hooks/a.json": hooks({ bash: "./scripts/gone.sh" }),
      ".github/hooks/b.json": hooks({ bash: "./here.sh", cwd: "scripts" }),
      ".github/hooks/c.json": hooks({ exec: "node", args: ["scripts/gone.mjs"] }),
      ".github/hooks/d.json": hooks({ powershell: "./gone.ps1" }),
      "scripts/here.sh": "",
    };
    expect(await messages(repoOf(files))).toEqual([
      "missing-hook-script .github/hooks/a.json",
      "missing-hook-script .github/hooks/c.json",
    ]);
  });
});

it("does not take plain output of a hook for context", async () => {
  const hooks = { sessionStart: [{ bash: "cat docs/a.md" }, { bash: "./context.sh" }] };
  const ir = await adapter.parse(
    repoOf({ ".github/hooks/a.json": JSON.stringify({ version: 1, hooks }) }),
  );
  expect(ir.nodes.map(hookOutput)).toEqual([undefined, { files: [], known: false, whole: false }]);
});

it("keeps local settings out unless their layer is read", async () => {
  const off = JSON.stringify({ disabledSkills: ["a"] });
  const repo = repoOf({
    ".github/skills/a/SKILL.md": skill("a"),
    ".github/copilot/settings.local.json": off,
  });
  const load = async (layers: ("project" | "local")[]) =>
    (await adapter.parse(repo, layers)).nodes[0]?.load;
  expect(await load(["project"])).toBe("on-invoke");
  expect(await load(["project", "local"])).toBe("never");
});

describe("outside the repository", () => {
  const ALL = ["managed", "user", "project", "local"] as const;
  const at = (
    files: Record<string, string>,
    home: Record<string, string>,
    etc: Record<string, string> = {},
  ): RepoRef => ({
    ...repoOf(files),
    homeDir: repoOf(home).root,
    managedDirs: { "copilot-cli": repoOf(etc).root },
  });
  const parse = (repo: RepoRef) => adapter.parse(repo, [...ALL]);
  const INSTALLED = ".copilot/installed-plugins";

  it("opens no file with accounts, keys or sessions", async () => {
    const closed = [
      "config.json",
      "providers.json",
      "permissions-config.json",
      "session-store.db",
      "mcp-secrets/a.md",
      "mcp-oauth-config/a.md",
      "session-state/s/plan.md",
      "logs/a.md",
      "plugin-data/m/p/a.md",
    ];
    const home = {
      ...Object.fromEntries(closed.map((file) => [`.copilot/${file}`, "SECRET\n"])),
      ".copilot/copilot-instructions.md": closed.map((file) => `@${file}\n`).join(""),
    };
    const repo = at({ "AGENTS.md": "x\n" }, home);
    const log = new ReadLog();
    const ir = await recordReads(log, () => parse(repo));
    expect(ir.nodes.map((n) => n.name)).toEqual([
      "AGENTS.md",
      "~/.copilot/copilot-instructions.md",
    ]);
    const opened = [...log.files.keys()].map((path) => path.replaceAll("\\", "/"));
    for (const file of closed)
      expect(opened.filter((path) => path.endsWith(`.copilot/${file}`))).toEqual([]);
  });

  it("reads nothing of the home and of the organization unless asked", async () => {
    const files = { ".github/copilot/settings.json": '{"enabledPlugins":{"p@m":true}}' };
    const home = {
      ".copilot/copilot-instructions.md": "x\n",
      [`${INSTALLED}/m/p/skills/s/SKILL.md`]: skill("s"),
    };
    const ir = await adapter.parse(at(files, home, { "policy.d/a.json": "{}" }));
    expect(ir.nodes.map((n) => n.id)).toEqual(["copilot-cli:plugin:project:p@m"]);
  });

  it("hides the values of keys in servers and hooks", async () => {
    const home = {
      ".copilot/mcp-config.json": JSON.stringify({
        mcpServers: { a: { command: "a", env: { KEY: "SECRET" }, headers: { X: "SECRET" } } },
      }),
      ".copilot/settings.json": JSON.stringify({
        hooks: { sessionStart: [{ bash: "a", env: { KEY: "SECRET" } }] },
      }),
    };
    const ir = await parse(at({ "AGENTS.md": "x\n" }, home));
    expect(ir.nodes.map((n) => n.kind).sort()).toEqual(["hook", "instruction", "mcpServer"]);
    expect(JSON.stringify(ir)).not.toContain("SECRET");
  });

  it("does not know whether a plugin without a marketplace is on", async () => {
    const home = {
      [`${INSTALLED}/_direct/p-1/plugin.json`]: '{"name":"p","version":"1.0.0"}',
      [`${INSTALLED}/_direct/p-1/skills/s/SKILL.md`]: skill("s"),
      [`${INSTALLED}/m/unlisted/skills/u/SKILL.md`]: skill("u"),
    };
    const ir = await parse(at({ "AGENTS.md": "x\n" }, home));
    expect(ir.nodes.find((n) => n.kind === "plugin")).toMatchObject({
      name: "p",
      layer: "user",
      version: "1.0.0",
      ext: { enabled: true, enabledOrigin: "unknown" },
    });
    expect(ir.nodes.flatMap((n) => (n.kind === "skill" ? [n.name] : []))).toEqual(["s"]);
  });

  it("does not follow a marketplace or a manifest out of its directory", async () => {
    const files = {
      "market/marketplace.json": JSON.stringify({
        name: "m",
        plugins: [{ name: "p", source: "../secret" }],
      }),
      "secret/skills/s/SKILL.md": skill("s"),
      "own/marketplace.json": JSON.stringify({
        name: "o",
        plugins: [{ name: "q", source: "./q" }],
      }),
      "own/q/plugin.json": '{"name":"q","skills":["../../secret/skills","/etc"]}',
      ".github/copilot/settings.json": JSON.stringify({
        extraKnownMarketplaces: {
          m: { source: { source: "directory", path: "market" } },
          o: { source: { source: "directory", path: "own" } },
        },
        enabledPlugins: { "p@m": true, "q@o": true },
      }),
    };
    const ir = await adapter.parse(repoOf(files));
    expect(ir.nodes.map((n) => n.kind)).toEqual(["plugin", "plugin"]);
  });

  it("matches servers with the rules of the organization by address", async () => {
    const url = (name: string, address: string) => ({ [name]: { type: "http", url: address } });
    const mcpServers = {
      ...url("in", "https://MCP.example.com/a/b"),
      ...url("path", "https://mcp.example.com/A/b"),
      ...url("other", "https://mcp.example.org/a/b"),
      named: { command: "x" },
      unnamed: { command: "y" },
    };
    const allowedMcpServers = [
      { serverUrl: "https://mcp.example.com/a/*" },
      { serverName: "named" },
      { serverName: "other" },
    ];
    const ir = await parse(
      at(
        { ".mcp.json": JSON.stringify({ mcpServers }) },
        {},
        { "managed-settings.json": JSON.stringify({ allowedMcpServers }) },
      ),
    );
    const on = ir.nodes.flatMap((n) => (n.load === "always" ? [n.name] : []));
    expect(on).toEqual(["in", "named"]);
  });

  it("names the directories of an organization on every system", () => {
    expect(adapter.managedDir?.("linux")).toBe("/etc/github-copilot");
    for (const platform of ["win32", "darwin"] as const)
      expect(Object.keys(adapter.managedDir?.(platform) ?? {})).toEqual([
        "copilot-cli",
        "copilot-cli-policies",
      ]);
  });

  it("reads policies from a directory of their own", async () => {
    const hooks = { sessionStart: [{ bash: "a" }] };
    const repo = {
      ...repoOf({ "AGENTS.md": "x\n" }),
      homeDir: repoOf({}).root,
      managedDirs: {
        "copilot-cli-policies": repoOf({ "policy.d/a.json": JSON.stringify({ hooks }) }).root,
      },
    };
    const hook = (await parse(repo)).nodes.find((n) => n.kind === "hook");
    expect(hook?.source.file).toBe("managed:copilot-cli-policies/policy.d/a.json");
  });
});

it("says why no permission of Copilot CLI can be checked", async () => {
  const repo = { root: tmpdir() };
  const ir = { schemaVersion: 1, vendors: [], nodes: [], edges: [] } as unknown as HarnessIR;
  const answer = await adapter.forbiddenGrants?.(ir, repo, ["project"], ["Bash(curl *)"]);
  expect(answer).toMatchObject({ grants: [], unread: [] });
  expect(answer?.unsure?.[0]).toMatchObject({
    denied: "Bash(curl *)",
    reason: expect.stringContaining("cannot give copilot-cli a permission"),
  });
});
