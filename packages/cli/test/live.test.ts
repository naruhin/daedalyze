import { appendFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { encodeProjectDir } from "@daedalyze/adapter-claude-code";
import { afterAll, describe, expect, it, vi } from "vitest";
import { EXIT, program, run } from "../src/index.ts";

const fixtures = join(fileURLToPath(new URL(".", import.meta.url)), "../../../fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-cli-live-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let count = 0;
function setup() {
  const base = join(tmp, String(count++));
  const repo = join(base, "repo");
  const home = join(base, "home");
  cpSync(join(fixtures, "basic/repo"), repo, { recursive: true });
  const logs = join(home, ".claude", "projects", encodeProjectDir(repo));
  const sessions = join(home, ".claude", "sessions");
  for (const dir of [logs, sessions]) mkdirSync(dir, { recursive: true });
  const file = (pid: number) => join(sessions, `${pid}.json`);
  const register = (pid: number, sessionId: string) =>
    writeFileSync(
      file(pid),
      JSON.stringify({ sessionId, cwd: repo, startedAt: Date.now(), status: "busy" }),
    );
  let n = 0;
  const call = (sessionId: string, tool: string) =>
    appendFileSync(
      join(logs, `${sessionId}.jsonl`),
      `${JSON.stringify({
        type: "assistant",
        timestamp: new Date(1_800_000_000_000 + n++ * 1000).toISOString(),
        sessionId,
        cwd: repo,
        message: {
          id: `m${n}`,
          model: "claude-x",
          content: [{ type: "tool_use", id: `t${n}`, name: tool, input: {} }],
          usage: { input_tokens: 5, cache_read_input_tokens: 95, output_tokens: 1 },
        },
      })}\n`,
    );
  return { repo, home, register, call, end: (pid: number) => rmSync(file(pid)) };
}

async function daedalyze(...argv: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(argv, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, stdout, stderr };
}

/** Starts `live` and leaves it running; `stop` stands for Ctrl+C. */
function start(...argv: string[]) {
  const out = { stdout: "", stderr: "", code: -1 };
  let stop = () => {};
  const stopped = new Promise<void>((done) => (stop = done));
  const done = program(
    { stdout: (t) => (out.stdout += t), stderr: (t) => (out.stderr += t) },
    (code) => (out.code = code),
    { stopped: () => stopped },
  ).parseAsync(["live", ...argv], { from: "user" });
  return { out, stop, done };
}

describe("daedalyze live", () => {
  it("lists running sessions and asks which one when there are several", async () => {
    const t = setup();
    expect((await daedalyze("live", t.repo, "--home", t.home, "--list")).stdout).toBe(
      "no running sessions in this repository\n",
    );
    t.register(process.pid, "s1");
    t.register(process.ppid, "s2");
    const list = await daedalyze("live", t.repo, "--home", t.home, "--list", "--format", "json");
    expect(JSON.parse(list.stdout).sessions).toHaveLength(2);
    const which = await daedalyze("live", t.repo, "--home", t.home);
    expect(which.code).toBe(EXIT.config);
    expect(which.stderr).toContain("2 sessions are running");
    expect((await daedalyze("live", t.repo, "--home", t.home, "--session", "x")).code).toBe(
      EXIT.config,
    );
  });

  it("lists a session of Codex and says what Codex does not tell", async () => {
    const t = setup();
    const now = new Date();
    const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
    const dir = join(t.home, ".codex/sessions", ...day.map((n) => String(n).padStart(2, "0")));
    mkdirSync(dir, { recursive: true });
    const meta = { id: "c1", cwd: t.repo, cli_version: "0.180.0", source: "exec" };
    writeFileSync(
      join(dir, "rollout-2026-12-24T10-00-00-c1.jsonl"),
      `${JSON.stringify({ timestamp: now.toISOString(), type: "session_meta", payload: meta })}\n`,
    );
    const { stdout } = await daedalyze("live", t.repo, "--home", t.home, "--list");
    expect(stdout).toMatch(/^c1 +codex /);
    expect(stdout).toContain("codex does not say when it waits for your permission or answer");
    expect(stdout).toContain("codex does not log hook runs.");
  });

  it("sums up what happened before attaching, prints what follows and ends with the session", async () => {
    const t = setup();
    t.register(process.pid, "s1");
    t.call("s1", "Read");
    const live = start(t.repo, "--home", t.home);
    await vi.waitFor(() => expect(live.out.stdout).toContain("events so far"), 5000);
    expect(live.out.stdout).toContain("3 events so far, 100 tokens in context");
    expect(live.out.stdout).not.toContain("Read");
    t.call("s1", "Bash");
    await vi.waitFor(() => expect(live.out.stdout).toMatch(/tool\.call\s+Bash/), 5000);
    t.end(process.pid);
    await live.done;
    expect(live.out.stdout).toContain("the session ended");
    expect(live.out.code).toBe(EXIT.ok);
  });

  it("waits for a new session, prints JSON lines and stops on request", async () => {
    const t = setup();
    t.register(process.pid, "s1");
    const live = start(t.repo, "--home", t.home, "--new", "--all", "--format", "json");
    await vi.waitFor(() => expect(live.out.stderr).toContain("waiting for a session"), 5000);
    t.register(process.ppid, "s2");
    t.call("s2", "Grep");
    await vi.waitFor(() => expect(live.out.stdout).toContain("Grep"), 5000);
    live.stop();
    await live.done;
    const lines = live.out.stdout
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines[0]).toMatchObject({ formatVersion: 1, session: { sessionId: "s2" } });
    expect(lines.slice(1).map((l) => l.event?.type)).toContain("tool.call");
    expect(live.out.code).toBe(EXIT.ok);
  });
});
