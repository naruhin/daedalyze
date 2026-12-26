import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type FakeAction, fakeDriver } from "@daedalyze/runner";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

let tmp = "";
let repo = "";
let started: (string | undefined)[] = [];
const previousCache = process.env.XDG_CACHE_HOME;

const OLD = "claude-test-1";
const NEW = "claude-test-2";
const BOTH = ["--model", OLD, "--model", NEW];

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const scenario = (name: string, extra = "") =>
  write(
    `.daedalyze/scenarios/${name}.yaml`,
    `prompt: Task ${name}\nruns: 2\n${extra}expect:\n  - regex: done\n`,
  );

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "dz-models-"));
  process.env.XDG_CACHE_HOME = join(tmp, "cache");
  repo = join(tmp, "repo");
  started = [];
  write("CLAUDE.md", "# App\n\n- Use pnpm, never npm.\n- Never push to main.\n");
  write(
    ".daedalyze/rules/pnpm.yaml",
    'rule: Use pnpm\ncheck: { not: { tool_used: "Bash(npm install)" } }\n',
  );
  scenario("release");
  scenario("review");
});
afterEach(() => {
  if (previousCache === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = previousCache;
  rmSync(tmp, { recursive: true, force: true });
});

/** The new model costs more, breaks the rule in `release`, and does not finish there. */
async function dz(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const driver = fakeDriver("claude-code", ({ model, prompt }) => {
    started.push(model);
    if (model === "claude-gone-1") throw new Error("no such model");
    const slips = model === NEW && prompt.includes("release");
    const actions: FakeAction[] = [
      { tool: "Bash", input: { command: slips ? "npm install" : "pnpm install" } },
      { reply: slips ? "no" : "done" },
    ];
    return { costUsd: model === NEW ? 0.3 : 0.1, actions };
  });
  const code = await run(
    argv,
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { drivers: { "claude-code": driver } },
  );
  return { code, stdout, stderr };
}
const store = () => ["--run-store", join(tmp, "runs.sqlite")];
const runs = (...argv: string[]) => dz("run", repo, ...store(), ...argv);

describe("daedalyze run with several --model", () => {
  it("names the scenario that got worse and the rule that is no longer followed", async () => {
    const { code, stdout, stderr } = await runs("--yes", ...BOTH);
    // The models of one scenario run next to each other: a batch cut short keeps pairs.
    expect(started).toEqual([OLD, OLD, NEW, NEW, OLD, OLD, NEW, NEW]);
    expect(code).toBe(EXIT.findings);
    expect(stderr).toContain(
      `models: ${OLD}, ${NEW}, all with the same harness, fixtures and judge`,
    );
    expect(stderr).toContain(`2 times the runs of ${OLD} alone, so about 2 times its cost`);
    expect(stderr).toContain(`default/release claude-code on ${NEW} #1 score 0.00 $0.30`);
    expect(stdout).toContain(`${NEW} against ${OLD}: too little to tell a difference from chance`);
    expect(stdout).toContain("LOWER   default/release: 1.00 -> 0.00");
    expect(stdout).toContain("same score in 1 scenario");
    expect(stdout).toContain("rules followed less often");
    expect(stdout).toContain("CLAUDE.md:3  Use pnpm, never npm.  4 of 4 -> 2 of 4");
    expect(stdout).toContain("nothing is known about 1 rule");
    expect(stdout).toMatch(/claude-test-1 +1\.00 +\$0\.10 +3,000 +0 +20 /);
    expect(stdout).toMatch(/claude-test-2 +0\.50 +\$0\.30 +3,000 +0 +20 /);
    expect(stdout).toContain(
      `scenarios at or above 1: 2 of 2 on ${OLD}, 1 of 2 on ${NEW}; cost $1.60`,
    );

    // Both models have past runs now, so the plan tells the price.
    const again = await runs("--dry-run", ...BOTH);
    expect(again.stderr).toContain(`and about 4 times its cost, going by past runs`);
    expect(again.stderr).toContain("expected cost: $1.60\n");
    const other = await runs("--dry-run", "--model", "claude-test-3");
    expect(other.stderr).toContain("(4 runs from other models)");

    const list = await dz("runs", repo, ...store());
    expect(list.stdout).toContain(`on ${OLD}, ${NEW}`);
  }, 60_000);

  it("tells scenarios of the same name in two datasets apart", async () => {
    scenario("chain/release");
    const both = await runs("--yes");
    expect(both.stdout).toMatch(/^pass +chain\/release +claude-code /m);
    expect(both.stdout).toMatch(/^pass +default\/release +claude-code /m);
    const one = await runs("--yes", "--dataset", "chain");
    expect(one.stdout).toMatch(/^pass +release +claude-code /m);
  }, 60_000);

  it("gives the same as JSON", async () => {
    const { stdout } = await runs("--yes", "--format", "json", ...BOTH);
    const out = JSON.parse(stdout);
    expect(out.models).toMatchObject({
      vendor: "claude-code",
      reference: OLD,
      compared: 2,
      left: [],
      changes: [
        {
          model: NEW,
          delta: -0.5,
          rules: [{ file: "CLAUDE.md", before: { pass: 4, fail: 0 }, after: { pass: 2, fail: 2 } }],
          untested: 1,
        },
      ],
    });
    expect(out.models.changes[0].scenarios[0]).toMatchObject({
      scenario: "release",
      before: 1,
      after: 0,
    });
    expect(new Set(out.runs.map((r: { model: string }) => r.model))).toEqual(new Set([OLD, NEW]));
  }, 60_000);

  it("wins over the model of a scenario and says so", async () => {
    scenario("review", "model: claude-old-0\n");
    const one = await runs("--yes", "--model", OLD);
    expect(new Set(started)).toEqual(new Set([OLD]));
    expect(one.stderr).toContain(
      "--model replaces the model that a scenario names: default/review (claude-old-0)",
    );
    const dry = JSON.parse((await runs("--dry-run", "--format", "json", ...BOTH)).stdout);
    expect(dry.replacedModels).toEqual([{ scenario: "default/review", model: "claude-old-0" }]);
    expect(dry.models).toMatchObject({ ids: [OLD, NEW], growth: { runs: 2, cost: null } });
    started = [];
    await runs("--yes", "--scenario", "review");
    expect(new Set(started)).toEqual(new Set(["claude-old-0"]));
  }, 60_000);

  it("says which agents keep a model of their own", async () => {
    write(
      ".claude/agents/scout.md",
      "---\nname: scout\ndescription: Looks\nmodel: haiku\n---\nX\n",
    );
    write(".claude/agents/same.md", "---\nname: same\ndescription: L\nmodel: inherit\n---\nX\n");
    const { stderr } = await runs("--dry-run", ...BOTH);
    expect(stderr).toContain("1 agent may keep its own model on every side: scout (haiku)");
  }, 60_000);

  it("does not take a model whose runs all broke for a bad one", async () => {
    const { stdout } = await runs("--yes", "--model", OLD, "--model", "claude-gone-1");
    expect(stdout).toContain("models: no scenario has a score on every model");
    expect(stdout).toContain("claude-gone-1: 4 runs ended on an error and count for nothing here");
    expect(stdout).not.toContain("LOWER");
  }, 60_000);

  it("refuses what cannot be compared, before anything starts", async () => {
    const twice = await runs("--yes", "--model", OLD, "--model", OLD);
    expect(twice.code).toBe(EXIT.config);
    expect(twice.stderr).toContain(`--model ${OLD} is named twice`);
    expect((await runs("--yes", ...BOTH, "--ablate", "Use pnpm")).stderr).toContain("one by one");
    write("AGENTS.md", "# App\n");
    write(".codex/config.toml", 'model = "x"\n');
    const vendors = await runs("--yes", ...BOTH);
    expect(vendors.code).toBe(EXIT.config);
    expect(vendors.stderr).toContain("choose it with --vendor claude-code or codex");
    expect(started).toEqual([]);
  }, 60_000);

  it("keeps runs compare from taking another model for a repeat", async () => {
    await runs("--yes", "--model", OLD);
    await runs("--yes", "--model", NEW);
    const none = await dz("runs", "compare", repo, ...store());
    expect(none.code).toBe(EXIT.config);
    expect(none.stderr).toContain("ran the same scenarios on the same model");
    await runs("--yes", "--model", OLD);
    const same = await dz("runs", "compare", repo, ...store());
    expect(same.code).toBe(EXIT.ok);
    expect(same.stdout).toContain("2 of 2 within");
  }, 60_000);
});
