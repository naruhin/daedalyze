import { describe, expect, it } from "vitest";
import {
  type Finding,
  type HighlightInput,
  highlights,
  MAX_HIGHLIGHTS,
  type SessionStats,
} from "../src/index.ts";

const finding = (code: string, more: Partial<Finding> = {}): Finding => ({
  source: "lint",
  code,
  level: "warn",
  message: `about ${code}`,
  ...more,
});
const unused = (id: string, tokens?: number, more: Partial<Finding> = {}): Finding =>
  finding("trace/never-used", {
    source: "trace",
    level: tokens === undefined ? "info" : "warn",
    nodeId: id,
    searched: 32,
    ...(tokens ? { impact: { tokens, per: "session", sessions: 32 } } : {}),
    ...more,
  });
const stats = (more: Partial<SessionStats>): SessionStats => ({
  name: "1 prompt",
  prompts: 1,
  modelCalls: 1,
  toolCalls: 9,
  subagents: 0,
  errors: 0,
  toolFailures: 0,
  denied: 0,
  compactions: 0,
  peakContext: null,
  models: [],
  sparkline: [],
  ...more,
});
const LAST = { vendor: "claude-code", sessionId: "s1" };
const rank = (findings: Finding[], more: Partial<HighlightInput> = {}) =>
  highlights({
    findings,
    sessions: { total: 32, last: { ...LAST, summary: stats({}) } },
    canImport: true,
    components: 23,
    ...more,
  });
const one = (findings: Finding[], more: Partial<HighlightInput> = {}) => {
  const all = rank(findings, more);
  expect(all).toHaveLength(1);
  return all[0];
};

describe("highlights", () => {
  it("offers the import first when no session is there, unless nothing can be imported", () => {
    const none = { sessions: { total: 0 } };
    expect(one([], none)).toMatchObject({ code: "no-sessions", target: { to: "import" } });
    const secret = finding("security/secret-in-config", { level: "error" });
    expect(rank([secret], none).map((h) => h.code)).toEqual(["no-sessions", "errors"]);
    expect(one([], { ...none, canImport: false })).toMatchObject({
      code: "healthy",
      text: "Nothing needs your attention: 23 components checked",
    });
  });

  it("says so when nothing is wrong, and leaves small notes to the queue", () => {
    const healthy = one([]);
    expect(healthy).toEqual({
      code: "healthy",
      level: "ok",
      text: "Nothing needs your attention: 23 components and 32 sessions checked",
    });
    expect(one([finding("context/duplicate-rule", { level: "info" })])).toMatchObject({
      code: "healthy",
      text: expect.stringMatching(/, 1 small note in the fix queue$/),
      target: { to: "queue", codes: ["context/duplicate-rule"] },
    });
  });

  it("does not call a repository without a harness healthy", () => {
    const empty = one([], { components: 0, sessions: { total: 0 }, canImport: false });
    expect(empty).toMatchObject({ code: "no-harness", level: "info" });
    expect(empty?.target).toBeUndefined();
  });

  it("offers the user layer for what it may hold, and does not call it broken", () => {
    const ghost = (name: string) =>
      finding("trace/unknown-component", {
        source: "trace",
        level: "info",
        message: `skill ${name} was used`,
      });
    expect(one([ghost("a")])).toMatchObject({
      code: "user-layer",
      level: "info",
      text: expect.stringMatching(/^1 component used in sessions is not in this repository/),
      target: { to: "user-layer" },
    });
    expect(one([ghost("a"), ghost("b")])?.text).toMatch(/^2 components .* may hold them$/);
  });

  it("ranks a troubled harness, one statement per topic and five at most", () => {
    const troubled = [
      finding("drift/diverged", { source: "drift" }),
      finding("references/unresolved", { nodeId: "v:agent:project:a" }),
      finding("trace/unknown-component", { source: "trace" }),
      finding("triggers/missing-description", { nodeId: "v:skill:project:b" }),
      finding("trace/hook-blocks", { source: "trace", level: "info", nodeId: "v:hook:project:h" }),
      unused("claude-code:skill:project:x", 6000),
      unused("claude-code:skill:project:y", 100),
      finding("security/secret-in-config", { level: "error", nodeId: "v:mcpServer:project:m" }),
    ];
    const rules = [{ status: "violated" as const, text: "Always run the tests." }];
    const last = { ...LAST, summary: stats({ denied: 4, toolFailures: 1, compactions: 1 }) };
    const all = rank(troubled, { rules, sessions: { total: 32, last } });
    expect(all.map((h) => h.code)).toEqual([
      "errors",
      "never-used",
      "rules-violated",
      "last-session",
      "broken",
    ]);
    expect(all).toHaveLength(MAX_HIGHLIGHTS);
    expect(all.map((h) => h.text)).toEqual([
      "About security/secret-in-config",
      "2 skills were never used in 32 sessions, and cost 6,100 tokens at every start",
      "A rule is broken in test runs: Always run the tests.",
      "The last session had 4 calls denied and 1 context compaction",
      "3 things look broken: 1 used but not in the config, 1 broken reference and 1 other warning",
    ]);
    expect(all.map((h) => h.target)).toEqual([
      { to: "component", nodeId: "v:mcpServer:project:m" },
      { to: "queue", codes: ["trace/never-used"] },
      { to: "rules" },
      { to: "session", session: LAST },
      expect.objectContaining({ to: "queue" }),
    ]);
    // What is only worth knowing comes after every warning.
    const calm = rank(troubled.slice(0, 5));
    expect(calm.map((h) => h.code)).toEqual(["broken", "drift", "hook-blocks"]);
    expect(calm.at(-1)).toMatchObject({
      text: "About trace/hook-blocks",
      target: { to: "component", nodeId: "v:hook:project:h" },
    });
    // Without the top topics the rest comes up.
    const rest = rank(troubled.slice(0, 4));
    expect(rest.map((h) => h.text)).toEqual([
      "3 things look broken: 1 used but not in the config, 1 broken reference and 1 other warning",
      "1 component differs between the vendors",
    ]);
  });
});

