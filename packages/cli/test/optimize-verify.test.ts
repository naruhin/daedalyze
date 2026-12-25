import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fakeDriver } from "@daedalyze/runner";
import { beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import { dz, optimize, repo, store, tmp } from "./dead-weight.ts";

describe("daedalyze optimize --verify", () => {
  const scenario = (name: string, skill: string) => {
    mkdirSync(join(repo, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(
      join(repo, `.daedalyze/scenarios/${name}.yaml`),
      `prompt: Prepare it\nvendors: [claude-code]\nruns: 1\nexpect:\n  - skill_invoked: ${skill}\n`,
    );
  };
  const runStore = join(tmp, "runs.sqlite");
  /** Uses every skill that its copy of the repository has. */
  let started: string[][] = [];
  async function verify(...argv: string[]) {
    let stdout = "";
    let stderr = "";
    const driver = fakeDriver("claude-code", ({ workdir }) => {
      const skills = readdirSync(join(workdir, ".claude/skills")).sort();
      started.push(skills);
      return { costUsd: 0.1, actions: [...skills.map((skill) => ({ skill })), { reply: "Done" }] };
    });
    const code = await run(
      ["optimize", repo, "--store", store, "--verify", "--run-store", runStore, ...argv],
      { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
      { drivers: { "claude-code": driver } },
    );
    return { code, stdout, stderr };
  }
  const dead = () => existsSync(join(repo, ".claude/skills/old-changelog/SKILL.md"));
  beforeEach(() => {
    started = [];
  });

  it("shows the runs and their cost, and starts none unasked", async () => {
    scenario("release", "release-checklist");
    const dry = await verify("--dry-run");
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toContain(
      "2 runs: 1 scenarios on claude-code (1 of them with the plan applied)",
    );
    expect(dry.stderr).toContain("with the plan on claude-code: 1 runs");
    expect(dry.stderr).toContain("expected cost: ");
    expect((await verify()).code).toBe(EXIT.config);
    expect(started).toEqual([]);
    expect((await optimize("--yes")).stderr).toContain("--yes goes with --verify");
  }, 60_000);

  it("ends with 0 when no scenario is worse, and applies only then", async () => {
    scenario("release", "release-checklist");
    const { code, stdout } = await verify("--yes");
    expect(code).toBe(EXIT.ok);
    expect(started).toEqual([
      ["api-style", "old-changelog", "release-checklist"],
      ["api-style", "release-checklist"],
    ]);
    expect(stdout).toContain("default/release (claude-code): 1.00 -> 1.00");
    expect(stdout).toContain("no scenario is worse with the plan (1 scenario)");
    expect(dead()).toBe(true);

    const shown = JSON.parse((await verify("--yes", "--apply", "--format", "json")).stdout);
    expect(shown.verify).toMatchObject({ verdict: "not worse", costUsd: 0.2 });
    const args = ["--yes", "--apply", "--confirm", shown.preview.id];
    expect((await verify(...args)).code).toBe(EXIT.ok);
    expect(dead()).toBe(false);
  }, 40_000);

  it("reports a lower score as a regression with exit code 1, and writes nothing", async () => {
    scenario("release", "release-checklist");
    scenario("changelog", "old-changelog");
    const id = JSON.parse((await optimize("--apply", "--format", "json")).stdout).preview.id;
    const { code, stdout, stderr } = await verify("--yes", "--apply", "--confirm", id);
    expect(code).toBe(EXIT.findings);
    expect(stdout).toContain("WORSE  default/changelog (claude-code): 1.00 -> 0.00");
    expect(stdout).toContain("regression: 1 of 2 scenarios worse with the plan");
    // The check stays strict; whether it is more than chance is said next to it.
    expect(stdout).toContain(
      "too little to tell a difference from chance: 2 of 3 scenarios, 1 of 5",
    );
    expect(stderr).toContain("not applied");
    expect(dead()).toBe(true);

    const json = await verify("--yes", "--scenario", "changelog", "--format", "json");
    expect(json.code).toBe(EXIT.findings);
    expect(JSON.parse(json.stdout).verify).toMatchObject({
      verdict: "worse",
      scenarios: [{ scenario: "changelog", before: 1, after: 0, verdict: "worse" }],
    });
    // Without the proposal that does harm it passes.
    expect((await verify("--yes", "--skip", "old-changelog")).code).toBe(EXIT.ok);
    expect((await verify("--yes", "--tolerance", "1")).code).toBe(EXIT.ok);
    const runs = await dz(["runs", repo, "--run-store", runStore]);
    expect(runs.stdout).toContain("check of a plan of 5");
  }, 60_000);

  it("does not decide without scores on both sides", async () => {
    scenario("release", "release-checklist");
    const { code, stdout } = await verify("--yes", "--max-cost", "0.05");
    expect(code).toBe(EXIT.partial);
    expect(stdout).toContain("not decided");
  }, 60_000);

  it("runs a moved section as a skill of the copy", async () => {
    const steps = Array.from(
      { length: 12 },
      (_, i) => `${i + 1}. Step ${i + 1} of it, with all that it takes.`,
    );
    const file = join(repo, "CLAUDE.md");
    writeFileSync(
      file,
      `${readFileSync(file, "utf8")}\n## Layout\n\nSmall.\n\n## Hotfix steps\n\n${steps.join("\n")}\n`,
    );
    scenario("hotfix", "hotfix-steps");
    const { code, stdout } = await verify("--yes", "--only", "Hotfix steps");
    expect(started[1]).toContain("hotfix-steps");
    expect(stdout).toContain("0.00 -> 1.00");
    expect(code).toBe(EXIT.ok);
    expect(existsSync(join(repo, ".claude/skills/hotfix-steps"))).toBe(false);
  }, 60_000);
});
