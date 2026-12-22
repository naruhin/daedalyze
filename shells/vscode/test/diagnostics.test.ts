import type { Finding } from "@daedalyze/server/protocol";
import { describe, expect, it } from "vitest";
import { groupFindings } from "../src/diagnostics.ts";
import { recorded } from "./recorded.ts";

describe("groupFindings", () => {
  it("groups the recorded findings of fixtures/basic by file", () => {
    const { findings } = recorded("findings/list");
    const grouped = groupFindings(findings);
    expect([...grouped.keys()].sort()).toEqual([
      ".claude/agents/code-reviewer.md",
      ".claude/commands/release-notes.md",
      ".claude/settings.json",
      "CLAUDE.md",
      "src/api/AGENTS.md",
    ]);
    // Trace findings about components missing from the config have no file.
    const located = findings.filter((f) => f.location).length;
    expect([...grouped.values()].flat()).toHaveLength(located);
    expect(grouped.get("CLAUDE.md")?.map((d) => [d.line, d.severity, d.code])).toEqual([
      [0, "warning", "drift/diverged"],
      [9, "information", "drift/missing"],
    ]);
    expect(grouped.get(".claude/settings.json")?.[0]).toMatchObject({
      line: 21,
      source: "Daedalyze",
      nodeId: "claude-code:hook:project:PostToolUse:Edit|Write:0.0",
    });
  });

  it("maps levels to severities and appends the recommendation", () => {
    const findings: Finding[] = [
      {
        source: "lint",
        code: "lint/x",
        level: "info",
        message: "info",
        location: { file: "a.md", range: [5, 9] },
      },
      {
        source: "budget",
        code: "budget/over",
        level: "error",
        message: "over budget",
        recommendation: "Move rules into a skill.",
        location: { file: "a.md", range: [5, 5] },
      },
      { source: "trace", code: "t", level: "warn", message: "no location" },
    ];
    expect(groupFindings(findings).get("a.md")).toEqual([
      {
        line: 4,
        severity: "error",
        code: "budget/over",
        message: "over budget\nMove rules into a skill.",
        source: "Daedalyze",
      },
      {
        line: 4,
        severity: "information",
        code: "lint/x",
        message: "info",
        source: "Daedalyze",
      },
    ]);
  });

  it("drops exact duplicates", () => {
    const finding: Finding = {
      source: "lint",
      code: "lint/dup",
      level: "warn",
      message: "dup",
      location: { file: "a.md", range: [1, 1] },
    };
    expect(groupFindings([finding, { ...finding }]).get("a.md")).toHaveLength(1);
  });
});
