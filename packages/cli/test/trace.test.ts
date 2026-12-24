import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { afterAll, describe, expect, it } from "vitest";
import { EXIT, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-cli-trace-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

// A copy of fixtures/basic and the Claude Code fixture logs, rewritten to run in it.
const repo = join(tmp, "basic");
cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
const home = join(tmp, "home");
const project = join(home, ".claude", "projects", encodeProjectDir(repo));
const posixRepo = repo.replace(/\\/g, "/");
// Sessions S1 and S2 (with its flat subagent log); the others test hook formats in the adapter.
const SESSIONS = new Set(["S1.jsonl", "S1", "S2.jsonl", "agent-old1.jsonl"]);
function copyLogs(from: string, to: string, top = true) {
  mkdirSync(to, { recursive: true });
  for (const name of readdirSync(from)) {
    if (top && !SESSIONS.has(name)) continue;
    const source = join(from, name);
    if (statSync(source).isDirectory()) copyLogs(source, join(to, name), false);
    else
      writeFileSync(join(to, name), readFileSync(source, "utf8").replaceAll("/w/basic", posixRepo));
  }
}
copyLogs(join(fixtures, "traces/claude-code/project"), project);
const store = join(tmp, "store.sqlite");

async function daedalyze(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

describe("daedalyze trace and coverage", () => {
  it("imports the sessions of the repository, then skips them while unchanged", async () => {
    const first = await daedalyze("trace", "import", repo, "--home", home, "--store", store);
    expect(first).toMatchObject({
      code: EXIT.ok,
      stdout: "imported 2 sessions, 0 unchanged, 0 failed\n",
    });
    const second = await daedalyze(
      "trace",
      "import",
      repo,
      "--home",
      home,
      "--store",
      store,
      "--format",
      "json",
    );
    expect(JSON.parse(second.stdout)).toMatchObject({ imported: 0, unchanged: 2, failed: [] });
  });

  it("lists sessions under the repository, newest first", async () => {
    const { code, stdout } = await daedalyze(
      "trace",
      "list",
      repo,
      "--store",
      store,
      "--format",
      "json",
    );
    expect(code).toBe(EXIT.ok);
    const sessions = JSON.parse(stdout).sessions;
    expect(sessions.map((s: { sessionId: string }) => s.sessionId)).toEqual(["S1", "S2"]);
    expect(sessions[0]).toMatchObject({
      vendor: "claude-code",
      model: "claude-opus-5-5",
      vendorVersion: "2.1.200",
    });
    // The names scripts and pipes get too; the newest stays first there.
    expect(sessions[0].summary.name).toBe("Reads in src/api/users.ts · 1 subagent · 1 min");
    const text = (await daedalyze("trace", "list", repo, "--store", store)).stdout.split("\n");
    expect(text[0]).toMatch(/ events {2}\.? *Reads in src\/api\/users\.ts · 1 subagent · 1 min$/);
    const elsewhere = await daedalyze("trace", "list", join(tmp, "home"), "--store", store);
    expect(elsewhere.stdout).toContain("no imported sessions");
  });

  it("shows a session timeline with bound components and the agent tree", async () => {
    const { code, stdout } = await daedalyze("trace", "show", "S1", repo, "--store", store);
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("agents: main; main > code-reviewer#a1b2c3");
    expect(stdout).toMatch(/skill\.invoked\s+security-checklist by model \*/);
    expect(stdout).toMatch(/skill\.invoked\s+deploy-prod by model\n/);
    expect(stdout).toMatch(/tool\.call\s+Edit src\/api\/users\.ts/);
    const missing = await daedalyze("trace", "show", "nope", repo, "--store", store);
    expect(missing.code).toBe(EXIT.config);
  });

  it("reports coverage, unknown components and the subagent return budget", async () => {
    mkdirSync(join(repo, ".daedalyze"), { recursive: true });
    writeFileSync(
      join(repo, ".daedalyze/config.yaml"),
      "budgets:\n  subagent_return_tokens:\n    fail: 90\n",
    );
    const text = await daedalyze("coverage", repo, "--store", store);
    expect(text.code).toBe(EXIT.findings);
    expect(text.stdout).toContain("2 sessions");
    expect(text.stdout).toMatch(/claude-code command release-notes\s+2\s+2/);
    expect(text.stdout).toContain("claude-code skill deploy-prod: 1 sessions, 1 uses");
    expect(text.stdout).toContain("[trace/subagent-return]");
    // S1 ran 2.1.200, which does not log hook runs that printed nothing.
    expect(text.stdout).toMatch(/claude-code hook PreToolUse Bash → guard-bash\.sh\s+≥1\s+≥1/);
    expect(text.stdout).toContain("≥: some sessions ran a vendor version");
    expect(text.stdout).toContain("add --user to include them");
    const out = JSON.parse(
      (await daedalyze("coverage", repo, "--store", store, "--format", "json")).stdout,
    );
    expect(out.formatVersion).toBe(1);
    expect(out.unbound.map((u: { name: string }) => u.name).sort()).toEqual([
      "PostToolUse:MultiEdit",
      "deploy-prod",
      "src/api/CLAUDE.md",
    ]);
  });

  it("re-imports a session whose log changed", async () => {
    const file = join(project, "S2.jsonl");
    writeFileSync(file, `${readFileSync(file, "utf8")}\n`);
    const { stdout } = await daedalyze("trace", "import", repo, "--home", home, "--store", store);
    expect(stdout).toBe("imported 1 sessions, 1 unchanged, 0 failed\n");
  });
});

describe("daedalyze dataset grade", () => {
  const scenario = [
    "prompt: Review src/api",
    "vendors: [claude-code]",
    "expect:",
    "  - skill_invoked: security-checklist",
    "  - agent_spawned: code-reviewer",
    "  - not: { skill_invoked: release-notes }",
    "  - tool_order: { before: Read, after: Edit }",
    "  - tool_used: Bash(npm test *)",
    "  - instruction_loaded: CLAUDE.md",
    "  - judge: PASS if the answer gives a verdict",
    "",
  ].join("\n");

  it("grades one turn of an imported session; what a log cannot show stays unknown", async () => {
    mkdirSync(join(repo, ".daedalyze/scenarios"), { recursive: true });
    writeFileSync(join(repo, ".daedalyze/scenarios/review.yaml"), scenario);
    const { code, stdout } = await daedalyze(
      "dataset",
      "grade",
      "review",
      repo,
      "--session",
      "S1",
      "--turn",
      "1",
      "--store",
      store,
    );
    expect(code).toBe(EXIT.ok);
    expect(stdout).toContain("review against claude-code session S1 (turn 1)");
    expect(stdout).toMatch(/pass {5}skill_invoked security-checklist\s+invoked 1 time/);
    expect(stdout).toMatch(/pass {5}not skill_invoked release-notes/);
    expect(stdout).toMatch(/pass {5}tool_order Read before Edit/);
    expect(stdout).toMatch(
      /unknown {2}tool_used Bash\(npm test \*\)\s+1 call of Bash, 1 with unknown input/,
    );
    expect(stdout).toMatch(
      /pass {5}instruction_loaded CLAUDE.md\s+loaded at session start \(by load rules\)/,
    );
    expect(stdout).toMatch(/unknown {2}llm PASS if the answer gives a verdict\s+no reply text/);
    expect(stdout).toContain("score 1.00: 5 of 5 passed, 2 unknown");
  });

  it("fails on the whole session, where the unwanted skill ran in the second turn", async () => {
    const { code, stdout } = await daedalyze(
      "dataset",
      "grade",
      "review",
      repo,
      "--session",
      "S1",
      "--store",
      store,
      "--format",
      "json",
    );
    expect(code).toBe(EXIT.findings);
    const out = JSON.parse(stdout);
    expect(out).toMatchObject({ turn: null, turns: [1, 2], passed: 4, failed: 1, unknown: 2 });
    expect(out.results[2]).toMatchObject({ verdict: "fail", detail: "invoked 1 time" });
  });

  it("names the turns a session has", async () => {
    const { code, stderr } = await daedalyze(
      "dataset",
      "grade",
      "review",
      repo,
      "--session",
      "S1",
      "--turn",
      "7",
      "--store",
      store,
    );
    expect(code).toBe(EXIT.config);
    expect(stderr).toContain("session has no turn 7; its turns: 1, 2");
  });
});

describe("daedalyze dataset mine and accept", () => {
  it("proposes first prompts with the components they triggered, then accepts them", async () => {
    const mined = await daedalyze("dataset", "mine", repo, "--home", home, "--format", "json");
    expect(mined.code).toBe(EXIT.ok);
    const out = JSON.parse(mined.stdout);
    expect(out).toMatchObject({
      sessions: 2,
      prompts: 3,
      skipped: { later: 1, short: 1, duplicate: 0, existing: 0, limit: 0 },
    });
    expect(out.proposals).toEqual([
      {
        name: "review-src-api-users-ts-for",
        vendors: ["claude-code"],
        seen: 1,
        expect: 3,
        redacted: [],
      },
    ]);
    // The prompt text is in the file only, never in the command output.
    expect(mined.stdout).not.toContain("security issues");
    const file = join(repo, out.file.replace(/^.*\.daedalyze/, ".daedalyze"));
    const text = readFileSync(file, "utf8");
    expect(readFileSync(join(repo, ".daedalyze/proposals/.gitignore"), "utf8")).toBe("*\n");
    expect(text).toContain("prompt: Review src/api/users.ts for security issues");
    // Components of the harness that fired; a hook only when it blocked something.
    expect(text).toMatch(
      /expect:\n\s+- skill_invoked: security-checklist\n\s+- agent_spawned: code-reviewer\n\s+- hook_fired: PostToolUse:Edit\n/,
    );

    const none = await daedalyze("dataset", "accept", file, repo);
    expect(none.stdout).toContain("no proposal has accept: true (or pass --all)");

    // No path: the repository is the one the proposals file lies in.
    const accepted = await daedalyze("dataset", "accept", file, "--all");
    expect(accepted.code).toBe(EXIT.ok);
    expect(accepted.stdout).toContain(
      ".daedalyze/scenarios/mined/review-src-api-users-ts-for.yaml",
    );
    expect(accepted.stdout).toContain(
      "accepted 1 into dataset mined; 0 proposals left, file removed",
    );
    const scenario = readFileSync(
      join(repo, ".daedalyze/scenarios/mined/review-src-api-users-ts-for.yaml"),
      "utf8",
    );
    expect(scenario).toMatch(/^# Mined from claude-code session S1, turn 1 \(/);
    expect((await daedalyze("dataset", "validate", repo)).code).toBe(EXIT.ok);

    // Mined again, the prompt is already a scenario.
    const again = JSON.parse(
      (await daedalyze("dataset", "mine", repo, "--home", home, "--format", "json")).stdout,
    );
    expect(again).toMatchObject({ file: null, proposals: [], skipped: { existing: 1 } });
  });
});
