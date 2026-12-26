/**
 * Hooks in the forms that matter for the hash Codex keeps of a reviewed one.
 * The hashes of the real Codex are in `hook-hashes.json`, written by
 * `scripts/codex-hook-hashes.ts`; `hook-review.test.ts` compares.
 */
const run = (more: object = {}) => ({ type: "command", command: "echo hi", ...more });
const call = (more: object = {}) => ({ type: "mcp_tool", server: "s", tool: "t", ...more });

export const HOOKS: Record<string, { matcher?: string; hooks: object[] }[]> = {
  PreToolUse: [
    { hooks: [run(), run({ timeout: 5 }), run({ timeout: 0 }), run({ async: true })] },
    { matcher: "Bash|Edit", hooks: [run(), run({ statusMessage: "Checks — “style”" })] },
    { matcher: "", hooks: [run()] },
    { matcher: "*", hooks: [run(), { type: "prompt" }, run({ async: false })] },
    { hooks: [run({ additionalContextLimit: 2500 }), run({ additionalContextLimit: 0 })] },
    { hooks: [run({ commandWindows: "dir" }), run({ command_windows: "dir" })] },
    { hooks: [run({ command: 'printf "a\\tb\n\u0001\u007f\u2028😀" </dev/null' })] },
    { hooks: [run({ onFailure: "block" }), run({ includeWorkspaceRoots: true })] },
    { hooks: [run({ onFailure: "continue", includeWorkspaceRoots: false })] },
    { hooks: [run({ unheardOf: 1 })] },
    { hooks: [call(), call({ timeout: 7, statusMessage: "x" })] },
    { hooks: [call({ input: { b: [1, true, "x"], a: { d: -2, c: 1.5 }, é: "", Z: 0 } })] },
    { hooks: [call({ additionalContextLimit: 0 }), call({ additionalContextLimit: 70 })] },
  ],
  Stop: [{ matcher: "x", hooks: [run({ additionalContextLimit: 9 })] }],
  UserPromptSubmit: [{ matcher: "x", hooks: [run({ additionalContextLimit: 9 })] }],
  SessionStart: [{ matcher: "startup", hooks: [run()] }],
  SessionEnd: [{ hooks: [run(), run({ timeout: 2 }), run({ timeout: 60, async: true })] }],
  SubagentStart: [{ matcher: "a", hooks: [run()] }],
  SubagentStop: [{ matcher: "a", hooks: [run()] }],
  PreCompact: [{ matcher: "auto", hooks: [run()] }],
  PostToolUse: [{ matcher: "mcp__.*", hooks: [run({ timeout: 700 })] }],
  PermissionRequest: [{ matcher: "Bash", hooks: [run()] }],
};
