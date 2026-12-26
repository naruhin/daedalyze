import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localCounter, type TraceSession } from "@daedalyze/engine";
import type { TraceEvent } from "@daedalyze/ir";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyEdit,
  budgetReports,
  loadHarness,
  type OptimizePlan,
  optimizePlan,
  previewEdit,
  selectProposals,
} from "../src/index.ts";
import { sectionsOf, withoutLines } from "../src/rewrites.ts";

let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-rewrites-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const read = (file: string) => readFileSync(join(repo, file), "utf8");

/** `count` sessions, of which the first `hits` read a file. */
const sessions = (count: number, hits = 0, file = "src/db/query.ts"): TraceSession[] =>
  Array.from({ length: count }, (_, i) => ({
    vendor: "claude-code",
    sessionId: `T${i}`,
    events: (i < hits
      ? [
          {
            type: "tool.call",
            vendor: "claude-code",
            sessionId: `T${i}`,
            ts: "2026-12-01T10:00:00Z",
            agentPath: ["main"],
            refs: [],
            callId: "c",
            tool: "Read",
            paths: [join(repo, file)],
          },
        ]
      : []) as unknown as TraceEvent[],
  }));
const plan = (of: TraceSession[] = []) => optimizePlan({ path: repo }, of, localCounter());
const optional = (p: OptimizePlan, action?: string) =>
  p.proposals.filter((x) => x.optional && (!action || x.action === action));
const totals = async () =>
  Object.fromEntries(
    (await budgetReports(await loadHarness({ path: repo }), {}, localCounter())).map((r) => [
      r.vendor,
      r.report.total,
    ]),
  );
async function write(p: OptimizePlan) {
  const result = await previewEdit({ path: repo }, p.patch, localCounter());
  if ("refused" in result) throw new Error(JSON.stringify(result.refused));
  await applyEdit({ path: repo }, p.patch, result.preview.id);
}
const choose = (p: OptimizePlan, ids: string[]) =>
  selectProposals({ path: repo }, p, new Set(ids), localCounter());

const DB =
  "# Database\n\n- Keep queries in `src/db`, one file per table.\n- Never build SQL outside src/db/.\n";
const STEPS = (topic: string) =>
  `${Array.from({ length: 12 }, (_, i) => `${i + 1}. Step ${i + 1} of the ${topic}, with all that it takes to do it right.`).join("\n")}\n`;

// Each plan reads a repository several times; a slow macOS machine of CI once took over 20 s.
vi.setConfig({ testTimeout: 60_000 });

describe("sections", () => {
  it("are split at the highest level with several headings, not in code", () => {
    const body = "# Title\n\nIntro\n\n## A\n\n```sh\n## no heading\n```\n### A1\nx\n## B ##\ny\n";
    const found = sectionsOf(body);
    expect(found.map((s) => [s.heading, s.lines])).toEqual([
      ["A", [5, 11]],
      ["B", [12, 14]],
    ]);
    expect(withoutLines(body, [[5, 11]])).toBe("# Title\n\nIntro\n\n## B ##\ny\n");
  });
});

describe("limit-to-paths", () => {
  beforeEach(() => {
    put("CLAUDE.md", "# Shop\n\n- Run the tests before you finish.\n");
    put("src/db/query.ts", "");
  });

  it("offers it for a rule file about a directory, and does not include it by itself", async () => {
    put(".claude/rules/db.md", DB);
    const p = await plan();
    const [found] = optional(p);
    expect(found).toMatchObject({
      action: "limit-to-paths",
      evidence: { origin: "computed" },
      risk: { level: "high" },
      patch: { ops: [{ op: "setField", field: "paths", value: ["src/db/**"] }] },
    });
    expect(p.patch.ops).toEqual([]);
    expect(p.total.tokens).toBe(0);

    const chosen = await choose(p, [found?.id ?? ""]);
    expect(chosen.proposals[0]?.optional).toBeUndefined();
    expect(chosen.total.tokens).toBe(found?.saving.tokens);
    const before = await totals();
    await write(chosen);
    const after = await totals();
    expect((before["claude-code"] ?? 0) - (after["claude-code"] ?? 0)).toBe(chosen.total.tokens);
    expect(read(".claude/rules/db.md")).toContain("src/db/**");
    expect(optional(await plan())).toEqual([]);
  });

  it("looks at how many sessions worked there", async () => {
    put(".claude/rules/db.md", DB);
    expect(optional(await plan(sessions(20, 3)))[0]?.evidence).toEqual({
      origin: "observed",
      text: "3 of 20 sessions worked in these paths",
      sessions: 20,
    });
    expect(optional(await plan(sessions(20, 11)))).toEqual([]);
  });

  it("does not offer it for general rules, missing paths, or CLAUDE.md itself", async () => {
    put(
      ".claude/rules/general.md",
      "- Always write tests.\n- Keep names short.\n- Never edit src/db by hand.\n",
    );
    put(
      ".claude/rules/gone.md",
      "- Keep queries in `src/queries`.\n- See https://example.com/src/db for more.\n",
    );
    put("CLAUDE.md", DB);
    expect(optional(await plan())).toEqual([]);
  });
});

