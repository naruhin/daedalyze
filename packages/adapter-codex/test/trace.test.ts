import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { traceConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import {
  adapter,
  importTrace,
  minePrompts,
  patchPaths,
  shellReadPaths,
  traceSources,
} from "../src/index.ts";

const fixture = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../fixtures/traces/codex",
);
const R1 = "019a0000-0000-7000-8000-000000000001";
const R2 = "019a0000-0000-7000-8000-000000000003";

traceConformanceSuite(adapter, {
  fixture,
  privateText: [
    "Fix the bug in src/api/users.ts",
    "now the docs",
    "export const users",
    "invented",
    "rm -rf dist",
    "npm test",
    "Issue #7",
    "server not running",
    "List open issues",
  ],
});

async function session(id: string): Promise<TraceEvent[]> {
  const source = (await traceSources({ root: "/" }, { from: join(fixture, "project") })).find(
    (s) => s.sessionId === id,
  );
  if (!source) throw new Error(`no session ${id}`);
  const events: TraceEvent[] = [];
  for await (const e of importTrace(source)) events.push(e);
  return events;
}
const of = <T extends TraceEvent["type"]>(events: TraceEvent[], type: T) =>
  events.filter((e): e is Extract<TraceEvent, { type: T }> => e.type === type);

describe("Codex rollout import", () => {
  it("skips rollouts written before the v0.33 envelope", async () => {
    const sources = await traceSources({ root: "/" }, { from: join(fixture, "project") });
    expect(sources.map((s) => s.sessionId)).toEqual([R1, R2]);
  });

  it("counts typed prompts as turns and ignores injected AGENTS.md and environment messages", async () => {
    const events = await session(R1);
    expect(of(events, "prompt.submitted").map((e) => [e.turn, e.bytes])).toEqual([
      [1, 31],
      [2, 12],
    ]);
  });

  it("reports each response once, cached tokens apart from input", async () => {
    const calls = of(await session(R1), "model.call").filter((e) => e.agentPath.length === 1);
    expect(calls.map((c) => [c.inputTokens, c.cachedTokens, c.outputTokens])).toEqual([
      [1000, 3000, 100],
      [1000, 4000, 200],
    ]);
    // token_usage_record wins over token_count in newer builds.
    expect(of(await session(R2), "model.call")).toEqual([
      expect.objectContaining({
        model: "gpt-5.2-codex",
        inputTokens: 500,
        cachedTokens: 1000,
        cacheWriteTokens: 200,
      }),
    ]);
  });

  it("derives file paths, skill reads, MCP calls and statuses from the tool calls", async () => {
    const events = await session(R1);
    const calls = of(events, "tool.call");
    expect(calls.find((c) => c.callId === "call_1")?.paths).toEqual(["/w/basic/src/api/users.ts"]);
    expect(calls.find((c) => c.callId === "call_3")?.paths).toEqual(["/w/basic/src/api/users.ts"]);
    expect(of(events, "skill.invoked").map((e) => e.skill)).toEqual([
      "security-checklist",
      "deploy-prod",
    ]);
    expect(of(events, "mcp.call")).toEqual([
      expect.objectContaining({ server: "tracker", tool: "create_issue" }),
    ]);
    expect(of(events, "tool.result").map((r) => r.status)).toEqual([
      "ok",
      "ok",
      "ok",
      "ok",
      "denied",
      "error",
      "ok",
      "ok",
      "ok",
    ]);
    expect(of(events, "context.compacted")).toEqual([
      expect.objectContaining({ tokensBefore: 5000 }),
    ]);
    expect(of(events, "error")).toEqual([
      expect.objectContaining({ errorType: "turn_aborted", message: "interrupted" }),
    ]);
  });

  it("places a subagent rollout under its parent, in the turn it started", async () => {
    const events = await session(R1);
    expect(of(events, "agent.spawned")).toEqual([expect.objectContaining({ agent: "reviewer" })]);
    const child = events.filter((e) => e.agentPath.length === 2);
    expect(child.map((e) => e.type)).toEqual(["tool.call", "tool.result", "model.call"]);
    expect(
      child.every(
        (e) => e.agentPath[1] === "reviewer#019a0000-0000-7000-8000-000000000002" && e.turn === 1,
      ),
    ).toBe(true);
    expect(of(child, "prompt.submitted")).toEqual([]);
  });

  it("reads compressed rollouts and old-style MCP tool names", async () => {
    const events = await session(R2);
    expect(events[0]).toMatchObject({
      type: "session.start",
      cwd: "/w/basic/src",
      gitBranch: "feature",
    });
    expect(of(events, "mcp.call")).toEqual([
      expect.objectContaining({ server: "tracker", tool: "list_issues" }),
    ]);
    expect(of(events, "tool.result")[0]?.status).toBe("error");
  });
});

