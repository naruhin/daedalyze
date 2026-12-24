import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { localCounter } from "@daedalyze/engine";
import { TraceStore } from "@daedalyze/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  applyEdit,
  budgetReports,
  importTraces,
  loadHarness,
  type OptimizePlan,
  optimizePlan,
  previewEdit,
  repositorySessions,
} from "../src/index.ts";

const fixture = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures/dead-weight");
let dir = "";
let repo = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "dz-optimize-"));
  repo = join(dir, "repo");
  mkdirSync(repo);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};

/** The plan with `count` copies of the session of the fixture imported. */
async function planWith(count: number): Promise<OptimizePlan> {
  const home = join(dir, "home");
  const logs = join(home, ".claude", "projects", encodeProjectDir(repo));
  rmSync(home, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true });
  const log = readFileSync(join(fixture, "session.jsonl"), "utf8").replaceAll(
    "/w/shop",
    repo.replace(/\\/g, "/"),
  );
  for (let i = 0; i < count; i++)
    writeFileSync(join(logs, `T${i}.jsonl`), log.replaceAll('"S1"', `"T${i}"`));
  const store = await TraceStore.open(":memory:");
  try {
    expect(await importTraces(repo, store, { home })).toMatchObject({ imported: count });
    return await optimizePlan({ path: repo }, repositorySessions(store, repo), localCounter());
  } finally {
    store.close();
  }
}
const totals = async () =>
  Object.fromEntries(
    (await budgetReports(await loadHarness({ path: repo }), {}, localCounter())).map((r) => [
      "agent" in r.report.at ? r.report.at.agent : "",
      r.report.total,
    ]),
  );
const names = (plan: OptimizePlan) =>
  plan.proposals.map((p) => `${p.component.kind} ${p.component.name}`).sort();
const reasons = (plan: OptimizePlan) =>
  Object.fromEntries(plan.undecided.map((u) => [u.component.name, u.reason]));

