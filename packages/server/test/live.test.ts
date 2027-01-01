import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { JsonlTail } from "@daedalyze/adapter-kit";
import { afterAll, describe, expect, it, vi } from "vitest";
import { ErrorCodes, HarnessService, type LiveEventsResult, serveHttp } from "../src/index.ts";
import { waitingFirst } from "../src/live.ts";
import { crewOf } from "../src/live-crew.ts";
import { type FeedEvent, LiveModel } from "../src/live-model.ts";
import { compactionLimits, compactionPoints } from "../src/service.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-server-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const ref = { vendor: "claude-code", sessionId: "s1" };
let count = 0;

function setup() {
  const base = join(tmp, String(count++));
  const repo = join(base, "repo");
  const home = join(base, "home");
  cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
  const logs = join(home, ".claude", "projects", encodeProjectDir(repo));
  const sessions = join(home, ".claude", "sessions");
  for (const dir of [logs, sessions]) mkdirSync(dir, { recursive: true });
  const entry = join(sessions, `${process.pid}.json`);
  const status = (value: string) =>
    writeFileSync(
      entry,
      JSON.stringify({ sessionId: "s1", cwd: repo, startedAt: Date.now(), status: value }),
    );
  status("busy");
  const service = new HarnessService({
    path: repo,
    store: ":memory:",
    logsHome: home,
    labels: join(base, "data", "labels.sqlite"),
  });
  let n = 0;
  const line = (type: string, fields: object) =>
    `${JSON.stringify({
      type,
      timestamp: new Date(1_800_000_000_000 + n++ * 1000).toISOString(),
      sessionId: "s1",
      cwd: repo,
      ...fields,
    })}\n`;
  const log = join(logs, "s1.jsonl");
  const prompt = () => appendFileSync(log, line("user", { message: { content: "private words" } }));
  const call = (name: string, input: object) =>
    appendFileSync(
      log,
      line("assistant", {
        message: {
          id: `m${n}`,
          model: "claude-x",
          content: [{ type: "tool_use", id: `t${n}`, name, input }],
          usage: { input_tokens: 1, output_tokens: 1 },
        },
      }),
    );
  const skill = (name: string) => call("Skill", { skill: name });
  /** Of the last call. */
  const result = () => {
    const content = [{ type: "tool_result", tool_use_id: `t${n - 1}`, content: "fine" }];
    appendFileSync(log, line("user", { message: { content } }));
  };
  const end = () => rmSync(entry);
  return { repo, home, log, service, status, prompt, call, skill, result, end };
}
const types = (r: LiveEventsResult) => r.events.map((e) => e.event.type);

