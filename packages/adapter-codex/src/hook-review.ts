import { createHash } from "node:crypto";
import { isRecord } from "@daedalyze/adapter-kit";

/**
 * Whether the user has let Codex run a hook. Codex runs one of the user, of a
 * project or of a plugin only after a review with `/hooks`, which leaves a
 * hash of it in `[hooks.state."<key>"]` of the user's config. The hash is made
 * as in `codex-rs/hooks/src/engine/discovery.rs` and compared with `codex
 * app-server` (`hooks/list`) of 0.166 and 0.180, see `test/reality`.
 *
 * - `given`: Codex runs it as it is now.
 * - `missing`: it waits for the first review.
 * - `changed`: it was reviewed, but is another one now, and waits again.
 * - `unknown`: the user's config was not read, or it does not settle it. For a hook of a
 *   plugin Codex also compares the files of the plugin, which is not done here.
 */
export type Approval = "given" | "missing" | "changed" | "unknown";

/** What a session of Codex names an event in keys and hashes: `pre_tool_use`. */
export const eventLabel = (rawEvent: string): string =>
  rawEvent.replace(/(?<=[a-z])(?=[A-Z])/g, "_").toLowerCase();

/** Events without a matcher: one that is written there does not count. */
const NO_MATCHER = new Set([
  "PreModelRequest",
  "PostModelRequest",
  "UserPromptSubmit",
  "Stop",
  "Interrupt",
]);
/** They end with the session, so they get at most three seconds. */
const SHORT = new Set(["SessionEnd", "Interrupt"]);
/** Only these can add to the context. */
const WITH_CONTEXT = new Set([
  "PreToolUse",
  "PostToolUse",
  "SessionStart",
  "UserPromptSubmit",
  "SubagentStart",
]);
const DEFAULT_CONTEXT = 2500;
const MAX_MCP_CONTEXT = 10_000;

type Json = Record<string, unknown>;

export interface DeclaredHook {
  rawEvent: string;
  matcher?: string;
  /** The entry of the hook as it is written. */
  raw: unknown;
}

const isText = (value: unknown): value is string => typeof value === "string";
const isFlag = (value: unknown): value is boolean => typeof value === "boolean";
const isCount = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 0;

/** Keys of a hook with the check of their type; Codex drops a file with another type. */
const SHARED: Record<string, (value: unknown) => boolean> = {
  type: isText,
  timeout: isCount,
  statusMessage: isText,
  additionalContextLimit: isCount,
  onFailure: isText,
  includeWorkspaceRoots: isFlag,
};
const KEYS: Record<string, Record<string, (value: unknown) => boolean>> = {
  command: {
    ...SHARED,
    command: isText,
    commandWindows: isText,
    command_windows: isText,
    async: isFlag,
  },
  mcp_tool: { ...SHARED, server: isText, tool: isText, input: isRecord },
};

/** Codex keeps the numbers of an MCP input as they are written, in a wrapper that enters the hash. */
function wrapped(value: unknown): unknown {
  if (typeof value === "number") return { "$serde_json::private::Number": String(value) };
  if (Array.isArray(value)) return value.map(wrapped);
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, wrapped(item)]));
}

/** Whether every number in it can be written in one way only. */
const isPlain = (value: unknown): boolean =>
  typeof value === "number"
    ? Number.isSafeInteger(value)
    : typeof value !== "object" || value === null || Object.values(value).every(isPlain);

/** JSON as serde writes it with sorted keys. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .filter((key) => value[key] !== undefined)
      // By code points, as Rust compares strings.
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
      .map((key) => [key, sorted(value[key])]),
  );
}

/**
 * The hashes under which Codex may have noted the hook, the newest form first:
 * later versions know more keys. `sure`: every key is known, so another hash
 * means another hook. Undefined for what Codex does not run at all.
 */
export function reviewHashes(
  { rawEvent, matcher, raw }: DeclaredHook,
  platform: NodeJS.Platform = process.platform,
): { hashes: string[]; sure: boolean } | undefined {
  const keys = isRecord(raw) && isText(raw.type) ? KEYS[raw.type] : undefined;
  if (!isRecord(raw) || !keys) return undefined;
  const known = Object.entries(raw).filter(([key]) => Object.hasOwn(keys, key));
  if (known.some(([key, value]) => !keys[key]?.(value))) return undefined;

  const isMcp = raw.type === "mcp_tool";
  const timeout = raw.timeout as number | undefined;
  const written = raw.additionalContextLimit as number | undefined;
  const limit = (max?: number) => {
    if (written === undefined || !WITH_CONTEXT.has(rawEvent)) return undefined;
    const value = max !== undefined && (written < 1 || written > max) ? max : written;
    return value === DEFAULT_CONTEXT ? undefined : value;
  };
  const own: Json = isMcp
    ? { server: raw.server, tool: raw.tool, input: wrapped(raw.input ?? {}) }
    : {
        command:
          (platform === "win32" ? (raw.commandWindows ?? raw.command_windows) : undefined) ??
          raw.command,
        async: raw.async ?? false,
      };
  const old: Json = {
    type: raw.type,
    ...own,
    timeout: SHORT.has(rawEvent)
      ? Math.min(Math.max(timeout ?? 1, 1), 3)
      : Math.max(timeout ?? 600, 1),
    statusMessage: raw.statusMessage,
    ...(isMcp ? {} : { additionalContextLimit: limit() }),
  };
  const now: Json = {
    ...old,
    ...(isMcp ? { additionalContextLimit: limit(MAX_MCP_CONTEXT) } : {}),
    onFailure: raw.onFailure,
    includeWorkspaceRoots: raw.includeWorkspaceRoots === true ? true : undefined,
  };
  const hashes = [now, old].map((handler) => {
    const identity = {
      event_name: eventLabel(rawEvent),
      matcher: NO_MATCHER.has(rawEvent) ? undefined : matcher,
      hooks: [handler],
    };
    const text = JSON.stringify(sorted(identity));
    return `sha256:${createHash("sha256").update(text).digest("hex")}`;
  });
  const sure = known.length === Object.keys(raw).length && isPlain(raw.input);
  return { hashes: [...new Set(hashes)], sure };
}

/** `state`: the entry of the hook in `[hooks.state]`, if there is one. */
export function approvalOf(hook: DeclaredHook, state: unknown): Approval | undefined {
  const found = reviewHashes(hook);
  if (!found) return undefined;
  const trusted = isRecord(state) ? state.trusted_hash : undefined;
  if (!isText(trusted)) return "missing";
  if (found.hashes.includes(trusted)) return "given";
  return found.sure ? "changed" : "unknown";
}
