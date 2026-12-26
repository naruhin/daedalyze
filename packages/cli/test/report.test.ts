import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LintFinding } from "@daedalyze/engine";
import { compareFindings } from "@daedalyze/server";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import { REPORT_MARKER } from "../src/report-markdown.ts";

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
    expect(stdout).toMatch(/^### Daedalyze: sessions start with \d+ more tokens in Claude Code$/m);
    expect(stdout).toMatch(
      /\| Claude Code, main agent \| 195 \| \d+ \| \*\*\+\d+\*\* \(\+\d+%\) \| skill `new-skill` \+\d+ \|/,
    );
    expect(stdout).toMatch(/2 new findings: .*\d notes?\./);
    // What to do comes with what is wrong.
    expect(stdout).toContain("→ Port it to the other vendor");
    expect(stdout).toContain(
      "[`.claude/skills/new-skill/SKILL.md:1`](https://example.test/blob/abc/.claude/skills/new-skill/SKILL.md#L1)",
    );
    expect(stdout).toContain("Claude Code and Codex side by side: 1 differ");
  });

  it("says so when no agent's context changed", async () => {
    const dir = gitRepo("same");
    const { code, stdout } = await daedalyze("report", dir, "--base", "HEAD");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("### Daedalyze: no change to the harness");
    expect(stdout).toContain(
      "A session still starts with 195 tokens in Claude Code and 176 tokens in Codex.",
    );
    // Nothing to act on: no alert, and what was there before is folded.
    expect(stdout).not.toContain("> [!");
    expect(stdout).toContain("<details><summary>1 finding from before this change: 1 note");
  });

  it("fails on new findings only, unless the scope is all", async () => {
    const dir = gitRepo("fail");
    addSkill(dir, "x");
    const info = await daedalyze("report", dir, "--base", "HEAD", "--fail-on", "info");
    expect(info.code).toBe(EXIT.findings);
    // The lint finding of the skill and its drift: no counterpart in codex.
    expect(info.stdout).toContain("**The check failed:** 2 new findings at level info or above.");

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
    expect(stdout).toContain("| Agent | Tokens at session start |");
    expect(stdout).toContain("#### 1 finding: 1 note");
    // Nothing to compare with: it must not speak of a change.
    expect(stdout).not.toContain("this change");
    expect(stdout).not.toContain("This change");
  });

  it("keeps table cells in one piece", async () => {
    const dir = gitRepo("escape");
    addSkill(dir, "a|b");
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD");
    for (const line of stdout.split("\n").filter((l) => l.startsWith("| "))) {
      expect(line.endsWith(" |")).toBe(true);
    }
  });

  it("names an edit that costs nothing at session start", async () => {
    const dir = gitRepo("on-demand");
    const file = join(dir, ".claude/commands/release-notes.md");
    writeFileSync(file, `${readFileSync(file, "utf8")}\nGroup the entries by area.\n`);
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD");
    expect(stdout).toContain(
      "### Daedalyze: 1 component changed, sessions start with as many tokens as before",
    );
    expect(stdout).toMatch(
      /\| 🟡 edited \| command `release-notes` \| Claude Code \| text \| \d+ → \d+ \(\+\d+\) \| when used \|/,
    );
  });

  it("names the agent and the numbers of an exceeded budget", async () => {
    const dir = gitRepo("budget");
    mkdirSync(join(dir, ".daedalyze"));
    writeFileSync(
      join(dir, ".daedalyze/config.yaml"),
      "budgets:\n  always_loaded_tokens: { warn: 100, fail: 190 }\n",
    );
    const first = await daedalyze("report", dir, "--base", "HEAD");
    expect(first.code).toBe(EXIT.findings);
    expect(first.stdout).toContain("**The check failed:** 1 context budget exceeded.");
    expect(first.stdout).toContain(
      "Claude Code, main agent starts with 195 tokens, 5 over the limit of 190.",
    );
    expect(first.stdout).toContain("76 over the warning threshold of 100.");
    sh(dir, "add", "-A");
    sh(dir, "commit", "-qm", "budget");
    const second = await daedalyze("report", dir, "--base", "HEAD");
    expect(second.stdout).toContain("over the limit of 190; it was over before this change too.");
  });

  it("writes the same report as JSON beside the Markdown", async () => {
    const dir = gitRepo("json-file");
    addSkill(dir, "x");
    const file = join(tmp, "report.json");
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD", "--json", file);
    expect(stdout.startsWith(REPORT_MARKER)).toBe(true);
    const data = JSON.parse(readFileSync(file, "utf8"));
    expect(data.changes).toEqual([
      expect.objectContaining({ kind: "skill", name: "new-skill", change: "added", base: null }),
    ]);
  });

  it("does not notify people or break the layout with names of the repository", async () => {
    const dir = gitRepo("escape");
    writeFileSync(
      join(dir, ".mcp.json"),
      JSON.stringify({ mcpServers: { "b|<b>*": { command: "npx", args: ["@acme/mcp"] } } }),
    );
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD");
    expect(stdout).toContain("@\u200bacme/mcp");
    expect(stdout.replace(/`[^`]*`/g, "")).not.toContain("<b>");
    for (const line of stdout.split("\n").filter((l) => l.startsWith("| "))) {
      expect(line.endsWith(" |")).toBe(true);
    }
  });
});

describe("componentChanges", () => {
  const repos = ["basic", "copilot", "custom-data", "custom-layouts", "custom-spec", "dead-weight"];
  it.each(repos)("finds nothing in %s when nothing changed", async (name) => {
    const dir = join(tmp, `unchanged-${name}`);
    cpSync(join(fixtures, name, "repo"), dir, { recursive: true });
    sh(dir, "init", "-q");
    sh(dir, "-c", "core.autocrlf=false", "add", "-Af");
    sh(dir, "commit", "-qm", "base");
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD", "--format", "json");
    expect(JSON.parse(stdout).changes).toEqual([]);
  });

  it("tells which fields differ and never their values", async () => {
    const dir = gitRepo("fields");
    const file = join(dir, ".claude/agents/code-reviewer.md");
    writeFileSync(file, readFileSync(file, "utf8").replace(/^description: .*$/m, "description: y"));
    const { stdout } = await daedalyze("report", dir, "--base", "HEAD", "--format", "json");
    expect(JSON.parse(stdout).changes).toMatchObject([
      { name: "code-reviewer", change: "edited", fields: ["description"] },
    ]);
  });
});