describe("move-to-skill", () => {
  it("moves long sections without rules, several of one file at once", async () => {
    const head = "# Shop\n\n- Run the tests before you finish.\n\n";
    put(
      "CLAUDE.md",
      `${head}## Release steps\n\n${STEPS("release")}\n## Style\n\n- Keep it short.\n\n## Migration steps\n\n${STEPS("migration")}`,
    );
    const p = await plan();
    const found = optional(p, "move-to-skill");
    expect(found.map((x) => x.section?.heading).sort()).toEqual([
      "Migration steps",
      "Release steps",
    ]);
    const chosen = await choose(
      p,
      found.map((x) => x.id),
    );
    const before = await totals();
    await write(chosen);
    expect((before["claude-code"] ?? 0) - ((await totals())["claude-code"] ?? 0)).toBe(
      chosen.total.tokens,
    );
    expect(read("CLAUDE.md")).toBe(`${head}## Style\n\n- Keep it short.\n`);
    const skill = read(".claude/skills/release-steps/SKILL.md");
    expect(skill).toContain("name: release-steps");
    expect(skill).toContain("Release steps in this repository: Step 1 of the release");
    expect(skill).toContain("12. Step 12 of the release");
  });

  it("creates the skill for every vendor that reads the file", async () => {
    put(
      "AGENTS.md",
      `# Shop\n\nA shop.\n\n## Release steps\n\n${STEPS("release")}\n## Style\n\nShort.\n`,
    );
    put("CLAUDE.md", "@AGENTS.md\n");
    const p = await plan();
    const [found, ...more] = optional(p, "move-to-skill");
    expect(more).toEqual([]);
    await write(await choose(p, [found?.id ?? ""]));
    for (const dir of [".claude", ".agents"])
      expect(read(`${dir}/skills/release-steps/SKILL.md`)).toContain("Step 12");
    expect(read("AGENTS.md")).not.toContain("Step 12");
  });

  it("leaves sections with rules, links to their place, and short ones", async () => {
    put(
      "CLAUDE.md",
      [
        "# Shop\n\nA shop.\n",
        `## With a rule\n\n${STEPS("a")}\n- Never skip a step.\n`,
        `## With a link\n\n${STEPS("b")}\nSee [more](docs/more.md).\n`,
        `## With an import\n\n${STEPS("c")}\n@docs/more.md\n`,
        "## Short\n\nNothing much.\n",
      ].join("\n"),
    );
    expect(optional(await plan())).toEqual([]);
  });

  it("moves rules about files that hardly any session touched", async () => {
    put("src/db/query.ts", "");
    const rules = Array.from(
      { length: 12 },
      (_, i) => `- Keep part ${i} of the queries in src/db/, sorted by its name and by its table.`,
    ).join("\n");
    put("CLAUDE.md", `# Shop\n\nA shop.\n\n## Queries\n\n${rules}\n\n## Style\n\nShort.\n`);
    expect(optional(await plan())).toEqual([]);
    expect(optional(await plan(sessions(20, 6)))).toEqual([]);
    expect(optional(await plan(sessions(20, 2)))[0]?.evidence).toMatchObject({
      origin: "observed",
      text: "2 of 20 sessions worked in the paths it names",
    });
  });

  it("names a skill whose heading is not Latin after the file, and never twice", async () => {
    put(
      "CLAUDE.md",
      `# Магазин\n\nМагазин.\n\n## Выпуск\n\n${STEPS("x")}\n## Перенос\n\n${STEPS("y")}\n## Стиль\n\nКратко.\n`,
    );
    const names = optional(await plan()).flatMap((p) =>
      p.patch.ops.flatMap((op) => (op.op === "create" && op.kind === "skill" ? [op.name] : [])),
    );
    expect(names.sort()).toEqual(["claude-notes", "claude-notes-2"]);
  });

  it("does not let the kept copy of a removed rule go", async () => {
    const rule = "- Keep queries in src/db/ only.\n";
    put("src/db/query.ts", "");
    put("CLAUDE.md", "# Shop\n\n- Run the tests.\n");
    put(".claude/rules/api.md", `# API\n\n${rule}- Check the input.\n- Name things well.\n`);
    put(".claude/rules/db.md", `# Database\n\n${rule}`);
    const p = await plan();
    const dup = p.proposals.find((x) => x.action === "remove-duplicate");
    expect(dup?.title).toContain("keep it in .claude/rules/db.md");
    const limit = optional(p, "limit-to-paths")[0];
    expect(limit).toBeDefined();
    const both = [dup?.id ?? "", limit?.id ?? ""];
    await expect(choose(p, both)).rejects.toThrow("do not go together");
  });
});
