import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RepoRef } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { encodeProjectDir, followTrace, liveSessions } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let homes = 0;
function setup() {
  const base = join(tmp, String(homes++));
  const homeDir = join(base, "home");
  const root = join(base, "repo");
  mkdirSync(join(homeDir, ".claude", "sessions"), { recursive: true });
  mkdirSync(root, { recursive: true });
  const log = (sessionId: string, cwd = root) =>
    join(homeDir, ".claude", "projects", encodeProjectDir(cwd), `${sessionId}.jsonl`);
  const write = (file: string, ...entries: object[]) => {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  };
  const register = (pid: number, entry: object) =>
    writeFileSync(
      join(homeDir, ".claude", "sessions", `${pid}.json`),
      JSON.stringify({ pid, startedAt: Date.now(), status: "busy", cwd: root, ...entry }),
    );
  return { repo: { root, homeDir }, homeDir, root, log, write, register };
}

let clock = 0;
const line = (type: string, fields: object) => ({
  type,
  uuid: `u${clock}`,
  timestamp: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(),
  sessionId: "s1",
  cwd: "/repo",
  version: "2.1.357",
  ...fields,
});
const reply = (id: string, content: object[], output = 10) =>
  line("assistant", {
    message: { id, model: "claude-x", content, usage: { input_tokens: 1, output_tokens: output } },
  });
const call = (id: string, name: string, input: object = {}) => ({
  type: "tool_use",
  id,
  name,
  input,
});
const result = (id: string, fields: object = {}, extra: object = {}) =>
  line("user", {
    message: { content: [{ type: "tool_result", tool_use_id: id, content: "ok", ...fields }] },
    ...extra,
  });

