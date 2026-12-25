import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { TraceSource } from "@daedalyze/adapter-kit";
import { traceConformanceSuite } from "@daedalyze/adapter-kit/conformance";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, importTrace, traceSources } from "../src/index.ts";

const fixture = join(
  fileURLToPath(new URL(".", import.meta.url)),
  "../../../fixtures/traces/copilot-cli",
);

traceConformanceSuite(adapter, {
  fixture,
  privateText: [
    "private",
    "go on",
    "look around",
    "npm publish",
    "let orders",
    "export {}",
    "S-REV",
    "S-GEN",
    "S-DEEP",
    "/release now",
    "as agent",
    "no such issue",
  ],
});

const ID = (n: number) => `11111111-1111-4111-8111-11111111111${n}`;
const of = <T extends TraceEvent["type"]>(events: TraceEvent[], type: T) =>
  events.filter((e): e is Extract<TraceEvent, { type: T }> => e.type === type);
const all = async (source: TraceSource): Promise<TraceEvent[]> => {
  const events: TraceEvent[] = [];
  for await (const event of importTrace(source)) events.push(event);
  return events;
};

async function session(n: number): Promise<TraceEvent[]> {
  const path = join(fixture, "project", ID(n), "events.jsonl");
  const [source] = await traceSources({ root: "/" }, { from: path });
  if (!source) throw new Error(`no session ${n}`);
  return all(source);
}

describe("Copilot session import", () => {
  it("counts typed prompts as turns, not the tasks of subagents, and goes on after a resume", async () => {
    const events = await session(1);
    expect(of(events, "prompt.submitted").map((e) => [e.turn, e.bytes])).toEqual([
      [1, 21],
      [2, 14],
    ]);
    expect(of(events, "session.start")).toHaveLength(1);
  });

  it("puts subagents under the agent that started them, by the names of the config", async () => {
    const events = await session(1);
    expect(of(events, "agent.spawned").map((e) => [e.agent, e.agentPath.length])).toEqual([
      ["Team Reviewer", 1],
      ["explore", 2],
      ["general-purpose", 1],
    ]);
    // The result of a call that starts one in the background is not what it hands back.
    expect(of(events, "agent.returned").map((e) => [e.agent, e.returnedTokens])).toEqual([
      ["explore", 1],
      ["Team Reviewer", 1],
      ["general-purpose", undefined],
    ]);
  });

  it("counts every token once, that of a compaction too", async () => {
    const calls = of(await session(1), "model.call");
    // 22 calls the session accounts for, and the one that wrote the summary.
    expect(calls).toHaveLength(23);
    const sum = (key: "inputTokens" | "cachedTokens" | "outputTokens") =>
      calls.slice(0, -1).reduce((n, call) => n + (call[key] ?? 0), 0);
    // As in the accounting of its `session.shutdown`.
    expect([
      sum("inputTokens") + sum("cachedTokens"),
      sum("cachedTokens"),
      sum("outputTokens"),
    ]).toEqual([22253, 8800, 154]);
  });

  it("tells refused calls from failed ones, and who refused", async () => {
    const first = await session(1);
    const bad = of(first, "tool.result").filter((e) => e.status !== "ok");
    expect(bad.map((e) => [e.tool, e.status])).toEqual([
      ["read_agent", "error"],
      ["bash", "denied"],
      ["view", "error"],
      ["bash", "error"],
      ["nothing_like_it", "error"],
      ["tracker-lookup", "error"],
    ]);
    expect(of(first, "hook.fired").filter((e) => e.decision === "block")).toEqual([
      expect.objectContaining({ hookName: "preToolUse:bash", callId: "call_14_0" }),
    ]);
    expect(of(await session(2), "permission.requested").map((e) => [e.tool, e.decision])).toEqual([
      ["bash", "deny"],
      ["create", "deny"],
    ]);
  });
});

describe("where the sessions are", () => {
  const home = mkdtempSync(join(tmpdir(), "dz-copilot-home-"));
  afterAll(() => rmSync(home, { recursive: true, force: true }));
  const line = (type: string, data: object, rest: object = {}) =>
    JSON.stringify({ type, data, timestamp: "2026-12-25T10:00:00.000Z", ...rest });
  const write = (id: string, lines: string[]) => {
    const dir = join(home, ".copilot", "session-state", id);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "events.jsonl"), `${lines.join("\n")}\n`);
  };
  const start = (sessionId: string, cwd: string) =>
    line("session.start", { sessionId, copilotVersion: "1.0.129", context: { cwd } });
  write("here", [
    start("here", "/w/shop"),
    line("user.message", { content: "typed" }),
    line("user.message", { content: "from a skill", source: "skill-release" }),
    line("tool.execution_start", { toolCallId: "a", toolName: "apply_patch", arguments: "*** x" }),
    line("tool.execution_complete", {
      toolCallId: "a",
      success: true,
      result: { content: "ok" },
      fileEdits: [{ path: "src/a.ts", kind: "edit" }],
    }),
    line("tool.execution_start", { toolCallId: "b", toolName: "bash" }, { agentId: "stray" }),
    line("skill.invoked", { name: "release", trigger: "user-invoked" }),
    line("abort", { reason: "user initiated" }),
    "{ cut off",
  ]);
  write("below", [start("below", "/w/shop/src/web")]);
  write("beside", [start("beside", "/w/shop2")]);
  write("no-start", [line("user.message", { content: "x" })]);
  mkdirSync(join(home, ".copilot", "session-state", "empty"));

  it("takes those of the repository and below it", async () => {
    const found = await traceSources({ root: "/w/shop", homeDir: home });
    expect(found.map((s) => s.sessionId)).toEqual(["below", "here"]);
    expect(await traceSources({ root: "/w/shop", homeDir: join(home, "none") })).toEqual([]);
  });

  it("reads what the recorded sessions do not have", async () => {
    const [source] = (await traceSources({ root: "/w/shop", homeDir: home })).slice(-1);
    if (!source) throw new Error("no session");
    const events = await all(source);
    expect(of(events, "prompt.submitted")).toHaveLength(1);
    expect(of(events, "tool.call").map((e) => [e.agentPath, e.paths])).toEqual([
      [["main"], ["/w/shop/src/a.ts"]],
      [["main", "agent#stray"], undefined],
    ]);
    expect(of(events, "skill.invoked").map((e) => e.by)).toEqual(["user"]);
    expect(of(events, "error").map((e) => e.message)).toEqual(["user initiated"]);
  });
});
