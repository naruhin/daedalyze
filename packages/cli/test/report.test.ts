import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LintFinding } from "@daedalyze/engine";
import { compareFindings } from "@daedalyze/server";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import { REPORT_MARKER } from "../src/report.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-report-"));
const previousCache = process.env.XDG_CACHE_HOME;
process.env.XDG_CACHE_HOME = join(tmp, "cache");
afterAll(() => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  rmSync(tmp, { recursive: true, force: true });
});

async function daedalyze(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    stdio: "pipe",
  });

/** The basic fixture committed once; the test then changes the working copy. */
function gitRepo(name: string): string {
  const dir = join(tmp, name);
  cpSync(join(fixtures, "basic", "repo"), dir, { recursive: true });
  sh(dir, "init", "-q");
  sh(dir, "-c", "core.autocrlf=false", "add", "-A");
  sh(dir, "commit", "-qm", "base");
  return dir;
}

function addSkill(dir: string, description: string): void {
  mkdirSync(join(dir, ".claude/skills/new-skill"), { recursive: true });
  writeFileSync(
    join(dir, ".claude/skills/new-skill/SKILL.md"),
    `---\nname: new-skill\ndescription: ${description}\n---\n\nBody.\n`,
  );
}

const finding = (over: Partial<LintFinding>): LintFinding => ({
  code: "x/y",
  level: "warn",
  message: "m",
  recommendation: "r",
  source: { file: "a.md", range: [1, 1] },
  nodeId: "n",
  ...over,
});

describe("compareFindings", () => {
  it("splits added, fixed and kept findings", () => {
    const a = finding({ nodeId: "a" });
    const b = finding({ nodeId: "b" });
    const c = finding({ nodeId: "c" });
    const change = compareFindings([a, b], [b, c]);
    expect(change.added).toEqual([c]);
    expect(change.fixed).toEqual([a]);
    expect(change.kept).toEqual([b]);
  });

  it("keeps a finding whose message changed with a size", () => {
    const before = finding({ message: "always loaded: 900 tokens" });
    const after = finding({ message: "always loaded: 1200 tokens" });
    expect(compareFindings([before], [after]).added).toEqual([]);
  });

  it("counts repeated findings one by one", () => {
    const f = finding({});
    expect(compareFindings([f], [f, f]).added).toHaveLength(1);
  });

  it("without a base every finding is kept, none is new", () => {
    const f = finding({});
    expect(compareFindings(null, [f])).toEqual({ added: [], fixed: [], kept: [f] });
  });
});

describe("daedalyze report", () => {
  it("reports the budget change and only the new findings against a ref", async () => {
    const dir = gitRepo("delta");
    addSkill(dir, "x");
    const { code, stdout } = await daedalyze(
      "report",
      dir,
      "--base",
      "HEAD",
      "--link-base",
      "https://example.test/blob/abc/",
    );
    expect(code).toBe(EXIT.ok);
    expect(stdout.startsWith(`${REPORT_MARKER}\n`)).toBe(true);
    expect(stdout).toMatch(/\| claude-code \| main \| 195 \| \d+ \| \*\*\+\d+\*\* \|/);
    expect(stdout).toMatch(/`\+\d+` skill `new-skill` \(added\)/);
    expect(stdout).toMatch(/\*\*Findings:\*\* 1 new, 0 fixed/);
    expect(stdout).toContain(
      "[`.claude/skills/new-skill/SKILL.md:1`](https://example.test/blob/abc/.claude/skills/new-skill/SKILL.md#L1)",
    );
    expect(stdout).toContain("**Vendor drift** (claude-code, codex)");
  });

  it("says so when no agent's context changed", async () => {
    const dir = gitRepo("same");
    const { code, stdout } = await daedalyze("report", dir, "--base", "HEAD");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toMatch(/No change in what any agent loads at start \(\d+ checked\)\./);
    expect(stdout).toMatch(/\*\*Findings:\*\* 0 new, 0 fixed/);
  });

  it("fails on new findings only, unless the scope is all", async () => {
    const dir = gitRepo("fail");
    addSkill(dir, "x");
    const info = await daedalyze("report", dir, "--base", "HEAD", "--fail-on", "info");
    expect(info.code).toBe(EXIT.findings);
    // The lint finding of the skill and its drift: no counterpart in codex.
    expect(info.stdout).toContain("**Failed:** 2 new finding(s) at level info or above.");

    const clean = gitRepo("fail-clean");
    const kept = await daedalyze("report", clean, "--base", "HEAD", "--fail-on", "info");
    expect(kept.code).toBe(EXIT.ok);
    const all = await daedalyze(
      "report",
      clean,
      "--base",
      "HEAD",
      "--fail-on",
      "info",
      "--fail-scope",
      "all",
    );
    expect(all.code).toBe(EXIT.findings);
  });

  it("writes SARIF of the head and a versioned JSON report", async () => {
    const dir = gitRepo("json");
    addSkill(dir, "x");
    const sarif = join(tmp, "out.sarif");
    const { stdout } = await daedalyze(
      "report",
      dir,
      "--base",
      "HEAD",
      "--format",
      "json",
      "--sarif",
      sarif,
    );
    const report = JSON.parse(stdout);
    expect(report.formatVersion).toBe(1);
    expect(report.base.ref).toBe("HEAD");
    expect(report.lint.added.map((f: LintFinding) => f.code)).toEqual([
      "triggers/short-description",
    ]);
    const log = JSON.parse(readFileSync(sarif, "utf8"));
    expect(log.version).toBe("2.1.0");
    expect(log.runs[0].results.map((r: { ruleId: string }) => r.ruleId)).toContain(
      "triggers/short-description",
    );
  });

  it("lists every finding and the totals without a base", async () => {
    const { code, stdout } = await daedalyze("report", join(fixtures, "basic", "repo"));
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("| Vendor | Agent | Tokens |");
    expect(stdout).toMatch(/\*\*Findings:\*\* \d+ \(/);
    expect(stdout).not.toContain("new,");
  });

  it("keeps table cells in one piece", async () => {
    const dir = gitRepo("escape");
    addSkill(dir, "a|b");
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD");
    for (const line of stdout.split("\n").filter((l) => l.startsWith("| "))) {
      expect(line.endsWith(" |")).toBe(true);
    }
  });
});