describe("a directory of the user elsewhere than in the home", () => {
  it("has the sessions, and the usual one does not count", async () => {
    const own = setup();
    own.register(process.pid, { sessionId: "default-profile" });
    const work = join(own.homeDir, ".claude-work");
    mkdirSync(join(work, "sessions"), { recursive: true });
    writeFileSync(
      join(work, "sessions", `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        startedAt: Date.now(),
        status: "busy",
        cwd: own.root,
        sessionId: "work-profile",
      }),
    );
    const log = join(work, "projects", encodeProjectDir(own.root), "work-profile.jsonl");
    own.write(log, line("user", { message: { content: "hi" } }));
    const ids = async (repo: RepoRef) =>
      (await liveSessions(repo)).map((s) => [s.sessionId, s.source?.path]);

    expect((await ids(own.repo)).map(([id]) => id)).toEqual(["default-profile"]);
    expect(await ids({ ...own.repo, movedHome: { ".claude": { path: work } } })).toEqual([
      ["work-profile", log],
    ]);
  });
});

describe("liveSessions", () => {
  it("lists the running sessions of the repository, with the log once there is one", async () => {
    const t = setup();
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    t.register(process.pid, { sessionId: "s1", name: "A title", version: "2.1.357" });
    t.register(process.ppid, { sessionId: "elsewhere", cwd: join(t.root, "..", "other") });
    t.register(dead, { sessionId: "closed" });
    writeFileSync(join(t.homeDir, ".claude/sessions", `${process.pid}.abc.key`), "secret");
    const [session, ...rest] = await liveSessions(t.repo);
    expect(rest).toEqual([]);
    expect(session).toMatchObject({
      sessionId: "s1",
      status: "busy",
      name: "A title",
      vendorVersion: "2.1.357",
      via: "registry",
    });
    expect(session?.source).toBeUndefined();
    t.write(t.log("s1"), line("user", { message: { content: "hi" } }));
    expect((await liveSessions(t.repo))[0]?.source?.path).toBe(t.log("s1"));
  });

  it("tells what a session waits for", async () => {
    const t = setup();
    const read = async (entry: Record<string, unknown>) => {
      t.register(process.pid, { sessionId: "s1", ...entry });
      const [session] = await liveSessions(t.repo);
      return [session?.status, session?.waitingFor];
    };
    const waiting = (waitingFor?: string) => read({ status: "waiting", waitingFor });
    expect(await waiting("permission prompt")).toEqual(["waiting", "permission"]);
    expect(await waiting("sandbox request")).toEqual(["waiting", "permission"]);
    expect(await waiting("input needed")).toEqual(["waiting", "answer"]);
    expect(await waiting("dialog open")).toEqual(["waiting", "other"]);
    expect(await waiting()).toEqual(["waiting", "other"]);
    expect(await read({ status: "busy", waitingFor: "input needed" })).toEqual(["busy", undefined]);
    expect(await read({ status: "sleeping" })).toEqual(["unknown", undefined]);
  });

  it("tells since when a session has its status", async () => {
    const t = setup();
    const at = Date.parse("2026-12-25T10:00:00Z");
    const read = async (statusUpdatedAt?: unknown) => {
      t.register(process.pid, { sessionId: "s1", statusUpdatedAt });
      return (await liveSessions(t.repo))[0]?.since;
    };
    expect(await read(at)).toBe("2026-12-25T10:00:00.000Z");
    expect(await read()).toBeUndefined();
    expect(await read("yesterday")).toBeUndefined();
    expect(await read(1e300)).toBeUndefined();
  });

  it("skips entries left over from before the last boot and ids that are not file names", async () => {
    const t = setup();
    t.register(process.pid, { sessionId: "old", startedAt: 1_000_000 });
    t.register(process.ppid, { sessionId: "../../secrets" });
    expect(await liveSessions(t.repo)).toEqual([]);
  });

  it("falls back to logs written just now when the registry is missing or unreadable", async () => {
    const t = setup();
    for (const id of ["fresh", "stale"])
      t.write(t.log(id), {
        ...line("user", { message: { content: "hi" } }),
        cwd: t.root,
        sessionId: id,
      });
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(t.log("stale"), old, old);
    // An empty registry is an answer: nothing runs.
    expect(await liveSessions(t.repo)).toEqual([]);
    const fresh = [{ sessionId: "fresh", status: "unknown", via: "log" }];
    writeFileSync(join(t.homeDir, ".claude/sessions/1.json"), '{"format":2}');
    expect(await liveSessions(t.repo)).toMatchObject(fresh);
    rmSync(join(t.homeDir, ".claude/sessions"), { recursive: true });
    expect(await liveSessions(t.repo)).toMatchObject(fresh);
  });
});

describe("followTrace", () => {
  const follow = (path: string) => {
    const follower = followTrace({ path, sessionId: "s1", files: [path] });
    const events = new Map<number, TraceEvent>();
    return {
      events,
      types: () => [...events.values()].map((e) => e.type),
      async poll() {
        const batch = await follower.poll();
        if (batch.reset) events.clear();
        for (const { seq, event } of batch.events) events.set(seq, event);
        return batch;
      },
    };
  };

  it("waits for a log that does not exist yet and never ends the session", async () => {
    const t = setup();
    const f = follow(t.log("s1"));
    expect(await f.poll()).toEqual({ reset: false, events: [] });
    t.write(t.log("s1"), line("user", { message: { content: "hi" } }));
    await f.poll();
    expect(f.types()).toEqual(["session.start", "prompt.submitted"]);
    t.write(t.log("s1"), reply("m1", [call("t1", "Read")]));
    const batch = await f.poll();
    // The model is known now: the start event comes again under its old number.
    expect(batch.events.map((e) => [e.seq, e.event.type])).toEqual([
      [0, "session.start"],
      [2, "model.call"],
      [3, "tool.call"],
    ]);
    expect((await f.poll()).events).toEqual([]);
  });

  it("sends an event again when a later line changes it", async () => {
    const t = setup();
    const f = follow(t.log("s1"));
    t.write(t.log("s1"), reply("m1", [], 1));
    await f.poll();
    t.write(t.log("s1"), reply("m1", [], 40));
    const { events } = await f.poll();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ seq: 1, event: { type: "model.call", outputTokens: 40 } });
  });

  it("decides whether a command is a prompt by the line after it", async () => {
    const t = setup();
    const f = follow(t.log("s1"));
    const command = (name: string) =>
      line("user", { message: { content: `<command-name>/${name}</command-name>` } });
    t.write(t.log("s1"), command("clear"));
    await f.poll();
    expect(f.types()).not.toContain("prompt.submitted");
    t.write(t.log("s1"), command("review"));
    await f.poll();
    expect(f.types()).not.toContain("prompt.submitted");
    t.write(t.log("s1"), line("user", { isMeta: true, message: { content: "body" } }));
    await f.poll();
    expect([...f.events.values()].filter((e) => e.type === "skill.invoked")).toMatchObject([
      { skill: "review", by: "user" },
    ]);
  });

  it("places a running subagent under its caller before its result is logged", async () => {
    const t = setup();
    const f = follow(t.log("s1"));
    t.write(t.log("s1"), reply("m1", [call("t1", "Agent", { subagent_type: "reviewer" })]));
    const child = join(dirname(t.log("s1")), "s1", "subagents", "agent-a1.jsonl");
    t.write(child, reply("m2", [call("t2", "Read")]));
    await f.poll();
    expect([...f.events.values()].some((e) => e.agentPath.length > 1)).toBe(false);
    writeFileSync(
      child.replace(/jsonl$/, "meta.json"),
      JSON.stringify({ agentType: "reviewer", toolUseId: "t1" }),
    );
    await f.poll();
    expect([...f.events.values()].find((e) => e.type === "agent.spawned")).toMatchObject({
      agentId: "a1",
    });
    expect(
      [...f.events.values()].filter((e) => e.agentPath.length > 1).map((e) => e.agentPath),
    ).toEqual([
      ["main", "reviewer#a1"],
      ["main", "reviewer#a1"],
    ]);
  });

  it("tells the names and groups of subagent runs next to their start", async () => {
    const t = setup();
    const f = followTrace({ path: t.log("s1"), sessionId: "s1", files: [t.log("s1")] });
    const launch = { toolUseResult: { runId: "wf_1", workflowName: "Contest" } };
    t.write(
      t.log("s1"),
      reply("m1", [call("t1", "Agent", { description: "Taxi driver" }), call("t2", "Workflow")]),
      result("t2", {}, launch),
    );
    const dir = join(dirname(t.log("s1")), "s1", "subagents", "workflows", "wf_1");
    const agent = (id: string, meta: object) => {
      t.write(join(dir, `agent-${id}.jsonl`), reply(`m-${id}`, []));
      writeFileSync(join(dir, `agent-${id}.meta.json`), JSON.stringify(meta));
    };
    agent("a", { agentType: "workflow-subagent", description: "The cat", workflowPhase: "Write" });
    agent("b", { agentType: "workflow-subagent", description: "Judge" });
    const { events } = await f.poll();
    expect(events.flatMap((e) => (e.run ? [e.run] : []))).toEqual([
      { name: "Taxi driver" },
      { name: "The cat", group: { id: "wf_1/Write", name: "Write" } },
      { name: "Judge", group: { id: "wf_1/Contest", name: "Contest" } },
    ]);
    expect(JSON.stringify(events.map((e) => e.event))).not.toMatch(/Taxi|cat"|Judge|Contest/);
  });

  it("gives the text of calls next to the events, and only when asked", async () => {
    const t = setup();
    const source = { path: t.log("s1"), sessionId: "s1", files: [t.log("s1")] };
    t.write(
      t.log("s1"),
      reply("m1", [
        call("t1", "Bash", { command: "git status\nls", description: "Look around" }),
        call("t2", "Grep", { pattern: "TODO", path: "src" }),
        call("t3", "Edit", { file_path: "/repo/a.ts", old_string: "private words" }),
        call("t4", "mcp__db__query", { sql: "private words" }),
        call("t5", "Agent", { description: "Review it", prompt: "private words" }),
      ]),
    );
    const child = join(dirname(t.log("s1")), "s1", "subagents", "agent-a1.jsonl");
    t.write(child, reply("m2", [call("t6", "WebFetch", { url: "https://example.com" })]));
    writeFileSync(child.replace(/jsonl$/, "meta.json"), JSON.stringify({ toolUseId: "t5" }));
    const read = async (options?: { texts?: boolean }) => {
      const { events } = await followTrace(source, options).poll();
      return {
        json: JSON.stringify(events),
        inEvents: JSON.stringify(events.map((e) => e.event)),
        texts: events.flatMap(({ event, text }) =>
          text === undefined ? [] : [["callId" in event ? event.callId : event.type, text]],
        ),
      };
    };
    const asked = await read({ texts: true });
    expect(asked.texts).toEqual([
      ["t1", "git status\nls"],
      ["t2", "TODO"],
      ["t5", "Review it"],
      ["t6", "https://example.com"],
    ]);
    expect(asked.json).not.toContain("private words");
    expect(asked.inEvents).not.toContain("git status");
    const plain = await read();
    expect(plain.texts).toEqual([]);
    expect(plain.inEvents).toBe(asked.inEvents);
    expect(plain.json).not.toContain("git status");
  });

  it("starts over when the log is rewritten", async () => {
    const t = setup();
    const f = follow(t.log("s1"));
    t.write(t.log("s1"), reply("m1", [call("t1", "Bash")]), result("t1", { is_error: true }));
    await f.poll();
    writeFileSync(t.log("s1"), `${JSON.stringify(reply("m9", []))}\n`);
    expect((await f.poll()).reset).toBe(true);
    expect(f.types()).toEqual(["session.start", "model.call"]);
    expect((await f.poll()).reset).toBe(false);
  });
});
