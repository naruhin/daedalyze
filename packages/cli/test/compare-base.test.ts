import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fakeDriver } from "@daedalyze/runner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";
import { SCENARIOS_END, SCENARIOS_START } from "../src/report-markdown.ts";

let tmp = "";
let repo = "";
let started: { model: string | undefined; skill: string }[] = [];
let failing = false;
const previousCache = process.env.XDG_CACHE_HOME;

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const skill = (description: string) =>
  write(
    ".claude/skills/deploy/SKILL.md",
    `---\nname: deploy\ndescription: ${description}\n---\n\nSteps.\n`,
  );
const scenario = (name: string, extra = "") =>
  write(
    `.daedalyze/scenarios/${name}.yaml`,
    `prompt: Ship it\nvendors: [claude-code]\nruns: 2\n${extra}expect:\n  - skill_invoked: deploy\n`,
  );

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "dz-compare-"));
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  repo = join(tmp, "repo");
  started = [];
  failing = false;
  write("CLAUDE.md", "# App\n\n- Use pnpm.\n");
  skill("Use to deploy the app.");
  scenario("release");
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
      cwd: repo,
      stdio: "pipe",
    });
  git("init", "-q");
  git("-c", "core.autocrlf=false", "add", "-A");
  git("commit", "-qm", "base");
});
afterEach(() => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  rmSync(tmp, { recursive: true, force: true });
});

/** The agent finds the skill only when its description says what it is for. */
async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const driver = fakeDriver("claude-code", ({ workdir, model }) => {
    const text = readFileSync(join(workdir, ".claude/skills/deploy/SKILL.md"), "utf8");
    started.push({ model, skill: /description: (.*)/.exec(text)?.[1] ?? "" });
    expect(readdirSync(workdir)).not.toContain(".daedalyze");
    if (failing) throw new Error("the CLI broke");
    return {
      costUsd: 0.1,
      actions: [...(text.includes("deploy the app") ? [{ skill: "deploy" }] : []), { reply: "ok" }],
    };
  });
  const code = await run(
    argv,
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { drivers: { "claude-code": driver } },
  );
  return { code, stdout, stderr };
}
const compare = (...argv: string[]) =>
  dz("run", repo, "--base", "HEAD", "--run-store", join(tmp, "runs.sqlite"), ...argv);
const PAID = ["--yes", "--max-cost", "5", "--model", "claude-test-1"];

describe("daedalyze run --base", () => {
  it("runs the scenarios before and after a change, and shows the lower score", async () => {
    skill("Things.");
    const { code, stdout, stderr } = await compare(...PAID);
    // After, then before, so that a batch cut short has pairs.
    expect(started).toEqual([
      { model: "claude-test-1", skill: "Things." },
      { model: "claude-test-1", skill: "Things." },
      { model: "claude-test-1", skill: "Use to deploy the app." },
      { model: "claude-test-1", skill: "Use to deploy the app." },
    ]);
    expect(code).toBe(EXIT.findings);
    expect(stderr).toContain("(2 of them on the version of HEAD, ");
    expect(stderr).toContain("before the change on claude-code: 2 runs; other in .claude/skills/");
    expect(stderr).toContain("claude-code before the change #1 score 1.00");
    expect(stdout).toContain(
      "LOWER   default/release (claude-code): 1.00 -> 0.00\n            skill_invoked deploy: met in 2 of 2 -> 0 of 2 runs\n",
    );
    expect(stdout).toContain("too little to tell a difference from chance: 1 of 3 scenarios");
    expect(stdout).toContain("4 runs on claude-test-1; cost $0.40");
    const runs = await dz("runs", repo, "--run-store", join(tmp, "runs.sqlite"));
    expect(runs.stdout).toContain("compared with HEAD");
  }, 60_000);

  it("starts nothing without a limit, a fixed model and somebody who agrees", async () => {
    skill("Things.");
    const none = await compare("--yes");
    expect(none.code).toBe(EXIT.config);
    expect(none.stderr).toContain("set a limit with --max-cost");
    expect(none.stderr).toContain("name the model with --model <id>, or as `model` in release");
    const alias = await compare("--yes", "--max-cost", "1", "--model", "sonnet");
    expect(alias.code).toBe(EXIT.config);
    expect(alias.stderr).toContain("sonnet stands for a new model now and then");
    expect((await compare("--max-cost", "1", "--model", "claude-test-1")).code).toBe(EXIT.config);
    // The plan is shown all the same, with what is missing.
    const dry = await compare("--dry-run");
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toContain("would not start: --base runs every scenario twice");
    expect((await compare("--ablate", "deploy", ...PAID)).stderr).toContain("one by one");
    expect(started).toEqual([]);
  }, 60_000);

  it("does not start a vendor unasked whose cost no limit can stop", async () => {
    write("AGENTS.md", "# App\n");
    write(".codex/config.toml", 'model = "x"\n');
    write(
      ".daedalyze/scenarios/codex.yaml",
      "prompt: Ship it\nvendors: [codex]\nmodel: gpt-5.1\nexpect:\n  - regex: ok\n",
    );
    const { code, stderr } = await compare("--yes", "--max-cost", "1", "--scenario", "codex");
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("codex reports no cost, so --max-cost cannot stop it");
  }, 60_000);

  it("takes the model of the scenario, and stops when nothing differs", async () => {
    scenario("release", "model: claude-test-2\n");
    const same = await compare("--yes", "--max-cost", "5");
    expect(same.code).toBe(EXIT.config);
    expect(same.stderr).toContain("nothing to compare");
    write("CLAUDE.md", "# App\n\n- Use npm.\n");
    const { code, stdout } = await compare("--yes", "--max-cost", "5");
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("same    default/release (claude-code): 1.00 -> 1.00");
    expect(stdout).not.toContain("met in");
    expect(new Set(started.map((s) => s.model))).toEqual(new Set(["claude-test-2"]));
  }, 60_000);
});

