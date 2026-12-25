import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessExit, RunRequest } from "@daedalyze/adapter-kit";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, headless } from "../src/index.ts";

const THREAD = "019b0000-0000-7000-8000-0000000000aa";
const request = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: "run-1",
  prompt: "-v fix it",
  workdir: "/host/copy",
  maxTurns: 10,
  timeoutSeconds: 60,
  allowedTools: [],
  disallowedTools: [],
  env: {},
  ...over,
});

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

const line = (ts: string, type: string, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: `2026-12-21T10:00:0${ts}.000Z`, type, payload });

function runHome(): string {
  const home = mkdtempSync(join(tmpdir(), "dz-test-home-"));
  temp.push(home);
  const dir = join(home, ".codex", "sessions", "2026", "12", "21");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `rollout-2026-12-21T10-00-00-${THREAD}.jsonl`),
    [
      line("0", "session_meta", {
        id: THREAD,
        cwd: "/work",
        cli_version: "0.166.0",
        source: "exec",
      }),
      line("1", "turn_context", { turn_id: "t1", cwd: "/work", model: "gpt-5.1-codex" }),
      line("2", "event_msg", { type: "user_message", message: "-v fix it" }),
      line("3", "response_item", {
        type: "function_call",
        name: "shell",
        call_id: "c1",
        arguments: JSON.stringify({ command: ["bash", "-lc", "npm test"], workdir: "/work" }),
      }),
      line("4", "response_item", { type: "function_call_output", call_id: "c1", output: "ok" }),
      line("5", "event_msg", { type: "agent_message", message: "Done." }),
      line("6", "event_msg", { type: "task_complete", turn_id: "t1" }),
    ].join("\n"),
  );
  return home;
}

const exit = (home: string, stdout: string, over: Partial<HeadlessExit> = {}): HeadlessExit => ({
  exitCode: 0,
  stdout,
  stderr: "",
  timedOut: false,
  home,
  workdir: "/host/copy",
  sandboxHome: "/home/dz",
  sandboxWorkdir: "/work",
  ...over,
});
const stream = (...events: Record<string, unknown>[]) =>
  events.map((e) => JSON.stringify(e)).join("\n");

describe("Codex headless run", () => {
  it("declares the run capability and what it cannot enforce", () => {
    expect(adapter.capabilities.headlessRun).toBe(true);
    expect(headless.supports).toEqual({
      maxTurns: false,
      maxCost: false,
      toolLists: false,
      reportsCost: false,
    });
  });

  it("runs exec with JSON events, a trusted work dir and no MCP servers", async () => {
    const inv = await headless.invocation(request({ model: "gpt-5.1-codex" }), {
      home: "/home/dz",
      workdir: "/work",
      mcp: [],
    });
    expect(inv.argv.slice(0, 3)).toEqual(["codex", "exec", "--json"]);
    expect(inv.argv.slice(-2)).toEqual(["--", "-v fix it"]);
    expect(inv.argv[inv.argv.indexOf("-m") + 1]).toBe("gpt-5.1-codex");
    expect(inv.argv[inv.argv.indexOf("-C") + 1]).toBe("/work");
    expect(inv.argv[inv.argv.indexOf("-c") + 1]).toBe("mcp_servers={}");
    expect(inv.homeFiles[".codex/config.toml"]).toContain('[projects."/work"]');
    expect(inv.secrets).toEqual({ CODEX_API_KEY: ["CODEX_API_KEY", "OPENAI_API_KEY"] });
    expect(inv.egress).toEqual(["api.openai.com"]);
  });

  it("declares only the mock MCP servers and drops the project's servers from the copy", async () => {
    const inv = await headless.invocation(request(), {
      home: "/home/dz",
      workdir: "/work",
      mcp: [
        {
          name: "issue-tracker",
          command: "node",
          args: ["/opt/m.mjs", "/opt/dz-mocks/mock-0.json"],
        },
        { name: "db", command: "node", args: ["/opt/m.mjs", 'a "b"'] },
      ],
    });
    expect(inv.argv[inv.argv.indexOf("-c") + 1]).toBe(
      'mcp_servers={"issue-tracker"={command="node",args=["/opt/m.mjs","/opt/dz-mocks/mock-0.json"]},"db"={command="node",args=["/opt/m.mjs","a \\"b\\""]}}',
    );

    const work = mkdtempSync(join(tmpdir(), "dz-test-copy-"));
    temp.push(work);
    mkdirSync(join(work, ".codex"));
    writeFileSync(
      join(work, ".codex", "config.toml"),
      'model = "gpt-5.1-codex"\n\n[mcp_servers.remote]\nurl = "https://example.invalid/mcp"\n\n[mcp_servers.db]\ncommand = "npx"\n',
    );
    await headless.prepare?.(work);
    const text = readFileSync(join(work, ".codex", "config.toml"), "utf8");
    expect(text).toContain('model = "gpt-5.1-codex"');
    expect(text).not.toContain("mcp_servers");
    // No config, or none with servers: nothing to do.
    await expect(headless.prepare?.(join(work, "missing"))).resolves.toBeUndefined();
  });

  it("reads status, reply, events and shell commands back", async () => {
    const stdout = stream(
      { type: "thread.started", thread_id: THREAD },
      { type: "turn.started" },
      { type: "item.completed", item: { id: "i1", type: "agent_message", text: "Done." } },
      { type: "turn.completed", usage: { input_tokens: 10, output_tokens: 2 } },
    );
    const outcome = await headless.collect(exit(runHome(), stdout), request());
    expect(outcome.status).toBe("completed");
    expect(outcome.lastMessage).toBe("Done.");
    expect(outcome.costUsd).toBeUndefined();
    expect(outcome.workdir).toBe("/work");
    expect(outcome.toolInputs?.get("c1")).toMatchObject({ command: "npm test" });
    expect(outcome.events.find((e) => e.type === "session.start")).toMatchObject({
      from: "run",
      sessionId: THREAD,
    });
    expect(outcome.events.filter((e) => e.type === "tool.call")).toHaveLength(1);
  });

  it("maps a failed turn and a timeout", async () => {
    const home = runHome();
    const failed = await headless.collect(
      exit(
        home,
        stream(
          { type: "thread.started", thread_id: THREAD },
          { type: "turn.failed", error: { message: "401 Unauthorized" } },
        ),
        { exitCode: 1 },
      ),
      request(),
    );
    expect(failed).toMatchObject({ status: "error", error: "401 Unauthorized" });
    const slow = await headless.collect(
      exit(home, "", { exitCode: 137, timedOut: true }),
      request(),
    );
    expect(slow.status).toBe("timeout");
  });
});
