import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError } from "@daedalyze/adapter-kit";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { IRNode } from "@daedalyze/ir";
import { afterEach, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/custom-spec");
const repo = { root: join(fixture, "repo") };

conformanceSuite(adapter, { fixture, vendors: ["ai-spec"] });

const byId = (nodes: IRNode[], id: string) => nodes.find((node) => node.id === id);

describe("custom adapter on fixture custom-spec", () => {
  it("finds agents, skills, policies and documents, skipping catalogs and templates", async () => {
    const ir = await adapter.parse(repo);
    const names = (kind: string) =>
      ir.nodes.filter((node) => node.kind === kind).map((node) => node.name);
    expect(names("agent")).toEqual(["implementer", "legacy-reviewer", "planner"]);
    expect(names("skill")).toEqual(["code-review", "db-migration", "release-notes", "write_tests"]);
    expect(names("instruction")).toEqual(["coding-standards", "security"]);
    expect(names("document")).toEqual(["api-conventions", "project-overview", "refunds"]);
    expect(ir.nodes.filter((n) => n.kind !== "rule").every((n) => n.load === "instructed")).toBe(
      true,
    );
  });

  it("lifts mapped fields", async () => {
    const ir = await adapter.parse(repo);
    const legacy = byId(ir.nodes, "ai-spec:agent:project:legacy-reviewer");
    expect(legacy).toMatchObject({
      status: "deprecated",
      description: "Old review agent kept for reference.",
    });
    const tests = byId(ir.nodes, "ai-spec:skill:project:write_tests");
    expect(tests).toMatchObject({ triggers: ["add tests", "cover with tests"] });
    const refunds = byId(ir.nodes, "ai-spec:document:project:refunds");
    expect(refunds).toMatchObject({ docKind: "knowledge" });
  });

  it("resolves edges by name, file name and index, treating _ and - as equal", async () => {
    const ir = await adapter.parse(repo);
    const has = (type: string, from: string, to: string) =>
      ir.edges.some(
        (e) => e.type === type && e.from === `ai-spec:${from}` && e.to === `ai-spec:${to}`,
      );
    expect(has("canInvoke", "agent:project:planner", "skill:project:code-review")).toBe(true);
    expect(has("canInvoke", "agent:project:legacy-reviewer", "skill:project:release-notes")).toBe(
      true,
    );
    expect(has("canDelegate", "agent:project:planner", "agent:project:implementer")).toBe(true);
    expect(has("references", "agent:project:planner", "document:project:project-overview")).toBe(
      true,
    );
    expect(
      has("references", "agent:project:implementer", "instruction:project:coding-standards"),
    ).toBe(true);
    expect(has("references", "skill:project:db-migration", "skill:project:code-review")).toBe(true);
  });

  it("keeps names that resolve to nothing in ext.unresolved", async () => {
    const ir = await adapter.parse(repo);
    expect(byId(ir.nodes, "ai-spec:agent:project:implementer")?.ext).toEqual({
      unresolved: { reads: ["glossary"] },
      unresolvedKinds: { reads: ["agent", "skill", "command", "instruction", "document"] },
    });
    expect(byId(ir.nodes, "ai-spec:agent:project:legacy-reviewer")?.ext).toEqual({
      unresolved: { escalates_to: ["human"] },
      unresolvedKinds: { escalates_to: ["agent"] },
    });
  });

  it("turns declared constraints into rules on their own lines", async () => {
    const ir = await adapter.parse(repo);
    const rules = ir.nodes.filter(
      (node) => node.kind === "rule" && node.source.file === ".ai/agents/planner.md",
    );
    expect(rules.map((rule) => rule.source.range)).toEqual(
      expect.arrayContaining([
        [9, 9],
        [10, 10],
      ]),
    );
    expect(rules.every((rule) => rule.ext?.ruleSignal === "declared:constraints")).toBe(true);
    const contains = ir.edges.filter(
      (e) => e.type === "contains" && e.from === "ai-spec:agent:project:planner",
    );
    expect(contains).toHaveLength(2);
  });

  it("extracts rules from policy bodies with the usual selection", async () => {
    const ir = await adapter.parse(repo);
    const texts = ir.nodes
      .filter((node) => node.kind === "rule" && node.source.file.startsWith(".ai/policies/"))
      .map((node) => (node.kind === "rule" ? node.text : ""))
      .sort();
    expect(texts).toEqual([
      "Do not log customer email addresses.",
      "Keep functions under 50 lines.",
      "Never use `any` in exported types.",
      "Store secrets only in the secret manager.",
    ]);
  });

  it("does not detect without a config, and rejects an invalid source", async () => {
    expect(await adapter.detect({ root: join(fixture, "expected") })).toBeNull();
    const root = mkdtempSync(join(tmpdir(), "dz-custom-"));
    try {
      cpSync(repo.root, root, { recursive: true });
      writeFileSync(
        join(root, ".daedalyze/config.yaml"),
        "sources:\n  - adapter: custom\n    id: Bad:Id\n    entities: {}\n",
      );
      await expect(adapter.parse({ root })).rejects.toThrow(ConfigError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

const layouts = join(fixture, "../custom-layouts");
conformanceSuite(adapter, { fixture: layouts, vendors: ["team-spec"] });

describe("custom adapter on fixture custom-layouts", () => {
  it("names a skill without a name after its directory", async () => {
    const ir = await adapter.parse({ root: join(layouts, "repo") });
    const skills = ir.nodes.filter((node) => node.kind === "skill").map((node) => node.name);
    expect(skills).toEqual(["Roll back", "deploy", "review"]);
  });

  it("resolves directory names, relative paths and objects, and keeps the rest visible", async () => {
    const ir = await adapter.parse({ root: join(layouts, "repo") });
    const edges = ir.edges
      .filter((edge) => edge.from === "team-spec:agent:project:lead")
      .map((edge) => `${edge.type} ${edge.to}`)
      .sort();
    expect(edges).toEqual([
      "canInvoke team-spec:skill:project:Roll back",
      "canInvoke team-spec:skill:project:deploy",
      "canInvoke team-spec:skill:project:review",
      "references team-spec:document:project:api",
      "references team-spec:document:project:style",
    ]);
    expect(byId(ir.nodes, "team-spec:agent:project:lead")?.ext).toEqual({
      unresolved: { skills: ["missing", '{"note":"no name here"}'], reads: ["../docs/gone.md"] },
      unresolvedKinds: {
        skills: ["skill", "command"],
        reads: ["agent", "skill", "command", "instruction", "document"],
      },
    });
  });
});

const dataFixture = join(fixture, "../custom-data");
conformanceSuite(adapter, { fixture: dataFixture, vendors: ["team-data"] });

describe("custom adapter on fixture custom-data", () => {
  const read = async () => adapter.parse({ root: join(dataFixture, "repo") });
  const named = async (kind: string, name: string) =>
    (await read()).nodes.find((node) => node.kind === kind && node.name === name);

  it("reads several kinds from one file, each entity on its own lines", async () => {
    expect(await named("agent", "planner")).toMatchObject({
      description: "Splits a request into small steps.",
      model: "large",
      source: { file: ".team/harness.yaml", range: [4, 12] },
    });
    expect(await named("agent", "builder")).toMatchObject({
      source: { file: ".team/harness.yaml", range: [13, 15] },
    });
    expect(await named("skill", "review")).toMatchObject({
      triggers: ["review this", "check my change"],
      source: { file: ".team/harness.yaml", range: [19, 21] },
    });
    const rules = (await read()).nodes.filter((node) => node.kind === "rule");
    expect(rules.map((rule) => rule.source.range).sort()).toEqual([
      [11, 11],
      [12, 12],
    ]);
  });

  it("reads one entity per TOML or JSON file", async () => {
    expect(await named("agent", "tester")).toMatchObject({
      description: "Runs the tests and explains failures.",
      tools: ["Bash", "Read"],
    });
    expect(await named("agent", "writer")).toMatchObject({ model: "small" });
  });

  it("reads hooks as a map of groups, as commands and as a list", async () => {
    const hooks = (await read()).nodes.flatMap((node) =>
      node.kind === "hook"
        ? [[node.event, node.rawEvent, node.matcher, node.handler, node.load]]
        : [],
    );
    const command = (text: string) => ({ type: "command", command: text });
    expect(hooks).toHaveLength(4);
    expect(hooks).toEqual(
      expect.arrayContaining([
        ["post-tool-use", "PostToolUse", "Edit", command("pnpm format"), "never"],
        ["session-start", "sessionStart", undefined, command("./scripts/hello.sh"), "never"],
        ["pre-tool-use", "pre_tool_use", "Bash", command("./scripts/guard.sh"), "never"],
        ["other", "nightly", undefined, command("./scripts/clean.sh"), "never"],
      ]),
    );
  });

  it("reads MCP servers", async () => {
    expect(await named("mcpServer", "tracker")).toMatchObject({
      transport: "stdio",
      command: "npx",
      args: ["tracker-mcp", "--read-only"],
      source: { file: ".team/mcp.json", range: [3, 6] },
    });
    expect(await named("mcpServer", "search")).toMatchObject({ transport: "sse" });
  });

  it("links entities by name", async () => {
    const ir = await read();
    const edges = ir.edges
      .filter((edge) => edge.type !== "contains")
      .map((e) => `${e.from} ${e.to}`);
    const id = (kind: string, name: string) => `team-data:${kind}:project:${name}`;
    expect(edges.sort()).toEqual([
      `${id("agent", "builder")} ${id("skill", "review")}`,
      `${id("agent", "planner")} ${id("mcpServer", "tracker")}`,
      `${id("agent", "planner")} ${id("skill", "review")}`,
    ]);
    expect((await named("agent", "builder"))?.ext).toEqual({
      unresolved: { skills: ["polish"] },
      unresolvedKinds: { skills: ["skill", "command"] },
    });
  });
});

describe("custom adapter on temporary repositories", () => {
  const bases: string[] = [];
  afterEach(() => {
    for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
  });

  /** `base/repo` with the config and files; paths may start with `../` to land in `base`. */
  function make(source: Record<string, unknown>, files: Record<string, string>): string {
    const base = mkdtempSync(join(tmpdir(), "dz-custom-"));
    bases.push(base);
    const root = join(base, "repo");
    const config = {
      sources: [
        { adapter: "custom", id: "x", entities: { agent: { files: ["**/*.md"] } }, ...source },
      ],
    };
    const all = { ".daedalyze/config.yaml": JSON.stringify(config), ...files };
    for (const [file, text] of Object.entries(all)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), text);
    }
    return root;
  }
  /** A junction on Windows, where a symlink needs extra rights. */
  const link = (root: string, target: string, path: string) =>
    symlinkSync(join(root, target), join(root, path), "junction");
  const files = async (root: string) =>
    (await adapter.parse({ root })).nodes.map((node) => node.source.file);

  it.each(["../shared", "..", ".ai/../../shared", "..\\shared"])(
    "rejects the root %s outside the repository",
    async (outside) => {
      const root = make({ root: outside }, { "../shared/a.md": "x" });
      await expect(adapter.parse({ root })).rejects.toThrow(/root: leads outside the repository/);
      await expect(adapter.detect({ root })).rejects.toThrow(ConfigError);
    },
  );

  it("rejects an index outside the repository, but not one next to the source root", async () => {
    const index = (file: string) => ({ root: ".ai", index: { file, entries: "files" } });
    const bad = make(index("../../index.yaml"), { ".ai/a.md": "x" });
    await expect(adapter.parse({ root: bad })).rejects.toThrow(/index\.file: leads outside/);
    const good = make(index("../index.yaml"), { ".ai/a.md": "x", "index.yaml": "files: {}" });
    expect(await files(good)).toEqual([".ai/a.md"]);
  });

  it("rejects a root that is a link out of the repository", async () => {
    const root = make({ root: ".ai" }, { "../shared/a.md": "x" });
    link(root, "../shared", ".ai");
    await expect(adapter.parse({ root })).rejects.toThrow(/leads outside the repository/);
  });

  it("follows links inside the repository and skips links out of it, to nothing and in a loop", async () => {
    const root = make(
      { root: ".ai" },
      { ".ai/own.md": "x", "real/a.md": "x", "../shared/b.md": "x" },
    );
    link(root, "real", ".ai/agents");
    link(root, "../shared", ".ai/outside");
    link(root, "nowhere", ".ai/dangling");
    link(root, ".ai", "real/back");
    link(root, ".", ".ai/up");
    expect(await files(root)).toEqual([".ai/agents/a.md", ".ai/own.md"]);
  });

  it("reads the frontmatter of a file with a byte order mark", async () => {
    const root = make({ root: ".ai" }, { ".ai/a.md": "\uFEFF---\nname: planner\n---\nBody\n" });
    expect((await adapter.parse({ root })).nodes[0]?.name).toBe("planner");
  });

  const diagnose = async (root: string) =>
    ((await adapter.diagnose?.({ root })) ?? []).map(
      (d) => `${d.code} ${d.source.file}:${d.source.range[0]} ${d.message}`,
    );

  it("has nothing to report on the fixtures", async () => {
    expect(await diagnose(repo.root)).toEqual([]);
    expect(await diagnose(join(layouts, "repo"))).toEqual([]);
    expect(await diagnose(join(dataFixture, "repo"))).toEqual([]);
  });

  it("reports globs, roots and indexes that name nothing, on their lines of the config", async () => {
    const root = make({}, { ".ai/agents/a.md": "x", ".ai/index.yaml": "other: {}" });
    writeFileSync(
      join(root, ".daedalyze/config.yaml"),
      [
        "sources:",
        "  - adapter: other",
        "  - adapter: custom",
        "    id: one",
        "    root: .ai",
        "    entities:",
        "      agent:",
        "        files:",
        '          - "agents/*.md"',
        '          - "agnts/*.md"',
        "      skill:",
        '        - files: ["agents/*.md"]',
        "    index: { file: index.yaml, entries: files }",
        "  - adapter: custom",
        "    id: two",
        "    root: .gone",
        "    entities: {}",
        "",
      ].join("\n"),
    );
    const found = await diagnose(root);
    expect(found).toHaveLength(4);
    expect(found[0]).toMatch(/^nothing-matched .daedalyze\/config.yaml:10 .*agnts/);
    expect(found[1]).toMatch(/^nothing-matched .daedalyze\/config.yaml:12 .*earlier entry/);
    expect(found[2]).toMatch(
      /^nothing-matched .daedalyze\/config.yaml:13 .*no entries under files/,
    );
    expect(found[3]).toMatch(/^nothing-matched .daedalyze\/config.yaml:16 .*has no files/);
  });

  it("reports metadata that is not valid YAML, on its line", async () => {
    const root = make(
      { root: ".ai", index: { file: "index.yaml", entries: "files" } },
      {
        ".ai/broken.md": "---\nname: a\ndescription: b: c\n---\nBody\n",
        ".ai/list.md": "---\n- a\n---\n",
        ".ai/alias.md": "---\nname: *gone\n---\n",
        ".ai/empty.md": "---\n# nothing yet\n---\n",
        ".ai/rule.md": "Text\n\n---\n\nMore: a: b\n",
        ".ai/index.yaml": "files: [",
      },
    );
    const found = await diagnose(root);
    expect(found.map((line) => line.split(" ").slice(0, 2).join(" ")).sort()).toEqual([
      "invalid-metadata .ai/alias.md:2",
      "invalid-metadata .ai/broken.md:3",
      "invalid-metadata .ai/index.yaml:1",
      "invalid-metadata .ai/list.md:2",
    ]);
  });

  it("reports links it does not follow, but only where a glob could reach", async () => {
    const root = make(
      {
        root: ".ai",
        entities: { skill: { files: ["skills/*/SKILL.md"], exclude: ["skills/old"] } },
      },
      { ".ai/skills/own/SKILL.md": "x", "../shared/SKILL.md": "x" },
    );
    link(root, "../shared", ".ai/skills/shared");
    link(root, "../shared", ".ai/skills/old");
    link(root, "nowhere", ".ai/skills/gone");
    link(root, "../shared", ".ai/notes");
    expect(await diagnose(root)).toEqual([
      "unread-link .ai/skills/gone:1 link .ai/skills/gone leads to nothing",
      "unread-link .ai/skills/shared:1 link .ai/skills/shared leads outside the repository and is not read",
    ]);
  });

  it("points at a harness directory that no source describes", async () => {
    const root = make(
      { root: ".ai" },
      {
        ".ai/skills/a.md": "x",
        ".team/skills/a.md": "x",
        ".claude/skills/a/SKILL.md": "x",
        ".cache/rules/data.json": "{}",
        "src/agents/readme.md": "x",
      },
    );
    const found = await diagnose(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^undeclared-directory .team\/skills\/a.md:1 .team\/ looks like/);
    rmSync(join(root, ".daedalyze"), { recursive: true });
    expect(await diagnose(root)).toHaveLength(2);
  });

  it("points at such directories in the packages of a monorepo too", async () => {
    const root = make(
      { root: ".ai" },
      {
        ".ai/skills/a.md": "x",
        "apps/web/.ai/agents/a.md": "x",
        "apps/web/.claude/agents/a.md": "x",
        // The code of an application, samples of a test, and a directory too deep to look for.
        "apps/web/ai/prompts/a.md": "x",
        "packages/x/test/repo/.ai/agents/a.md": "x",
        "a/b/c/d/.ai/agents/a.md": "x",
      },
    );
    const found = await diagnose(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(/^undeclared-directory apps\/web\/.ai\/agents\/a.md:1 /);
  });

  it("keeps ids unique for equal names in one file and across files", async () => {
    const root = make(
      { root: ".ai", entities: { agent: { files: ["*.yaml"], entries: "." } } },
      { ".ai/a.yaml": "- name: x\n- name: x\n- id: y\n", ".ai/b.yaml": "- name: x\n- model: m\n" },
    );
    const names = (await adapter.parse({ root })).nodes.map((node) => node.name).sort();
    expect(names).toEqual(["2", "a/x", "a/x#2", "b/x", "y"]);
  });

  it("leaves documents in a data format alone unless the config maps them", async () => {
    const files = { ".ai/spec.json": '{ "name": "Shop API" }' };
    const document = (extra: object) =>
      make({ root: ".ai", entities: { document: { files: ["*.json"], ...extra } } }, files);
    const name = async (root: string) => (await adapter.parse({ root })).nodes[0]?.name;
    expect(await name(document({}))).toBe("spec");
    expect(await name(document({ fields: { name: "name" } }))).toBe("Shop API");
  });

  it("reports data files it cannot use", async () => {
    const root = make(
      {
        root: ".ai",
        entities: {
          agent: [{ files: ["*.toml", "list.yaml"] }, { files: ["team.yaml"], entries: "agents" }],
          mcpServer: { files: ["mcp.json", "none.json"] },
        },
      },
      {
        ".ai/a.toml": 'name = "a"\nmodel = \n',
        ".ai/list.yaml": "- a\n",
        ".ai/team.yaml": "agents:\n  - name: a\n  - just text\n",
        ".ai/mcp.json": '{\n  "mcpServers": {\n',
        ".ai/none.json": "{}",
      },
    );
    const found = await diagnose(root);
    expect(found.map((line) => line.split(" ").slice(0, 2).join(" ")).sort()).toEqual([
      "invalid-metadata .ai/a.toml:2",
      "invalid-metadata .ai/list.yaml:1",
      "invalid-metadata .ai/mcp.json:3",
      "invalid-metadata .ai/team.yaml:3",
      "nothing-matched .ai/none.json:1",
    ]);
  });
});
