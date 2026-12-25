import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { traceConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import {
  adapter,
  encodeProjectDir,
  importTrace,
  minePrompts,
  parseMcpTool,
  traceSources,
} from "../src/index.ts";

const fixture = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../fixtures/traces/claude-code",
);

traceConformanceSuite(adapter, {
  fixture,
  privateText: [
    "Review src/api/users.ts for security issues",
    "export const users",
    "2 tests passed",
    "No issues found",
    "invented",
    "npm test",
    "Explore the API",
    "format failed",
    "guard note",
    "S2 private",
    "S3 private",
    "S4 private",
    "branch notes",
    "Formatted 1 file",
    "Formatted 2 files",
    "all good",
    "reviewed",
  ],
});

async function eventsOf(file: string): Promise<TraceEvent[]> {
  const [source] = await traceSources({ root: "/" }, { from: join(fixture, "project", file) });
  if (!source) throw new Error(`no session in ${file}`);
  const events: TraceEvent[] = [];
  for await (const e of importTrace(source)) events.push(e);
  return events;
}
const of = <T extends TraceEvent["type"]>(events: TraceEvent[], type: T) =>
  events.filter((e): e is Extract<TraceEvent, { type: T }> => e.type === type);

describe("Claude Code transcript import", () => {
  it("reports usage once per API response, with the final counts", async () => {
    const calls = of(await eventsOf("S1.jsonl"), "model.call").filter(
      (e) => e.agentPath.length === 1,
    );
    expect(calls).toHaveLength(7);
    expect(calls[0]).toMatchObject({ outputTokens: 40, cacheWriteTokens: 900, cachedTokens: 0 });
  });

  it("counts real prompts and harness commands as turns, not meta, compaction or built-in lines", async () => {
    const events = await eventsOf("S1.jsonl");
    expect(of(events, "prompt.submitted").map((e) => e.turn)).toEqual([1, 2]);
    expect(of(events, "skill.invoked").map((e) => [e.skill, e.by])).toEqual([
      ["security-checklist", "model"],
      ["release-notes", "user"],
      ["deploy-prod", "model"],
    ]);
  });

  it("places subagent events under the agent that spawned them", async () => {
    const events = await eventsOf("S1.jsonl");
    const spawned = of(events, "agent.spawned")[0];
    expect(spawned).toMatchObject({
      agent: "code-reviewer",
      agentId: "a1b2c3",
      callId: "tu_agent",
    });
    expect(of(events, "agent.returned")[0]).toMatchObject({ returnedTokens: 97, durationMs: 4100 });
    const child = events.filter((e) => e.agentPath.length === 2);
    expect(child.length).toBe(4);
    expect(new Set(child.map((e) => e.agentPath.join(">")))).toEqual(
      new Set(["main>code-reviewer#a1b2c3"]),
    );
    expect(child.every((e) => e.turn === spawned?.turn)).toBe(true);
  });

  it("reads hooks, denials, compaction, lazy instruction loads and MCP calls", async () => {
    const events = await eventsOf("S1.jsonl");
    // The added context of the PreToolUse run is folded into the run, not a second run.
    expect(of(events, "hook.fired").map((e) => [e.rawEvent, e.decision, e.command])).toEqual([
      ["PreToolUse", "modify", "./scripts/guard-bash.sh"],
      ["PostToolUse", "block", "npx biome format --write"],
    ]);
    expect(of(events, "tool.result").map((e) => e.status)).toContain("denied");
    expect(of(events, "context.compacted")[0]).toMatchObject({
      tokensBefore: 160000,
      tokensAfter: 9000,
      trigger: "auto",
    });
    expect(of(events, "instruction.loaded")[0]).toMatchObject({
      reason: "lazy-path",
      file: "/w/basic/src/api/CLAUDE.md",
    });
    expect(of(events, "mcp.call")[0]).toMatchObject({ server: "tracker", tool: "create_issue" });
    expect(of(events, "tool.call").find((e) => e.tool === "Edit")?.paths).toEqual([
      "/w/basic/src/api/users.ts",
    ]);
  });

  it("reads old builds: inline sidechain, flat agent file, hook system lines, a cut-off line", async () => {
    const events = await eventsOf("S2.jsonl");
    expect(of(events, "prompt.submitted")).toHaveLength(1);
    expect(events.some((e) => e.agentPath.join(">") === "main>sidechain")).toBe(true);
    expect(events.some((e) => e.agentPath.join(">") === "main>agent#old1")).toBe(true);
    expect(of(events, "hook.fired")[0]).toMatchObject({
      rawEvent: "PostToolUse",
      hookName: "PostToolUse:MultiEdit",
    });
    expect(of(events, "skill.invoked")[0]).toMatchObject({ skill: "release-notes", by: "model" });
  });

  const runs = async (file: string) =>
    of(await eventsOf(file), "hook.fired").map((e) => [e.rawEvent, e.command ?? null, e.decision]);
  const START = "./scripts/session-context.sh";
  const FMT = "npx biome format --write";
  const LINT = "./scripts/lint-changed.sh";
  const GUARD = "./scripts/guard-bash.sh";
  const DONE = "./scripts/check-done.sh";
  const NOTIFY = "node ~/.claude/notify.cjs";
  const REVIEW = "./scripts/review-gate.sh";

  it("counts each hook run once: runs, companions, consequences, Stop summaries (2.1.97+)", async () => {
    expect(await runs("S3.jsonl")).toEqual([
      // SessionStart: the run, then one combined context with a call id of its own.
      ["SessionStart", START, "modify"],
      // UserPromptSubmit with JSON output writes only its context.
      ["UserPromptSubmit", null, "modify"],
      // Two hooks on one event: run, companion, run.
      ["PostToolUse", FMT, "none"],
      ["PostToolUse", LINT, "none"],
      // A blocking PreToolUse hook leaves only the denied tool result.
      ["PreToolUse", GUARD, "block"],
      // A cancelled run is written twice, the second time without its command;
      // the permission decision is a consequence, not a run.
      ["PostToolUse", FMT, "none"],
      // An async hook writes only its response.
      ["PostToolUse", null, "none"],
      // Stop: the run with output, then the silent hook from the summary.
      ["Stop", DONE, "none"],
      ["Stop", NOTIFY, "none"],
      // A blocking Stop hook: the feedback line, and the summary adds the silent one.
      ["Stop", DONE, "block"],
      ["Stop", NOTIFY, "none"],
      // PreToolUse with JSON and exit 2: the written run, marked by the denied result.
      ["PreToolUse", GUARD, "block"],
      // continue:false on PostToolUse writes no run line.
      ["PostToolUse", null, "block"],
      // continue:false on Stop comes before the run line it belongs to.
      ["Stop", DONE, "block"],
      // The summary does not name SubagentStop; the run with its call id does.
      ["SubagentStop", REVIEW, "none"],
      ["SubagentStop", FMT, "none"],
    ]);
    const lint = of(await eventsOf("S3.jsonl"), "hook.fired").find((e) => e.command === LINT);
    expect(lint).toMatchObject({ exitCode: 1, durationMs: 120, callId: "tu_edit3" });
  });

  it("counts hook_progress lines of 2.1.20 to 2.1.84 once, with their Stop summary", async () => {
    expect(await runs("S4.jsonl")).toEqual([
      ["PreToolUse", GUARD, "none"],
      ["PostToolUse", FMT, "none"],
      ["Stop", DONE, "none"],
      ["Stop", NOTIFY, "none"],
    ]);
  });

  it("gives the 1.0.x Running line the command of the first result line", async () => {
    expect(
      of(await eventsOf("S2.jsonl"), "hook.fired").map((e) => [e.hookName, e.command, e.exitCode]),
    ).toEqual([
      ["PostToolUse:MultiEdit", FMT, 0],
      ["PostToolUse:MultiEdit", LINT, 1],
    ]);
  });

  it("splits MCP tool names", () => {
    expect(parseMcpTool("mcp__github__create_issue")).toEqual({
      server: "github",
      tool: "create_issue",
    });
    expect(parseMcpTool("mcp__plugin_x_y__do_it")).toEqual({ server: "plugin_x_y", tool: "do_it" });
    expect(parseMcpTool("Read")).toBeNull();
  });
});

