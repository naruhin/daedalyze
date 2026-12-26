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
import { encodeProjectDir, importTrace, runDetails, traceSources } from "./trace.ts";

/**
 * `claude -p` in a sandbox. The home directory is empty, so only the
 * project's harness loads (no user layer). The working directory is marked
 * trusted in `~/.claude.json`, so the project's permission rules apply.
 * `--strict-mcp-config` ignores `.mcp.json` and the settings: the only MCP
 * servers are the runner's mocks, under the names of the servers they replace.
 */

/** Version the sandbox image installs; verified against this adapter. */
export const CLAUDE_CODE_VERSION = "2.1.358";

function invocation(request: RunRequest, sandbox: SandboxInfo): HeadlessInvocation {
  const mcpServers = Object.fromEntries(
    sandbox.mcp.map((s) => [s.name, { type: "stdio", command: s.command, args: s.args }]),
  );
  const argv = [
    "claude",
    "-p",
    request.prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--session-id",
    request.runId,
    "--max-turns",
    String(request.maxTurns),
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify({ mcpServers }),
  ];
  if (request.model) argv.push("--model", request.model);
  if (request.maxCostUsd !== undefined) argv.push("--max-budget-usd", String(request.maxCostUsd));
  // With a tool list, everything else is refused (no one answers prompts in
  // print mode); without one, the container is the boundary.
  argv.push("--permission-mode", request.allowedTools.length > 0 ? "dontAsk" : "bypassPermissions");
  // Variadic flags last: they would take the arguments that follow them.
  if (request.disallowedTools.length > 0)
    argv.push("--disallowedTools", ...request.disallowedTools);
  if (request.allowedTools.length > 0) argv.push("--allowedTools", ...request.allowedTools);
  return {
    argv,
    env: {
      ...request.env,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_AUTOUPDATER: "1",
    },
    secrets: {
      ANTHROPIC_API_KEY: ["ANTHROPIC_API_KEY"],
      CLAUDE_CODE_OAUTH_TOKEN: ["CLAUDE_CODE_OAUTH_TOKEN"],
    },
    // The repository is trusted, as on the user's machine: without it Claude Code
    // ignores the project's `permissions.allow`. The tool list of the scenario
    // still applies on top.
    homeFiles: {
      ".claude.json": `${JSON.stringify({ projects: { [sandbox.workdir]: { hasTrustDialogAccepted: true } } })}\n`,
    },
    egress: ["api.anthropic.com"],
  };
}

interface ResultLine {
  subtype?: string;
  is_error?: boolean;
  result?: string;
  /** Messages of an error result (`error_during_execution` has no `result`). */
  errors?: unknown[];
  total_cost_usd?: number;
}

function resultLine(stdout: string): ResultLine | undefined {
  let found: ResultLine | undefined;
  for (const line of stdout.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const entry = JSON.parse(line) as { type?: string } & ResultLine;
      if (entry.type === "result") found = entry;
    } catch {
      // A partial line at a kill.
    }
  }
  return found;
}

async function collect(exit: HeadlessExit, request: RunRequest): Promise<RunOutcome> {
  const result = resultLine(exit.stdout);
  const dir = join(exit.home, ".claude", "projects", encodeProjectDir(exit.sandboxWorkdir));
  const sources = await traceSources({ root: exit.workdir }, { from: dir });
  const source = sources.find((s) => s.sessionId === request.runId) ?? sources[0];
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
    : result?.subtype === "error_max_turns"
      ? "max-turns"
      : result?.subtype?.includes("budget")
        ? "budget"
        : result && !result.is_error && result.subtype === "success"
          ? "completed"
          : "error";
  // An error result says what went wrong; stderr only when there is none (its
  // last line is often an unrelated warning).
  const errors = (result?.errors ?? []).filter((e): e is string => typeof e === "string");
  const error =
    status !== "error"
      ? undefined
      : result
        ? (result.result ??
          (errors.length > 0 ? errors.join("; ") : result.subtype) ??
          "error result")
        : exit.stderr.trim().split("\n").at(-1) || `exit code ${exit.exitCode}`;
  const lastMessage = result?.result ?? details?.lastMessage;
  return {
    status,
    events,
    transcript: exit.stdout,
    workdir: exit.sandboxWorkdir,
    ...(details ? { toolInputs: details.toolInputs } : {}),
    ...(lastMessage !== undefined && status !== "error" ? { lastMessage } : {}),
    ...(typeof result?.total_cost_usd === "number" ? { costUsd: result.total_cost_usd } : {}),
    ...(error ? { error: error.slice(0, 500) } : {}),
  };
}

export const headless: HeadlessCli = {
  install: { npm: "@anthropic-ai/claude-code", version: CLAUDE_CODE_VERSION },
  credentials: ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"],
  credentialsHelp:
    "With a Claude subscription, run `claude setup-token` and set its token as CLAUDE_CODE_OAUTH_TOKEN; otherwise set ANTHROPIC_API_KEY.",
  supports: { maxTurns: true, maxCost: true, toolLists: true, reportsCost: true },
  invocation,
  collect,
};
