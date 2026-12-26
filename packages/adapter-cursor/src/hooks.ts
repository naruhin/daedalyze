import {
  asString,
  isOutsideRepo,
  isRecord,
  type Json,
  type JsonAt,
  join,
  jsonOf,
  makeUnique,
  markNotLoaded,
  nodeId,
  type Place,
  rangeOfJson,
  redactServer,
} from "@daedalyze/adapter-kit";
import type { HookEvent, HookNode, Layer } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";
import type { Plugin } from "./plugins.ts";

/**
 * Hooks as Cursor finds them (documentation of December 2026): `hooks.json` of
 * the organization, `.cursor/hooks.json` of the opened folder and of the home,
 * then `hooks` of the settings of Claude Code there, and those of plugins. All of
 * them run; where their answers differ, the first in this order counts.
 * - The matcher is a regular expression. In `preToolUse` it is tested against the
 *   tool, in `beforeShellExecution` against the command.
 * - Of the events of Claude Code `Notification` and `PermissionRequest` have no
 *   counterpart, so hooks for them never run.
 */
export const HOOK_FILE = ".cursor/hooks.json";
export const CLAUDE_SETTINGS = [
  [".claude/settings.local.json", "local"],
  [".claude/settings.json", "project"],
] as const;
export const MANAGED_FILE = "hooks.json";

const EVENTS: Record<string, HookEvent> = {
  sessionStart: "session-start",
  sessionEnd: "session-end",
  beforeSubmitPrompt: "prompt-submit",
  preToolUse: "pre-tool-use",
  beforeShellExecution: "pre-tool-use",
  beforeMCPExecution: "pre-tool-use",
  beforeReadFile: "pre-tool-use",
  postToolUse: "post-tool-use",
  postToolUseFailure: "post-tool-use",
  afterShellExecution: "post-tool-use",
  afterMCPExecution: "post-tool-use",
  afterFileEdit: "post-tool-use",
  subagentStart: "subagent-start",
  subagentStop: "subagent-stop",
  preCompact: "pre-compact",
  stop: "stop",
  afterAgentResponse: "other",
  afterAgentThought: "other",
  beforeTabFileRead: "other",
  afterTabFileEdit: "other",
  workspaceOpen: "other",
};

/** Events of Claude Code, and what Cursor runs their hooks at. */
const OF_CLAUDE: Record<string, string> = {
  PreToolUse: "preToolUse",
  PostToolUse: "postToolUse",
  UserPromptSubmit: "beforeSubmitPrompt",
  Stop: "stop",
  SubagentStop: "subagentStop",
  SessionStart: "sessionStart",
  SessionEnd: "sessionEnd",
  PreCompact: "preCompact",
};

export async function hooksOf(
  places: { managed: Place | null; repo: Place | null; home: Place | null },
  launch: string,
  options: { local: boolean; plugins: readonly Plugin[] },
): Promise<HookNode[]> {
  const nodes: HookNode[] = [];
  const add = async (place: Place | null, rel: string, layer: Layer | undefined, from: string) => {
    const text = place && (await place.read(rel));
    const data = text ? jsonOf(text) : null;
    if (!place || !text || !data) return;
    const source = { file: place.show(rel), text, layer: layer ?? place.layer };
    nodes.push(...hooksIn({ source, data, path: [] }, from));
  };
  const { managed, repo, home } = places;
  await add(managed, MANAGED_FILE, undefined, "hooks");
  await add(repo, join(launch, HOOK_FILE), undefined, "hooks");
  await add(home, HOOK_FILE, undefined, "hooks");
  for (const [file, layer] of CLAUDE_SETTINGS)
    if (layer === "project" || options.local)
      await add(repo, join(launch, file), layer, "claude-settings");
  await add(home, ".claude/settings.json", undefined, "claude-settings");
  for (const { name, hooks } of options.plugins)
    for (const at of hooks) nodes.push(...hooksIn(at, name));
  makeUnique(nodes);
  return nodes;
}

function hooksIn({ source, data, path }: JsonAt, from: string): HookNode[] {
  if (!isRecord(data.hooks)) return [];
  const nodes: HookNode[] = [];
  for (const [rawEvent, entries] of Object.entries(data.hooks)) {
    if (!Array.isArray(entries)) continue;
    const add = (hook: unknown, matcher: string | undefined, at: (string | number)[]) => {
      if (!isRecord(hook)) return;
      const command = asString(hook.command);
      if (hook.type !== "prompt" && !command) return;
      const numbers = at.filter((part) => typeof part === "number").join(".");
      const name = `${rawEvent}:${matcher || "*"}:${from}.${numbers}`;
      const node: HookNode = {
        id: nodeId(VENDOR, "hook", source.layer, name),
        kind: "hook",
        name,
        vendor: VENDOR,
        layer: source.layer,
        source: {
          file: source.file,
          range: rangeOfJson(source.text, [...path, "hooks", rawEvent, ...at]),
        },
        // A hook is never part of the model context.
        load: "never",
        raw: isOutsideRepo(source.file) ? redacted(hook) : hook,
        event: EVENTS[OF_CLAUDE[rawEvent] ?? rawEvent] ?? "other",
        rawEvent,
        ...(matcher === undefined ? {} : { matcher }),
        handler:
          command && hook.type !== "prompt" ? { type: "command", command } : { type: "opaque" },
        ext: { plainOutput: "ignored" },
      };
      if (!EVENTS[OF_CLAUDE[rawEvent] ?? rawEvent]) markNotLoaded(node, "unknown-event");
      nodes.push(node);
    };
    entries.forEach((entry: unknown, i) => {
      if (!isRecord(entry)) return;
      const matcher = typeof entry.matcher === "string" ? entry.matcher : undefined;
      if (Array.isArray(entry.hooks))
        entry.hooks.forEach((hook: unknown, k) => {
          add(hook, matcher, [i, "hooks", k]);
        });
      else add(entry, matcher, [i]);
    });
  }
  return nodes;
}

/** Files outside the repository may hold keys. */
const redacted = ({ env, headers, ...hook }: Json): Json => ({
  ...hook,
  ...redactServer({ env, headers }),
});
