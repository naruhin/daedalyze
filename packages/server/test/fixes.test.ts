import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixer, fixPatch, lint, localCounter } from "@daedalyze/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { applyEdit, loadHarness, previewEdit } from "../src/index.ts";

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
