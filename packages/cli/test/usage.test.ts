import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseUsage, type UsageExport, usageText } from "@daedalyze/engine";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { EXIT } from "../src/index.ts";
import { dz, optimize, repo, store, tmp } from "./dead-weight.ts";

const before = process.env.XDG_DATA_HOME;
process.env.XDG_DATA_HOME = join(tmp, "data");
afterAll(() => {
  if (before === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = before;
});

const dir = join(tmp, "exports");
const mine = join(dir, "mine.json");
const theirs = join(dir, "theirs.json");
const merged = join(tmp, "usage.json");
beforeEach(() => {
  for (const path of [dir, merged]) rmSync(path, { recursive: true, force: true });
});

const read = (file: string) => parseUsage(readFileSync(file, "utf8")) as UsageExport;
const exportTo = (out: string, ...more: string[]) =>
  dz(["usage", "export", repo, "--store", store, "--out", out, ...more]);
/** A colleague with the same harness, who uses the skill nobody here does. */
async function colleague(): Promise<void> {
  expect((await exportTo(mine, "--yes")).code).toBe(EXIT.ok);
  const file = read(mine);
  const components = file.components.map((c) =>
    c.id.endsWith(":old-changelog") ? { ...c, sessions: 3, uses: 4 } : c,
  );
  writeFileSync(theirs, usageText({ ...file, id: "another", components }));
}

describe("dz usage", () => {
  it("shows the counts first, writes them only when told to, with no path or session in them", async () => {
    const shown = await dz(["usage", "export", repo, "--store", store]);
    expect(shown.code).toBe(EXIT.ok);
    expect(shown.stdout).toContain("claude-code: 20 sessions, ");
    expect(shown.stdout).toMatch(/claude-code skill old-changelog +0 +0/);
    expect(shown.stdout).toContain("commit only the merged file");
    expect(shown.stderr).toContain("nothing was written");
    // Without a terminal nobody can answer.
    expect((await exportTo(mine)).code).toBe(EXIT.config);
    expect(existsSync(mine)).toBe(false);

    expect((await exportTo(mine, "--yes")).stderr).toContain("written: ");
    const text = readFileSync(mine, "utf8");
    expect(text).not.toMatch(/[A-Za-z]:[\\/]|\/home|\/Users|"T\d+"|sessionId|~\//);
    expect(text).not.toContain(tmp);
    // The next export of the same repository has the same id.
    const first = read(mine);
    await exportTo(mine, "--yes");
    expect(read(mine).id).toBe(first.id);
  });

  it("takes only sessions since a day, and says when there is none", async () => {
    const none = await exportTo(mine, "--yes", "--since", "2999-01-01");
    expect(none.code).toBe(EXIT.config);
    expect(none.stderr).toContain("no imported session since 2999-01-01");
    for (const day of ["yesterday", "2026-02-31"])
      expect((await exportTo(mine, "--yes", "--since", day)).stderr).toContain(
        "--since takes a day",
      );
  });

  it("does not propose to remove what a colleague uses, and counts nobody twice", async () => {
    await colleague();
    const alone = await optimize();
    expect(alone.stdout).toContain("skill old-changelog");

    const merge = await dz(["usage", "merge", dir, "--out", merged]);
    expect(merge.stdout).toContain("40 sessions of 2 exports");
    expect(merge.stdout).toContain("only 2 exports");
    const once = readFileSync(merged, "utf8");
    writeFileSync(join(dir, "copy.json"), readFileSync(mine));
    const twice = await dz(["usage", "merge", dir, "--out", merged]);
    expect(twice.stderr).toContain("not counted: ");
    expect(readFileSync(merged, "utf8")).toBe(once);

    // The counts are all it needs: there is no store on a CI machine.
    const none = join(tmp, "no-such.sqlite");
    const team = await dz(["optimize", repo, "--store", none, "--usage", merged]);
    expect(team.code).toBe(EXIT.ok);
    expect(team.stdout).toContain("judged by 40 sessions of 2 exports");
    expect(team.stdout).toContain("not used in any of 40 sessions, counted over 2 exports");
    expect(team.stdout).not.toContain("old-changelog");
    expect(existsSync(none)).toBe(false);

    const coverage = await dz(["coverage", repo, "--usage", merged]);
    expect(coverage.stdout).toMatch(/skill old-changelog +3 +4/);
    expect(coverage.stdout).toContain("counted over 40 sessions of 2 exports");
    expect((await dz(["coverage", repo, "--usage", merged, "--source", "runs"])).code).toBe(
      EXIT.config,
    );
  }, 30_000);

  it("refuses to merge a merged file, and to write over anything else", async () => {
    await colleague();
    await dz(["usage", "merge", mine, theirs, "--out", merged]);
    const again = await dz(["usage", "merge", mine, merged, "--out", join(tmp, "x.json")]);
    expect(again.code).toBe(EXIT.config);
    expect(again.stderr).toContain("could count twice");
    // In a directory it is passed over.
    writeFileSync(join(dir, "usage.json"), readFileSync(merged));
    writeFileSync(join(dir, "package.json"), "{}");
    const passed = await dz(["usage", "merge", dir, "--out", merged]);
    expect(passed.stderr.match(/passed over/g)).toHaveLength(2);
    expect(passed.stdout).toContain("2 exports");

    expect((await dz(["usage", "merge", mine, "--out", theirs])).stderr).toContain(
      "an export already",
    );
    expect((await exportTo(merged, "--yes")).stderr).toContain("a merged file already");
    const other = join(dir, "package.json");
    expect((await exportTo(other, "--yes")).code).toBe(EXIT.config);
    expect(readFileSync(other, "utf8")).toBe("{}");
    expect((await dz(["coverage", repo, "--usage", other])).stderr).toContain(
      "not a file of `dz usage`",
    );
  });

  it("says in the report on a change who used what it removes", async () => {
    await colleague();
    await dz(["usage", "merge", dir, "--out", merged]);
    const git = (...args: string[]) =>
      execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
        cwd: repo,
        stdio: "pipe",
      });
    git("init", "-q");
    git("-c", "core.autocrlf=false", "add", "-A");
    git("commit", "-qm", "base");
    rmSync(join(repo, ".claude/skills/old-changelog"), { recursive: true });
    mkdirSync(join(repo, ".claude/skills/fresh"));
    writeFileSync(
      join(repo, ".claude/skills/fresh/SKILL.md"),
      "---\nname: fresh\ndescription: New\n---\n\nBody.\n",
    );
    const report = await dz(["report", repo, "--base", "HEAD", "--usage", merged]);
    expect(report.stdout).toMatch(/removed \| .*`old-changelog`.*\| 3 of 40 sessions \|/);
    expect(report.stdout).toMatch(/added \| .*`fresh`.*\| – \|/);
    expect(report.stdout).toContain("counted over 40 sessions of 2 exports");
    const without = await dz(["report", repo, "--base", "HEAD"]);
    expect(without.stdout).not.toContain("Used");
  }, 30_000);
});