describe("rollouts of app server clients (0.16x)", () => {
  const dir = mkdtempSync(join(tmpdir(), "dz-codex-app-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const id = "019b1111-0000-7000-8000-000000000001";
  const typed = ["Rename the users endpoint", "and update the docs ✓"];

  /** A rollout without `event_msg/user_message`: the prompt is a UserMessage item. */
  function write(withUserMessage: boolean): string {
    const at = (s: number) => `2026-11-04T14:00:${String(s).padStart(2, "0")}.000Z`;
    const lines: object[] = [
      {
        timestamp: at(0),
        type: "session_meta",
        payload: {
          id,
          cwd: "/w/app",
          cli_version: "0.166.0",
          originator: "app_client",
          source: "vscode",
        },
      },
    ];
    typed.forEach((text, i) => {
      const s = 1 + i * 10;
      const turn = `t${i + 1}`;
      lines.push(
        {
          timestamp: at(s),
          type: "turn_context",
          payload: { cwd: "/w/app", model: "gpt-x", turn_id: turn },
        },
        { timestamp: at(s), type: "event_msg", payload: { type: "task_started", turn_id: turn } },
        {
          timestamp: at(s + 1),
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              { type: "input_text", text: "<environment_context>cwd</environment_context>" },
            ],
          },
        },
        {
          timestamp: at(s + 1),
          type: "response_item",
          payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
        },
        {
          timestamp: at(s + 2),
          type: "event_msg",
          payload: {
            type: "item_completed",
            turn_id: turn,
            item: { type: "UserMessage", id: `u${i}`, content: [{ type: "text", text }] },
          },
        },
        ...(withUserMessage
          ? [
              {
                timestamp: at(s + 2),
                type: "event_msg",
                payload: { type: "user_message", message: text },
              },
            ]
          : []),
        {
          timestamp: at(s + 3),
          type: "event_msg",
          payload: {
            type: "item_completed",
            turn_id: turn,
            item: { type: "AgentMessage", id: `a${i}` },
          },
        },
      );
    });
    const sub = join(dir, withUserMessage ? "both" : "items");
    mkdirSync(sub, { recursive: true });
    writeFileSync(
      join(sub, `rollout-2026-11-04T14-00-00-${id}.jsonl`),
      `${lines.map((l) => JSON.stringify(l)).join("\n")}\n`,
    );
    return sub;
  }

  async function events(from: string): Promise<TraceEvent[]> {
    const [source] = await traceSources({ root: "/" }, { from });
    if (!source) throw new Error("no session");
    const out: TraceEvent[] = [];
    for await (const e of importTrace(source)) out.push(e);
    return out;
  }

  it("counts UserMessage items as prompts and turns, and keeps only their size", async () => {
    const all = await events(write(false));
    const bytes = typed.map((t) => Buffer.byteLength(t, "utf8"));
    expect(of(all, "prompt.submitted").map((e) => [e.turn, e.bytes])).toEqual([
      [1, bytes[0]],
      [2, bytes[1]],
    ]);
    const stored = JSON.stringify(all);
    for (const text of typed) expect(stored).not.toContain(text);
  });

  it("mines the typed text once, without the injected context", async () => {
    for (const both of [false, true]) {
      const [source] = await traceSources({ root: "/" }, { from: write(both) });
      if (!source) throw new Error("no session");
      const mined = [];
      for await (const p of minePrompts(source)) mined.push([p.turn, p.text]);
      expect(mined).toEqual([
        [1, typed[0]],
        [2, typed[1]],
      ]);
    }
  });

  it("counts a prompt once when the rollout also has user_message events", async () => {
    const all = await events(write(true));
    expect(of(all, "prompt.submitted").map((e) => e.turn)).toEqual([1, 2]);
  });
});

describe("shell and patch paths", () => {
  it("finds files read by plain readers only", () => {
    expect(shellReadPaths("sed -n '1,80p' src/a.ts")).toEqual(["src/a.ts"]);
    expect(shellReadPaths("cat AGENTS.md | head -5 && nl -ba 'docs/x y.md'")).toEqual([
      "AGENTS.md",
      "docs/x y.md",
    ]);
    expect(shellReadPaths("rg foo src && npm test")).toEqual([]);
  });

  it("finds files an apply_patch touches", () => {
    const patch =
      "*** Begin Patch\n*** Add File: a.md\n+x\n*** Update File: b.ts\n*** Move to: c.ts\n*** Delete File: d.ts\n*** End Patch";
    expect(patchPaths(patch)).toEqual(["a.md", "b.ts", "c.ts", "d.ts"]);
  });
});

describe("Codex session discovery", () => {
  const tmp = mkdtempSync(join(tmpdir(), "dz-codex-trace-"));
  afterAll(() => rmSync(tmp, { recursive: true, force: true }));
  const home = join(tmp, "home");
  const repo = join(tmp, "work", "app").replace(/\\/g, "/");
  const meta = (id: string, cwd: string, parent?: string) =>
    `${JSON.stringify({
      timestamp: "2026-12-01T10:00:00.000Z",
      type: "session_meta",
      payload: {
        id,
        cwd,
        cli_version: "0.175.0",
        source: parent
          ? { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } }
          : "cli",
      },
    })}\n`;
  const dir = join(home, ".codex", "sessions", "2026", "12", "01");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "rollout-2026-12-01T10-00-00-a.jsonl"), meta("a", repo));
  writeFileSync(join(dir, "rollout-2026-12-01T10-00-01-b.jsonl"), meta("b", `${repo}/api`));
  writeFileSync(join(dir, "rollout-2026-12-01T10-00-02-c.jsonl"), meta("c", `${repo}-old`));
  writeFileSync(join(dir, "rollout-2026-12-01T10-00-03-d.jsonl"), meta("d", repo, "a"));
  writeFileSync(join(dir, "rollout-2026-12-01T10-00-04-e.jsonl"), meta("e", repo, "d"));
  writeFileSync(join(dir, "notes.txt"), "not a rollout");

  it("finds sessions under the repository, with nested subagent rollouts grouped under the root", async () => {
    const sources = await traceSources({ root: repo, homeDir: home });
    expect(sources.map((s) => s.sessionId)).toEqual(["a", "b"]);
    expect(sources[0]?.files.map((f) => f.slice(-7))).toEqual(["a.jsonl", "d.jsonl", "e.jsonl"]);
  });
});
