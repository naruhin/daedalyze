import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TraceSource } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import { followTrace, importTrace, liveSessions } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-copilot-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

/** No system gives out a process id this high. */
const DEAD = 2 ** 31 - 2;

let homes = 0;
function setup() {
  const base = join(tmp, String(homes++));
  const homeDir = join(base, "home");
  const root = join(base, "repo");
  mkdirSync(root, { recursive: true });
  const dirOf = (id: string) => {
    const dir = join(homeDir, ".copilot", "session-state", id);
    mkdirSync(dir, { recursive: true });
    return dir;
  };
  return {
    repo: { root, homeDir },
    root,
    log: (id: string) => join(dirOf(id), "events.jsonl"),
    write: (id: string, ...lines: object[]) =>
      appendFileSync(
        join(dirOf(id), "events.jsonl"),
        lines.map((l) => `${JSON.stringify(l)}\n`).join(""),
      ),
    lock: (id: string, pid = process.pid) => {
      const file = join(dirOf(id), `inuse.${pid}.lock`);
      writeFileSync(file, `${pid}\n`);
      return file;
    },
    workspace: (id: string, cwd: string, name?: string) =>
      writeFileSync(
        join(dirOf(id), "workspace.yaml"),
        `id: ${id}\ncwd: ${JSON.stringify(cwd)}\nclient_name: github/cli\n${name ? `name: ${JSON.stringify(name)}\n` : ""}created_at: 2026-12-25T10:00:00.000Z\n`,
      ),
  };
}

let clock = 0;
const line = (type: string, data: object = {}, agentId?: string) => ({
  type,
  data,
  timestamp: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(),
  ...(agentId ? { agentId } : {}),
});
const start = (sessionId: string, cwd: string, context: object = {}) =>
  line("session.start", { sessionId, copilotVersion: "1.0.129", context: { cwd, ...context } });
const prompt = (content: string) => line("user.message", { content });
const call = (toolCallId: string, toolName: string, args: object = {}, agentId?: string) =>
  line("tool.execution_start", { toolCallId, toolName, arguments: args }, agentId);
const result = (toolCallId: string, extra: object = {}, agentId?: string) =>
  line("tool.execution_complete", { toolCallId, success: true, ...extra }, agentId);

describe("liveSessions", () => {
  it("lists the sessions of the repository whose process lives, before their first prompt too", async () => {
    const t = setup();
    const lock = t.lock("a");
    t.workspace("a", join(t.root, "api"), "fix: the login");
    for (const id of ["crashed", "other", "left", "rebooted"]) t.workspace(id, t.root);
    t.workspace("other", join(t.root, "..", "other"));
    t.lock("crashed", DEAD);
    t.lock("other");
    const old = new Date("2020-01-01T00:00:00Z");
    utimesSync(t.lock("rebooted"), old, old);
    const session = {
      sessionId: "a",
      cwd: join(t.root, "api"),
      status: "idle",
      name: "fix: the login",
      startedAt: statSync(lock).mtime.toISOString(),
      entrypoint: "github/cli",
      via: "registry",
    };
    expect(await liveSessions(t.repo)).toEqual([session]);
    t.write("a", start("a", t.root), prompt("private"));
    expect(await liveSessions(t.repo)).toEqual([
      {
        ...session,
        status: "busy",
        vendorVersion: "1.0.129",
        source: { path: t.log("a"), sessionId: "a", files: [t.log("a")] },
      },
    ]);
    rmSync(lock);
    expect(await liveSessions(t.repo)).toEqual([]);
  });

  it("goes by the logs written just now where no lock was ever seen", async () => {
    const t = setup();
    for (const id of ["fresh", "stale", "over"]) t.write(id, start(id, t.root), prompt("x"));
    t.write("over", line("session.shutdown"));
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(t.log("stale"), old, old);
    expect(await liveSessions(t.repo)).toMatchObject([
      { sessionId: "fresh", cwd: t.root, status: "busy", via: "log" },
    ]);
    // A lock, even of a crash, says that this build keeps them.
    rmSync(t.lock("stale", DEAD));
    expect(await liveSessions(t.repo)).toHaveLength(1);
    const lock = t.lock("stale", DEAD);
    expect(await liveSessions(t.repo)).toEqual([]);
    rmSync(lock);
    expect(await liveSessions(t.repo)).toEqual([]);
    expect(await liveSessions({ root: t.root, homeDir: join(tmp, "none") })).toEqual([]);
  });

  it("tells work from rest and what it waits for", async () => {
    const t = setup();
    t.lock("a");
    const status = async (...lines: object[]) => {
      t.write("a", ...lines);
      const [s] = await liveSessions(t.repo);
      return s?.waitingFor ?? s?.status;
    };
    const turn = (what: string, agentId?: string) => line(`assistant.turn_${what}`, {}, agentId);
    const ask = (requestId: string, agentId?: string) =>
      line("permission.requested", { requestId }, agentId);
    const answer = (requestId: string) => line("permission.completed", { requestId });

    expect(await status(start("a", t.root))).toBe("idle");
    expect(await status(prompt("go"), turn("start"), call("c1", "bash"))).toBe("busy");
    expect(await status(ask("r1"), ask("r2"))).toBe("permission");
    expect(await status(answer("r1"))).toBe("permission");
    expect(await status(answer("r2"))).toBe("busy");
    // Between two calls of the model a turn ends and the next one starts.
    expect(await status(turn("end"), turn("start"))).toBe("busy");
    expect(await status(call("c2", "ask_user"))).toBe("answer");
    expect(await status(result("c2"))).toBe("busy");
    // The end of a subagent is not that of the session, but its question is one to the user.
    expect(await status(turn("start", "kid"), turn("end", "kid"))).toBe("busy");
    expect(await status(ask("r3", "kid"), turn("end"))).toBe("permission");
    expect(await status(answer("r3"))).toBe("idle");
    // Left open by a process that is gone.
    expect(await status(prompt("go"), ask("r4"), line("session.resume"))).toBe("idle");
    expect(await status(prompt("go"), ask("r5"), line("abort"))).toBe("idle");
    expect(await status(answer("r5"), turn("end"))).toBe("idle");
    expect(await status(prompt("go"), turn("start"), line("session.error"))).toBe("idle");
    // The marks of a long turn are far from the end of the file; words in a text are none.
    const text = '"type":"session.shutdown"'.repeat(20_000);
    expect(await status(prompt("go"), result("c1", { result: { content: text } }))).toBe("busy");
    // A line that is still being written is not read.
    appendFileSync(t.log("a"), JSON.stringify(turn("end")));
    expect(await status()).toBe("busy");
  });
});

