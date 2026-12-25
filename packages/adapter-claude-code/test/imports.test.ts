import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { atImports } from "@daedalyze/adapter-kit";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const bases: string[] = [];
afterEach(() => {
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});

/** `base/repo`; a path starting with `../` lands next to the repository. */
function make(files: Record<string, string>, links: Record<string, string> = {}): string {
  const base = mkdtempSync(join(tmpdir(), "dz-claude-"));
  bases.push(base);
  const root = join(base, "repo");
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  for (const [path, target] of Object.entries(links)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    symlinkSync(join(root, target), join(root, path), "junction");
  }
  return root;
}
const loads = async (root: string) =>
  Object.fromEntries(
    (await adapter.parse({ root })).nodes
      .filter((node) => node.kind === "instruction")
      .map((node) => [node.name, node.load]),
  );
const unread = async (root: string) =>
  ((await adapter.diagnose?.({ root })) ?? []).map((d) => `${d.source.file}:${d.source.range[0]}`);

describe("@path imports", () => {
  it("are found in prose, not in code, quotes or addresses", () => {
    const text = [
      "---",
      "a: b",
      "---",
      "See @docs/a.md and @../b.md",
      "`@code.md` and ``@more ` code.md`` me@mail.md",
      "```",
      "@fenced.md",
      "```",
      "- @Design\\ Docs/c.md",
      '@"quoted.md" @back\\slash.md',
      "@last.md",
    ].join("\n");
    expect(atImports(text)).toEqual([
      { path: "docs/a.md", line: 4 },
      { path: "../b.md", line: 4 },
      { path: "Design Docs/c.md", line: 9 },
      { path: "last.md", line: 11 },
    ]);
  });

  it("load with the file that imports them, relative to it, up to four hops", async () => {
    const root = make({
      "CLAUDE.md": "@docs/1.md\n",
      "docs/1.md": "- Never skip tests.\n@2.md\n",
      "docs/2.md": "@3.md\n@1.md\n",
      "docs/3.md": "@4.md\n",
      "docs/4.md": "@5.md\n",
      "docs/5.md": "too deep\n",
    });
    expect(await loads(root)).toEqual({
      "CLAUDE.md": "always",
      "docs/1.md": "always",
      "docs/2.md": "always",
      "docs/3.md": "always",
      "docs/4.md": "always",
    });
    const ir = await adapter.parse({ root });
    expect(ir.nodes.filter((node) => node.kind === "rule").map((node) => node.load)).toEqual([
      "always",
    ]);
    const start = adapter.resolveContext(ir, { phase: "session-start" });
    expect(start.map((item) => item.nodeId)).toContain("claude-code:instruction:project:docs/1.md");
    expect(ir.edges).toContainEqual({
      type: "references",
      from: "claude-code:instruction:project:CLAUDE.md",
      to: "claude-code:instruction:project:docs/1.md",
    });
  });

  it("take the strongest load mode of all files that import them", async () => {
    const scoped = (glob: string, path: string) => `---\npaths: ["${glob}"]\n---\n@${path}\n`;
    const root = make({
      "CLAUDE.md": "@shared.md\n@.claude/rules/c.md\n",
      "shared.md": "x\n",
      "part.md": "- Never use tabs.\n",
      ".claude/rules/a.md": scoped("a/**", "../../shared.md").replace(/$/, "@../../part.md\n"),
      ".claude/rules/b.md": scoped("b/**", "../../part.md"),
      ".claude/rules/c.md": scoped("c/**", "none").replace("@none", "- Always do it."),
    });
    expect(await loads(root)).toMatchObject({
      "shared.md": "always",
      "part.md": "conditional",
      ".claude/rules/a.md": "conditional",
      ".claude/rules/c.md": "always",
    });
    const { nodes } = await adapter.parse({ root });
    const part = nodes.filter((node) => node.source.file === "part.md");
    expect(part.map((node) => node.scope?.paths)).toEqual([
      ["a/**", "b/**"],
      ["a/**", "b/**"],
    ]);
  });

  it("report what is not counted, and leave mentions alone", async () => {
    const root = make({
      "CLAUDE.md":
        "@gone.md\n@../out.md\n@~/mine.md\n@alice @types/node @/components @package.json\n",
      "package.json": "{}",
      "../out.md": "x",
    });
    expect(await unread(root)).toEqual(["CLAUDE.md:1", "CLAUDE.md:2", "CLAUDE.md:3"]);
    expect(Object.keys(await loads(root)).sort()).toEqual(["CLAUDE.md", "package.json"]);
  });
});

describe("links in .claude", () => {
  const skill = (name: string) => `---\nname: ${name}\ndescription: d\n---\nBody\n`;

  it("to skills and rules are followed, one skill once", async () => {
    const root = make(
      {
        "CLAUDE.md": "x",
        ".ai/skills/review/SKILL.md": skill("review"),
        ".ai/rules/style.md": "- Never use tabs.\n",
        ".claude/skills/own/SKILL.md": skill("own"),
      },
      {
        ".claude/skills/review": ".ai/skills/review",
        ".claude/skills/again": ".ai/skills/review",
        ".claude/rules": ".ai/rules",
      },
    );
    const { nodes } = await adapter.parse({ root });
    expect(nodes.filter((n) => n.kind === "skill").map((n) => n.name)).toEqual(["own", "review"]);
    expect(await loads(root)).toMatchObject({ ".claude/rules/style.md": "always" });
    expect(await unread(root)).toEqual([]);
  });

  it("that are not followed are reported", async () => {
    const root = make(
      { "CLAUDE.md": "x", ".ai/agents/a.md": skill("a"), "../skill/SKILL.md": skill("far") },
      {
        ".claude/agents": ".ai/agents",
        ".claude/skills/far": "../skill",
        ".claude/skills/gone": "nowhere",
      },
    );
    expect(await unread(root)).toEqual([
      ".claude/agents:1",
      ".claude/skills/far:1",
      ".claude/skills/gone:1",
    ]);
    expect((await adapter.parse({ root })).nodes.map((n) => n.kind)).toEqual(["instruction"]);
  });
});
