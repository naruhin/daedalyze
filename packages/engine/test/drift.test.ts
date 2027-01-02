import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { HarnessIR, type IRNode } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  DriftConfig,
  type DriftItem,
  drift,
  normalizeText,
  SourceReader,
  similarity,
} from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const golden = (vendor: string) =>
  HarnessIR.parse(
    JSON.parse(readFileSync(join(fixtures, `basic/expected/${vendor}.ir.json`), "utf8")),
  );
const claude = golden("claude-code");
const codex = golden("codex");
const ir: HarnessIR = {
  ...claude,
  vendors: ["claude-code", "codex"],
  nodes: [...claude.nodes, ...codex.nodes],
  edges: [],
};
const reader = () => new SourceReader({ root: join(fixtures, "basic/repo") });
const id = (vendor: string, suffix: string) =>
  ir.nodes.find((n) => n.vendor === vendor && n.id.endsWith(suffix))?.id ?? suffix;
const summary = (items: DriftItem[]) =>
  items.map((i) => [i.family, i.status, i.by ?? "-", ...i.sides.map((s) => s.name)]);

describe("drift", () => {
  it("compares what is in effect, not what it replaces", async () => {
    const parse = (vendor: string) =>
      HarnessIR.parse(
        JSON.parse(readFileSync(join(fixtures, `cursor/expected/${vendor}.ir.json`), "utf8")),
      );
    const cursor = parse("cursor");
    // The other vendor has only the files of `.claude/`, and none of them is replaced there.
    const other = cursor.nodes
      .filter((n) => n.source.file.startsWith(".claude/") || n.source.file === "CLAUDE.md")
      .filter((n) => n.kind !== "rule")
      .map(
        ({ ext: _, ...n }) => ({ ...n, id: `v${n.id}`, vendor: "v" }) as (typeof cursor.nodes)[0],
      );
    const both = { ...cursor, vendors: ["cursor", "v"], nodes: [...cursor.nodes, ...other] };
    const { items } = await drift(both, new SourceReader({ root: join(fixtures, "cursor/repo") }));
    const of = (name: string) =>
      items.filter((i) => i.sides.some((s) => s.name === name)).map((i) => i.status);
    expect(of("verifier")).toEqual(["diverged"]);
    expect(of("release")).toEqual(["diverged"]);
    // Cursor takes the same text from AGENTS.md.
    expect(of("CLAUDE.md")).toEqual(["same"]);
  });

  it("pairs components by name, then text, then similarity", async () => {
    const report = await drift(ir, reader());
    expect(report.vendors).toEqual(["claude-code", "codex"]);
    const byStatus = (status: DriftItem["status"]) =>
      summary(report.items.filter((i) => i.status === status));
    expect(byStatus("diverged")).toEqual([
      ["instruction", "diverged", "name", "CLAUDE.md", "AGENTS.md"],
    ]);
    // The instructions of an agent are compared, not the TOML around them.
    expect(byStatus("same")).toContainEqual(["agent", "same", "text", "code-reviewer", "reviewer"]);
    // The path-scoped rule file and the nested AGENTS.md cover the same directory.
    expect(byStatus("same")).toContainEqual([
      "instruction",
      "same",
      "name",
      ".claude/rules/api.md",
      "src/api/AGENTS.md",
    ]);
    expect(byStatus("same").filter((i) => i[0] === "rule")).toHaveLength(4);
    expect(byStatus("same")).toContainEqual([
      "hook",
      "same",
      "name",
      "PreToolUse:Bash:0.0",
      "PreToolUse:^Bash$:0.0",
    ]);
    expect(byStatus("only").map((i) => i.slice(3))).toEqual([
      ["Keep public API changes backwards compatible."],
      ["release-notes"],
      ["PostToolUse:Edit|Write:0.0"],
    ]);
    expect(report.findings.map((f) => f.code).sort()).toEqual([
      "drift/diverged",
      "drift/missing",
      "drift/missing",
      "drift/missing",
    ]);

    const nodes = ir.nodes.map((n) =>
      n.id === "codex:agent:project:reviewer"
        ? { ...n, description: "Reviews a change for correctness. Use after code was modified." }
        : n,
    );
    const { items } = await drift({ ...ir, nodes }, reader());
    expect(summary(items)).toContainEqual([
      "agent",
      "diverged",
      "similar",
      "code-reviewer",
      "reviewer",
    ]);
  });

  it("applies manual pairs, forbidden pairs and single-vendor components from the config", async () => {
    const reviewer = id("claude-code", ":agent:project:code-reviewer");
    const codexReviewer = id("codex", ":agent:project:reviewer");
    const notes = id("claude-code", ":command:project:release-notes");
    const config = DriftConfig.parse({
      unmatch: [[reviewer, codexReviewer]],
      single: [notes, "claude-code:skill:project:gone"],
    });
    const report = await drift(ir, reader(), { config });
    const agents = summary(report.items.filter((i) => i.family === "agent"));
    expect(agents).toEqual([
      ["agent", "only", "-", "code-reviewer"],
      ["agent", "only", "-", "reviewer"],
    ]);
    expect(report.items.find((i) => i.sides[0]?.nodeId === notes)).toMatchObject({
      status: "only",
      intended: true,
    });
    expect(report.findings.some((f) => f.nodeId === notes)).toBe(false);
    expect(report.findings.filter((f) => f.code === "drift/unknown-id")).toHaveLength(1);

    const forced = await drift(ir, reader(), {
      config: DriftConfig.parse({
        match: [[notes, id("codex", ":skill:project:security-checklist")]],
      }),
    });
    expect(summary(forced.items.filter((i) => i.by === "manual"))).toEqual([
      ["skill", "diverged", "manual", "release-notes", "security-checklist"],
    ]);
  });

  it("tells a kind the other vendor cannot express from a missing component", async () => {
    const report = await drift(ir, reader(), {
      kinds: { codex: ["instruction", "rule", "skill", "agent", "mcpServer"] },
    });
    expect(report.items.find((i) => i.family === "hook" && i.status !== "same")).toMatchObject({
      status: "no-counterpart",
      missingIn: "codex",
    });
  });

  it("compares texts without vendor names and Markdown markup", () => {
    expect(normalizeText("## Read `CLAUDE.md` first\n- Ask **Claude Code**")).toBe(
      normalizeText("Read AGENTS.md first\n* Ask Codex"),
    );
    expect(similarity("a b c d", "a b c e")).toBeCloseTo(0.75);
    expect(similarity("", "a")).toBe(0);
  });

  it("takes a skill that only points at its copy for the same, unless it is described otherwise", async () => {
    const root = mkdtempSync(join(tmpdir(), "dz-stub-"));
    const skill = (vendor: string, dir: string, description: string, body: string): IRNode => {
      const file = `${dir}/skills/ship/SKILL.md`;
      const text = `---\nname: ship\ndescription: ${description}\n---\n\n${body}\n`;
      mkdirSync(join(root, dir, "skills/ship"), { recursive: true });
      writeFileSync(join(root, file), text);
      return {
        id: `${vendor}:skill:project:ship`,
        kind: "skill",
        name: "ship",
        vendor,
        layer: "project",
        source: { file, range: [1, text.split("\n").length - 1] },
        load: "on-invoke",
        description,
        raw: {},
      };
    };
    const status = async (about: string, body: string) => {
      const nodes = [
        skill("a", ".a", about, body),
        skill("b", ".b", "Use when you ship", "# Ship\n\nBuild, test, then tag the release."),
      ];
      const report = await drift({ ...ir, vendors: ["a", "b"], nodes }, new SourceReader({ root }));
      return report.items.map((i) => [i.status, i.stub]);
    };
    try {
      const pointer = "Read `.b/skills/ship/SKILL.md` for full instructions.";
      expect(await status("Use when you ship", pointer)).toEqual([
        ["same", "a:skill:project:ship"],
      ]);
      expect(await status("Ships", pointer)).toEqual([["diverged", undefined]]);
      const more = `${pointer} ${"Here the build runs twice and nothing is tagged. ".repeat(3)}`;
      expect(await status("Use when you ship", more)).toEqual([["diverged", undefined]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("has nothing to compare with one vendor", async () => {
    const report = await drift(claude, reader());
    expect(report.vendors).toEqual(["claude-code"]);
    expect(report.items.every((i) => i.status === "only")).toBe(true);
  });
});
