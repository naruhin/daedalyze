import type { HookEvent, HookHandler, HookNode, Layer } from "@daedalyze/ir";
import { nodeId } from "./ids.ts";

const EVENTS: Record<string, HookEvent> = {
  SessionStart: "session-start",
  SessionEnd: "session-end",
  UserPromptSubmit: "prompt-submit",
  PreToolUse: "pre-tool-use",
  PostToolUse: "post-tool-use",
  SubagentStart: "subagent-start",
  SubagentStop: "subagent-stop",
  Stop: "stop",
  PreCompact: "pre-compact",
  Notification: "notification",
};

/** Maps a vendor event name to the common one; unknown names become `other`. */
export function normalizeHookEvent(rawEvent: string): HookEvent {
  return EVENTS[rawEvent] ?? "other";
}

/**
 * The name Claude Code gave an event, which Codex shares: `PreToolUse` for
 * `pre-tool-use`. A name that is no common one stays as it is.
 */
export const hookEventName = (event: string): string =>
  Object.entries(EVENTS).find(([, common]) => common === event)?.[0] ?? event;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toHandler(raw: Record<string, unknown>): HookHandler {
  if (raw.type === "command" && typeof raw.command === "string") {
    return { type: "command", command: raw.command };
  }
  return { type: "opaque" };
}

export interface DeclarativeHooksInput {
  vendor: string;
  layer: Layer;
  file: string;
  /** The `{ EventName: [{ matcher?, hooks: [{ type, command }] }] }` map. */
  events: unknown;
  /** Line range of the hook at `events[event][group].hooks[index]`. */
  rangeOf: (event: string, group: number, index: number) => [number, number];
}

/**
 * Builds hook nodes from the declarative event map that Claude Code uses in
 * `settings.json` and that Codex documents as the shared structure of
 * `hooks.json` and the inline `[hooks]` tables.
 */
export function hooksFromEventMap(input: DeclarativeHooksInput): HookNode[] {
  if (!isRecord(input.events)) return [];
  const nodes: HookNode[] = [];

  for (const rawEvent of Object.keys(input.events).sort()) {
    const groups = input.events[rawEvent];
    if (!Array.isArray(groups)) continue;

    groups.forEach((group, groupIndex) => {
      if (!isRecord(group) || !Array.isArray(group.hooks)) return;
      const matcher = typeof group.matcher === "string" ? group.matcher : undefined;

      group.hooks.forEach((hook, hookIndex) => {
        if (!isRecord(hook)) return;
        const name = `${rawEvent}:${matcher ?? "*"}:${groupIndex}.${hookIndex}`;
        nodes.push({
          id: nodeId(input.vendor, "hook", input.layer, name),
          kind: "hook",
          name,
          vendor: input.vendor,
          layer: input.layer,
          source: { file: input.file, range: input.rangeOf(rawEvent, groupIndex, hookIndex) },
          // A hook is never part of the model context.
          load: "never",
          raw: hook,
          event: normalizeHookEvent(rawEvent),
          rawEvent,
          ...(matcher === undefined ? {} : { matcher }),
          handler: toHandler(hook),
        });
      });
    });
  }
  return nodes;
}