describe("live sessions", () => {
  it("lists a session before it has a log and follows it from its first line", async () => {
    const t = setup();
    expect((await t.service.liveList()).sessions).toMatchObject([
      { ...ref, status: "busy", running: true, started: false },
    ]);
    const empty = await t.service.liveEvents(ref);
    expect(empty).toMatchObject({ reset: true, events: [], more: false });
    // Waits: the log appears while the call is open.
    const waiting = t.service.liveEvents({ ...ref, cursor: empty.cursor, waitMs: 5000 });
    t.prompt();
    let next = await waiting;
    if (next.events.length === 0)
      next = await t.service.liveEvents({ ...ref, cursor: next.cursor, waitMs: 5000 });
    expect(next.reset).toBe(false);
    expect(types(next)).toEqual(["session.start", "prompt.submitted"]);
    expect(JSON.stringify(next)).not.toContain("private words");
    await t.service.close();
  });

  it("follows a session of Codex next to one of Claude Code", async () => {
    const t = setup();
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
    const dir = join(t.home, ".codex/sessions", ...day.map((n) => String(n).padStart(2, "0")));
    mkdirSync(dir, { recursive: true });
    const at = (type: string, payload: object) =>
      `${JSON.stringify({ timestamp: now.toISOString(), type, payload })}\n`;
    writeFileSync(
      join(dir, "rollout-2026-12-24T10-00-00-c1.jsonl"),
      at("session_meta", { id: "c1", cwd: t.repo, cli_version: "0.180.0", source: "exec" }) +
        at("event_msg", { type: "user_message", message: "private words" }) +
        at("response_item", {
          type: "function_call",
          name: "exec_command",
          call_id: "x",
          arguments: JSON.stringify({ cmd: "cat .agents/skills/security-checklist/SKILL.md" }),
        }),
    );
    const { sessions } = await t.service.liveList();
    expect(sessions.map((s) => s.vendor).sort()).toEqual(["claude-code", "codex"]);
    const batch = await t.service.liveEvents({ vendor: "codex", sessionId: "c1", texts: true });
    expect(batch.session).toMatchObject({
      status: "unknown",
      via: "log",
      entrypoint: "exec",
      untold: ["waits", "hooks"],
    });
    expect(sessions.find((s) => s.vendor === "claude-code")).not.toHaveProperty("untold");
    expect(types(batch)).toEqual([
      "session.start",
      "prompt.submitted",
      "tool.call",
      "skill.invoked",
    ]);
    expect(batch.events[2]?.text).toContain("security-checklist");
    expect(JSON.stringify(batch)).not.toContain("private words");
    await t.service.close();
  });

  it("waits with a cursor until the list changes", async () => {
    const t = setup();
    const { cursor } = await t.service.liveList();
    const same = await t.service.liveList({ cursor, waitMs: 50 });
    expect(same.cursor).toBe(cursor);
    const waiting = t.service.liveList({ cursor, waitMs: 10_000 });
    t.status("idle");
    const next = await waiting;
    expect(next.sessions).toMatchObject([{ ...ref, status: "idle" }]);
    t.status("waiting");
    const asks = await t.service.liveList({ cursor: next.cursor, waitMs: 10_000 });
    expect(asks.sessions).toMatchObject([{ ...ref, status: "waiting", waitingFor: "other" }]);
    expect(next.cursor).not.toBe(cursor);
    const stop = new AbortController();
    const dropped = t.service.liveList({ cursor: asks.cursor, waitMs: 10_000 }, stop.signal);
    stop.abort();
    await expect(dropped).rejects.toThrow();
    await t.service.close();
  });

  it("sends each event once per cursor and binds it to the harness", async () => {
    const t = setup();
    t.prompt();
    const first = await t.service.liveEvents(ref);
    t.skill("security-checklist");
    const second = await t.service.liveEvents({ ...ref, cursor: first.cursor, waitMs: 5000 });
    // The start event comes again: the model is known now.
    expect(types(second)).toEqual(["session.start", "model.call", "tool.call", "skill.invoked"]);
    expect(second.events.at(-1)?.event.refs).toEqual([
      expect.stringContaining("security-checklist"),
    ]);
    const third = await t.service.liveEvents({ ...ref, cursor: second.cursor });
    expect(third).toMatchObject({ reset: false, events: [] });
    // Another client starts from the beginning and sees every event once.
    const other = await t.service.liveEvents(ref);
    expect(other.events.map((e) => e.seq).sort()).toEqual([0, 1, 2, 3, 4]);
    await t.service.close();
  });

  it("sends the text of calls only to who asks, without secrets", async () => {
    const t = setup();
    t.prompt();
    t.call("Bash", { command: `cd ${t.repo} &&\n  DB_PASSWORD=hunter22 ./deploy` });
    const plain = await t.service.liveEvents(ref);
    expect(JSON.stringify(plain)).not.toContain("deploy");
    const asked = await t.service.liveEvents({ ...ref, texts: true });
    expect(asked.events.flatMap((e) => e.text ?? [])).toEqual([
      "cd ./ && DB_PASSWORD=[REDACTED] ./deploy",
    ]);
    expect(JSON.stringify(asked)).not.toMatch(/hunter22|private words/);
    // A cursor of the one is not a cursor of the other: switching starts over.
    const { cursor } = asked;
    expect(await t.service.liveEvents({ ...ref, cursor })).toMatchObject({ reset: true });
    expect(await t.service.liveEvents({ ...ref, cursor, texts: true })).toMatchObject({
      reset: false,
      events: [],
    });
    await t.service.close();
  });

  it("gives an ended session only when asked for a past one, from its log or the import", async () => {
    const t = setup();
    t.prompt();
    t.call("Agent", { description: "Look around", subagent_type: "reviewer" });
    t.end();
    await expect(t.service.liveEvents(ref)).rejects.toMatchObject({ code: ErrorCodes.NotFound });
    const past = await t.service.liveEvents({ ...ref, past: true });
    expect(past.session).toMatchObject({ running: false, started: true });
    expect(past.session.startedAt).toBeTruthy();
    expect(types(past)).toContain("agent.spawned");
    expect(past.events.flatMap((e) => e.run ?? [])).toEqual([{ name: "Look around" }]);
    expect(past.more).toBe(false);
    // Resumed: the same request follows it again.
    t.status("busy");
    expect((await t.service.liveEvents({ ...ref, past: true })).session.running).toBe(true);
    t.end();
    // Without its log the imported events are left, which have no names.
    await t.service.importTraces();
    rmSync(t.log);
    await t.service.reload();
    const stored = await t.service.liveEvents({ ...ref, past: true });
    expect(types(stored)).toContain("agent.spawned");
    expect(stored.events.some((e) => e.run)).toBe(false);
    await expect(
      t.service.liveEvents({ ...ref, sessionId: "nope", past: true }),
    ).rejects.toMatchObject({ code: ErrorCodes.NotFound });
    await t.service.close();
  });

  it("starts over for a cursor from before a reload", async () => {
    const t = setup();
    t.prompt();
    const { cursor } = await t.service.liveEvents(ref);
    await t.service.reload();
    expect(await t.service.liveEvents({ ...ref, cursor })).toMatchObject({ reset: true });
    await t.service.close();
  });

  it("takes an own name before the session is imported and tells a waiting list", async () => {
    const t = setup();
    const { cursor } = await t.service.liveList();
    const waiting = t.service.liveList({ cursor, waitMs: 5000 });
    await t.service.label({ ...ref, name: "Login bug", pinned: true });
    const label = { name: "Login bug", pinned: true };
    expect((await waiting).sessions).toMatchObject([{ ...ref, label }]);
    const { cursor: at, session } = await t.service.liveEvents(ref);
    expect(session.label).toEqual(label);
    // Who follows the session hears of a new name without a new event.
    const news = t.service.liveEvents({ ...ref, cursor: at, waitMs: 5000 });
    await t.service.label({ ...ref, name: null });
    expect((await news).session.label).toEqual({ pinned: true });
    await t.service.close();
  });

  it("tells what each session has called, and what is open now", async () => {
    const t = setup();
    expect(await t.service.liveCrews()).toEqual({ crews: [] });
    t.prompt();
    t.call("Bash", { command: "echo private" });
    t.result();
    t.call("Bash", { command: "ls" });
    t.result();
    t.skill("deploy");
    const crew = async () => (await t.service.liveCrews()).crews;
    const [first] = await crew();
    expect(first).toMatchObject({ ...ref, calls: 3, size: 2 });
    // What is open comes first; the others by their calls.
    expect(first?.members).toMatchObject([
      { kind: "skill", label: "deploy", uses: 1, state: "open" },
      { key: "t:Bash", kind: "tool", label: "Bash", uses: 2 },
    ]);
    expect(first?.members[1]).not.toHaveProperty("state");
    expect(JSON.stringify(first)).not.toContain("private");

    // Goes on from there, and does not count anything twice.
    t.result();
    t.call("Read", { file_path: join(t.repo, "x.ts") });
    await expect.poll(async () => (await crew())[0]?.calls).toBe(4);
    expect((await crew())[0]?.members.map((m) => [m.label, m.uses, m.state])).toEqual([
      ["Read", 1, "open"],
      ["Bash", 2, undefined],
      ["deploy", 1, undefined],
    ]);
    // Stopped until the user answers; then the call got no result and the session went on.
    t.status("waiting");
    await expect
      .poll(async () => (await crew())[0]?.members[0]?.state, { timeout: 5000 })
      .toBe("held");
    t.status("idle");
    await expect
      .poll(async () => (await crew())[0]?.members[0]?.state, { timeout: 5000 })
      .toBe(undefined);
    t.end();
    expect(await crew()).toEqual([]);
    await t.service.close();
  });

  it("starts over for a correction only when it changes what was called", async () => {
    const t = setup();
    const line = (type: string, fields: object) =>
      appendFileSync(
        t.log,
        `${JSON.stringify({ type, sessionId: "s1", cwd: t.repo, ...fields })}\n`,
      );
    const ts = (n: number) => new Date(1_800_000_100_000 + n * 1000).toISOString();
    const reply = (n: number, id: string, content: object, output_tokens: number) =>
      line("assistant", {
        timestamp: ts(n),
        message: { id, model: "x", content: [content], usage: { input_tokens: 1, output_tokens } },
      });
    const use = (id: string, name: string, input: object) => ({
      type: "tool_use",
      id,
      name,
      input,
    });
    const fold = vi.spyOn(LiveModel.prototype, "fold");
    /** What was called, and the types of the events that were folded for it. */
    const crew = async () => {
      await new Promise((done) => setTimeout(done, 250));
      fold.mockClear();
      const [first] = (await t.service.liveCrews()).crews;
      const types = fold.mock.calls.flatMap(([events]) => events.map((e) => e.event.type));
      return { calls: first?.members.map((m) => [m.label, m.uses, m.state]), types };
    };
    t.prompt();
    reply(1, "a", use("a1", "Bash", { command: "ls" }), 1);
    expect((await crew()).calls).toEqual([["Bash", 1, "open"]]);

    // The rest of the same reply: its tokens were not complete before.
    reply(2, "a", use("a2", "Read", { file_path: "x.ts" }), 90);
    const more = await crew();
    expect(more.calls).toEqual([
      ["Bash", 1, "open"],
      ["Read", 1, "open"],
    ]);
    expect(more.types).toEqual(["tool.call"]);

    // The id of a subagent comes with its result, and says which run was meant.
    reply(3, "b", use("b1", "Agent", { subagent_type: "Explore", prompt: "p" }), 5);
    await crew();
    line("user", {
      timestamp: ts(4),
      message: { content: [{ type: "tool_result", tool_use_id: "b1", content: "fine" }] },
      toolUseResult: { agentId: "x1", agentType: "Explore" },
    });
    const returned = await crew();
    expect(returned.types).toContain("prompt.submitted");
    expect(returned.calls).toContainEqual(["Explore", 1, undefined]);
    fold.mockRestore();
    await t.service.close();
  });

  it("tells what the others have called when the log of one cannot be read", async () => {
    const t = setup();
    t.prompt();
    t.call("Bash", { command: "ls" });
    const other = join(t.log, "..", "s2.jsonl");
    writeFileSync(other, readFileSync(t.log, "utf8").replaceAll('"s1"', '"s2"'));
    writeFileSync(
      join(t.home, ".claude", "sessions", `${process.ppid}.json`),
      JSON.stringify({ sessionId: "s2", cwd: t.repo, startedAt: Date.now(), status: "busy" }),
    );
    const calls = async () =>
      Object.fromEntries((await t.service.liveCrews()).crews.map((c) => [c.sessionId, c.calls]));
    expect(await calls()).toEqual({ s1: 1, s2: 1 });

    const real = JsonlTail.prototype.read;
    const broken = vi.spyOn(JsonlTail.prototype, "read").mockImplementation(function (
      this: JsonlTail,
      limit?: number,
    ) {
      return this.file.endsWith("s2.jsonl")
        ? Promise.reject(new Error("EBUSY"))
        : real.call(this, limit);
    });
    t.call("Read", { file_path: "x.ts" });
    // What is known of it stays.
    // Once, after the time in which a log is not read again: a second try would not read it.
    await new Promise((done) => setTimeout(done, 250));
    expect(await calls()).toEqual({ s1: 2, s2: 1 });
    broken.mockRestore();
    await t.service.close();
  });

  it("tells status changes and the end, and refuses sessions that are not running", async () => {
    const t = setup();
    t.prompt();
    let last = await t.service.liveEvents(ref);
    t.status("idle");
    last = await t.service.liveEvents({ ...ref, cursor: last.cursor, waitMs: 5000 });
    expect(last.session).toMatchObject({ status: "idle", running: true });
    t.end();
    last = await t.service.liveEvents({ ...ref, cursor: last.cursor, waitMs: 5000 });
    expect(last.session).toMatchObject({ running: false });
    expect((await t.service.liveList()).sessions).toEqual([]);
    await expect(t.service.liveEvents({ ...ref, sessionId: "nope" })).rejects.toMatchObject({
      code: ErrorCodes.NotFound,
    });
    await t.service.close();
  });

  it("stops waiting when the caller goes away", async () => {
    const t = setup();
    const { cursor } = await t.service.liveEvents(ref);
    const abort = new AbortController();
    const waiting = t.service.liveEvents({ ...ref, cursor, waitMs: 20_000 }, abort.signal);
    abort.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
    await t.service.close();
  });

  it("answers over HTTP and refuses a wait that is too long", async () => {
    const t = setup();
    t.prompt();
    const server = await serveHttp(t.service);
    const call = async (method: string, params?: object) => {
      const response = await fetch(`http://127.0.0.1:${server.port}/rpc`, {
        method: "POST",
        headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) }),
      });
      return (await response.json()) as { result?: unknown; error?: { code: number } };
    };
    expect((await call("live/list")).result).toMatchObject({
      vendors: ["claude-code", "codex", "copilot-cli", "opencode"],
    });
    expect((await call("live/events", ref)).result).toMatchObject({ reset: true });
    expect((await call("live/events", { ...ref, waitMs: 60_000 })).error?.code).toBe(
      ErrorCodes.InvalidParams,
    );
    await server.close();
    await t.service.close();
  });
});

