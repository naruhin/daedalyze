import { type ChildProcess, spawn } from "node:child_process";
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
import { dirname, join } from "node:path";
import type { TraceSource } from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { followTrace, importTrace, liveSessions } from "../src/index.ts";

const tmp = mkdtempSync(join(tmpdir(), "dz-codex-live-"));
const holders: ChildProcess[] = [];
afterEach(() => {
  for (const p of holders.splice(0)) p.kill("SIGKILL");
});
afterAll(() => rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

const pad = (n: number) => String(n).padStart(2, "0");
/** A thread id as Codex makes it: a UUID of version 7. */
const idAt = (at: Date, tail: string) => {
  const hex = at.getTime().toString(16).padStart(12, "0");
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-${tail.padStart(12, "0")}`;
};

let homes = 0;
function setup() {
  const base = join(tmp, String(homes++));
  const homeDir = join(base, "home");
  const root = join(base, "repo");
  const locks = join(homeDir, ".codex", "thread-writer-locks");
  mkdirSync(root, { recursive: true });
  const rollout = (id: string, day = new Date()) =>
    join(
      homeDir,
      ".codex/sessions",
      String(day.getFullYear()),
      pad(day.getMonth() + 1),
      pad(day.getDate()),
      `rollout-2026-12-24T10-00-00-${id}.jsonl`,
    );
  const write = (file: string, ...entries: object[]) => {
    mkdirSync(dirname(file), { recursive: true });
    appendFileSync(file, entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  };
  const lock = (id: string) => {
    mkdirSync(locks, { recursive: true });
    const file = join(locks, `${id}.lock`);
    writeFileSync(file, "");
    writeFileSync(join(locks, ".coordination.lock"), "");
    return file;
  };
  return { repo: { root, homeDir }, root, rollout, write, lock, locks };
}

let clock = 0;
const line = (type: string, payload: object) => ({
  timestamp: new Date(1_800_000_000_000 + clock++ * 1000).toISOString(),
  type,
  payload,
});
const meta = (id: string, cwd: string, extra: object = {}) =>
  line("session_meta", {
    session_id: id,
    id,
    cwd,
    cli_version: "0.180.0",
    source: "cli",
    ...extra,
  });
const childMeta = (id: string, root: string, parent: string, extra: object = {}) =>
  meta(id, "/repo", {
    session_id: root,
    parent_thread_id: parent,
    source: { subagent: { thread_spawn: { parent_thread_id: parent, agent_nickname: "Nash" } } },
    ...extra,
  });
const event = (type: string, extra: object = {}) => line("event_msg", { type, ...extra });
const prompt = (text: string) => event("user_message", { message: text });
const call = (id: string, name: string, args: object = {}) =>
  line("response_item", {
    type: "function_call",
    name,
    call_id: id,
    arguments: JSON.stringify(args),
  });
const output = (id: string, text = "Process exited with code 0") =>
  line("response_item", { type: "function_call_output", call_id: id, output: text });

/** Holds a lock the way Codex does, until the test ends. */
async function hold(file: string): Promise<ChildProcess> {
  const child =
    process.platform === "win32"
      ? spawn("powershell", [
          "-NoProfile",
          "-Command",
          `$f=[IO.File]::Open('${file}','Open','ReadWrite','ReadWrite');$f.Lock(0,1);'held';Start-Sleep 60`,
        ])
      : spawn("flock", ["--no-fork", "-x", file, "sh", "-c", "echo held; exec sleep 60"]);
  holders.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once("data", () => resolve());
    child.once("error", reject);
    child.once("exit", () => reject(new Error("the lock was not taken")));
  });
  return child;
}

describe("liveSessions", () => {
  // macOS does not tell who holds a lock: see the test below.
  it.skipIf(process.platform === "darwin")(
    "lists the threads whose lock is held",
    { timeout: 30_000 },
    async () => {
      const t = setup();
      const now = new Date();
      const [open, crashed, child, other, silent] = ["a", "b", "c", "d", "e"].map((x) =>
        idAt(now, x),
      ) as [string, string, string, string, string];
      t.write(
        t.rollout(open),
        meta(open, join(t.root, "api"), { source: "vscode", originator: "codex-tui" }),
        event("task_started"),
      );
      t.write(t.rollout(crashed), meta(crashed, t.root), event("task_started"));
      t.write(t.rollout(child), childMeta(child, open, open, { cwd: t.root }));
      t.write(t.rollout(other), meta(other, join(t.root, "..", "other")));
      const files = [open, crashed, child, other, silent].map(t.lock);
      await Promise.all(files.filter((_, i) => i !== 1).map(hold));
      expect(await liveSessions(t.repo)).toEqual([
        {
          sessionId: open,
          cwd: join(t.root, "api"),
          status: "busy",
          startedAt: statSync(files[0] as string).mtime.toISOString(),
          vendorVersion: "0.180.0",
          entrypoint: "codex-tui",
          via: "registry",
          source: { path: t.rollout(open), sessionId: open, files: [t.rollout(open)] },
        },
      ]);
    },
  );

  it.runIf(process.platform === "darwin")("goes by the log where a lock says nothing", async () => {
    const t = setup();
    const [fresh, stale] = [idAt(new Date(), "a"), idAt(new Date(), "b")];
    for (const id of [fresh, stale]) {
      t.write(t.rollout(id), meta(id, t.root), event("task_started"));
      t.lock(id);
    }
    const old = new Date(Date.now() - 60 * 60_000);
    utimesSync(t.rollout(stale), old, old);
    expect(await liveSessions(t.repo)).toMatchObject([{ sessionId: fresh, via: "log" }]);
  });

  it("says nothing runs when no lock is left", async () => {
    const t = setup();
    const id = idAt(new Date(), "a");
    t.write(t.rollout(id), meta(id, t.root), event("task_started"));
    rmSync(t.lock(id));
    expect(await liveSessions(t.repo)).toEqual([]);
  });

  it("goes by the logs written just now when Codex keeps no locks", async () => {
    const t = setup();
    const [fresh, stale] = [idAt(new Date(), "a"), idAt(new Date(), "b")];
    for (const id of [fresh, stale]) t.write(t.rollout(id), meta(id, t.root));
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(t.rollout(stale), old, old);
    expect(await liveSessions(t.repo)).toMatchObject([
      { sessionId: fresh, status: "unknown", via: "log" },
    ]);
    t.write(t.rollout(fresh), event("task_started"));
    expect(await liveSessions(t.repo)).toMatchObject([{ status: "busy", via: "log" }]);
    expect(await liveSessions({ root: t.root, homeDir: join(tmp, "none") })).toEqual([]);
  });

  it.skipIf(process.platform === "darwin")(
    "tells a turn that goes on from one that ended, also of a session resumed later",
    { timeout: 30_000 },
    async () => {
      const t = setup();
      const day = new Date(Date.now() - 40 * 24 * 60 * 60_000);
      const id = idAt(day, "a");
      const file = t.rollout(id, day);
      const status = async () => (await liveSessions(t.repo))[0]?.status;
      t.write(file, meta(id, t.root));
      await hold(t.lock(id));
      expect(await status()).toBe("unknown");
      t.write(file, event("task_started"), call("c1", "exec_command", { cmd: "ls" }));
      expect(await status()).toBe("busy");
      t.write(file, event("task_complete"), event("token_count"));
      expect(await status()).toBe("idle");
      // The marks of a long turn are far from the end of the file; words in a text are none.
      t.write(file, event("task_started"), output("c1", '"type":"task_complete"'.repeat(20_000)));
      expect(await status()).toBe("busy");
      t.write(file, event("turn_aborted", { reason: "interrupted" }));
      expect(await status()).toBe("idle");
    },
  );
});

describe("followTrace", () => {
  const follow = (source: TraceSource, options = {}) => {
    const follower = followTrace(source, options);
    const events = new Map<number, TraceEvent>();
    const said = new Map<string, unknown>();
    return {
      said,
      list: () => [...events.values()],
      types: () => [...events.values()].map((e) => e.type),
      async poll() {
        const batch = await follower.poll();
        if (batch.reset) events.clear();
        for (const { seq, event: e, text, run } of batch.events) {
          events.set(seq, e);
          if (text) said.set("callId" in e ? `${e.callId}` : "", text);
          if (run && e.type === "agent.spawned") said.set(`run ${e.agentId}`, run);
        }
        return batch;
      },
    };
  };
  const session = () => {
    const t = setup();
    const id = idAt(new Date(), "a");
    const file = t.rollout(id);
    return { t, id, file, source: { path: file, sessionId: id, files: [file] } };
  };

  it("waits for a log that does not exist yet and never ends the session", async () => {
    const { t, id, file, source } = session();
    const f = follow(source);
    expect((await f.poll()).events).toEqual([]);
    t.write(file, meta(id, t.root), prompt("hi"));
    await f.poll();
    expect(f.types()).toEqual(["session.start", "prompt.submitted"]);
    // The model is known a few lines later: the start event comes again.
    t.write(file, line("turn_context", { model: "gpt-x" }), event("task_complete"));
    const { events } = await f.poll();
    expect(events).toMatchObject([{ seq: 0, event: { type: "session.start", model: "gpt-x" } }]);
    expect((await f.poll()).events).toEqual([]);
    expect(f.types()).toEqual(["session.start", "prompt.submitted"]);
  });

  it("shows a call before its result", async () => {
    const { t, id, file, source } = session();
    const f = follow(source);
    t.write(file, meta(id, t.root), call("c1", "exec_command", { cmd: "npm test" }));
    await f.poll();
    expect(f.types()).toEqual(["session.start", "tool.call"]);
    t.write(file, output("c1", "Process exited with code 1"));
    expect((await f.poll()).events).toMatchObject([
      { event: { type: "tool.result", callId: "c1", status: "error" } },
    ]);
  });

  it("follows subagents of subagents that start later, and tells when they end", async () => {
    const { t, id, file, source } = session();
    const [kid, grandkid] = [idAt(new Date(), "b"), idAt(new Date(), "c")];
    const f = follow(source);
    t.write(file, meta(id, t.root), prompt("go"), call("s1", "spawn_agent", { message: "secret" }));
    // Another session of the same day is left alone.
    t.write(t.rollout("other"), meta("other", t.root), prompt("not mine"));
    await f.poll();
    t.write(
      file,
      event("item_completed", {
        item: {
          type: "CollabAgentToolCall",
          id: "s1",
          receiver_thread_ids: [kid],
          receiver_agents: [{ thread_id: kid, agent_nickname: "Nash" }],
        },
      }),
    );
    // The grandchild is found first: it waits for its parent.
    t.write(t.rollout(grandkid), childMeta(grandkid, id, kid), call("g1", "exec_command"));
    await f.poll();
    expect(f.list().some((e) => e.type === "tool.call" && e.callId === "g1")).toBe(false);
    t.write(
      t.rollout(kid),
      childMeta(kid, id, id),
      call("k1", "spawn_agent"),
      event("item_completed", {
        item: {
          type: "SubAgentActivity",
          kind: "started",
          id: "k1",
          agent_thread_id: grandkid,
          agent_path: "/root/fix/look_around",
        },
      }),
    );
    await f.poll();
    t.write(t.rollout(kid), event("task_complete", { duration_ms: 1200 }));
    await f.poll();
    const at = (type: string) =>
      f.list().flatMap((e) => (e.type === type ? [[e.agentPath.join(">"), e.turn, e]] : []));
    expect(at("agent.spawned")).toMatchObject([
      ["main", 1, { callId: "s1", agentId: kid }],
      [`main>agent#${kid}`, 1, { callId: "k1", agentId: grandkid }],
    ]);
    expect(f.said.get(`run ${kid}`)).toEqual({ name: "Nash" });
    expect(f.said.get(`run ${grandkid}`)).toEqual({ name: "look_around" });
    expect(f.list().find((e) => e.type === "tool.call" && e.callId === "g1")?.agentPath).toEqual([
      "main",
      `agent#${kid}`,
      `agent#${grandkid}`,
    ]);
    expect(at("agent.returned")).toMatchObject([
      ["main", 1, { agent: "agent", agentId: kid, durationMs: 1200 }],
    ]);
    expect(JSON.stringify(f.list())).not.toMatch(/Nash|look_around|secret/);
    expect(f.list().filter((e) => e.type === "prompt.submitted")).toHaveLength(1);
  });

  it("gives the commands of calls only when asked, and no text of patches", async () => {
    const { t, id, file, source } = session();
    t.write(
      file,
      meta(id, t.root),
      call("c1", "exec_command", { cmd: "npm test" }),
      call("c2", "exec_command", { cmd: "apply_patch <<'E'\n*** Add File: a.md\n+x\nE" }),
      call("c3", "update_plan", { plan: "private" }),
    );
    const [plain, asked] = [follow(source), follow(source, { texts: true })];
    await Promise.all([plain.poll(), asked.poll()]);
    expect([...plain.said]).toEqual([]);
    expect([...asked.said]).toEqual([["c1", "npm test"]]);
    expect(JSON.stringify(asked.list())).not.toContain("npm test");
  });

  it("starts over when the log is rewritten", async () => {
    const { t, id, file, source } = session();
    const f = follow(source);
    t.write(file, meta(id, t.root), prompt("one"), prompt("two"));
    await f.poll();
    writeFileSync(file, readFileSync(file, "utf8").split("\n").slice(0, 2).join("\n").concat("\n"));
    expect((await f.poll()).reset).toBe(true);
    expect(f.types()).toEqual(["session.start", "prompt.submitted"]);
  });

  it("counts what two builds log differently once, whichever comes first", async () => {
    const { t, id, file, source } = session();
    const item = (text: string) =>
      event("item_completed", { item: { type: "UserMessage", content: [{ type: "text", text }] } });
    const reply = line("response_item", { type: "message", role: "assistant", content: [] });
    const usage = { input_tokens: 5, output_tokens: 1 };
    const count = (total: number) =>
      event("token_count", { info: { total_token_usage: total, last_token_usage: usage } });
    const compaction = line("response_item", { type: "compaction" });
    const compacted = line("compacted", {});
    t.write(
      file,
      meta(id, t.root),
      // An older build, then the session is resumed with a newer one.
      ...[prompt("a"), count(1), count(1), reply, compacted, prompt("b"), reply],
      ...[item("c"), line("token_usage_record", { usage }), count(2), reply],
      ...[prompt("d"), item("d"), reply, item("e"), prompt("e"), reply],
      ...[compaction, compacted, reply, compaction],
    );
    const events: TraceEvent[] = [];
    for await (const e of importTrace(source)) events.push(e);
    const count2 = (type: string) => events.filter((e) => e.type === type).length;
    expect(["prompt.submitted", "model.call", "context.compacted"].map(count2)).toEqual([5, 2, 3]);
  });
});
