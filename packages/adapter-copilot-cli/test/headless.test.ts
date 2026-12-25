import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HeadlessExit, RunRequest } from "@daedalyze/adapter-kit";
import { afterAll, describe, expect, it } from "vitest";
import { adapter } from "../src/index.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const temp: string[] = [];
afterAll(() => {
  for (const dir of temp) rmSync(dir, { recursive: true, force: true });
});

function dirWith(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "dz-test-"));
  temp.push(root);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

const request = (over: Partial<RunRequest> = {}): RunRequest => ({
  runId: ID,
  prompt: "-v fix it",
  workdir: join(tmpdir(), "dz-nothing-here"),
  maxTurns: 10,
  timeoutSeconds: 60,
  allowedTools: [],
  disallowedTools: [],
  env: {},
  ...over,
});
const { headless } = adapter;
if (!headless) throw new Error("no headless");
const sandbox = { home: "/home/dz", workdir: "/work", mcp: [] };

const line = (type: string, data: Record<string, unknown>, more = {}) =>
  JSON.stringify({ type, data, id: "x", timestamp: "2026-12-25T10:00:00.000Z", ...more });
const result = (exitCode: number) =>
  JSON.stringify({ type: "result", sessionId: ID, exitCode, usage: { premiumRequests: 1 } });

const exit = (stdout: string, over: Partial<HeadlessExit> = {}): HeadlessExit => ({
  exitCode: 0,
  stdout,
  stderr: "",
  timedOut: false,
  home: dirWith({
    [`.copilot/session-state/${ID}/events.jsonl`]: [
      line("session.start", {
        sessionId: ID,
        copilotVersion: "1.0.129",
        context: { cwd: "/work" },
      }),
      line("user.message", { content: "-v fix it" }),
      line("tool.execution_start", {
        toolCallId: "c1",
        toolName: "bash",
        arguments: { command: "npm test" },
      }),
      line("tool.execution_complete", { toolCallId: "c1", success: true }),
      line("assistant.message", { content: "Fixed." }),
      line("assistant.message", { content: "", toolRequests: [] }),
      line("assistant.message", { content: "I am a subagent." }, { agentId: "a1" }),
    ].join("\n"),
  }),
  workdir: "/host/copy",
  sandboxHome: "/home/dz",
  sandboxWorkdir: "/work",
  ...over,
});

describe("Copilot CLI headless run", () => {
  it("trusts the work dir, takes the prompt as one word, and asks for a token of its own only", async () => {
    const inv = await headless.invocation(request({ model: "gpt-6-astra" }), sandbox);
    expect(inv.argv).toEqual(
      expect.arrayContaining([
        "--prompt=-v fix it",
        `--session-id=${ID}`,
        "--model=gpt-6-astra",
        "--allow-all",
        "--sync-session=off",
      ]),
    );
    expect(JSON.parse(inv.homeFiles[".copilot/config.json"] ?? "")).toEqual({
      trustedFolders: ["/work"],
    });
    expect(inv.secrets).toEqual({ COPILOT_GITHUB_TOKEN: ["COPILOT_GITHUB_TOKEN"] });
  });

  it("allows only the listed tools", async () => {
    const lists = { allowedTools: ["shell(npm:*)", "write"], disallowedTools: ["shell(git push)"] };
    const { argv } = await headless.invocation(request(lists), sandbox);
    expect(argv).not.toContain("--allow-all");
    expect(argv.filter((a) => /^--(allow|deny)-tool=/.test(a))).toEqual([
      "--allow-tool=shell(npm:*)",
      "--allow-tool=write",
      "--deny-tool=shell(git push)",
    ]);
  });

  it("puts mocks in the place of servers and switches the rest off", async () => {
    const server = { command: "node", args: ["x.mjs"] };
    const workdir = dirWith({
      ".mcp.json": JSON.stringify({ mcpServers: { tracker: server, db: server } }),
    });
    const mock = { name: "tracker", command: "node", args: ["/opt/m.mjs", "tracker"] };
    const { argv } = await headless.invocation(request({ workdir }), { ...sandbox, mcp: [mock] });
    expect(argv.filter((a) => a.startsWith("--disable-mcp-server="))).toEqual([
      "--disable-mcp-server=db",
    ]);
    const config = argv.find((a) => a.startsWith("--additional-mcp-config=")) ?? "";
    expect(JSON.parse(config.slice(config.indexOf("=") + 1))).toEqual({
      mcpServers: {
        tracker: { type: "local", command: "node", args: mock.args, tools: ["*"] },
      },
    });
  });

  it("takes servers out of the headers of agents, which would win over a mock", async () => {
    const own = "mcp-servers:\r\n  tracker:\r\n    command: node\r\n";
    const agent = (servers: string) =>
      `---\r\ndescription: Reviews\r\n${servers}model: m\r\n---\r\nReview.\r\n`;
    const file = ".github/agents/rev.agent.md";
    const other = ".github/agents/other.agent.md";
    const workdir = dirWith({ [file]: agent(own), [other]: agent("") });
    await headless.prepare?.(workdir);
    const read = (path: string) => readFileSync(join(workdir, path), "utf8");
    expect(read(file)).toBe(agent("").replaceAll("\r\n", "\n"));
    expect(read(other)).toBe(agent(""));
  });

  it("reads the outcome, the reply of the main agent and tool inputs", async () => {
    const piece = line("assistant.message_delta", { deltaContent: "Fix" }, { ephemeral: true });
    const outcome = await headless.collect(exit([piece, result(0)].join("\n")), request());
    expect(outcome.transcript).toBe(result(0));
    expect(outcome).toMatchObject({ status: "completed", lastMessage: "Fixed.", workdir: "/work" });
    expect(outcome.costUsd).toBeUndefined();
    expect(outcome.toolInputs?.get("c1")).toEqual({ command: "npm test" });
    expect(outcome.events[0]).toMatchObject({ type: "session.start", from: "run", sessionId: ID });
  });

  it("tells what went wrong", async () => {
    const said = [line("session.error", { message: "401 Unauthorized" }), result(1)].join("\n");
    expect(await headless.collect(exit(said, { exitCode: 1 }), request())).toMatchObject({
      status: "error",
      error: "401 Unauthorized",
    });
    const early = exit("", {
      exitCode: 1,
      stderr: "Error: No authentication information found.\n\nTo authenticate:\n  • Run it\n",
    });
    expect((await headless.collect(early, request())).error).toMatch(/^Error: No authentication/);
    const slow = exit('{"type":"assist', { exitCode: 137, timedOut: true });
    expect((await headless.collect(slow, request())).status).toBe("timeout");
  });
});
