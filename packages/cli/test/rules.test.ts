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
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ModelCall } from "@daedalyze/adapter-kit";
import { fakeDriver, type ModelFn } from "@daedalyze/runner";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-cli-rules-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

async function daedalyze(argv: string[], commit: { tests: boolean }) {
  let stdout = "";
  let stderr = "";
  const drivers = {
    "claude-code": fakeDriver("claude-code", () => ({
      costUsd: 0.01,
      actions: [
        ...(commit.tests ? [{ tool: "Bash", input: { command: "npm test" } }] : []),
        { tool: "Bash", input: { command: "git commit -m fix" } },
        { reply: "Committed." },
      ],
    })),
  };
  const code = await run(
    argv,
    { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) },
    { drivers },
  );
  return { code, stdout, stderr };
}

describe("daedalyze rules", () => {
  it("grades rule checks in every run and reports each rule's status", async () => {
    const dir = mkdtempSync(join(tmp, "repo-"));
    cpSync(join(fixtures, "basic/repo"), dir, { recursive: true });
    mkdirSync(join(dir, ".daedalyze/scenarios"), { recursive: true });
    mkdirSync(join(dir, ".daedalyze/rules"), { recursive: true });
    writeFileSync(
      join(dir, ".daedalyze/scenarios/fix.yaml"),
      "prompt: Fix it and commit\nvendors: [claude-code]\nruns: 1\nexpect:\n  - rule: tests-before-commit\n",
    );
    writeFileSync(
      join(dir, ".daedalyze/rules/tests-before-commit.yaml"),
      [
        "rule: run npm test before every commit",
        'applies: { tool_used: "Bash(git commit *)" }',
        'check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } }',
        "",
      ].join("\n"),
    );
    const store = join(tmp, "runs.sqlite");

    const valid = await daedalyze(["dataset", "validate", dir], { tests: true });
    expect(valid.stdout).toContain("rule checks in .daedalyze/rules: tests-before-commit");

    const dry = await daedalyze(["run", dir, "--dry-run", "--run-store", store], { tests: true });
    expect(dry.stderr).toContain(
      "rules: 5 of the planned vendors, 1 check from .daedalyze/rules/ graded in every run",
    );

    const before = await daedalyze(["rules", dir, "--run-store", store], { tests: true });
    expect(before.stdout).toMatch(
      /untested\s+claude-code\s+CLAUDE\.md:7\s+Run `npm test` before every commit\./,
    );

    const good = await daedalyze(["run", dir, "--yes", "--run-store", store], { tests: true });
    expect(good.code).toBe(EXIT.ok);
    const holds = await daedalyze(["rules", dir, "--run-store", store, "--vendor", "claude-code"], {
      tests: true,
    });
    expect(holds.code).toBe(EXIT.ok);
    expect(holds.stdout).toMatch(/holds\s+claude-code\s+CLAUDE\.md:7/);
    expect(holds.stdout).toContain("checks: tests-before-commit; 1/1 runs loaded, 1/1 passed");
    expect(holds.stdout).toMatch(/not-loaded\s+claude-code\s+\.claude\/rules\/api\.md:8/);

    await daedalyze(["run", dir, "--yes", "--run-store", store], { tests: false });
    const json = await daedalyze(
      ["rules", dir, "--run-store", store, "--status", "violated", "--format", "json"],
      { tests: false },
    );
    expect(json.code).toBe(EXIT.findings);
    const out = JSON.parse(json.stdout);
    expect(out.runs).toBe(2);
    expect(out.rules).toEqual([
      expect.objectContaining({
        vendor: "claude-code",
        file: "CLAUDE.md",
        status: "violated",
        pass: 1,
        fail: 1,
        checks: ["tests-before-commit"],
      }),
    ]);
  });

  it("has a model suggest checks, then accepts them into .daedalyze/rules", async () => {
    const dir = mkdtempSync(join(tmp, "repo-"));
    cpSync(join(fixtures, "basic/repo"), dir, { recursive: true });
    const calls: ModelCall[] = [];
    const model: ModelFn = async (call) => {
      calls.push(call);
      const text = call.prompt.includes("npm test")
        ? JSON.stringify({
            applies: { tool_used: "Bash(git commit *)" },
            check: { tool_order: { before: "Bash(npm test *)", after: "Bash(git commit *)" } },
            why: "tests first",
          })
        : '{"skip": "not visible in one run"}';
      return { text, costUsd: 0.01 };
    };
    let stdout = "";
    let stderr = "";
    const cli = async (argv: string[]) => {
      stdout = "";
      stderr = "";
      return run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) }, { model });
    };

    expect(await cli(["rules", "suggest", dir, "--vendor", "claude-code", "--dry-run"])).toBe(
      EXIT.ok,
    );
    expect(stderr).toContain("5 rules without a check: claude-code 5");
    expect(stderr).toContain("the text of each rule and the vendor's built-in tool names");
    expect(calls).toHaveLength(0);

    const out = join(dir, "rules-proposals.yaml");
    expect(
      await cli(["rules", "suggest", dir, "--vendor", "claude-code", "--yes", "--out", out]),
    ).toBe(EXIT.ok);
    expect(calls).toHaveLength(5);
    expect(calls[0]?.prompt).toContain(
      "- Bash: runs a shell command (shell; use the command pattern)",
    );
    expect(stdout).toContain(
      "1 check proposed for 5 rules; 4 not checkable from a run; cost $0.05",
    );
    expect(readFileSync(out, "utf8")).toContain("name: run-npm-test-before-every");

    expect(await cli(["rules", "accept", out, dir, "--all"])).toBe(EXIT.ok);
    expect(stdout).toContain("accepted 1 check; 0 proposals left, file removed");
    expect(existsSync(out)).toBe(false);
    const check = readFileSync(
      join(dir, ".daedalyze/rules/run-npm-test-before-every.yaml"),
      "utf8",
    );
    expect(check).toMatch(
      /^# Suggested by claude-opus-5-5 for claude-code:rule:project:CLAUDE\.md#/,
    );
    expect(check).toContain("rule: Run `npm test` before every commit.");

    expect(await cli(["dataset", "validate", dir])).toBe(EXIT.ok);
    expect(stdout).toContain("rule checks in .daedalyze/rules: run-npm-test-before-every");
    expect(
      await cli(["rules", dir, "--run-store", join(tmp, "empty.sqlite"), "--status", "untested"]),
    ).toBe(EXIT.ok);
    expect(stdout).toMatch(/untested\s+claude-code\s+CLAUDE\.md:7/);
  });
});
