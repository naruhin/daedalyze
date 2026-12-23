import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { fixer, fixPatch, lint, localCounter } from "@daedalyze/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyEdit, HarnessService, loadHarness, previewEdit } from "../src/index.ts";

let repo = "";
beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), "dz-fix-"));
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const put = (file: string, text: string) => {
  mkdirSync(dirname(join(repo, file)), { recursive: true });
  writeFileSync(join(repo, file), text);
};
const findings = async () => {
  const harness = await loadHarness({ path: repo });
  return { harness, found: lint(harness.ir) };
};

/** Applies the fix of the finding with this code in this file, through the preview. */
async function repair(code: string, file: string, value?: string) {
  const { harness, found } = await findings();
  const finding = found.find((f) => f.code === code && f.source.file === file);
  const [fix] = finding ? fixer(harness.ir)(finding) : [];
  if (!fix) throw new Error(`no fix of ${code} in ${file}`);
  const patch = fixPatch(fix, value);
  const result = await previewEdit({ path: repo }, patch, localCounter());
  if ("refused" in result) throw new Error(JSON.stringify(result.refused));
  await applyEdit({ path: repo }, patch, result.preview.id);
  const after = (await findings()).found;
  expect(after.filter((f) => f.code === code && f.nodeId === finding?.nodeId)).toEqual([]);
  const errors = (all: typeof found) => all.filter((f) => f.level === "error").length;
  expect(errors(after)).toBeLessThanOrEqual(errors(found));
  return { fix, preview: result.preview, after };
}

describe("fixes, applied to files", () => {
  it("remove a rule of a nested CLAUDE.md that the root one has", async () => {
    put("CLAUDE.md", "# Rules\n\n- Never edit generated files.\n");
    put("api/CLAUDE.md", "# API\n\n- Never edit generated files.\n- Always validate the input.\n");
    const { fix, after } = await repair("context/duplicate-rule", "api/CLAUDE.md");
    expect(fix.kind).toBe("mechanical");
    expect(after.filter((f) => f.code === "context/duplicate-rule")).toEqual([]);
    expect(readFileSync(join(repo, "api/CLAUDE.md"), "utf8")).toBe(
      "# API\n\n- Always validate the input.\n",
    );
    expect(readFileSync(join(repo, "CLAUDE.md"), "utf8")).toContain("Never edit generated files.");
  });

  it.each([
    [".claude/skills/release/SKILL.md", "---\nname: release\n---\nTag and push.\n"],
    [".claude/commands/ship.md", "Ship it.\n"],
    [".agents/skills/release/SKILL.md", "---\nname: release\n---\nTag and push.\n"],
  ])("write the missing description of %s", async (file, text) => {
    put(file, text);
    const value = "Use it to: publish a new release of the package";
    const { preview } = await repair("triggers/missing-description", file, value);
    expect(preview.findings.added).toEqual([]);
    expect(readFileSync(join(repo, file), "utf8")).toContain("publish a new release");
  });
});

describe("fixes in findings/list", () => {
  const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
  const SKILL = "claude-code:skill:project:unused-skill";
  const SERVER = "claude-code:mcpServer:project:tracker";
  const FILE = ".claude/skills/unused-skill/SKILL.md";
  let home = "";
  let service: HarnessService;
  afterEach(async () => {
    await service.close();
    rmSync(home, { recursive: true, force: true });
  });

  /** The basic harness with an unused skill and `count` copies of a session. */
  async function open(count: number) {
    cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
    put(
      FILE,
      "---\nname: unused-skill\ndescription: Formats the entries of a changelog.\n---\nDo.\n",
    );
    home = mkdtempSync(join(tmpdir(), "dz-fix-home-"));
    const logs = join(home, ".claude", "projects", encodeProjectDir(repo));
    mkdirSync(logs, { recursive: true });
    const log = readFileSync(
      join(fixtures, "traces/claude-code/project/S2.jsonl"),
      "utf8",
    ).replaceAll("/w/basic", repo.replace(/\\/g, "/"));
    for (let i = 0; i < count; i++)
      writeFileSync(join(logs, `T${i}.jsonl`), log.replaceAll('"S2"', `"T${i}"`));
    service = new HarnessService({
      path: repo,
      logsHome: home,
      store: ":memory:",
      runStore: ":memory:",
    });
    expect(await service.importTraces({})).toMatchObject({ imported: count, failed: [] });
  }
  const unused = async (id: string) =>
    (await service.findings()).findings.find(
      (f) => f.code === "trace/never-used" && f.nodeId === id,
    );

  it.each([SKILL, SERVER])("removes %s, and its finding goes without a reload", async (id) => {
    await open(20);
    const finding = await unused(id);
    expect(finding?.message).toContain("in any of 20 sessions");
    const [fix] = finding?.fixes ?? [];
    if (!fix) throw new Error("no fix");
    const errors = (await service.findings()).counts.error;
    const result = await service.editPreview(fix.patch);
    if ("refused" in result) throw new Error(JSON.stringify(result.refused));
    expect(result.preview.components.removed.map((c) => c.id)).toEqual([id]);
    await service.editApply({ ...fix.patch, id: result.preview.id });
    expect(await unused(id)).toBeUndefined();
    expect((await service.findings()).counts.error).toBeLessThanOrEqual(errors);
    if (id === SKILL) expect(existsSync(join(repo, FILE))).toBe(false);
  });

  it("keeps the finding without a fix with fewer sessions, and for hooks", async () => {
    await open(19);
    const finding = await unused(SKILL);
    expect(finding).toBeDefined();
    expect(finding?.fixes).toBeUndefined();
    const { findings } = await service.findings();
    const hooks = findings.filter((f) => f.nodeId?.includes(":hook:"));
    expect(hooks.length).toBeGreaterThan(0);
    expect(hooks.every((f) => f.fixes === undefined)).toBe(true);
  });

  it("does not remove a skill another vendor reads through a link", async () => {
    await open(20);
    mkdirSync(join(repo, ".agents/skills"), { recursive: true });
    symlinkSync(
      join(repo, ".claude/skills/unused-skill"),
      join(repo, ".agents/skills/unused-skill"),
      "junction",
    );
    await service.reload();
    const ids = (await service.ir({})).nodes.map((n) => n.id);
    expect(ids).toContain("codex:skill:project:unused-skill");
    expect((await unused(SKILL))?.fixes).toBeUndefined();
  });
});
