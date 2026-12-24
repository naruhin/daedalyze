import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  HeadlessCli,
  HeadlessExit,
  HeadlessInvocation,
  RunOutcome,
  RunRequest,
  SandboxInfo,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { parse as parseToml, stringify as stringifyToml } from "smol-toml";
import { importTrace, runDetails, traceSources } from "./trace.ts";

/**
 * `codex exec --json` in a sandbox. The home directory is empty apart from a
 * config that trusts the working copy, so the project's AGENTS.md, skills and
 * hooks load and the user's do not. Approvals and Codex's own sandbox are off:
 * the container is the boundary, and nobody answers an approval in exec mode.
 *
 * MCP: Codex merges config layers table by table, so `-c` can neither remove
 * a project server nor turn an HTTP server into a stdio mock. `prepare`
 * therefore drops `mcp_servers` from the working copy's `.codex/config.toml`,
 * and `-c mcp_servers={...}` declares the runner's mocks, nothing else.
 *
 * Codex has no turn limit, no cost limit, no tool lists, and reports tokens
 * rather than cost; `supports` says so and the runner warns.
 */

/** Version the sandbox image installs; verified against this adapter. */
export const CODEX_VERSION = "0.166.0";

const CONFIG = `# Written by daedalyze for one sandboxed run.
[projects."/work"]
trust_level = "trusted"
`;

/** `-c` value: the mock servers as a TOML inline table (JSON strings are valid TOML strings). */
function mcpOverride(sandbox: SandboxInfo): string {
  const entries = sandbox.mcp.map(
    (s) =>
      `${JSON.stringify(s.name)}={command=${JSON.stringify(s.command)},args=[${s.args
        .map((a) => JSON.stringify(a))
        .join(",")}]}`,
  );
  return `mcp_servers={${entries.join(",")}}`;
}

/** Drops the MCP servers of the working copy's project config; mocks come with `-c`. */
async function prepare(workdir: string): Promise<void> {
  const file = join(workdir, ".codex", "config.toml");
  const text = await readFile(file, "utf8").catch(() => null);
  if (text === null) return;
  let config: Record<string, unknown>;
  try {
    config = parseToml(text) as Record<string, unknown>;
  } catch {
    return; // Codex refuses it as well; the run reports that error.
  }
  if (!("mcp_servers" in config)) return;
  delete config.mcp_servers;
  await writeFile(file, `${stringifyToml(config)}\n`);
}

function invocation(request: RunRequest, sandbox: SandboxInfo): HeadlessInvocation {
  const argv = [
    "codex",
    "exec",
    "--json",
    "--skip-git-repo-check",
    "--dangerously-bypass-approvals-and-sandbox",
    "--dangerously-bypass-hook-trust",
    "-c",
    mcpOverride(sandbox),
    "-C",
    sandbox.workdir,
  ];
  if (request.model) argv.push("-m", request.model);
  // `--` keeps a prompt that starts with a dash from being read as a flag.
  argv.push("--", request.prompt);
  return {
    argv,
    env: { ...request.env },
    secrets: { CODEX_API_KEY: ["CODEX_API_KEY", "OPENAI_API_KEY"] },
    homeFiles: { ".codex/config.toml": CONFIG.replace("/work", sandbox.workdir) },
    egress: ["api.openai.com"],
  };
}

interface ExecSummary {
  threadId?: string;
  lastMessage?: string;
  failure?: string;
  completed: boolean;
}

/** The `--json` event stream: thread id, last agent message, failures. */
function summary(stdout: string): ExecSummary {
  const out: ExecSummary = { completed: false };
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(line) as Record<string, unknown>;
    } catch {
      continue;
    }
    const item = event.item as Record<string, unknown> | undefined;
    const error = event.error as Record<string, unknown> | undefined;
    switch (event.type) {
      case "thread.started":
        if (typeof event.thread_id === "string") out.threadId = event.thread_id;
        break;
      case "item.completed":
        if (item?.type === "agent_message" && typeof item.text === "string")
          out.lastMessage = item.text;
        break;
      case "turn.completed":
        out.completed = true;
        break;
      case "turn.failed":
        out.failure = typeof error?.message === "string" ? error.message : "turn failed";
        break;
      case "error":
        if (typeof event.message === "string") out.failure = event.message;
        break;
      default:
        break;
    }
  }
  return out;
}

async function collect(exit: HeadlessExit, _request: RunRequest): Promise<RunOutcome> {
  const run = summary(exit.stdout);
  const dir = join(exit.home, ".codex", "sessions");
  const sources = await traceSources({ root: exit.workdir }, { from: dir });
  const source = sources.find((s) => s.sessionId === run.threadId) ?? sources[0];
  const events: TraceEvent[] = [];
  let details: Awaited<ReturnType<typeof runDetails>> | undefined;
  if (source) {
    for await (const e of importTrace(source)) {
      events.push(e.type === "session.start" ? { ...e, from: "run" } : e);
    }
    details = await runDetails(source);
  }
  const status: RunOutcome["status"] = exit.timedOut
    ? "timeout"
    : exit.exitCode === 0 && run.completed && !run.failure
      ? "completed"
      : "error";
  const error =
    status === "error"
      ? (run.failure ?? (exit.stderr.trim().split("\n").at(-1) || `exit code ${exit.exitCode}`))
      : undefined;
  const lastMessage = run.lastMessage ?? details?.lastMessage;
  return {
    status,
    events,
    transcript: exit.stdout,
    workdir: exit.sandboxWorkdir,
    ...(details ? { toolInputs: details.toolInputs } : {}),
    ...(lastMessage !== undefined && status !== "error" ? { lastMessage } : {}),
    ...(error ? { error: error.slice(0, 500) } : {}),
  };
}

export const headless: HeadlessCli = {
  install: { npm: "@openai/codex", version: CODEX_VERSION },
  credentials: ["CODEX_API_KEY", "OPENAI_API_KEY"],
  credentialsHelp: "Create an API key on platform.openai.com and set it as CODEX_API_KEY.",
  supports: { maxTurns: false, maxCost: false, toolLists: false, reportsCost: false },
  prepare,
  invocation,
  collect,
};