describe("the statement about unused components", () => {
  it("counts one vendor, the one where they cost most", () => {
    const found = [
      unused("codex:skill:project:a", 50, { searched: 8 }),
      unused("codex:skill:project:b", 50, { searched: 8 }),
      unused("claude-code:agent:project:c", 300),
    ];
    expect(one(found)).toMatchObject({
      text: "Agent c was never used in 32 sessions, and costs 300 tokens at every start",
      target: { to: "component", nodeId: "claude-code:agent:project:c" },
    });
  });

  it("names what it does not know, and mixed kinds as components", () => {
    const server = unused("v:mcpServer:project:m", undefined, { level: "warn" });
    expect(one([unused("v:skill:project:a", 40), server])?.text).toBe(
      "2 components were never used in 32 sessions, and cost 40 tokens at every start (1 of unknown size not counted)",
    );
    expect(one([server])).toMatchObject({
      level: "warn",
      text: "MCP server m was never used in 32 sessions, but is loaded at every start",
    });
  });

  it("comes last when it costs nothing, and leaves hooks out", () => {
    const free = unused("v:command:project:c");
    const all = rank([free, finding("references/unresolved")]);
    expect(all.map((h) => h.code)).toEqual(["broken", "never-used"]);
    expect(all[1]?.text).toBe("Command c was never used in 32 sessions");
    expect(one([unused("v:hook:project:h")])?.code).toBe("healthy");
  });
});

describe("other statements", () => {
  it("lead to the context that is over its budget", () => {
    const over = finding("budget/always-loaded", {
      source: "budget",
      message: "context at session start is 9000 tokens",
      vendor: "codex",
      agent: "reviewer",
    });
    expect(one([over])).toMatchObject({
      code: "budget",
      text: "Agent reviewer (codex): context at session start is 9000 tokens",
      target: { to: "context", vendor: "codex", agent: "reviewer" },
    });
  });

  it("say in one phrase that the same thing is wrong several times", () => {
    const of = (code: string) => [1, 2].map((n) => finding(code, { message: `${code} ${n}` }));
    expect(one(of("trace/unknown-component"))?.text).toBe(
      "2 components were used in sessions but are not in the config",
    );
    expect(one(of("references/unresolved"))?.text).toBe("2 references in the config are broken");
  });

  it("count a thing seen in the logs of two vendors once", () => {
    const ghost = finding("trace/unknown-component", {
      source: "trace",
      message: "skill deploy was used in 1 session but is not in the config",
    });
    expect(one([ghost, { ...ghost }])).toMatchObject({
      text: "Skill deploy was used in 1 session but is not in the config",
      target: { to: "queue", codes: ["trace/unknown-component"] },
    });
  });

  it("take the last session only from a few denied or failed calls on", () => {
    const last = (more: Partial<SessionStats>) =>
      rank([], { sessions: { total: 3, last: { ...LAST, summary: stats(more) } } })[0];
    expect(last({ denied: 2, toolFailures: 4 })?.code).toBe("healthy");
    expect(last({ denied: 3, toolFailures: 5 })?.text).toBe(
      "The last session had 3 calls denied and 5 calls failed",
    );
    expect(last({ compactions: 2 })).toMatchObject({ level: "info" });
  });
});