describe("optimizePlan", () => {
  it("names exactly the dead weight, and saves what the budget reports afterwards", async () => {
    cpSync(join(fixture, "repo"), repo, { recursive: true });
    const before = await totals();
    const plan = await planWith(20);
    expect(plan.sessions).toEqual({ "claude-code": 20 });
    expect(names(plan)).toEqual([
      "agent legacy-porter",
      "command import-csv",
      "mcpServer wiki",
      expect.stringMatching(/^rule .*generated/),
      "skill old-changelog",
    ]);

    const sizes = plan.proposals.map((p) => p.saving.tokens);
    expect(sizes.at(-1)).toBeNull();
    const known = sizes.slice(0, -1).map(Number);
    expect(known).toEqual([...known].sort((a, b) => b - a));
    expect(Math.min(...known)).toBeGreaterThan(0);
    expect(plan.total.uncounted).toEqual(["claude-code:mcpServer:project:wiki"]);
    for (const p of plan.proposals)
      expect(p.evidence).toMatchObject(
        p.action === "remove-unused"
          ? { origin: "observed", sessions: 20 }
          : { origin: "computed" },
      );

    expect(reasons(plan)).toMatchObject({ "api-style": "relied-on", "CLAUDE.md": "not-logged" });
    expect(
      plan.undecided.filter((u) => u.component.kind === "hook").map((u) => u.reason),
    ).toHaveLength(1);

    const result = await previewEdit({ path: repo }, plan.patch, localCounter());
    if ("refused" in result) throw new Error(JSON.stringify(result.refused));
    await applyEdit({ path: repo }, plan.patch, result.preview.id);
    const after = await totals();
    expect((before[""] ?? 0) - (after[""] ?? 0)).toBe(plan.total.tokens);
    for (const c of plan.total.contexts)
      expect([before[c.agent ?? ""], after[c.agent ?? ""]]).toEqual([c.base, c.head]);
    expect((await planWith(20)).proposals).toEqual([]);
  });

  it("proposes no removal of what too few sessions can tell about", async () => {
    cpSync(join(fixture, "repo"), repo, { recursive: true });
    for (const count of [19, 0]) {
      const plan = await planWith(count);
      expect(plan.proposals.map((p) => p.action)).toEqual(["remove-duplicate"]);
      expect(plan.undecided.find((u) => u.component.name === "old-changelog")).toMatchObject({
        reason: "few-sessions",
        sessions: count,
        tokens: expect.any(Number),
      });
    }
  });

  it("keeps one of several copies of a rule", async () => {
    const rule = "- Never edit generated files.\n";
    put("CLAUDE.md", `# A\n\n${rule}`);
    put(".claude/rules/a.md", `# B\n\n${rule}- One more rule here.\n`);
    put(".claude/rules/b.md", `# C\n\n${rule}- Another rule there.\n`);
    const plan = await planWith(0);
    expect(plan.proposals).toHaveLength(2);
    // The copies that go are not named as kept.
    const kept = plan.proposals.map((p) => /keep it in (.*)$/.exec(p.title)?.[1]);
    expect(new Set(kept).size).toBe(1);
    expect(plan.proposals.map((p) => p.component.source.file)).not.toContain(kept[0]);
    // Each on its own saves as much as the other; together they are counted once each.
    expect(plan.total.tokens).toBeGreaterThan(plan.proposals[0]?.saving.tokens ?? 0);
    const result = await previewEdit({ path: repo }, plan.patch, localCounter());
    if ("refused" in result) throw new Error(JSON.stringify(result.refused));
    await applyEdit({ path: repo }, plan.patch, result.preview.id);
    const texts = ["CLAUDE.md", ".claude/rules/a.md", ".claude/rules/b.md"].map((f) =>
      readFileSync(join(repo, f), "utf8"),
    );
    expect(texts.filter((t) => t.includes("generated files"))).toHaveLength(1);
  });

  it("counts a rule inside a component that goes once", async () => {
    cpSync(join(fixture, "repo"), repo, { recursive: true });
    const skill = join(repo, ".claude/skills/old-changelog/SKILL.md");
    writeFileSync(
      skill,
      `${readFileSync(skill, "utf8")}\n- Never edit files under \`generated/\` by hand.\n`,
    );
    const plan = await planWith(20);
    expect(new Set(plan.patch.ops.map((op) => JSON.stringify(op))).size).toBe(5);
    const result = await previewEdit({ path: repo }, plan.patch, localCounter());
    if ("refused" in result) throw new Error(JSON.stringify(result.refused));
    const main = result.preview.budget.contexts.find((c) => c.agent === null);
    expect(-(main?.delta ?? 0)).toBe(plan.total.tokens);
  });

  it("keeps an MCP server that an agent or a skill names in its tools", async () => {
    cpSync(join(fixture, "repo"), repo, { recursive: true });
    const agent = ".claude/agents/reviewer.md";
    const skill = ".claude/skills/release-checklist/SKILL.md";
    const text = (file: string) => readFileSync(join(fixture, "repo", file), "utf8");
    const wiki = (plan: OptimizePlan) => ({
      proposed: names(plan).includes("mcpServer wiki"),
      reason: reasons(plan).wiki,
    });
    put(agent, text(agent).replace("Read, Grep", "Read, mcp__wiki__search"));
    expect(wiki(await planWith(20))).toEqual({ proposed: false, reason: "relied-on" });
    put(agent, text(agent).replace("tools: Read, Grep", "mcpServers: [wiki]"));
    expect(wiki(await planWith(20))).toEqual({ proposed: false, reason: "relied-on" });
    put(agent, text(agent));
    put(skill, text(skill).replace("---\nBump", "allowed-tools: mcp__wiki\n---\nBump"));
    expect(wiki(await planWith(20))).toEqual({ proposed: false, reason: "relied-on" });
  });

  it("has nothing to say about an empty repository", async () => {
    expect(await planWith(0)).toMatchObject({
      proposals: [],
      undecided: [],
      total: { tokens: 0, contexts: [] },
      patch: { ops: [] },
    });
  });
});
