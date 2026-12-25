import { posix } from "node:path";
import {
  asString,
  markNotLoaded,
  nodeId,
  normalizeHookEvent,
  type RepoRef,
  readText,
  walkLinked,
} from "@daedalyze/adapter-kit";
import type { HookEvent, HookHandler, HookNode, Layer } from "@daedalyze/ir";
import { isRecord, type Json, jsonOf, rangeOfJson, type Source, VENDOR } from "./common.ts";
import type { Settings } from "./settings.ts";

/**
 * Hooks of a repository as Copilot CLI finds them (compared with 1.0.129, see
 * `test/reality`): the JSON files in `.github/hooks` of the root, at any depth,
 * and `hooks` of the settings, of Claude Code's too. All of them run.
 * - Entries stand directly under the event, or in groups with a `matcher`, as
 *   in Claude Code. Event names are written `preToolUse` or `PreToolUse`.
 * - A command is `bash`, `powershell`, `command` for both, or `exec` with `args`.
 * - `disableAllHooks` in a file of hooks switches off that file, in the settings all.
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

export async function hooksOf(
  repo: RepoRef,
  layers: readonly Layer[],
  settings: Settings,
): Promise<HookNode[]> {
  const nodes: HookNode[] = [];
  if (layers.includes("project")) {
    for (const base of [HOOK_DIR, ...settings.list("hookDirectories")]) {
      for (const file of await walkLinked(repo.root, base)) {
        const text = file.endsWith(".json") ? await readText(repo.root, file) : null;
        const data = text === null ? null : jsonOf(text);
        if (text === null || data === null) continue;
        const name = file.slice(base.length + 1, -".json".length);
        const found = hooksIn({ file, text, layer: "project" }, data, name);
        if (data.disableAllHooks === true) for (const n of found) markNotLoaded(n, "disabled");
        nodes.push(...found);
      }
    }
  }
  for (const source of settings.files) {
    const claude = source.file.startsWith(".claude/");
    nodes.push(...hooksIn(source, source.data, claude ? "claude-settings" : "settings"));
  }
  if (settings.disableAllHooks) for (const node of nodes) markNotLoaded(node, "disabled");
  const taken = new Set<string>();
  for (const node of nodes) {
    if (taken.has(node.id)) node.id = `${node.id}@${node.source.file}`;
    taken.add(node.id);
  }
  return nodes;
}

function hooksIn(source: Source, data: Json, from: string): HookNode[] {
  if (!isRecord(data.hooks)) return [];
  const nodes: HookNode[] = [];
  for (const [rawEvent, entries] of Object.entries(data.hooks)) {
    if (!Array.isArray(entries)) continue;
    const add = (hook: unknown, matcher: string | undefined, path: (string | number)[]) => {
      const handler = isRecord(hook) ? handlerOf(hook) : null;
      if (!isRecord(hook) || !handler) return;
      const at = path.filter((p) => typeof p === "number").join(".");
      const name = `${rawEvent}:${matcher ?? "*"}:${from}.${at}`;
      nodes.push({
        id: nodeId(VENDOR, "hook", source.layer, name),
        kind: "hook",
        name,
        vendor: VENDOR,
        layer: source.layer,
        source: { file: source.file, range: rangeOfJson(source.text, path) },
        // A hook is never part of the model context.
        load: "never",
        raw: hook,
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
      const path = ["hooks", rawEvent, i];
      if (Array.isArray(entry.hooks))
        entry.hooks.forEach((hook: unknown, k) => {
          add(hook, matcher, [...path, "hooks", k]);
        });
      else add(entry, matcher, path);
    });
  }
  return nodes;
}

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
