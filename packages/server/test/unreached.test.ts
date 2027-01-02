import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { localCounter } from "@daedalyze/engine";
import { afterEach, describe, expect, it } from "vitest";
import {
  applyEdit,
  budgetReports,
  describePlan,
  lintHarness,
  loadHarness,
  noBudgetReason,
  previewEdit,
} from "../src/index.ts";

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function repository(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-unreached-"));
  temps.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}
const load = (files: Record<string, string>, launch?: string) =>
  loadHarness({ path: repository(files), ...(launch ? { launch } : {}) });
const findings = async (harness: Awaited<ReturnType<typeof load>>, code: string) =>
  (await lintHarness(harness)).findings.filter((f) => f.code === code);
const skill = (name: string, about = `Does the work of ${name} when asked`) =>
  `---\nname: ${name}\ndescription: ${about}\n---\nBody\n`;

describe("a harness below the root", () => {
  it.each([
    ["codex", "AGENTS.md"],
    ["claude-code", "CLAUDE.md"],
    ["copilot-cli", ".github/copilot-instructions.md"],
    ["cursor", ".cursor/rules/a.mdc"],
    ["opencode", ".opencode/agents/a.md"],
  ])("is found for %s with the launch directory, and named without it", async (vendor, file) => {
    const files = { [`pkg/a/${file}`]: "---\nalwaysApply: true\n---\n\n- Use tabs.\n" };
    // Also from further down.
    for (const launch of ["pkg/a", "pkg/a/src"]) {
      const harness = await load({ ...files, "pkg/a/src/x.ts": "" }, launch);
      const part = harness.parts.find((p) => p.adapter.id === vendor);
      expect(part?.ir.nodes.map((n) => n.source.file)).toContain(`pkg/a/${file}`);
      expect(harness.nested).toEqual([]);
      expect(await findings(harness, "sources/nested-harness")).toEqual([]);
      expect(await budgetReports(harness, { vendor }, localCounter())).not.toEqual([]);
    }

    const harness = await load(files);
    expect(harness.parts).toEqual([]);
    expect(harness.nested).toEqual([{ dir: "pkg/a", file: `pkg/a/${file}` }]);
    const [found] = await findings(harness, "sources/nested-harness");
    expect(found).toMatchObject({ level: "info", source: { file: `pkg/a/${file}` } });
    expect(found?.message).toContain("there is one in pkg/a");
    expect(found?.recommendation).toContain("--launch pkg/a;");
    expect(noBudgetReason(harness)).toContain("--launch pkg/a.");
    await expect(budgetReports(harness, { vendor }, localCounter())).rejects.toThrow(
      "try --launch pkg/a",
    );
  });

  it("is not mentioned when the root has one, but for a vendor that is asked for", async () => {
    const harness = await load({ "CLAUDE.md": "x", "pkg/a/AGENTS.md": "x" });
    expect(harness.nested).toEqual([]);
    expect(await findings(harness, "sources/nested-harness")).toEqual([]);
    const budget = (vendor: string) => budgetReports(harness, { vendor }, localCounter());
    await expect(budget("codex")).rejects.toThrow("it has files in pkg/a: try --launch pkg/a");
  });

  it("is one finding for many directories", async () => {
    const dirs = ["a", "b", "c", "d", "e"].map((dir) => [`${dir}/AGENTS.md`, "x"]);
    const found = await findings(await load(Object.fromEntries(dirs)), "sources/nested-harness");
    expect(found).toHaveLength(1);
    expect(found[0]?.message).toContain("a, b, c and 2 more");
  });

  it("is not claimed where there is none", async () => {
    expect((await load({ "a/README.md": "x" })).nested).toEqual([]);
  });
});

describe("a skill in the directories of two tools", () => {
  const code = "triggers/duplicate-description";
  const files = (other: string) => ({
    ".agents/skills/deploy/SKILL.md": skill("deploy"),
    ".cursor/rules/a.mdc": "---\nalwaysApply: true\n---\nBe brief.\n",
    // Every tool that reads both directories.
    ".github/copilot-instructions.md": "x",
    "opencode.json": "{}",
    ...(other
      ? {
          [`.claude/skills/${other}/SKILL.md`]: skill(
            other,
            skill("deploy").split("\n")[2]?.slice(13),
          ),
        }
      : {}),
  });

  it("is not a double of its own copy", async () => {
    expect(await findings(await load(files("deploy")), code)).toEqual([]);
  });

  it("is not a double of itself through a link", async () => {
    const root = repository(files(""));
    mkdirSync(join(root, ".claude"));
    // A junction needs no rights on Windows, but an absolute target.
    symlinkSync(join(root, ".agents/skills"), join(root, ".claude/skills"), "junction");
    expect(await findings(await loadHarness({ path: root }), code)).toEqual([]);
  });

  it("is one of another skill with the same description", async () => {
    const found = await findings(await load(files("ship")), code);
    const cursor = found.filter((f) => f.nodeId?.startsWith("cursor:"));
    expect(cursor.map((f) => f.source.file).sort()).toEqual([
      ".agents/skills/deploy/SKILL.md",
      ".claude/skills/ship/SKILL.md",
    ]);
  });
});

