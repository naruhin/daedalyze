import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { hookOutput, type RepoRef } from "@daedalyze/adapter-kit";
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
