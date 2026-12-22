import type { HeadlessModel, HostCommand, ModelCall, ModelReply } from "@daedalyze/adapter-kit";

/**
 * `claude -p` on the host as a plain model, with the user's own login. The
 * prompt goes through standard input; the system prompt replaces Claude
 * Code's own. Built-in tools, MCP servers, slash commands and the session
 * file are off; the runner starts it in an empty directory, so no project
 * settings, hooks or CLAUDE.md load. With an API key in the environment it
 * also runs `--bare`, which skips the user's hooks and CLAUDE.md; a
 * subscription login needs the keychain, which `--bare` does not read.
 */

/** Pinned judge and generation model; change it on purpose, verdicts drift with it. */
export const CLAUDE_MODEL = "claude-opus-5-5";

function command(
  call: ModelCall,
  hostEnv: Readonly<Record<string, string | undefined>>,
): HostCommand {
  const args = ["-p", "--output-format", "json", "--model", call.model];
  if (hostEnv.ANTHROPIC_API_KEY) args.push("--bare");
  args.push(
    "--system-prompt",
    call.system,
    "--strict-mcp-config",
    "--no-session-persistence",
    "--disable-slash-commands",
  );
  if (call.effort) args.push("--effort", call.effort);
  if (call.maxCostUsd !== undefined) args.push("--max-budget-usd", String(call.maxCostUsd));
  // Variadic, so last; an empty list turns every built-in tool off.
  args.push("--tools", "");
  return {
    command: "claude",
    args,
    stdin: call.prompt,
    env: { CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
  };
}

/** The single `result` object of `--output-format json`. */
function parse(exit: { code: number | null; stdout: string; stderr: string }): ModelReply {
  let result: Record<string, unknown> | undefined;
  try {
    const value = JSON.parse(exit.stdout.trim()) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      result = value as Record<string, unknown>;
    }
  } catch {
    // Not JSON: the CLI failed before it could answer.
  }
  if (result?.type !== "result") {
    const why = (exit.stderr.trim() || exit.stdout.trim()).split("\n").slice(-3).join(" ");
    throw new Error(
      `claude exited with ${exit.code ?? "a signal"}: ${why.slice(0, 300) || "no output"}`,
    );
  }
  const costUsd = typeof result.total_cost_usd === "number" ? result.total_cost_usd : undefined;
  if (
    result.is_error === true ||
    result.subtype !== "success" ||
    typeof result.result !== "string"
  ) {
    const why = typeof result.result === "string" ? result.result : String(result.subtype);
    const error = new Error(`claude: ${why.slice(0, 300)}`);
    if (costUsd !== undefined) Object.assign(error, { costUsd });
    throw error;
  }
  return { text: result.result, ...(costUsd !== undefined ? { costUsd } : {}) };
}

export const model: HeadlessModel = { defaultModel: CLAUDE_MODEL, command, parse };
