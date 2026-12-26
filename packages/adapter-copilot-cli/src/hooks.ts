import { posix } from "node:path";
import type { Place } from "@daedalyze/adapter-kit";
import {
  asString,
  type HookRuns,
  isOutsideRepo,
  markNotLoaded,
  nodeId,
  normalizeHookEvent,
  redactServer,
} from "@daedalyze/adapter-kit";
import type { HookEvent, HookHandler, HookNode } from "@daedalyze/ir";
import {
  isRecord,
  type Json,
  type JsonAt,
  jsonOf,
  makeUnique,
  opened,
  rangeOfJson,
  VENDOR,
} from "./common.ts";
import type { Plugin } from "./plugins.ts";
import type { Policy } from "./policy.ts";
import type { Settings } from "./settings.ts";

/**
 * Hooks of a repository as Copilot CLI finds them (compared with 1.0.129, see
 * `test/reality`): the JSON files in `.github/hooks` of the root, at any depth,
 * and `hooks` of the settings, of Claude Code's too; the same in `~/.copilot`
 * (`hooks/` and `settings.json`), those of plugins, and `policy.d/*.json` of the
 * organization. All of them run.
 * - Entries stand directly under the event, or in groups with a `matcher`, as
 *   in Claude Code. Event names are written `preToolUse` or `PreToolUse`.
 * - A command is `bash`, `powershell`, `command` for both, or `exec` with `args`.
 * - `disableAllHooks` in a file of hooks switches off that file, in the settings
 *   of the repository all but those of the organization.
 * - Of what a hook prints only `additionalContext` in JSON reaches the model.
 */
export const HOOK_DIR = ".github/hooks";

const EVENTS: Record<string, HookEvent> = {
  sessionStart: "session-start",
  sessionEnd: "session-end",
  userPromptSubmitted: "prompt-submit",
  preToolUse: "pre-tool-use",
  postToolUse: "post-tool-use",
  subagentStart: "subagent-start",
  subagentStop: "subagent-stop",
  agentStop: "stop",
  preCompact: "pre-compact",
  notification: "notification",
};

/** Names Claude Code has for tools of Copilot. */
const CLAUDE_TOOLS: Record<string, readonly string[]> = {
  bash: ["Bash"],
  powershell: ["Bash"],
  view: ["Read"],
  create: ["Write"],
  edit: ["Edit"],
  str_replace_editor: ["Edit"],
  apply_patch: ["Edit"],
  grep: ["Grep"],
  rg: ["Grep"],
  glob: ["Glob"],
  web_fetch: ["WebFetch"],
  web_search: ["WebSearch"],
  ask_user: ["AskUserQuestion"],
  update_todo: ["TodoWrite"],
  task: ["Agent", "Task"],
};

/**
 * The logs have a line per event, whatever hooks it has. They call it by its
 * own name, a file of hooks may use that of Claude Code. Matchers may name the
 * tools of Claude Code only in two events, and only under Claude Code's name.
 */
export const HOOK_RUNS: HookRuns = {
  events: {
    SessionStart: "sessionStart",
    SessionEnd: "sessionEnd",
    UserPromptSubmit: "userPromptSubmitted",
    PreToolUse: "preToolUse",
    PostToolUse: "postToolUse",
    PostToolUseFailure: "postToolUseFailure",
    PermissionRequest: "permissionRequest",
    SubagentStart: "subagentStart",
    SubagentStop: "subagentStop",
    Stop: "agentStop",
    PreCompact: "preCompact",
    ErrorOccurred: "errorOccurred",
    Notification: "notification",
  },
  tools: { PreToolUse: CLAUDE_TOOLS, PermissionRequest: CLAUDE_TOOLS },
};

