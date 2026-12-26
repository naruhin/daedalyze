import {
  type Addition,
  addToJson,
  type CreateRun,
  hookEventName,
  launchDirOf,
  mcpServersEntry,
  type RepoRef,
  type RunFacts,
  readText,
} from "@daedalyze/adapter-kit";
import { isRecord, join, jsonOf } from "./common.ts";
import { HOOK_DIR, HOOK_RUNS } from "./hooks.ts";
import { SERVER_FILES } from "./servers.ts";

/**
 * New hooks and MCP servers, after the documentation of December 2026 and
 * `test/reality`: hooks in a file of `.github/hooks`, under the event names of
 * Claude Code: with them a matcher may name its tools, and a script gets the same
 * input from both. Servers in the file that counts in the launch directory.
 */
const FILE = `${HOOK_DIR}/hooks.json`;

/** Names of Claude Code and the vendor's own for the same events. */
const OWN: Record<string, string> = {
  ...HOOK_RUNS.events,
  UserPromptTransformed: "userPromptTransformed",
};
const WITH_MATCHER = new Set([
  "notification",
  "permissionRequest",
  "postToolUse",
  "preCompact",
  "preToolUse",
  "subagentStart",
]);

const TOOLS = [
  ...["bash", "powershell", "view", "edit", "create", "apply_patch", "str_replace_editor"],
  ...["grep", "rg", "glob", "task", "skill", "web_fetch", "web_search", "ask_user"],
  "update_todo",
];

export const runs: RunFacts = {
  hookTools: (event) => {
    const names = HOOK_RUNS.tools?.[event];
    return names ? Object.values(names).flat() : TOOLS;
  },
  rights: {
    hook: "It runs under the same rules as the shell commands of the agent: without a sandbox with all rights of your account. Copilot CLI does not ask before a run, and starts it only in a folder you trust.",
    program:
      "Copilot CLI starts it only in a folder you trust. Its documentation names no sandbox for servers, so count on all rights of your account.",
    address:
      "What its tools are called with is sent to this address. Copilot CLI uses it only in a folder you trust.",
  },
};

export async function add(op: CreateRun, repo: RepoRef): Promise<Addition | { cannot: string }> {
  if (op.layer === "local") return { cannot: "Copilot CLI has no local layer for it" };
  if (op.kind === "hook") {
    const event = hookEventName(op.event);
    const own = OWN[event] ?? (Object.values(OWN).includes(event) ? event : undefined);
    if (own === undefined) return { cannot: `Copilot CLI has no event ${op.event}` };
    if (op.matcher !== undefined && !WITH_MATCHER.has(own))
      return { cannot: `Copilot CLI ignores a matcher at ${event}` };
    const matcher = op.matcher === undefined ? {} : { matcher: op.matcher };
    const hook = { type: "command", command: op.command };
    // Groups as in Claude Code belong to its event names.
    const entry = own === event ? { ...matcher, ...hook } : { ...matcher, hooks: [hook] };
    return {
      file: FILE,
      edit: (text) =>
        addToJson(text, ["hooks", event], entry, { append: true, start: { version: 1 } }),
    };
  }
  const launch = launchDirOf(repo);
  // Of the two files in a directory only the first counts.
  let file = join(launch, SERVER_FILES[1]);
  let text: string | null = null;
  for (const name of SERVER_FILES) {
    text = await readText(repo.root, join(launch, name));
    if (text === null) continue;
    file = join(launch, name);
    break;
  }
  const data = text === null ? null : jsonOf(text);
  const flat = data !== null && Object.keys(data).length > 0 && !isRecord(data.mcpServers);
  const entry = mcpServersEntry(op.server);
  return {
    file,
    edit: (before) => addToJson(before, flat ? [op.name] : ["mcpServers", op.name], entry),
  };
}