describe("daedalyze report --scenarios", () => {
  const file = () => join(tmp, "scenarios.json");
  const report = (...argv: string[]) =>
    dz("report", repo, "--base", "HEAD", "--scenarios", file(), ...argv);

  it("puts the scores into the report", async () => {
    skill("Things.");
    scenario("second");
    writeFileSync(file(), (await compare(...PAID, "--format", "json")).stdout);
    const { code, stdout } = await report();
    // Lower scores are a warning for the reader: few runs do not prove a regression.
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("### Daedalyze: 2 of 2 scenarios score lower than before");
    expect(stdout).toContain("> [!WARNING]\n> - 2 scenarios score lower than before this change.");
    expect(stdout).toContain("| `release` | 1.00 | 0.00 | 🔻 lower |");
    expect(stdout).toContain(
      "Met in fewer runs than before:\n\n- `release`: `skill_invoked deploy`, 2 of 2 → 0 of 2\n- `second`: ",
    );
    expect(stdout).toContain("- too little to tell a difference from chance: 2 of 3 scenarios");
    expect(stdout).toContain("8 runs on `claude-test-1` · $0.80 of at most $5.00 · before: `");
    expect(stdout).not.toContain("no model was called");
    expect(stdout.indexOf(SCENARIOS_END)).toBeGreaterThan(stdout.indexOf(SCENARIOS_START));
    expect(JSON.parse((await report("--format", "json")).stdout).scenarios).toMatchObject({
      scenarios: [{ before: 1, after: 0 }, { before: 1 }],
      vendors: [{ vendor: "claude-code", delta: -1 }],
    });
  }, 60_000);

  it("says what is missing: a limit reached, runs that broke", async () => {
    skill("Things.");
    const cut = await compare("--yes", "--max-cost", "0.25", "--model", "m-1", "--format", "json");
    writeFileSync(file(), cut.stdout);
    expect((await report()).stdout).toContain("The runs stopped early: the batch reached");
    failing = true;
    writeFileSync(file(), (await compare(...PAID, "--format", "json")).stdout);
    const { stdout } = await report();
    expect(stdout).toContain("| `release` | - | - | not compared |");
    expect(stdout).toContain("4 runs ended on an error and count for nothing.");
    // The message of a run may hold what nobody has looked at.
    expect(stdout).not.toContain("the CLI broke");
    expect(stdout).not.toContain("Met in fewer runs");
  }, 60_000);

  it("fails when they were asked for and did not run, and refuses another file", async () => {
    writeFileSync(file(), JSON.stringify({ error: "no credentials for ```claude-code" }));
    const { code, stdout } = await report();
    expect(code).toBe(EXIT.findings);
    expect(stdout).toContain("**The check failed:** the scenarios did not run.");
    expect(stdout).toContain("no credentials for '''claude-code");
    expect((await report("--fail-on", "never")).code).toBe(EXIT.ok);
    writeFileSync(file(), "{}");
    expect((await report()).code).toBe(EXIT.config);
    writeFileSync(file(), "null");
    expect((await report()).stderr).toContain("not a result of");
  }, 60_000);
});
