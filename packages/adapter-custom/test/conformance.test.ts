import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError } from "@daedalyze/adapter-kit";
import { conformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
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
