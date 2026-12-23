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
    });
    expect(byId(ir.nodes, "ai-spec:agent:project:legacy-reviewer")?.ext).toEqual({
      unresolved: { escalates_to: ["human"] },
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
});