describe("the crew of a session", () => {
  const model = new LiveModel({ agents: [], items: [], links: [] }, ref.vendor);
  let seq = 0;
  const step = (type: string, fields: object, agentPath = ["main"]) => {
    const ts = new Date(1_800_000_000_000 + seq * 1000).toISOString();
    const event = { ts, sessionId: "s1", vendor: ref.vendor, origin: "observed", refs: [] };
    model.fold([{ seq: seq++, event: { ...event, type, agentPath, ...fields } } as FeedEvent]);
  };
  const crew = (status: "busy" | "idle", now = seq) =>
    crewOf(
      model,
      { ...ref, cwd: "/r", running: true, status, via: "registry", started: true },
      1_800_000_000_000 + now * 1000,
    );

  it("has what the main agent calls: no hooks, and nothing its subagents call", () => {
    step("tool.call", { tool: "Bash", callId: "b" });
    step("hook.fired", { rawEvent: "Stop" });
    step("tool.call", { tool: "Task", callId: "t" });
    step("agent.spawned", { agent: "Explore", agentId: "x", callId: "t" });
    step("tool.call", { tool: "Grep", callId: "g" }, ["main", "Explore#x"]);
    const { calls, size, members } = crew("busy");
    expect(calls).toBe(3);
    expect(size).toBe(2);
    expect(members.map((m) => [m.kind, m.label, m.state]).sort()).toEqual([
      ["agent", "Explore", "open"],
      ["tool", "Bash", "open"],
    ]);
  });

  it("shows a subagent at work after the turn of its session, until it has returned", () => {
    const open = () =>
      crew("idle")
        .members.filter((m) => m.state)
        .map((m) => m.label);
    expect(open()).toEqual(["Explore"]);
    step("agent.returned", { agent: "Explore", agentId: "x", callId: "t" });
    step("tool.result", { tool: "Task", callId: "t", status: "ok" });
    expect(open()).toEqual([]);
  });

  it("tells of the 16 called most, and those in use before all others", () => {
    for (let i = 0; i < 20; i++)
      for (let n = 0; n <= i; n++) {
        step("tool.call", { tool: `T${i}`, callId: `${i}/${n}` });
        step("tool.result", { tool: `T${i}`, callId: `${i}/${n}`, status: "ok" });
      }
    step("tool.call", { tool: "T0", callId: "again" });
    const { size, members } = crew("busy");
    expect(size).toBe(22);
    expect(members).toHaveLength(16);
    expect(members.map((m) => m.label).slice(0, 4)).toEqual(["T0", "Bash", "T19", "T18"]);
  });
});

