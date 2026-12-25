import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HeadlessExit, RunRequest } from "@daedalyze/adapter-kit";
import { afterAll, describe, expect, it } from "vitest";
import { adapter, encodeProjectDir, headless } from "../src/index.ts";

const RUN = "8f0c2a6e-0000-4000-8000-000000000001";
const request = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: RUN,
  prompt: "--fix the failing test",
  workdir: "/host/copy",
  maxTurns: 7,
  timeoutSeconds: 60,
  allowedTools: [],
  disallowedTools: [],
  env: { EVAL_MODE: "1" },
  ...over,
});
const sandbox = { home: "/home/dz", workdir: "/work", mcp: [] };

const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

const line = (entry: Record<string, unknown>) =>
  JSON.stringify({
    sessionId: RUN,
    cwd: "/work",
    version: "2.1.288",
    isSidechain: false,
    ...entry,
  });

function runHome(): string {
  const home = mkdtempSync(join(tmpdir(), "dz-test-home-"));
  temp.push(home);
  const dir = join(home, ".claude", "projects", encodeProjectDir("/work"));
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, `${RUN}.jsonl`),
    [
      line({
        type: "user",
        uuid: "u1",
        timestamp: "2026-12-21T10:00:00Z",
        message: { role: "user", content: "fix the failing test" },
      }),
      line({
        type: "assistant",
        uuid: "a1",
        timestamp: "2026-12-21T10:00:01Z",
        message: {
          id: "m1",
          role: "assistant",
          model: "claude-sonnet-5-5",
          content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "npm test" } }],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      }),
      line({
        type: "user",
        uuid: "u2",
        timestamp: "2026-12-21T10:00:02Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }],
        },
      }),
      line({
        type: "assistant",
        uuid: "a2",
        timestamp: "2026-12-21T10:00:03Z",
        message: {
          id: "m2",
          role: "assistant",
          model: "claude-sonnet-5-5",
          content: [{ type: "text", text: "Fixed." }],
          usage: { input_tokens: 20, output_tokens: 3 },
        },
      }),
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

