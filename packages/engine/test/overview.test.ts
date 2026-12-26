import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { type ComponentCopy, compareCopies, componentCopies } from "../src/overview.ts";

const copy = (over: Partial<ComponentCopy> = {}): ComponentCopy => ({
  kind: "skill",
  name: "deploy",
  file: ".claude/skills/deploy/SKILL.md",
  text: "t1",
  settings: { "claude-code": "s1" },
  ...over,
});
const codex = (over: Partial<ComponentCopy> = {}) =>
  copy({ file: ".agents/skills/deploy/SKILL.md", settings: { codex: "s9" }, ...over });

describe("compareCopies", () => {
  it("names a component whose copies differ, the most frequent copy first", () => {
    const { shared, different } = compareCopies([
      [copy({ text: "old" })],
      [copy()],
      [copy(), copy({ name: "only-here" })],
    ]);
    expect(shared).toBe(1);
    expect(different).toEqual([
      {
        kind: "skill",
        name: "deploy",
        what: ["text"],
        variants: [
          {
            places: [
              { repository: 1, file: ".claude/skills/deploy/SKILL.md" },
              { repository: 2, file: ".claude/skills/deploy/SKILL.md" },
            ],
          },
          { places: [{ repository: 0, file: ".claude/skills/deploy/SKILL.md" }] },
        ],
      },
    ]);
  });

  it("says in what they differ", () => {
    const what = (other: Partial<ComponentCopy>) =>
      compareCopies([[copy()], [copy(other)]]).different[0]?.what;
    expect(what({})).toBeUndefined();
    expect(what({ files: "f" })).toEqual(["files"]);
    expect(what({ settings: { "claude-code": "s2" } })).toEqual(["settings"]);
    expect(what({ text: "t2", settings: { "claude-code": "s2" } })).toEqual(["text", "settings"]);
  });

  it("compares kinds apart", () => {
    expect(compareCopies([[copy()], [copy({ kind: "command", text: "t2" })]])).toEqual({
      shared: 0,
      different: [],
    });
  });

  it("compares only the texts of repositories for different vendors", () => {
    expect(compareCopies([[copy()], [codex()]])).toEqual({ shared: 1, different: [] });
    expect(compareCopies([[copy()], [codex({ text: "t2" })]]).different[0]?.what).toEqual(["text"]);
  });

  it("does not compare settings of servers across vendors: every tool has its own format", () => {
    const server = (settings: Record<string, string>): ComponentCopy => ({
      kind: "mcpServer",
      name: "tracker",
      file: "x",
      settings,
    });
    expect(compareCopies([[server({ a: "1" })], [server({ b: "2" })]])).toEqual({
      shared: 0,
      different: [],
    });
    const { different } = compareCopies([
      [server({ a: "1" }), server({ b: "9" })],
      [server({ a: "2" })],
      [server({ c: "3" })],
    ]);
    // Of the copies for b and c nothing is known, so they are not in the list.
    expect(different[0]?.variants.map((v) => v.places.map((p) => p.repository))).toEqual([
      [0],
      [1],
    ]);
  });

  it("leaves what differs only inside a repository to drift", () => {
    const both = [copy(), codex({ text: "t2" })];
    expect(compareCopies([both, both]).different).toEqual([]);
    expect(compareCopies([both, [copy()]]).different).toEqual([]);
    // For one of the two vendors the copies do differ.
    const [found] = compareCopies([both, [copy(), codex({ text: "t3" })]]).different;
    expect(found?.variants.flatMap((v) => v.places.map((p) => p.file))).toEqual([
      ".agents/skills/deploy/SKILL.md",
      ".agents/skills/deploy/SKILL.md",
    ]);
  });

  it("has nothing to compare in one repository", () => {
    expect(compareCopies([[copy(), copy({ text: "t2" })]])).toEqual({ shared: 0, different: [] });
    expect(compareCopies([])).toEqual({ shared: 0, different: [] });
  });
});

describe("componentCopies", () => {
  const tmp = mkdtempSync(join(tmpdir(), "dz-overview-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(tmp, path)), { recursive: true });
    writeFileSync(join(tmp, path), text);
  };
  const node = (over: object): IRNode =>
    ({
      id: "claude-code:skill:project:deploy",
      kind: "skill",
      vendor: "claude-code",
      layer: "project",
      name: "deploy",
      load: "on-invoke",
      raw: {},
      source: { file: "a/skills/deploy/SKILL.md", range: [1, 4] },
      ...over,
    }) as IRNode;
  const read = (root: string, ...nodes: IRNode[]) =>
    componentCopies({ nodes, edges: [], vendors: [] } as unknown as HarnessIR, {
      root: join(tmp, root),
      homeDir: join(tmp, "home"),
    });
  const skill = "---\nname: deploy\n---\nDo it.\n";

  it("takes one text with other line endings for the same, and sees files next to a skill", async () => {
    put("one/a/skills/deploy/SKILL.md", skill);
    put("one/a/skills/deploy/run.sh", "echo 1\n");
    put("two/a/skills/deploy/SKILL.md", skill.replaceAll("\n", "\r\n"));
    put("two/a/skills/deploy/run.sh", "echo 1\r\n");
    put("three/a/skills/deploy/SKILL.md", skill);
    put("three/a/skills/deploy/run.sh", "echo 2\n");
    const [one, two, three] = await Promise.all(
      ["one", "two", "three"].map((r) => read(r, node({}))),
    );
    expect(one).toEqual(two);
    expect(compareCopies([one ?? [], three ?? []]).different[0]?.what).toEqual(["files"]);
  });

  it("joins vendors that read the same file", async () => {
    const copies = await read("one", node({}), node({ vendor: "cursor", raw: { a: 1 } }));
    expect(copies).toHaveLength(1);
    expect(Object.keys(copies[0]?.settings ?? {})).toEqual(["claude-code", "cursor"]);
  });

  it("does not take a secret for a difference", async () => {
    const server = (token: string) =>
      node({ kind: "mcpServer", name: "t", raw: { command: "x", env: { TOKEN: token } } });
    expect(await read("one", server("a"))).toEqual(await read("one", server("b")));
  });

  it("leaves out what every repository writes for itself, personal and unused components", async () => {
    const at = (file: string, over: object = {}) =>
      node({ kind: "instruction", name: file, source: { file, range: [1, 1] }, ...over });
    const copies = await read(
      "one",
      at("CLAUDE.md"),
      at("packages/web/AGENTS.md"),
      at("AGENTS.override.md"),
      at(".github/copilot-instructions.md"),
      at(".cursorrules"),
      at("~/.claude/rules/mine.md"),
      at(".claude/rules/off.md", { ext: { notLoaded: "disabled" } }),
      at(".claude/rules/local.md", { layer: "local" }),
      node({ kind: "hook", name: "Stop:*:0.0" }),
      at(".claude/rules/style.md"),
    );
    expect(copies.map((c) => c.file)).toEqual([".claude/rules/style.md"]);
  });
});