describe("compaction limits", () => {
  const base = { sessionId: "s", vendor: "v", origin: "observed" as const, refs: [] };
  const at = (n: number) => new Date(1_800_000_000_000 + n * 1000).toISOString();
  const used = (n: number, model: string, agentPath = ["main"]) => ({
    ...base,
    ts: at(n),
    agentPath,
    type: "model.call" as const,
    model,
    inputTokens: 1,
    outputTokens: 1,
  });
  const cut = (n: number, tokensBefore: number, more = {}) => ({
    ...base,
    ts: at(n),
    agentPath: ["main"],
    type: "context.compacted" as const,
    tokensBefore,
    trigger: "auto" as const,
    ...more,
  });

  it("belong to the model that filled the context; those the user asked for do not count", () => {
    const sub = ["main", "x#1"];
    const points = compactionPoints([
      used(1, "big"),
      used(2, "small", sub),
      cut(3, 370),
      cut(4, 90, { agentPath: sub }),
      cut(5, 20, { trigger: "manual" }),
      cut(6, 368),
      cut(7, 5, { agentPath: ["main", "unknown#2"] }),
    ]);
    expect(points).toEqual([
      { model: "big", tokens: 368 },
      { model: "small", tokens: 90 },
      { model: "big", tokens: 370 },
    ]);
  });

  it("are the median of the newest ones, so that a stray one does not matter", () => {
    const big = (tokens: number) => ({ model: "big", tokens });
    expect(compactionLimits([370, 225, 368, 369].map(big))).toEqual([
      { model: "big", tokens: 368, compactions: 4 },
    ]);
    const old = Array.from({ length: 30 }, () => big(150));
    expect(compactionLimits([...Array.from({ length: 20 }, () => big(368)), ...old])).toEqual([
      { model: "big", tokens: 368, compactions: 20 },
    ]);
    // Two may both be stray ones.
    expect(compactionLimits([370, 225].map(big))).toEqual([]);
    expect(compactionLimits([])).toEqual([]);
  });

  it("come from the imported sessions of the repository", async () => {
    const t = setup();
    t.prompt();
    t.call("Read", {});
    await t.service.importTraces({});
    expect(await t.service.liveLimits({ vendor: "claude-code" })).toEqual({ limits: [] });
    await t.service.close();
  });
});

describe("the list of running sessions", () => {
  it("begins with those that wait for the user, then goes from the newest", () => {
    const at = (startedAt: string, status: "busy" | "waiting") => ({ startedAt, status });
    const [a, b, c, d] = [at("4", "busy"), at("3", "waiting"), at("2", "busy"), at("1", "waiting")];
    expect([a, b, c, d].sort(waitingFirst)).toEqual([b, d, a, c]);
  });
});
