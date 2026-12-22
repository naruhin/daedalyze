import type { TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import {
  acceptProposals,
  importScenarios,
  normalizeScenario,
  observedGraders,
  type PromptCandidate,
  parseCsv,
  proposalsYaml,
  propose,
  redact,
  Scenario,
  scenarioYaml,
  slugOf,
} from "../src/index.ts";

describe("redaction", () => {
  it("cuts secrets and e-mail addresses, and keeps the words around them", () => {
    const text = [
      "use key sk-ant-api03-abcdefghijklmnop and ghp_abcdefghijklmnopqrstuvwxyz0123",
      "AWS AKIAABCDEFGHIJKLMNOP, header Authorization: Bearer abcdefghijklmnopqrstuvwx",
      "db postgres://admin:hunter2pass@db.local/app and password=hunter2pass",
      "mail me at someone@example.com",
      "-----BEGIN RSA PRIVATE KEY-----\nMIIE\n-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const { text: out, kinds } = redact(text);
    expect(out).toBe(
      [
        "use key [REDACTED:anthropic-key] and [REDACTED:github-token]",
        "AWS [REDACTED:aws-key], header Authorization: Bearer [REDACTED:bearer]",
        "db postgres://admin:[REDACTED:url-credentials]@db.local/app and password=[REDACTED:assignment]",
        "mail me at [REDACTED:email]",
        "[REDACTED:private-key]",
      ].join("\n"),
    );
    expect(kinds).toEqual([
      "anthropic-key",
      "assignment",
      "aws-key",
      "bearer",
      "email",
      "github-token",
      "private-key",
      "url-credentials",
    ]);
  });

  it("makes repository paths relative and the home directory ~, on either slash", () => {
    const options = { root: "C:\\Users\\me\\proj", home: "C:\\Users\\me" };
    const { text, kinds } = redact(
      "open C:\\Users\\me\\proj\\src\\a.ts and c:/users/me/proj/b.ts, not C:\\Users\\me\\project2\\x, see C:\\Users\\me\\notes.md",
      options,
    );
    expect(text).toBe("open ./src\\a.ts and ./b.ts, not ~/project2\\x, see ~/notes.md");
    expect(kinds).toEqual(["home-path", "repository-path"]);
    expect(redact("/home/me/app/x and /home/me/apps", { root: "/home/me/app" }).text).toBe(
      "./x and /home/me/apps",
    );
  });
});

describe("names", () => {
  it("names a scenario after the first words of its prompt, Cyrillic included", () => {
    expect(slugOf("Fix the failing login test in src/auth, please!")).toBe(
      "fix-the-failing-login-test-in",
    );
    expect(slugOf("Проверь изменения в биллинге")).toBe("prover-izmeneniya-v-billinge");
    expect(slugOf("✓✓✓")).toBe("prompt");
  });
});

const at = (n: number) => `2026-12-0${n}T10:00:00.000Z`;
const ev = (body: Record<string, unknown>, refs: string[] = ["node"]): TraceEvent =>
  ({
    ts: at(1),
    sessionId: "s",
    agentPath: ["main"],
    vendor: "claude-code",
    origin: "observed",
    refs,
    ...body,
  }) as TraceEvent;

describe("proposals", () => {
  const candidate = (
    n: number,
    text: string,
    extra: Partial<PromptCandidate> = {},
  ): PromptCandidate => ({
    vendor: "claude-code",
    sessionId: `s${n}`,
    turn: 1,
    ts: at(n),
    text,
    ...extra,
  });

  it("suggests graders only for components of the harness", () => {
    expect(
      observedGraders([
        ev({ type: "skill.invoked", skill: "security-checklist", by: "model" }),
        ev({ type: "skill.invoked", skill: "security-checklist", by: "model" }),
        ev({ type: "skill.invoked", skill: "release-notes", by: "user" }),
        ev({ type: "agent.spawned", agent: "code-reviewer" }),
        ev({ type: "agent.spawned", agent: "Explore" }, []),
        ev({
          type: "hook.fired",
          rawEvent: "PreToolUse",
          hookName: "PreToolUse:Bash",
          decision: "block",
        }),
        ev({ type: "hook.fired", rawEvent: "Stop", decision: "none" }),
      ]),
    ).toEqual([
      { skill_invoked: "security-checklist" },
      { agent_spawned: "code-reviewer" },
      { hook_fired: "PreToolUse:Bash" },
    ]);
  });

  it("keeps first prompts, drops short ones and repeats, newest first, up to the limit", () => {
    const { proposals, skipped } = propose(
      [
        candidate(1, "Review the billing module and say whether it can be merged"),
        candidate(2, "ok"),
        candidate(3, "review the billing module and say whether it can be merged!", {
          vendor: "codex",
        }),
        candidate(4, "Then also update the changelog for the release", { turn: 2 }),
        candidate(5, "Write tests for the users endpoint in src/api", {
          events: [ev({ type: "skill.invoked", skill: "testing", by: "model" })],
        }),
        candidate(6, "Explain how the auth middleware decides on a session token"),
        candidate(7, "Document the deploy process of the staging environment"),
      ],
      {
        limit: 3,
        existing: ["Explain how the auth middleware decides on a session token, briefly"],
      },
    );
    expect(proposals.map((p) => [p.name, p.vendors, p.seen])).toEqual([
      ["document-the-deploy-process-of-the", ["claude-code"], 1],
      ["write-tests-for-the-users-endpoint", ["claude-code"], 1],
      ["review-the-billing-module-and-say", ["codex", "claude-code"], 2],
    ]);
    expect(proposals[1]?.expect).toEqual([{ skill_invoked: "testing" }]);
    expect(skipped).toEqual({ short: 1, later: 1, duplicate: 1, existing: 1, limit: 0 });
    const all = propose([candidate(1, "a prompt long enough to keep", { turn: 3 })], {
      turns: "all",
    });
    expect(all.proposals).toHaveLength(1);
  });

  it("avoids names already in the dataset", () => {
    const { proposals } = propose([candidate(1, "Review the billing module")], {
      taken: new Set(["review-the-billing-module"]),
    });
    expect(proposals[0]?.name).toBe("review-the-billing-module-2");
  });

  it("round-trips through the proposals file; only accepted, valid ones become scenarios", () => {
    const { proposals } = propose([
      candidate(1, "Review the billing module and give a verdict", {
        events: [ev({ type: "agent.spawned", agent: "code-reviewer" })],
      }),
      candidate(2, "Rename the users endpoint to accounts everywhere"),
      candidate(3, "Summarise yesterday's incident report for the team"),
    ]);
    const text = proposalsYaml({ dataset: "mined", created: at(9), proposals });
    expect(text).toMatch(/^# Scenario proposals from daedalyze dataset mine\./);
    const file = parse(text);
    // A person accepts two: one with graders, one without any yet.
    file.proposals[0].accept = true;
    file.proposals[2].accept = true;
    const edited = proposalsYaml(file);
    const result = acceptProposals(edited);
    // Newest first: the incident summary (no graders yet), the rename, the review.
    expect(result.accepted.map((a) => a.name)).toEqual(["review-the-billing-module-and-give"]);
    expect(result.errors).toEqual([
      {
        name: "summarise-yesterday-s-incident-report-for",
        message: "graders: a scenario needs at least one grader (expect)",
      },
    ]);
    expect(result.rest.proposals.map((p) => p.name)).toEqual([
      "summarise-yesterday-s-incident-report-for",
      "rename-the-users-endpoint-to-accounts",
    ]);
    const all = acceptProposals(text, true);
    expect(all.accepted).toHaveLength(1);
    const written = all.accepted[0];
    expect(written?.comment).toBe("Mined from claude-code session s1, turn 1 (2026-12-01).");
    const back = parse(scenarioYaml(written?.data ?? {}, written?.comment));
    expect(Scenario.parse(normalizeScenario(back, "x")).graders).toEqual([
      { type: "agent_spawned", agent: "code-reviewer", weight: 1 },
    ]);
  });
});

describe("import", () => {
  it("parses CSV with quotes, commas and line breaks inside cells", () => {
    expect(parseCsv('a,b\n"x, ""y""","multi\nline"\r\n\nlast,\n')).toEqual([
      { line: 1, cells: ["a", "b"] },
      { line: 2, cells: ['x, "y"', "multi\nline"] },
      { line: 5, cells: ["last", ""] },
    ]);
  });

  it("builds scenarios from CSV columns", () => {
    const csv = [
      "name,prompt,vendors,runs,skill_invoked,not_skill_invoked,tool_used,judge,expect",
      'review,Review src/billing,claude-code;codex,2,security-checklist,release-notes,Read; Grep,"PASS if a verdict; FAIL otherwise","[{ regex: merge }]"',
      ",Explain the auth flow,,,,,,PASS if correct,",
    ].join("\n");
    const { records, diagnostics } = importScenarios("cases.csv", csv);
    expect(diagnostics).toEqual([]);
    expect(records.map((r) => r.data)).toEqual([
      {
        name: "review",
        prompt: "Review src/billing",
        vendors: ["claude-code", "codex"],
        runs: 2,
        expect: [
          { skill_invoked: "security-checklist" },
          { not: { skill_invoked: "release-notes" } },
          { tool_used: "Read" },
          { tool_used: "Grep" },
          { judge: "PASS if a verdict; FAIL otherwise" },
          { regex: "merge" },
        ],
      },
      {
        name: "explain-the-auth-flow",
        prompt: "Explain the auth flow",
        expect: [{ judge: "PASS if correct" }],
      },
    ]);
  });

  it("reports unknown columns, invalid rows and taken names with their lines", () => {
    expect(importScenarios("a.csv", "prompt,colour\nx,red\n").diagnostics[0]?.message).toBe(
      "unknown column colour",
    );
    const { records, diagnostics } = importScenarios(
      "cases.jsonl",
      [
        JSON.stringify({ prompt: "fine", expect: [{ skill_invoked: "a" }] }),
        "",
        "{broken",
        JSON.stringify({ prompt: "no graders" }),
        JSON.stringify({ name: "taken", prompt: "p", expect: [{ skill_invoked: "a" }] }),
        JSON.stringify({ prompt: "runs", runs: 0, expect: [{ skill_invoked: "a" }] }),
      ].join("\n"),
      new Set(["taken"]),
    );
    expect(records.map((r) => r.data.name)).toEqual(["fine"]);
    expect(diagnostics.map((d) => [d.line, d.path ?? "", d.message.slice(0, 30)])).toEqual([
      [3, "", "invalid JSON: Expected propert"],
      [4, "graders", "a scenario needs at least one "],
      [5, "name", "scenario taken already exists "],
      [6, "runs", "Too small: expected number to "],
    ]);
  });
});