describe("Claude Code prompt mining", () => {
  it("returns the typed text and command lines, not meta, tool results or subagent tasks", async () => {
    const path = join(fixture, "project", "S1.jsonl");
    const files = [path, join(fixture, "project", "S1", "subagents", "agent-a1b2c3.jsonl")];
    const mined = [];
    for await (const p of minePrompts({ path, files })) mined.push([p.turn, p.text]);
    expect(mined).toEqual([
      [1, "Review src/api/users.ts for security issues"],
      [2, "/release-notes v2"],
    ]);
  });
});

describe("Claude Code session discovery", () => {
  const tmp = mkdtempSync(join(tmpdir(), "dz-cc-trace-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, "home");
  const repo = join(tmp, "work", "app");
  const line = (cwd: string, sessionId: string) =>
    `${JSON.stringify({ type: "user", uuid: "u", sessionId, cwd, timestamp: "2026-12-01T10:00:00Z", message: { role: "user", content: "x" } })}\n`;
  const write = (dir: string, file: string, text: string) => {
    mkdirSync(join(home, ".claude", "projects", dir), { recursive: true });
    writeFileSync(join(home, ".claude", "projects", dir, file), text);
  };
  write(encodeProjectDir(repo), "a.jsonl", line(repo, "a"));
  // Recent builds open a log with bookkeeping lines that have a session id but no cwd.
  const bookkeeping = `${JSON.stringify({ type: "permission-mode", permissionMode: "default", sessionId: "b" })}\n`;
  write(encodeProjectDir(join(repo, "api")), "b.jsonl", bookkeeping + line(join(repo, "api"), "b"));
  // Same encoded prefix, different project: `app-old` is not below `app`.
  write(encodeProjectDir(`${repo}-old`), "c.jsonl", line(`${repo}-old`, "c"));
  write(encodeProjectDir(join(tmp, "other")), "d.jsonl", line(join(tmp, "other"), "d"));
  mkdirSync(join(home, ".claude", "projects", encodeProjectDir(repo), "a", "subagents"), {
    recursive: true,
  });
  writeFileSync(
    join(home, ".claude", "projects", encodeProjectDir(repo), "a", "subagents", "agent-1.jsonl"),
    line(repo, "a"),
  );

  it("finds the sessions of the repository and its subdirectories only", async () => {
    const sources = await traceSources({ root: repo, homeDir: home });
    expect(sources.map((s) => s.sessionId).sort()).toEqual(["a", "b"]);
    expect(sources.find((s) => s.sessionId === "a")?.files).toHaveLength(2);
  });

  it("takes the cwd from the first chained line, not from bookkeeping lines", async () => {
    const source = (await traceSources({ root: repo, homeDir: home })).find(
      (s) => s.sessionId === "b",
    );
    if (!source) throw new Error("session b not found");
    const events: TraceEvent[] = [];
    for await (const e of importTrace(source)) events.push(e);
    expect(of(events, "session.start")[0]?.cwd).toBe(join(repo, "api"));
  });

  it.each([
    ["/work/app", "cat .ai/a.md | head -5", ["/work/app/.ai/a.md"]],
    [
      "C:\\work\\app",
      "cd .ai && cat a.md /c/work/app/b.md",
      ["C:/work/app/.ai/a.md", "C:/work/app/b.md"],
    ],
    ["/work/app", "npm test", undefined],
  ])("takes the files a shell command prints in %s: %s", async (cwd, command, paths) => {
    const file = join(tmp, "shell.jsonl");
    const entry = {
      type: "assistant",
      uuid: "u",
      sessionId: "s",
      cwd,
      timestamp: "2026-12-01T10:00:00Z",
      message: {
        id: "m",
        role: "assistant",
        model: "x",
        content: [{ type: "tool_use", id: "c", name: "Bash", input: { command } }],
      },
    };
    writeFileSync(file, `${JSON.stringify(entry)}\n`);
    const [source] = await traceSources({ root: "/" }, { from: file });
    if (!source) throw new Error("no session");
    const events: TraceEvent[] = [];
    for await (const e of importTrace(source)) events.push(e);
    expect(of(events, "tool.call").map((e) => e.paths)).toEqual([paths]);
  });

  it("returns nothing without a projects directory", async () => {
    expect(await traceSources({ root: repo, homeDir: join(tmp, "empty") })).toEqual([]);
  });
});