describe("links that were checked out as text files", () => {
  const code = "sources/links-as-text";

  it("are told once, and their components are left out", async () => {
    const harness = await load({
      "AGENTS.md": "- Use tabs.\n",
      "CLAUDE.md": "AGENTS.md",
      ".ai/skills/ship/SKILL.md": skill("ship"),
      ".cursor/skills/ship/SKILL.md": "../../../.ai/skills/ship/SKILL.md",
      ".claude/skills": "../.ai/skills",
      ".claude/commands/go.md": "../../node_modules/gone/go.md",
      "pkg/a/CLAUDE.md": "../../AGENTS.md",
    });
    const { findings: all } = await lintHarness(harness);
    const [found, ...more] = all.filter((f) => f.code === code);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ level: "warn", source: { file: ".claude/commands/go.md" } });
    expect(found?.message).toMatch(/^5 links, such as /);
    const files = harness.ir.nodes.map((n) => n.source.file);
    expect(files).toContain("AGENTS.md");
    expect(files.filter((f) => /CLAUDE|\.cursor|\.claude/.test(f))).toEqual([]);
    expect(
      all.filter((f) => f !== found && /CLAUDE|\.cursor|\.claude/.test(f.source.file)),
    ).toEqual([]);
  });

  it("are not taken for a short file of somebody's own", async () => {
    const harness = await load({
      "AGENTS.md": "- Use tabs.\n",
      "CLAUDE.md": "@AGENTS.md",
      ".claude/rules/a.md": "Read AGENTS.md",
      ".claude/rules/b.md": "AGENTS.md\n",
      ".claude/skills/ship/SKILL.md": skill("ship"),
      ".claude/skills/ship/notes.md": "docs/gone.md",
    });
    expect(await findings(harness, code)).toEqual([]);
  });
});

describe("plugins the repository offers", () => {
  const code = "sources/unread-plugins";
  const market = (...plugins: unknown[]) => JSON.stringify({ name: "m", plugins });
  const [x, y] = ["x", "y"].map((name) => ({ name, source: `./plugins/${name}` }));
  const elsewhere = { name: "z", source: { source: "github", repo: "a/z" } };
  const files = { "plugins/x/skills/s/SKILL.md": skill("s") };

  it.each([".claude-plugin", ".cursor-plugin"])("are named as not analysed: %s", async (dir) => {
    // With CLAUDE.md alone Cursor is not taken to be in use.
    const all = {
      ...files,
      "CLAUDE.md": "x",
      [`${dir}/marketplace.json`]: market(x, y, elsewhere),
    };
    const [found, ...more] = await findings(await load(all), code);
    expect(more).toEqual([]);
    expect(found).toMatchObject({ level: "info", source: { file: `${dir}/marketplace.json` } });
    expect(found?.message).toContain("2 plugins of this repository");
    expect(found?.recommendation).toContain("`dz describe --dir plugins`");
  });

  it("are checked with the command the finding names, without a word on who points at them", async () => {
    const at = ".claude-plugin/marketplace.json";
    for (const [dir, source] of [
      ["skills", "./"],
      ["plugins/x/skills", "./plugins/x"],
      ["my packs/x/skills", "./my packs/x"],
    ] as const) {
      const path = repository({
        [`${dir}/ship/SKILL.md`]: skill("ship"),
        [`${dir}/plan/SKILL.md`]: skill("plan", "Plans"),
        [at]: market({ name: "x", source }),
      });
      const [found] = await findings(await loadHarness({ path }), code);
      const [, named = ""] = /--dir (?:"([^"]+)"|\S+)`/.exec(found?.recommendation ?? "") ?? [];
      const asked = named || /--dir (\S+)`/.exec(found?.recommendation ?? "")?.[1] || "";
      const plan = await describePlan({ path }, [asked]);
      if ("refused" in plan) throw new Error(JSON.stringify(plan.refused));
      expect(plan.offered).toBe(true);
      const result = await previewEdit({ path }, plan.patch, localCounter());
      if ("refused" in result) throw new Error(JSON.stringify(result.refused));
      await applyEdit({ path }, plan.patch, result.preview.id);
      const { findings: all } = await lintHarness(await loadHarness({ path }));
      expect(all.map((f) => f.code)).toEqual(["triggers/short-description"]);
    }
  });

  it("are counted once when two tools share them, and also without a harness", async () => {
    const all = {
      ...files,
      ".claude-plugin/marketplace.json": market(x, y),
      ".cursor-plugin/marketplace.json": market(x),
    };
    const found = await findings(await load(all), code);
    expect(found.map((f) => f.message)).toEqual([
      expect.stringMatching(/^2 plugins .*\.claude-plugin.*\.cursor-plugin/),
    ]);
  });

  it("are not mentioned when they are elsewhere or a source describes them", async () => {
    const at = ".claude-plugin/marketplace.json";
    expect(await findings(await load({ ...files, [at]: market(elsewhere) }), code)).toEqual([]);
    const config =
      "sources:\n  - adapter: custom\n    id: x\n    root: plugins/x\n    entities:\n      skill:\n        files: [skills/**/SKILL.md]\n";
    const described = { ...files, ".daedalyze/config.yaml": config, [at]: market(x) };
    expect(await findings(await load(described), code)).toEqual([]);
  });

  it("are not known when the file cannot be read", async () => {
    for (const text of ["{", "[]", "null", '{"plugins": 1}']) {
      const found = await findings(await load({ ".claude-plugin/marketplace.json": text }), code);
      expect(found[0]?.message).toContain("how many there are is not known");
    }
    const odd = JSON.stringify({
      metadata: { pluginRoot: "./p" },
      plugins: [null, 1, { source: "q" }],
    });
    const [found] = await findings(await load({ ".claude-plugin/marketplace.json": odd }), code);
    expect(found?.recommendation).toContain("`dz describe --dir p/q`");
  });
});
