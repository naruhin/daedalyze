import {
  type Addition,
  addToJson,
  type CreateRun,
  hookEventName,
  launchDirOf,
  mcpServersEntry,
  type RepoRef,
  type RunFacts,
} from "@daedalyze/adapter-kit";

/**
 * New hooks and MCP servers, after the documentation of December 2026: hooks in
 * `settings.json` or `settings.local.json` of the launch directory, servers in its
 * `.mcp.json`. Local servers are kept in the home directory, which is not written.
 */

const TOOL_EVENTS = [
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "PermissionRequest",
  "PermissionDenied",
];
/** Events whose hooks can be limited by a matcher. */
const WITH_MATCHER = new Set([
  ...TOOL_EVENTS,
  "SessionStart",
  "SessionEnd",
  "Setup",
  "Notification",
  "SubagentStart",
  "SubagentStop",
  "PreCompact",
  "PostCompact",
  "PreModelSwitch",
  "PostModelSwitch",
  "ConfigChange",
  "DirectoryAdded",
  "FileChanged",
  "StopFailure",
  "Interrupt",
  "InstructionsLoaded",
  "UserPromptExpansion",
  "PreSkillShellCommand",
  "Elicitation",
  "ElicitationResult",
]);
const EVENTS = new Set([
  ...WITH_MATCHER,
  "CwdChanged",
  "UserPromptSubmit",
  "PostToolBatch",
  "Stop",
  "TeammateIdle",
  "TaskCreated",
  "TaskCompleted",
  "WorktreeCreate",
  "WorktreeRemove",
  "MessageDisplay",
]);

/** Claude Code skips servers of these names. */
const RESERVED = new Set(["workspace", "claude-in-chrome", "computer-use"]);

export const runs: RunFacts = {
  hookTools: () => [
    ...["Bash", "PowerShell", "Read", "Edit", "Write", "MultiEdit", "NotebookEdit", "Grep"],
    ...["Glob", "Agent", "Task", "Skill", "WebFetch", "WebSearch", "TodoWrite"],
    ...["AskUserQuestion", "ExitPlanMode"],
  ],
  rights: {
    hook: "It has all rights of your account, and Claude Code does not ask before a run. It starts only in a folder you trust; claude -p takes every folder as trusted.",
    program:
      "It has all rights of your account. Claude Code asks once whether to use a server of a repository; claude -p does not ask.",
    address:
      "What its tools are called with is sent to this address. Claude Code asks once whether to use a server of a repository; claude -p does not ask.",
  },
};

export function add(op: CreateRun, repo: RepoRef): Addition | { cannot: string } {
  const launch = launchDirOf(repo);
  const inLaunch = (file: string) => (launch === "" ? file : `${launch}/${file}`);
  if (op.kind === "hook") {
    const event = hookEventName(op.event);
    if (!EVENTS.has(event)) return { cannot: `Claude Code has no event ${op.event}` };
    if (op.matcher !== undefined && !WITH_MATCHER.has(event))
      return { cannot: `Claude Code ignores a matcher at ${event}` };
    const group = {
      ...(op.matcher === undefined ? {} : { matcher: op.matcher }),
      hooks: [{ type: "command", command: op.command }],
    };
    return {
      file: inLaunch(`.claude/settings${op.layer === "local" ? ".local" : ""}.json`),
      edit: (text) => addToJson(text, ["hooks", event], group, { append: true }),
    };
  }
  if (op.layer === "local")
    return {
      cannot:
        "Claude Code keeps local servers in your home directory; add it there with `claude mcp add`",
    };
  if (RESERVED.has(op.name)) return { cannot: "Claude Code keeps this name for itself" };
  const entry = mcpServersEntry(op.server);
  return {
    file: inLaunch(".mcp.json"),
    edit: (text) => addToJson(text, ["mcpServers", op.name], entry),
  };
}
