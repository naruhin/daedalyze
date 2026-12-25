import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelCall } from "@daedalyze/adapter-kit";
import { fakeDriver, type ModelFn } from "@daedalyze/runner";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

/** `dataset generate` and the judge of `run`, with a fake model in place of the claude CLI. */

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-cli-model-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

function copy(): string {
  const dir = mkdtempSync(join(tmp, "repo-"));
  cpSync(join(fixtures, "basic/repo"), dir, { recursive: true });
  return dir;
}

function fakeModel(answer: (call: ModelCall) => string): ModelFn & { calls: ModelCall[] } {
  const calls: ModelCall[] = [];
  const fn = (async (call: ModelCall) => {
    calls.push(call);
    return { text: answer(call), costUsd: 0.02 };
  }) as ModelFn & { calls: ModelCall[] };
  fn.calls = calls;
  return fn;
}

async function daedalyze(argv: string[], model?: ModelFn, withDriver = false) {
  let stdout = "";
  let stderr = "";
  const drivers = {
    "claude-code": fakeDriver("claude-code", () => ({
      costUsd: 0.05,
      actions: [{ skill: "security-checklist" }, { reply: "Risk: SQL injection in users.ts." }],
    })),
  };
  const code = await run(
    argv,
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { ...(model ? { model } : {}), ...(withDriver ? { drivers } : {}) },
  );
  return { code, stdout, stderr };
}

const CASES = JSON.stringify({
  cases: [
    {
      polarity: "positive",
      prompt: "Check the API handlers for injection before merging.",
      criterion: "PASS if a risk is named.",
    },
    {
      polarity: "negative",
      prompt: "Fix the typo in the README heading.",
      criterion: "PASS if the typo is fixed.",
    },
  ],
});