describe("followTrace", () => {
  const session = () => {
    const t = setup();
    return { t, source: { path: t.log("a"), sessionId: "a", files: [t.log("a")] } };
  };
  const follow = (source: TraceSource, options = {}) => {
    const follower = followTrace(source, options);
    const events = new Map<number, TraceEvent>();
    const said: unknown[] = [];
    return {
      said,
      list: () => [...events].sort(([a], [b]) => a - b).map(([, e]) => e),
      async poll() {
        const batch = await follower.poll();
        if (batch.reset) events.clear();
        for (const { seq, event, text, run } of batch.events) {
          events.set(seq, event);
          if (text) said.push([event.type, text]);
          if (run) said.push([event.type, run]);
        }
        return batch;
      },
    };
  };
  const imported = async (source: TraceSource) => {
    const events: TraceEvent[] = [];
    for await (const e of importTrace(source)) events.push(e);
    return events.filter((e) => e.type !== "session.end");
  };

  it("waits for the log and sends an event again when a later line completes it", async () => {
    const { t, source } = session();
    const f = follow(source);
    expect((await f.poll()).events).toEqual([]);
    t.write("a", start("a", t.root), prompt("private"), call("p1", "apply_patch"));
    await f.poll();
    expect(f.list().map((e) => e.type)).toEqual(["session.start", "prompt.submitted", "tool.call"]);
    t.write("a", result("p1", { fileEdits: [{ path: "/w/a.ts" }] }));
    expect((await f.poll()).events).toMatchObject([
      { seq: 2, event: { type: "tool.call", paths: ["/w/a.ts"] } },
      { seq: 3, event: { type: "tool.result" } },
    ]);
    t.write("a", line("session.context_changed", { cwd: t.root, branch: "main" }));
    expect((await f.poll()).events).toMatchObject([
      { seq: 0, event: { type: "session.start", gitBranch: "main" } },
    ]);
    expect((await f.poll()).events).toEqual([]);
    expect(f.list()).toEqual(await imported(source));
  });

  it("follows subagents and names their runs, outside the events", async () => {
    const { t, source } = session();
    const f = follow(source);
    const about = { toolCallId: "s1", agentName: "explore" };
    t.write(
      "a",
      start("a", t.root),
      prompt("go"),
      call("s1", "task", { description: "find the login", prompt: "secret task" }),
      line("subagent.started", about, "kid"),
      call("k1", "view", { path: "/w/b.ts" }, "kid"),
    );
    await f.poll();
    expect(f.list().at(-1)?.agentPath).toEqual(["main", "explore#kid"]);
    expect(f.said).toEqual([["agent.spawned", { name: "find the login" }]]);
    t.write("a", line("subagent.completed", { ...about, durationMs: 1200 }, "kid"));
    await f.poll();
    expect(f.list().at(-1)).toMatchObject({ type: "agent.returned", durationMs: 1200 });
    t.write(
      "a",
      result("s1", { toolTelemetry: { metrics: { result_token_count: 7 } } }),
      line("assistant.turn_end"),
    );
    await f.poll();
    expect(f.list().find((e) => e.type === "agent.returned")).toMatchObject({ returnedTokens: 7 });
    expect(f.list()).toEqual(await imported(source));
    expect(JSON.stringify(f.list())).not.toMatch(/login|secret/);
  });

  it("gives what calls were asked to do only when told to, never file contents", async () => {
    const { t, source } = session();
    t.write(
      "a",
      start("a", t.root),
      call("c1", "bash", { command: "npm test", description: "x" }),
      call("c2", "grep", { pattern: "login", path: "/w" }),
      call("c3", "create", { path: "/w/a.ts", file_text: "private" }),
      call("c4", "ask_user", { question: "private" }),
    );
    const [plain, asked] = [follow(source), follow(source, { texts: true })];
    await Promise.all([plain.poll(), asked.poll()]);
    expect(plain.said).toEqual([]);
    expect(asked.said).toEqual([
      ["tool.call", "npm test"],
      ["tool.call", "login"],
    ]);
  });

  it("starts over when the log is rewritten", async () => {
    const { t, source } = session();
    const f = follow(source);
    t.write("a", start("a", t.root), prompt("one"), prompt("two"));
    await f.poll();
    const text = readFileSync(source.path, "utf8");
    writeFileSync(source.path, `${text.split("\n").slice(0, 2).join("\n")}\n`);
    expect((await f.poll()).reset).toBe(true);
    expect(f.list().map((e) => e.type)).toEqual(["session.start", "prompt.submitted"]);
  });
});