describe("Claude Code headless run", () => {
  it("declares the run capability", () => {
    expect(adapter.capabilities.headlessRun).toBe(true);
    expect(adapter.headless).toBe(headless);
  });

  it("runs print mode with the session id, limits and no MCP servers", async () => {
    const inv = await headless.invocation(request({ model: "sonnet", maxCostUsd: 0.5 }), sandbox);
    expect(inv.argv.slice(0, 3)).toEqual(["claude", "-p", "--fix the failing test"]);
    const flag = (name: string) => inv.argv[inv.argv.indexOf(name) + 1];
    expect(flag("--session-id")).toBe(RUN);
    expect(flag("--max-turns")).toBe("7");
    expect(flag("--model")).toBe("sonnet");
    expect(flag("--max-budget-usd")).toBe("0.5");
    expect(flag("--output-format")).toBe("stream-json");
    expect(inv.argv).toContain("--verbose");
    expect(inv.argv).toContain("--strict-mcp-config");
    expect(flag("--permission-mode")).toBe("bypassPermissions");
    expect(inv.env).toMatchObject({
      EVAL_MODE: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    expect(inv.egress).toEqual(["api.anthropic.com"]);
    expect(Object.keys(inv.secrets).sort()).toEqual([
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
    ]);
  });

  it("starts only the runner's mock MCP servers, under the replaced servers' names", async () => {
    const inv = await headless.invocation(request(), {
      ...sandbox,
      mcp: [
        { name: "tracker", command: "node", args: ["/opt/m.mjs", "/opt/dz-mocks/mock-0.json"] },
      ],
    });
    expect(inv.argv).toContain("--strict-mcp-config");
    const config = JSON.parse(inv.argv[inv.argv.indexOf("--mcp-config") + 1] ?? "");
    expect(config).toEqual({
      mcpServers: {
        tracker: {
          type: "stdio",
          command: "node",
          args: ["/opt/m.mjs", "/opt/dz-mocks/mock-0.json"],
        },
      },
    });
    const none = await headless.invocation(request(), sandbox);
    expect(none.argv[none.argv.indexOf("--mcp-config") + 1]).toBe('{"mcpServers":{}}');
  });

  it("marks the working directory trusted, so the project's permission rules apply", async () => {
    const inv = await headless.invocation(request(), sandbox);
    expect(JSON.parse(inv.homeFiles[".claude.json"] ?? "")).toEqual({
      projects: { [sandbox.workdir]: { hasTrustDialogAccepted: true } },
    });
  });

  it("puts tool lists last and refuses unlisted tools", async () => {
    const inv = await headless.invocation(
      request({ allowedTools: ["Read", "Bash(npm test *)"], disallowedTools: ["WebFetch"] }),
      sandbox,
    );
    expect(inv.argv[inv.argv.indexOf("--permission-mode") + 1]).toBe("dontAsk");
    const allowed = inv.argv.indexOf("--allowedTools");
    expect(inv.argv.slice(allowed)).toEqual(["--allowedTools", "Read", "Bash(npm test *)"]);
    expect(inv.argv.slice(inv.argv.indexOf("--disallowedTools"), allowed)).toEqual([
      "--disallowedTools",
      "WebFetch",
    ]);
  });

  it("reads status, cost, reply, events and tool inputs back", async () => {
    const stdout = [
      JSON.stringify({ type: "system", subtype: "init", session_id: RUN }),
      JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        result: "Fixed.",
        total_cost_usd: 0.0123,
      }),
    ].join("\n");
    const outcome = await headless.collect(exit(runHome(), stdout), request());
    expect(outcome.status).toBe("completed");
    expect(outcome.costUsd).toBe(0.0123);
    expect(outcome.lastMessage).toBe("Fixed.");
    expect(outcome.workdir).toBe("/work");
    expect(outcome.toolInputs?.get("tu1")).toEqual({ command: "npm test" });
    const start = outcome.events.find((e) => e.type === "session.start");
    expect(start).toMatchObject({ from: "run", sessionId: RUN });
    expect(outcome.events.filter((e) => e.type === "tool.call")).toHaveLength(1);
  });

  it("maps the turn limit, errors and timeouts", async () => {
    const home = runHome();
    const result = (entry: Record<string, unknown>) => JSON.stringify({ type: "result", ...entry });
    const turns = await headless.collect(
      exit(home, result({ subtype: "error_max_turns", is_error: true, total_cost_usd: 0.2 })),
      request(),
    );
    expect(turns.status).toBe("max-turns");
    expect(turns.costUsd).toBe(0.2);
    const failed = await headless.collect(
      exit(home, result({ subtype: "success", is_error: true, result: "API Error: 401" }), {
        exitCode: 1,
      }),
      request(),
    );
    expect(failed).toMatchObject({ status: "error", error: "API Error: 401" });
    expect(failed.lastMessage).toBeUndefined();
    const budget = await headless.collect(
      exit(home, result({ subtype: "error_max_budget_usd", is_error: true, total_cost_usd: 0.02 })),
      request(),
    );
    expect(budget).toMatchObject({ status: "budget", costUsd: 0.02 });
    expect(budget.error).toBeUndefined();
    // An error result without text: its errors, not the last (unrelated) line of stderr.
    const during = await headless.collect(
      exit(
        home,
        result({ subtype: "error_during_execution", is_error: true, errors: ["Overloaded"] }),
        { exitCode: 1, stderr: "Ignoring 1 permissions.allow entry\n" },
      ),
      request(),
    );
    expect(during).toMatchObject({ status: "error", error: "Overloaded" });
    const bare = await headless.collect(
      exit(home, result({ subtype: "error_during_execution", is_error: true }), {
        exitCode: 1,
        stderr: "warning\n",
      }),
      request(),
    );
    expect(bare.error).toBe("error_during_execution");
    const crashed = await headless.collect(
      exit(home, "", { exitCode: 127, stderr: "claude: not found\n" }),
      request(),
    );
    expect(crashed).toMatchObject({ status: "error", error: "claude: not found" });
    const slow = await headless.collect(
      exit(home, "", { exitCode: 137, timedOut: true }),
      request(),
    );
    expect(slow.status).toBe("timeout");
  });
});