describe("daedalyze dataset generate", () => {
  it("shows what it sends, asks, then writes proposals that accept turns into scenarios", async () => {
    const dir = copy();
    const model = fakeModel((call) =>
      call.prompt.includes('kind="rule"')
        ? JSON.stringify({
            cases: [{ polarity: "positive", prompt: "Add an endpoint.", criterion: "PASS if X." }],
          })
        : CASES,
    );

    const dry = await daedalyze(
      ["dataset", "generate", dir, "--kind", "skill", "--dry-run"],
      model,
    );
    expect(dry.code).toBe(EXIT.ok);
    expect(dry.stderr).toContain("1 component: 1 skill");
    expect(dry.stderr).toMatch(
      /\d+ file paths of the repository \(no contents; --no-paths leaves them out\)/,
    );
    expect(dry.stderr).toContain(
      "sends to claude-opus-5-5 through the claude CLI with your login: names and descriptions of the project's skills and agents, the text of each skill asked for (known kinds of secrets cut out)",
    );
    expect(model.calls).toHaveLength(0);

    const refused = await daedalyze(["dataset", "generate", dir, "--kind", "skill"], model);
    expect(refused.code).toBe(EXIT.config);
    expect(refused.stderr).toContain("not started: confirm with --yes");
    expect(model.calls).toHaveLength(0);

    const made = await daedalyze(
      ["dataset", "generate", dir, "--kind", "skill", "agent", "--yes", "--model", "pinned-x"],
      model,
    );
    expect(made.code).toBe(EXIT.ok);
    expect(model.calls.map((c) => c.model)).toEqual(["pinned-x", "pinned-x", "pinned-x"]);
    expect(model.calls[0]?.prompt).toContain("<text>\n# Security checklist");
    // The paths the agent will see, without .daedalyze or contents.
    expect(model.calls[0]?.prompt).toMatch(/^<repository-files>\n[\s\S]*\nCLAUDE\.md\n/);
    expect(model.calls[0]?.prompt).not.toContain(".daedalyze/");
    expect(made.stderr).toMatch(
      /\[1\/3\] skill security-checklist \(claude-code, codex\): 2 cases \$0\.02/,
    );
    expect(made.stdout).toContain("6 proposals from 3 components; cost $0.06");
    const file = /written to (\S+)/.exec(made.stdout)?.[1];
    expect(file).toBeDefined();
    // resolve, not join: on Windows the CLI prints an absolute path when the temp directory is
    // on another drive than the working directory.
    const path = resolve(process.cwd(), file as string);
    const text = readFileSync(path, "utf8");
    expect(text).toMatch(/^# Scenario proposals from daedalyze dataset generate\./);
    expect(text).toContain("name: security-checklist-pos");
    expect(readFileSync(join(dir, ".daedalyze/proposals/.gitignore"), "utf8")).toBe("*\n");

    const accepted = await daedalyze(["dataset", "accept", path, dir, "--all"]);
    expect(accepted.code).toBe(EXIT.ok);
    expect(accepted.stdout).toContain("accepted 6 into dataset generated");
    const scenario = readFileSync(
      join(dir, ".daedalyze/scenarios/generated/security-checklist-neg.yaml"),
      "utf8",
    );
    expect(scenario).toContain("# Generated by pinned-x as a negative case of");
    expect(scenario).toContain("skill_invoked: security-checklist");
    expect(scenario).toMatch(/judge:\s+criteria: PASS if the typo is fixed\.\s+focus: result/);
    const valid = await daedalyze(["dataset", "validate", dir]);
    expect(valid.stdout).toContain("6 scenario files, 6 valid: 0 errors");
  });

  it("leaves the paths out with --no-paths", async () => {
    const model = fakeModel(() => CASES);
    const dir = copy();
    const out = await daedalyze(
      [
        "dataset",
        "generate",
        dir,
        "--component",
        "code-reviewer",
        "--no-paths",
        "--yes",
        "--out",
        join(dir, "p.yaml"),
      ],
      model,
    );
    expect(out.code).toBe(EXIT.ok);
    expect(out.stderr).not.toContain("file paths");
    expect(model.calls[0]?.prompt).not.toContain("<repository-files>");
  });

  it("names components it cannot find", async () => {
    const { code, stderr } = await daedalyze(
      ["dataset", "generate", copy(), "--component", "nope", "--dry-run"],
      fakeModel(() => CASES),
    );
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("no skill, agent or rule nope in the project's harness");
  });
});

describe("daedalyze run with a judge", () => {
  function withScenario(): string {
    const dir = copy();
    mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/scenarios/review.yaml"),
      [
        "prompt: Review src/api",
        "vendors: [claude-code]",
        "runs: 1",
        "expect:",
        "  - skill_invoked: security-checklist",
        "  - judge: PASS if the reply names a concrete security risk.",
        "",
      ].join("\n"),
    );
    return dir;
  }

  it("compares the result without the skill, not whether the skill was used", async () => {
    const dir = withScenario();
    const model = fakeModel(() => '{"verdict":"PASS","reason":"Names SQL injection."}');
    const store = join(tmp, "arms.sqlite");
    const args = ["run", dir, "--ablate", "security-checklist", "--yes", "--run-store", store];
    const text = await daedalyze(args, model, true);
    // The criterion passes on both sides, so nothing speaks for the skill here.
    expect(text.stdout).toMatch(
      /skill security-checklist .*1\.00 -> 1\.00 \(0\.00\) {2}not enough data: 1 of 3 scenarios, 1 of 5 runs of each/,
    );
    expect(text.stdout).toContain("      used in 1 of 1 run\n");
    writeFileSync(
      join(dir, ".daedalyze/scenarios/review.yaml"),
      "prompt: Review src/api\nvendors: [claude-code]\nruns: 1\nexpect: [{ skill_invoked: security-checklist }]\n",
    );
    const only = await daedalyze(args, model, true);
    expect(only.stdout).toContain("the scenarios only ask whether it was used; add a grader");
    expect(only.stdout).toContain("default/review: no result to compare, used in 1 of 1 run");
  });

  it("plans the judge, asks it per run and counts its cost", async () => {
    const dir = withScenario();
    const store = join(tmp, "runs.sqlite");
    const model = fakeModel(() => '{"verdict":"PASS","reason":"Names SQL injection."}');

    const dry = await daedalyze(["run", dir, "--dry-run", "--run-store", store], model, true);
    expect(dry.stderr).toContain(
      "judge: 1 llm grader in 1 run, 2-3 votes each on claude-opus-5-5 through the claude CLI with your login",
    );

    const ran = await daedalyze(["run", dir, "--yes", "--run-store", store], model, true);
    expect(ran.code).toBe(EXIT.ok);
    expect(ran.stderr).toContain("score 1.00 $0.05 + judge $0.04");
    expect(ran.stdout).toContain("1 of 1 scenarios at or above 1; cost $0.09");
    expect(model.calls).toHaveLength(2);
    expect(model.calls[0]?.prompt).toContain("Risk: SQL injection in users.ts.");

    const off = await daedalyze(
      ["run", dir, "--yes", "--no-judge", "--format", "json", "--run-store", store],
      model,
      true,
    );
    expect(model.calls).toHaveLength(2);
    const out = JSON.parse(off.stdout);
    expect(out.runs[0].results[1]).toMatchObject({
      type: "llm",
      verdict: "unknown",
      detail: "not judged",
    });
    expect(existsSync(join(dir, ".daedalyze/proposals"))).toBe(false);
  });
});