export async function hooksOf(
  places: { repo: Place | null; home: Place | null; policies: readonly Place[] },
  settings: Settings,
  plugins: readonly Plugin[],
  policy: Policy,
): Promise<HookNode[]> {
  const nodes: HookNode[] = [];
  const add = (at: JsonAt, from: string): HookNode[] => {
    const found = hooksIn(opened(at, "hooks"), from);
    if (at.data.disableAllHooks === true) for (const n of found) markNotLoaded(n, "disabled");
    nodes.push(...found);
    return found;
  };
  const addDir = async (place: Place, dir: string, deep = true) => {
    for (const rel of await place.files(dir)) {
      const name = rel.slice(dir.length + 1);
      if (!name.endsWith(".json") || (!deep && name.includes("/"))) continue;
      const text = await place.read(rel);
      const data = text === null ? null : jsonOf(text);
      if (text === null || !isRecord(data?.hooks)) continue;
      const source = { file: place.show(rel), text, layer: place.layer };
      add({ source, data, path: [] }, name.slice(0, -".json".length));
    }
  };
  for (const place of places.policies) await addDir(place, "policy.d", false);
  if (places.home) await addDir(places.home, ".copilot/hooks");
  if (places.repo)
    for (const dir of [HOOK_DIR, ...settings.repo("hookDirectories")])
      await addDir(places.repo, dir);
  for (const source of settings.files) {
    // The organization has a directory for them.
    if (source.layer === "managed" || !isRecord(source.data.hooks)) continue;
    const from = source.file.startsWith(".claude/") ? "claude-settings" : "settings";
    // `disableAllHooks` of settings is no matter of this one file.
    nodes.push(...hooksIn({ source, data: source.data.hooks, path: ["hooks"] }, from));
  }
  const required = new Set<HookNode>();
  for (const { name, hooks, managed } of plugins)
    for (const at of hooks) for (const node of add(at, name)) if (managed) required.add(node);

  for (const node of nodes) {
    if (node.layer === "managed" || node.ext?.notLoaded) continue;
    if (settings.disableAllHooks) markNotLoaded(node, "disabled");
    else if (policy.managedHooksOnly && !required.has(node))
      markNotLoaded(node, "managed-hooks-only");
    else policy.blocks(node, "hooks");
  }
  makeUnique(nodes);
  return nodes;
}

function hooksIn({ source, data, path: base }: JsonAt, from: string): HookNode[] {
  const nodes: HookNode[] = [];
  for (const [rawEvent, entries] of Object.entries(data)) {
    if (!Array.isArray(entries)) continue;
    const add = (hook: unknown, matcher: string | undefined, at: (string | number)[]) => {
      const handler = isRecord(hook) ? handlerOf(hook) : null;
      if (!isRecord(hook) || !handler) return;
      const name = `${rawEvent}:${matcher ?? "*"}:${from}.${at.filter((p) => typeof p === "number").join(".")}`;
      nodes.push({
        id: nodeId(VENDOR, "hook", source.layer, name),
        kind: "hook",
        name,
        vendor: VENDOR,
        layer: source.layer,
        source: {
          file: source.file,
          range: rangeOfJson(source.text, [...base, rawEvent, ...at]),
        },
        // A hook is never part of the model context.
        load: "never",
        raw: isOutsideRepo(source.file) ? redacted(hook) : hook,
        event: EVENTS[rawEvent] ?? normalizeHookEvent(rawEvent),
        rawEvent,
        ...(matcher === undefined ? {} : { matcher }),
        handler,
        ext: { plainOutput: "ignored" },
      });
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

/** Files outside the repository may hold keys in `env` and `headers`. */
const redacted = ({ env, headers, ...hook }: Json): Json => ({
  ...hook,
  ...redactServer({ env, headers }),
});

/** What it runs, for Unix where there is a choice; null for an entry that is not valid. */
function handlerOf(hook: Json): HookHandler | null {
  if (hook.type === "http" || hook.type === "prompt") return { type: "opaque" };
  if (hook.type !== undefined && hook.type !== "command") return null;
  const exec = asString(hook.exec);
  const args = Array.isArray(hook.args) ? hook.args.map(String) : [];
  const command =
    asString(hook.bash) ??
    asString(hook.command) ??
    (exec ? [exec, ...args].join(" ") : asString(hook.powershell));
  return command ? { type: "command", command } : null;
}

/** An `exec` is started without a shell; PowerShell lines are not taken apart. */
export function hookWords({ raw }: HookNode): string[] | undefined {
  const hook = raw as Json;
  if (asString(hook.bash) ?? asString(hook.command)) return undefined;
  if (typeof hook.exec !== "string") return [];
  return [hook.exec, ...(Array.isArray(hook.args) ? hook.args.map(String) : [])];
}

/** Commands start in the root of the repository, or in `cwd` below it. */
export function hookDirs({ raw }: HookNode): string[] {
  const cwd = asString((raw as Json).cwd);
  return [cwd ? posix.join(".", cwd) : ""];
}
