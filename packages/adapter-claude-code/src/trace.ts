import { readdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, posix, resolve } from "node:path";
import {
  asObject,
  digestOf,
  firstJsonLine,
  homeDirOf,
  isPathUnder,
  type JsonLine,
  type MinedPrompt,
  type RepoRef,
  type RunName,
  readJsonLines,
  shellReadPaths,
  type TraceSource,
  type TraceSourceOptions,
  utf8Size,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";

/**
 * Import of Claude Code session transcripts.
 *
 * Claude Code writes one JSONL file per session to
 * `~/.claude/projects/<encoded cwd>/<session id>.jsonl`; subagents write
 * `<session id>/subagents/agent-<id>.jsonl` (older builds: `agent-<id>.jsonl`
 * next to the session, or `isSidechain` lines inside it). The format is
 * internal to Claude Code and changes between versions, so the parser ignores
 * line types and fields it does not know.
 *
 * Privacy: prompts, tool inputs and tool results are reduced to sizes and
 * SHA-256 digests here. Only file paths of file tools, tool and skill names,
 * hook commands (as configured) and API error messages are kept.
 */

const VENDOR = "claude-code";
export const MAIN = "main";

/** Claude Code turns every character other than a letter or digit into `-`. */
export const encodeProjectDir = (path: string): string => path.replace(/[^a-zA-Z0-9]/g, "-");

/** User lines produced by the harness, not typed by the user. */
const HARNESS_TEXT =
  /^\s*(?:<local-command-|<bash-input>|<bash-stdout>|<bash-stderr>|<task-notification>|<teammate-message|<system-reminder>|\[Request interrupted by user)/;

const AGENT_TOOLS = new Set(["Task", "Agent"]);
const REJECTED = /^The user doesn't want to proceed with this tool use/;

/**
 * Hook lines of recent builds. A run is one execution of one hook command; a
 * companion follows its run with what the hook returned (context, a message,
 * `continue: false`); a consequence records what a decision did. Only runs
 * are counted.
 */
const HOOK_RUNS = new Set([
  "hook_success",
  "hook_non_blocking_error",
  "hook_blocking_error",
  "hook_cancelled",
  "hook_error_during_execution",
  "async_hook_response",
]);
/** Companions written after their run, with the decision they stand for. */
const HOOK_COMPANIONS: Record<string, "none" | "modify"> = {
  hook_additional_context: "modify",
  hook_system_message: "none",
};
/**
 * `continue: false` is written before the run line of its hook, and for
 * PostToolUse instead of it: it opens a run that the next run line completes.
 */
const HOOK_STOPS = "hook_stopped_continuation";
const HOOK_CONSEQUENCES = new Set(["hook_permission_decision", "hook_deferred_tool"]);
/** Companions of these events carry a call id of their own, not the run's. */
const OWN_CALL_ID = new Set(["SessionStart", "UserPromptSubmit", "Setup", "SubagentStart"]);
/** A PreToolUse hook that exits with 2 leaves only the denied tool result. */
const PRE_TOOL_BLOCK = /^PreToolUse:(\S+) hook error: \[(.+?)\]: /;
/** A Stop hook that exits with 2 leaves a meta user line per blocking hook. */
const STOP_FEEDBACK = /^Stop hook feedback:\n/;
/** Stop and SubagentStop share the summary and the feedback text, which do not say which ran. */
const STOP_EVENTS = new Set(["Stop", "SubagentStop"]);
// biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI escape codes of 1.0.x lines
const ANSI = /\u001b\[[0-9;]*m/g;
/** 1.0.x: one "Running Event:Tool..." line per event, then one result line per hook. */
const LEGACY_RUNNING = /^Running (\w+)(?::([^.\s]+))?\.\.\./;
const LEGACY_RESULT =
  /^(\w+(?::\S+)?) \[(.+)\] (completed successfully|failed with non-blocking status code (\d+)|failed to run|cancelled|JSON validation failed)/;
type HookDecision = "none" | "modify" | "block";
interface HookRunInput {
  rawEvent: string;
  hookName?: string;
  command?: string;
  decision: HookDecision;
  exitCode?: number;
  durationMs?: number;
  callId?: string;
}

type Json = Record<string, unknown>;
const obj = asObject;
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;
const int = (value: unknown): number | undefined => {
  const n = num(value);
  return n === undefined ? undefined : Math.max(0, Math.round(n));
};
const bytes = utf8Size;
const digest = digestOf;

/** Text size of message content: a string or a list of blocks; images count as 0. */
function contentBytes(content: unknown): number {
  if (typeof content === "string") return bytes(content);
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const block of content) {
    const b = obj(block);
    if (!b) continue;
    if (typeof b.text === "string") total += bytes(b.text);
    else if (b.type === "tool_result") total += contentBytes(b.content);
  }
  return total;
}

function firstText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  for (const block of content) {
    const text = str(obj(block)?.text);
    if (text !== undefined) return text;
  }
  return "";
}

/**
 * What the user typed: the text blocks of the message; for a command, the
 * command line rebuilt from its tags (`/review src/api`).
 */
function promptText(content: unknown, command: string | undefined): string {
  const blocks =
    typeof content === "string"
      ? [content]
      : Array.isArray(content)
        ? content.map((b) => str(obj(b)?.text)).filter((t): t is string => t !== undefined)
        : [];
  const text = blocks.join("\n");
  if (!command) return text;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim();
  return args ? `/${command} ${args}` : `/${command}`;
}

/** Files a file tool touches. Search tools take directories and are left out. */
function toolPaths(input: Json | undefined): string[] | undefined {
  if (!input) return undefined;
  const paths = [str(input.file_path), str(input.notebook_path)].filter(
    (p): p is string => p !== undefined,
  );
  return paths.length > 0 ? paths : undefined;
}

/**
 * Files a shell command prints, absolute where the log says from where. Git Bash
 * writes `C:/x` as `/c/x`; the other paths of the log do not.
 */
function shellPaths(input: Json | undefined, cwd: string | undefined): string[] | undefined {
  const paths = shellReadPaths(str(input?.command) ?? "").map((written) => {
    const path = written.replace(/\\/g, "/");
    if (/^(?:~|[A-Za-z]:)\//.test(path) || !cwd) return path;
    if (!path.startsWith("/")) return posix.join(cwd.replace(/\\/g, "/"), path);
    const drive = /^[A-Za-z]:/.test(cwd) && /^\/([A-Za-z])\/(.*)$/.exec(path);
    return drive ? `${drive[1]?.toUpperCase()}:/${drive[2]}` : path;
  });
  return paths.length > 0 ? [...new Set(paths)] : undefined;
}

/** `mcp__<server>__<tool>`; plugin servers are `mcp__plugin_<plugin>_<server>__<tool>`. */
export function parseMcpTool(name: string): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice(5);
  const cut = rest.lastIndexOf("__");
  if (cut <= 0) return null;
  return { server: rest.slice(0, cut), tool: rest.slice(cut + 2) };
}

type Line = JsonLine;
const readLines = readJsonLines;

/** First chained line: sessionId, cwd, version, gitBranch. */
const sessionHeader = (file: string) =>
  firstJsonLine(
    file,
    (entry) => typeof entry.sessionId === "string" && typeof entry.cwd === "string",
  );

export async function listNames(dir: string): Promise<{ name: string; isDirectory: boolean }[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).map((e) => ({
      name: e.name,
      isDirectory: e.isDirectory(),
    }));
  } catch {
    return [];
  }
}

/** Main session files of a project directory (not subagent logs). */
async function sessionFiles(dir: string): Promise<string[]> {
  return (await listNames(dir))
    .filter((e) => !e.isDirectory && e.name.endsWith(".jsonl") && !e.name.startsWith("agent-"))
    .map((e) => join(dir, e.name))
    .sort();
}

const AGENT_LOG = /^agent-.+\.jsonl$/;
const JOURNAL = "journal.jsonl";

/** The journal of a workflow run: which of its agents have ended. Not a log of an agent. */
export const isJournal = (file: string): boolean => basename(file) === JOURNAL;

/**
 * Subagent logs of a session in both on-disk layouts. The agents of a workflow
 * have a directory per run, `subagents/workflows/<run id>`, with a journal.
 */
export async function subagentFiles(main: string, sessionId: string): Promise<string[]> {
  const dir = dirname(main);
  const nested = join(dir, sessionId, "subagents");
  const files = (await listNames(nested))
    .filter((e) => !e.isDirectory && AGENT_LOG.test(e.name))
    .map((e) => join(nested, e.name));
  const workflows = join(nested, "workflows");
  for (const run of await listNames(workflows)) {
    if (!run.isDirectory) continue;
    for (const e of await listNames(join(workflows, run.name)))
      if (!e.isDirectory && (AGENT_LOG.test(e.name) || e.name === JOURNAL))
        files.push(join(workflows, run.name, e.name));
  }
  for (const e of await listNames(dir)) {
    if (e.isDirectory || !AGENT_LOG.test(e.name)) continue;
    const header = await sessionHeader(join(dir, e.name));
    if (header?.sessionId === sessionId) files.push(join(dir, e.name));
  }
  return files.sort();
}

async function sourceOf(main: string): Promise<TraceSource | null> {
  const header = await sessionHeader(main);
  const sessionId = str(header?.sessionId) ?? basename(main, ".jsonl");
  return { path: main, sessionId, files: [main, ...(await subagentFiles(main, sessionId))] };
}

/**
 * The directory Claude Code keeps its session logs and its registry of running sessions in:
 * `CLAUDE_CONFIG_DIR` when this process was started with one, else `~/.claude`. Another home
 * than the user's own (`--home`, tests) names that home and nothing else.
 */
export function sessionsHomeOf(repo: RepoRef): string {
  const home = homeDirOf(repo);
  const named = resolve(home) === resolve(homedir()) ? process.env.CLAUDE_CONFIG_DIR : undefined;
  return named || join(home, ".claude");
}

/** Log directories whose encoded name matches the repository root or a directory below it. */
export async function projectDirs(repo: RepoRef): Promise<string[]> {
  const projects = join(sessionsHomeOf(repo), "projects");
  const prefix = encodeProjectDir(repo.root);
  const matches = (name: string) => {
    const [a, b] =
      process.platform === "win32" ? [name.toLowerCase(), prefix.toLowerCase()] : [name, prefix];
    return a === b || a.startsWith(`${b}-`);
  };
  return (await listNames(projects))
    .filter((e) => e.isDirectory && matches(e.name))
    .map((e) => join(projects, e.name));
}

/**
 * Sessions that ran in the repository or below it. Lists the project
 * directories whose encoded name matches the repository root, then keeps the
 * sessions whose recorded `cwd` is inside the repository.
 */
export async function traceSources(
  repo: RepoRef,
  options: TraceSourceOptions = {},
): Promise<TraceSource[]> {
  if (options.from) {
    const info = await stat(options.from).catch(() => null);
    if (!info) return [];
    const mains = info.isDirectory() ? await sessionFiles(options.from) : [options.from];
    const sources = await Promise.all(mains.map(sourceOf));
    return sources.filter((s): s is TraceSource => s !== null);
  }
  const sources: TraceSource[] = [];
  for (const dir of await projectDirs(repo)) {
    for (const main of await sessionFiles(dir)) {
      const header = await sessionHeader(main);
      const cwd = str(header?.cwd);
      if (!cwd || !isPathUnder(cwd, repo.root)) continue;
      const source = await sourceOf(main);
      if (source) sources.push(source);
    }
  }
  return sources;
}

/** Token counts of a `model.call` from the usage block of an API response. */
function usageFields(u: Json) {
  const cacheRead = int(u.cache_read_input_tokens);
  const cacheWrite = int(u.cache_creation_input_tokens);
  return {
    inputTokens: int(u.input_tokens) ?? 0,
    outputTokens: int(u.output_tokens) ?? 0,
    ...(cacheRead !== undefined ? { cachedTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
  };
}

export interface AgentRun {
  type: string;
  /** Name of the workflow it stands for. */
  name?: string;
  path: string[];
  turn: number | undefined;
}

/** What the files of one session share: it links subagent files to their callers. */
export class SessionLinks {
  /** Agent tool calls by tool_use id. */
  readonly agentCalls = new Map<string, AgentRun & { callId: string }>();
  /** Subagent runs by agent id, learned from the tool results of agent calls. */
  readonly agentRuns = new Map<string, AgentRun>();
  /** Workflow calls by run id, learned from their results. */
  readonly workflows = new Map<string, AgentRun>();

  /** The call that started the subagent of a log, once a log read before it has shown it. */
  runOf(log: PendingLog): AgentRun | undefined {
    const callId = str(log.meta?.toolUseId);
    if (callId) return this.agentRuns.get(log.id) ?? this.agentCalls.get(callId);
    return this.agentRuns.get(log.id) ?? this.workflows.get(log.workflow ?? "");
  }
}

interface LogFile {
  sessionId: string;
  file: string;
  /** Path of the agent the file belongs to. */
  path: string[];
  /** A subagent log: its user text is the task, not a prompt. */
  child: boolean;
  /** Turn the subagent was started in. */
  turn?: number | undefined;
  /** Started by a workflow: no call of its own names it, so its log tells that it was started. */
  spawned?: { agent: string; agentId: string; path: string[]; name: RunName };
}

/** A user line that names a command; whether it is a prompt depends on the line after it. */
const commandOf = (entry: Json): string | undefined =>
  entry.type === "user"
    ? /<command-name>\/?([^<\s]+)<\/command-name>/.exec(firstText(obj(entry.message)?.content))?.[1]
    : undefined;

/**
 * Converts the lines of one log file to events. `read` may be called again
 * with the lines appended since: the result is the same as in one go. Events
 * already made can still change (a hook's decision arrives after its run);
 * `changed` collects those.
 */
/** The input field that says what a call does; the inputs of other tools are not shown. */
const INPUT_TEXT = new Map([
  ["Bash", "command"],
  ["PowerShell", "command"],
  ["Monitor", "command"],
  ["Grep", "pattern"],
  ["Glob", "pattern"],
  ["WebFetch", "url"],
  ["WebSearch", "query"],
  ["ToolSearch", "query"],
  ["Skill", "args"],
  ["Agent", "description"],
  ["Task", "description"],
]);

/** Texts a reader gives out besides its events, which hold none. */
export interface TextListener {
  /** The text of each prompt; only for `minePrompts`. */
  prompt?: (prompt: { turn: number; ts: string; text: string }) => void;
  /** What a call was asked to do; only for `followTrace` with `texts`. */
  call?: (event: TraceEvent, text: string) => void;
  /** What a started subagent is called; only for `followTrace`. */
  run?: (event: TraceEvent, name: RunName) => void;
}

export class LogReader {
  readonly events: TraceEvent[] = [];
  /** Events changed after they were made; a follower empties it. */
  readonly changed = new Set<TraceEvent>();
  private readonly toolNames = new Map<string, string>();
  private readonly seen = new Set<string>();
  private readonly seenBlocks = new Set<string>();
  /** One API response is written as several lines sharing message.id; the last one has the final usage. */
  private readonly usage = new Map<string, Json>();
  /** `model.call` events by message.id. */
  private readonly reported = new Map<string, TraceEvent>();
  private turn: number | undefined;
  private lastTs: string | undefined;
  /** A command line at the end of what was read: its meaning depends on the next line. */
  private held: Line | undefined;
  private spawn: TraceEvent | undefined;
  private ended = false;

  constructor(
    private readonly log: LogFile,
    private readonly links: SessionLinks,
    private readonly texts: TextListener = {},
  ) {
    this.turn = log.turn;
  }

  private event<T extends TraceEvent["type"]>(
    type: T,
    ts: string,
    path: string[],
    turn: number | undefined,
    source: { file: string; line: number },
    fields: Omit<
      Extract<TraceEvent, { type: T }>,
      "type" | "ts" | "sessionId" | "agentPath" | "vendor" | "origin" | "refs" | "turn" | "source"
    >,
  ): TraceEvent {
    const event = {
      type,
      ts,
      sessionId: this.log.sessionId,
      ...(turn !== undefined ? { turn } : {}),
      agentPath: path,
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      source,
      ...fields,
    } as TraceEvent;
    this.events.push(event);
    return event;
  }

  /**
   * Reads the next lines of the file. With `more` (a session still being
   * written) a command line at the end waits for the line after it.
   */
  read(next: readonly Line[], more = false): void {
    this.readLines(next, more);
    const { spawned } = this.log;
    const first = this.events[0];
    if (!spawned || this.spawn || !first?.source) return;
    // The first lines carry the time of the request, not of the start.
    const { agent, agentId, path } = spawned;
    this.spawn = this.event("agent.spawned", first.ts, path, this.log.turn, first.source, {
      agent,
      agentId,
    });
    this.events.unshift(this.events.pop() as TraceEvent);
    this.texts.run?.(this.spawn, spawned.name);
  }

  /** The workflow has the result of this agent; nothing more comes in its log. */
  end(): void {
    const { spawned } = this.log;
    const last = this.events.at(-1);
    if (!spawned || !this.spawn || !last?.source || this.ended) return;
    this.ended = true;
    const { agent, agentId, path } = spawned;
    const durationMs = Date.parse(last.ts) - Date.parse(this.spawn.ts);
    this.event("agent.returned", last.ts, path, this.log.turn, last.source, {
      agent,
      agentId,
      ...(durationMs >= 0 ? { durationMs } : {}),
    });
  }

  private readLines(next: readonly Line[], more: boolean): void {
    const { file, path, child } = this.log;
    const lines = this.held ? [this.held, ...next] : [...next];
    this.held = undefined;
    const last = lines.at(-1);
    if (more && last && commandOf(last.entry)) this.held = lines.pop();

    for (const { entry } of lines) {
      const message = obj(entry.message);
      const id = str(message?.id);
      const usage = obj(message?.usage);
      if (entry.type !== "assistant" || !id || !usage) continue;
      this.usage.set(id, usage);
      const call = this.reported.get(id);
      if (!call) continue;
      const fields = usageFields(usage);
      if (Object.entries(fields).every(([k, v]) => call[k as keyof TraceEvent] === v)) continue;
      Object.assign(call, fields);
      this.changed.add(call);
    }

    for (const [index, { no, entry }] of lines.entries()) {
      const uuid = str(entry.uuid);
      if (uuid) {
        if (this.seen.has(uuid)) continue; // resume and rewind rewrite lines
        this.seen.add(uuid);
      }
      const ts = str(entry.timestamp) ?? this.lastTs;
      if (!ts) continue;
      this.lastTs = ts;
      // Old builds keep subagent lines inline, marked as sidechain.
      const at = !child && entry.isSidechain === true ? [MAIN, "sidechain"] : path;
      const source = { file, line: no };
      const message = obj(entry.message);
      const turn = this.turn;

      switch (entry.type) {
        case "user": {
          if (entry.isMeta === true) {
            const text = firstText(message?.content);
            if (STOP_FEEDBACK.test(text)) this.stopFeedback(text, ts, at, turn, source);
            break;
          }
          if (entry.isCompactSummary === true) break;
          const content = message?.content;
          const results = Array.isArray(content)
            ? content.map(obj).filter((b): b is Json => b?.type === "tool_result")
            : [];
          if (results.length > 0) {
            for (const result of results) this.toolResult(entry, result, ts, at, turn, source);
            break;
          }
          if (child || entry.isSidechain === true) break;
          const text = firstText(content);
          if (HARNESS_TEXT.test(text)) break;
          const command = commandOf(entry);
          // A command of the harness (or a skill) injects its body as the next, meta line;
          // a local built-in command (/clear, /model, ...) does not and is not a prompt.
          if (command && lines[index + 1]?.entry.isMeta !== true) break;
          const opened = (turn ?? 0) + 1;
          this.turn = opened;
          this.event("prompt.submitted", ts, at, opened, source, { bytes: contentBytes(content) });
          this.texts.prompt?.({ turn: opened, ts, text: promptText(content, command) });
          if (command)
            this.event("skill.invoked", ts, at, opened, source, { skill: command, by: "user" });
          break;
        }
        case "assistant": {
          if (entry.isApiErrorMessage === true) {
            this.event("error", ts, at, turn, source, {
              errorType: "api",
              message: firstText(message?.content).slice(0, 300),
            });
            break;
          }
          const id = str(message?.id);
          const model = str(message?.model);
          if (id && !this.reported.has(id) && model && model !== "<synthetic>") {
            const call = this.event("model.call", ts, at, turn, source, {
              model,
              ...usageFields(this.usage.get(id) ?? {}),
            });
            this.reported.set(id, call);
          }
          for (const block of Array.isArray(message?.content) ? message.content : []) {
            const b = obj(block);
            const callId = str(b?.id);
            const name = str(b?.name);
            if (b?.type !== "tool_use" || !callId || !name || this.seenBlocks.has(callId)) continue;
            this.seenBlocks.add(callId);
            this.toolCall(callId, name, obj(b.input), ts, at, turn, source, str(entry.cwd));
          }
          break;
        }
        case "system": {
          const meta = obj(entry.compactMetadata);
          if (entry.subtype === "compact_boundary" && meta) {
            const after = int(meta.postTokens);
            const trigger = str(meta.trigger);
            this.event("context.compacted", ts, at, turn, source, {
              tokensBefore: int(meta.preTokens) ?? 0,
              ...(after !== undefined ? { tokensAfter: after } : {}),
              ...(trigger === "auto" || trigger === "manual" ? { trigger } : {}),
            });
          } else if (entry.subtype === "api_error") {
            this.event("error", ts, at, turn, source, {
              errorType: "api_error",
              message: (str(obj(entry.error)?.message) ?? str(entry.content) ?? "").slice(0, 300),
            });
          } else if (entry.subtype === "stop_hook_summary") {
            this.stopSummary(entry, ts, at, turn, source);
          } else {
            this.legacyHookLine(entry, ts, at, turn, source);
          }
          break;
        }
        case "attachment": {
          const a = obj(entry.attachment);
          const kind = str(a?.type) ?? "";
          if (kind === "nested_memory" && str(a?.path)) {
            this.event("instruction.loaded", ts, at, turn, source, {
              reason: "lazy-path",
              file: str(a?.path) as string,
            });
          } else if ((kind.startsWith("hook_") || kind === "async_hook_response") && a) {
            this.hookAttachment(kind, a, ts, at, turn, source);
          }
          break;
        }
        case "progress": {
          // 2.1.20 to 2.1.84 kept one hook_progress line per matched hook, written
          // before it runs, and dropped the attachments.
          const data = obj(entry.data);
          if (str(data?.type) !== "hook_progress") break;
          const hookName = str(data?.hookName);
          const rawEvent = str(data?.hookEvent) ?? hookName?.split(":")[0];
          if (!rawEvent) break;
          this.hookRun(ts, at, turn, source, {
            rawEvent,
            ...(hookName ? { hookName } : {}),
            ...(str(data?.command) ? { command: str(data?.command) } : {}),
            decision: "none",
            ...(str(entry.toolUseID) ? { callId: str(entry.toolUseID) } : {}),
          });
          break;
        }
        default:
          // summary, file-history-snapshot, queue-operation, progress and newer bookkeeping lines.
          break;
      }
    }
  }

  /** Runs that already absorbed a companion attachment. */
  private readonly foldedRuns = new Set<TraceEvent>();
  /** Events before this index were already reconciled with a stop_hook_summary. */
  private summarizedUpTo = 0;
  /** Runs opened by `continue: false`, waiting for their run line. */
  private readonly openRuns = new Set<TraceEvent>();
  /** The 1.0.x "Running ..." event not yet given a command by a result line. */
  private legacyRunning: Extract<TraceEvent, { type: "hook.fired" }> | undefined;

  private hookRun(
    ts: string,
    at: string[],
    turn: number | undefined,
    source: { file: string; line: number },
    run: HookRunInput,
  ): void {
    this.event("hook.fired", ts, at, turn, source, {
      rawEvent: run.rawEvent,
      ...(run.hookName ? { hookName: run.hookName } : {}),
      ...(run.command ? { command: run.command } : {}),
      decision: run.decision,
      ...(run.exitCode !== undefined ? { exitCode: Math.trunc(run.exitCode) } : {}),
      ...(run.durationMs !== undefined && run.durationMs >= 0
        ? { durationMs: run.durationMs }
        : {}),
      ...(run.callId ? { callId: run.callId } : {}),
    });
  }

  /** Recent hook runs, newest first, within a few seconds of `ts`. */
  private *recentRuns(ts: string): Generator<Extract<TraceEvent, { type: "hook.fired" }>> {
    const at = Date.parse(ts);
    for (let i = this.events.length - 1, seen = 0; i >= 0 && seen < 40; i--, seen++) {
      const run = this.events[i];
      if (run?.type !== "hook.fired") continue;
      if (Number.isFinite(at) && Math.abs(at - Date.parse(run.ts)) > 5_000) return;
      yield run;
    }
  }

  private hookAttachment(
    kind: string,
    a: Json,
    ts: string,
    at: string[],
    turn: number | undefined,
    source: { file: string; line: number },
  ): void {
    if (HOOK_CONSEQUENCES.has(kind)) return;
    const hookName = str(a.hookName);
    const rawEvent = str(a.hookEvent) ?? hookName?.split(":")[0];
    if (!rawEvent) return;
    const callId = str(a.toolUseID);
    if (kind === HOOK_STOPS) {
      this.hookRun(ts, at, turn, source, {
        rawEvent,
        ...(hookName ? { hookName } : {}),
        decision: "block",
        ...(callId ? { callId } : {}),
      });
      const opened = this.events.at(-1);
      if (opened) {
        this.openRuns.add(opened);
        this.foldedRuns.add(opened);
      }
      return;
    }
    const companion = HOOK_COMPANIONS[kind];
    if (companion !== undefined) {
      if (this.foldCompanion(rawEvent, callId, ts, companion)) return;
      // No run line: a UserPromptSubmit hook with JSON output writes only its context.
      this.hookRun(ts, at, turn, source, {
        rawEvent,
        ...(hookName ? { hookName } : {}),
        decision: companion,
        ...(callId ? { callId } : {}),
      });
      return;
    }
    const command = str(a.command) ?? str(obj(a.blockingError)?.command);
    // A hook line of a type this parser does not know counts only with a command.
    if (!HOOK_RUNS.has(kind) && !command) {
      this.foldCompanion(rawEvent, callId, ts, "none");
      return;
    }
    // Tool hook callers write a cancellation without a command for every result
    // that arrives after the abort; the run itself was written with its command.
    if (!command && kind === "hook_cancelled") return;
    const exitCode = num(a.exitCode);
    const durationMs = num(a.durationMs);
    const decision: HookDecision = kind === "hook_blocking_error" ? "block" : "none";
    const open = [...this.recentRuns(ts)].find(
      (r) =>
        this.openRuns.has(r) &&
        r.rawEvent === rawEvent &&
        (!callId || !r.callId || r.callId === callId),
    );
    if (open?.type === "hook.fired") {
      // The run line of the hook that stopped the continuation.
      this.openRuns.delete(open);
      if (hookName) open.hookName = hookName;
      if (command) open.command = command;
      if (exitCode !== undefined) open.exitCode = Math.trunc(exitCode);
      if (durationMs !== undefined && durationMs >= 0) open.durationMs = durationMs;
      this.changed.add(open);
      return;
    }
    this.hookRun(ts, at, turn, source, {
      rawEvent,
      ...(hookName ? { hookName } : {}),
      ...(command ? { command } : {}),
      decision,
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(callId ? { callId } : {}),
    });
  }

  /**
   * Merges a companion into its run: the most recent run of the same event with
   * a command and no companion yet, of the same call where the call ids are
   * shared. Returns false when there is no such run.
   */
  private foldCompanion(
    rawEvent: string,
    callId: string | undefined,
    ts: string,
    decision: HookDecision,
  ): boolean {
    for (const run of this.recentRuns(ts)) {
      if (run.rawEvent !== rawEvent || !run.command || this.foldedRuns.has(run)) continue;
      if (callId && run.callId && callId !== run.callId && !OWN_CALL_ID.has(rawEvent)) continue;
      this.foldedRuns.add(run);
      if (decision !== "none" && run.decision !== "block") {
        run.decision = decision;
        this.changed.add(run);
      }
      return true;
    }
    return false;
  }

  /**
   * `stop_hook_summary` lists every Stop or SubagentStop hook that ran, with
   * the ones that printed nothing (their run lines are not written). Adds the
   * runs the summary has and the lines before it do not.
   */
  private stopSummary(
    entry: Json,
    ts: string,
    at: string[],
    turn: number | undefined,
    source: { file: string; line: number },
  ): void {
    const callId = str(entry.toolUseID);
    const logged = this.events
      .slice(this.summarizedUpTo)
      .filter(
        (e): e is Extract<TraceEvent, { type: "hook.fired" }> =>
          e.type === "hook.fired" && STOP_EVENTS.has(e.rawEvent),
      );
    // The summary does not name its event (hookLabel stays unset): take it from
    // the run of this stop with the same call id, else the last one, else Stop.
    const rawEvent =
      logged.find((e) => callId !== undefined && e.callId === callId)?.rawEvent ??
      logged.at(-1)?.rawEvent ??
      "Stop";
    const infos = Array.isArray(entry.hookInfos) ? entry.hookInfos.map(obj) : [];
    for (const info of infos) {
      const command = str(info?.command);
      const index = logged.findIndex((e) => e.command === command || (!command && !e.command));
      if (index >= 0) {
        logged.splice(index, 1);
        continue;
      }
      const durationMs = num(info?.durationMs);
      this.hookRun(ts, at, turn, source, {
        rawEvent,
        ...(command ? { command } : {}),
        decision: "none",
        ...(durationMs !== undefined ? { durationMs } : {}),
        ...(callId ? { callId } : {}),
      });
    }
    this.summarizedUpTo = this.events.length;
  }

  /** "Stop hook feedback:\n[cmd]: stderr" marks the run of each listed command as blocking. */
  private stopFeedback(
    text: string,
    ts: string,
    at: string[],
    turn: number | undefined,
    source: { file: string; line: number },
  ): void {
    for (const match of text.matchAll(/^\[(.+?)\]: /gm)) {
      const command = match[1];
      // Only runs of this stop: the lines after the previous summary.
      const run = this.events
        .slice(this.summarizedUpTo)
        .find(
          (e): e is Extract<TraceEvent, { type: "hook.fired" }> =>
            e.type === "hook.fired" && STOP_EVENTS.has(e.rawEvent) && e.command === command,
        );
      // SubagentStop feedback reads the same; without a run line, assume Stop.
      const rawEvent = "Stop";
      if (run) {
        run.decision = "block";
        this.changed.add(run);
      } else
        this.hookRun(ts, at, turn, source, {
          rawEvent,
          ...(command ? { command } : {}),
          decision: "block",
        });
    }
  }

  /** 1.0.x hook lines: the per-event "Running" line, then one result line per hook. */
  private legacyHookLine(
    entry: Json,
    ts: string,
    at: string[],
    turn: number | undefined,
    source: { file: string; line: number },
  ): void {
    const content = (str(entry.content) ?? "").replace(ANSI, "");
    const callId = str(entry.toolUseID);
    const running = LEGACY_RUNNING.exec(content);
    if (running?.[1]) {
      this.hookRun(ts, at, turn, source, {
        rawEvent: running[1],
        hookName: running[2] ? `${running[1]}:${running[2]}` : running[1],
        decision: "none",
        ...(callId ? { callId } : {}),
      });
      const last = this.events.at(-1);
      this.legacyRunning = last?.type === "hook.fired" ? last : undefined;
      return;
    }
    const result = LEGACY_RESULT.exec(content);
    if (!result?.[1] || !result[2]) return;
    const hookName = result[1];
    const exitCode =
      result[4] !== undefined
        ? Number(result[4])
        : result[3] === "completed successfully"
          ? 0
          : undefined;
    const pending = this.legacyRunning;
    if (pending && pending.hookName?.split(":")[0] === hookName.split(":")[0] && !pending.command) {
      // The first result line names the command of the run the "Running" line opened.
      pending.command = result[2];
      if (exitCode !== undefined) pending.exitCode = exitCode;
      this.changed.add(pending);
      return;
    }
    this.hookRun(ts, at, turn, source, {
      rawEvent: hookName.split(":")[0] as string,
      hookName,
      command: result[2],
      decision: "none",
      ...(exitCode !== undefined ? { exitCode } : {}),
      ...(callId ? { callId } : {}),
    });
  }

  private toolCall(
    callId: string,
    name: string,
    input: Json | undefined,
    ts: string,
    path: string[],
    turn: number | undefined,
    source: { file: string; line: number },
    cwd: string | undefined,
  ): void {
    this.toolNames.set(callId, name);
    const paths = name === "Bash" ? shellPaths(input, cwd) : toolPaths(input);
    const event = this.event("tool.call", ts, path, turn, source, {
      callId,
      tool: name,
      inputDigest: digest(input),
      ...(paths ? { paths } : {}),
    });
    const text = this.texts.call && str(input?.[INPUT_TEXT.get(name) ?? ""]);
    if (text) this.texts.call?.(event, text);
    if (name === "Skill") {
      const skill = str(input?.skill) ?? str(input?.command);
      if (skill)
        this.event("skill.invoked", ts, path, turn, source, {
          skill: skill.replace(/^\//, ""),
          by: "model",
          callId,
        });
    } else if (name === "SlashCommand") {
      const command = /^\/?(\S+)/.exec(str(input?.command) ?? "")?.[1];
      if (command)
        this.event("skill.invoked", ts, path, turn, source, {
          skill: command,
          by: "model",
          callId,
        });
    } else if (AGENT_TOOLS.has(name)) {
      const type = str(input?.subagent_type) ?? "general-purpose";
      this.links.agentCalls.set(callId, { type, path, turn, callId });
      const spawn = this.event("agent.spawned", ts, path, turn, source, { agent: type, callId });
      const named = str(input?.name) ?? str(input?.description);
      if (named) this.texts.run?.(spawn, { name: named });
    } else {
      const mcp = parseMcpTool(name);
      if (mcp) this.event("mcp.call", ts, path, turn, source, { ...mcp, callId });
    }
  }

  private toolResult(
    entry: Json,
    result: Json,
    ts: string,
    path: string[],
    turn: number | undefined,
    source: { file: string; line: number },
  ): void {
    const callId = str(result.tool_use_id);
    if (!callId) return;
    const tool = this.toolNames.get(callId) ?? "unknown";
    const text = firstText(result.content);
    const denied =
      entry.toolUseResult === "User rejected tool use" ||
      typeof entry.toolDenialKind === "string" ||
      REJECTED.test(text);
    const status = denied ? "denied" : result.is_error === true ? "error" : "ok";
    const block = PRE_TOOL_BLOCK.exec(text);
    // With JSON on stdout the run is also written as hook_success: mark that one.
    const written = block?.[2]
      ? [...this.recentRuns(ts)].find(
          (r) => r.rawEvent === "PreToolUse" && r.callId === callId && r.command === block[2],
        )
      : undefined;
    if (written) {
      written.decision = "block";
      this.changed.add(written);
    } else if (block?.[2]) {
      this.hookRun(ts, path, turn, source, {
        rawEvent: "PreToolUse",
        hookName: `PreToolUse:${block[1]}`,
        command: block[2],
        decision: "block",
        callId,
      });
    }
    this.event("tool.result", ts, path, turn, source, {
      callId,
      tool,
      status,
      resultBytes: contentBytes(result.content),
    });
    const info = obj(entry.toolUseResult);
    const workflow = tool === "Workflow" ? str(info?.runId) : undefined;
    // A resumed run keeps its id: its agents stay where they were first started.
    if (workflow && !this.links.workflows.has(workflow)) {
      const name = str(info?.workflowName);
      this.links.workflows.set(workflow, {
        type: "workflow-subagent",
        path,
        turn,
        ...(name ? { name } : {}),
      });
    }
    const call = this.links.agentCalls.get(callId);
    if (!call) return;
    const agentId = str(info?.agentId);
    const returned = int(obj(info?.usage)?.output_tokens);
    const durationMs = num(info?.totalDurationMs);
    const type = str(info?.agentType) ?? call.type;
    if (agentId) this.links.agentRuns.set(agentId, { type, path: call.path, turn: call.turn });
    if (str(info?.status) === "async_launched") return; // finishes later, outside this result
    this.event("agent.returned", ts, path, turn, source, {
      agent: type,
      callId,
      ...(agentId ? { agentId } : {}),
      ...(returned !== undefined ? { returnedTokens: returned } : {}),
      ...(durationMs !== undefined && durationMs >= 0 ? { durationMs } : {}),
    });
  }

  /** Puts `agentId` on the spawn event of the given call, if it is in this file. */
  tagSpawn(callId: string, agentId: string): void {
    for (const e of this.events) {
      if (e.type !== "agent.spawned" || e.callId !== callId || e.agentId) continue;
      e.agentId = agentId;
      this.changed.add(e);
    }
  }

  /** Puts `agentId` on the spawn event of a run whose id was learned from its result. */
  tagSpawns(): void {
    const ids = new Map<string, string>();
    for (const e of this.events)
      if (e.type === "agent.returned" && e.callId && e.agentId) ids.set(e.callId, e.agentId);
    for (const e of this.events) {
      if (e.type === "agent.spawned" && e.callId && !e.agentId && ids.has(e.callId)) {
        e.agentId = ids.get(e.callId);
        this.changed.add(e);
      }
    }
  }
}

async function readMeta(file: string): Promise<Json | undefined> {
  try {
    return obj(JSON.parse(await readFile(file.replace(/\.jsonl$/, ".meta.json"), "utf8")));
  } catch {
    return undefined;
  }
}

/**
 * What graders of an own run need and the trace leaves out: tool inputs by
 * call id (subagents included) and the main agent's final reply. Read once
 * after a run; nothing of it is stored.
 */
export async function runDetails(
  source: TraceSource,
): Promise<{ toolInputs: Map<string, unknown>; lastMessage?: string }> {
  const toolInputs = new Map<string, unknown>();
  let lastMessage: string | undefined;
  for (const file of source.files) {
    for (const { entry } of await readLines(file)) {
      if (entry.type !== "assistant") continue;
      const content = obj(entry.message)?.content;
      if (!Array.isArray(content)) continue;
      const texts: string[] = [];
      for (const block of content) {
        const b = obj(block);
        if (b?.type === "tool_use" && str(b.id))
          toolInputs.set(str(b.id) as string, b.input ?? null);
        if (b?.type === "text" && typeof b.text === "string") texts.push(b.text);
      }
      const main = file === source.path && entry.isSidechain !== true;
      if (main && texts.length > 0) lastMessage = texts.join("\n");
    }
  }
  return { toolInputs, ...(lastMessage !== undefined ? { lastMessage } : {}) };
}

/** Prompts typed in the main agent of one session. Subagent logs hold tasks, not prompts. */
export async function* minePrompts(source: TraceSource): AsyncIterable<MinedPrompt> {
  const lines = await readLines(source.path);
  const header = lines.find((l) => typeof l.entry.sessionId === "string")?.entry;
  const sessionId = source.sessionId ?? str(header?.sessionId) ?? basename(source.path, ".jsonl");
  const prompts: MinedPrompt[] = [];
  const reader = new LogReader(
    { sessionId, file: source.path, path: [MAIN], child: false },
    new SessionLinks(),
    { prompt: (p) => prompts.push({ sessionId, ...p }) },
  );
  reader.read(lines);
  yield* prompts;
}

/**
 * The `session.start` event, from the first lines of the main log. Recent logs
 * open with bookkeeping lines (permission mode, snapshots) that carry the
 * session id but no cwd; the header is the first chained line.
 */
export class SessionStart {
  private firstTs: string | undefined;
  private firstLine: number | undefined;
  private header: Json | undefined;
  private model: string | undefined;

  add(lines: readonly Line[]): void {
    this.firstLine ??= lines[0]?.no;
    for (const { entry } of lines) {
      if (this.firstTs && this.model && typeof this.header?.cwd === "string") return;
      this.firstTs ??= str(entry.timestamp);
      const model = str(obj(entry.message)?.model);
      if (model !== "<synthetic>") this.model ??= model;
      if (typeof entry.sessionId !== "string") continue;
      if (!this.header || (typeof entry.cwd === "string" && typeof this.header.cwd !== "string"))
        this.header = entry;
    }
  }

  /** The event as far as it is known; none before the first timestamp. */
  event(source: TraceSource): Extract<TraceEvent, { type: "session.start" }> | undefined {
    if (!this.firstTs) return undefined;
    const { header, model } = this;
    return {
      type: "session.start",
      ts: this.firstTs,
      sessionId: source.sessionId ?? str(header?.sessionId) ?? basename(source.path, ".jsonl"),
      agentPath: [MAIN],
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      source: { file: source.path, line: this.firstLine ?? 1 },
      from: "log",
      ...(str(header?.version) ? { vendorVersion: str(header?.version) } : {}),
      ...(model ? { model } : {}),
      ...(str(header?.cwd) ? { cwd: str(header?.cwd) } : {}),
      ...(str(header?.gitBranch) ? { gitBranch: str(header?.gitBranch) } : {}),
    };
  }
}

/** A subagent log that waits for the call that started it. */
export interface PendingLog {
  file: string;
  id: string;
  meta: Json | undefined;
  /** Run id of the workflow it belongs to. */
  workflow?: string;
}

const workflowOf = (file: string): string | undefined => {
  const dir = dirname(file);
  return basename(dirname(dir)) === "workflows" ? basename(dir) : undefined;
};

/** The agents whose results a journal has. */
export const endedAgents = (journal: readonly Line[]): string[] =>
  journal.flatMap(({ entry }) =>
    entry.type === "result" && typeof entry.agentId === "string" ? [entry.agentId] : [],
  );

export const pendingLog = async (file: string): Promise<PendingLog> => {
  const workflow = workflowOf(file);
  return {
    file,
    id: /agent-(.+)\.jsonl$/.exec(basename(file))?.[1] ?? basename(file),
    meta: await readMeta(file),
    ...(workflow ? { workflow } : {}),
  };
};

/**
 * Reader of a subagent log, placed under the agent that started it. Without
 * `run` the spawning call is not in the logs (e.g. it was compacted away): the
 * events stay under the main agent.
 */
export function subagentReader(
  sessionId: string,
  log: PendingLog,
  run: AgentRun | undefined,
  links: SessionLinks,
  texts?: TextListener,
): LogReader {
  const type = str(log.meta?.agentType) ?? run?.type ?? "agent";
  const byWorkflow = run !== undefined && run === links.workflows.get(log.workflow ?? "");
  const label = str(log.meta?.description);
  const group = str(log.meta?.workflowPhase) ?? run?.name;
  const name: RunName = {
    ...(label ? { name: label } : {}),
    // The same phase of another workflow run is another group.
    ...(group ? { group: { id: `${log.workflow}/${group}`, name: group } } : {}),
  };
  return new LogReader(
    {
      sessionId,
      file: log.file,
      path: [...(run?.path ?? [MAIN]), `${type}#${log.id}`],
      child: true,
      turn: run?.turn,
      ...(byWorkflow ? { spawned: { agent: type, agentId: log.id, path: run.path, name } } : {}),
    },
    links,
    texts,
  );
}

/** Events of one session: the main log, then each subagent log under the agent that spawned it. */
export async function* importTrace(source: TraceSource): AsyncIterable<TraceEvent> {
  const mainLines = await readLines(source.path);
  const opening = new SessionStart();
  opening.add(mainLines);
  const start = opening.event(source);
  if (!start) return;
  const { sessionId } = start;

  const links = new SessionLinks();
  const main = new LogReader({ sessionId, file: source.path, path: [MAIN], child: false }, links);
  main.read(mainLines);
  const readers = [main];

  // Subagent logs: a file can only be placed once its spawning call is known,
  // which for nested agents is in another subagent log.
  const pending = await Promise.all(
    source.files
      .filter((f) => f !== source.path && !isJournal(f))
      .map(async (file) => ({ log: await pendingLog(file), lines: await readLines(file) })),
  );
  const journals = await Promise.all(source.files.filter(isJournal).map(readLines));
  const ended = new Set(journals.flatMap(endedAgents));
  const place = (item: (typeof pending)[number], run: AgentRun | undefined) => {
    const reader = subagentReader(sessionId, item.log, run, links);
    reader.read(item.lines);
    readers.push(reader);
    if (ended.has(item.log.id)) reader.end();
  };
  let progress = true;
  while (pending.length > 0 && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const item = pending[i];
      const run = item && links.runOf(item.log);
      if (!run) continue;
      place(item, run);
      pending.splice(i, 1);
      i -= 1;
      progress = true;
    }
  }
  for (const item of pending) place(item, undefined);
  for (const reader of readers) reader.tagSpawns();

  const events = readers.flatMap((r) => r.events);
  yield start;
  yield* events;
  const lastTs =
    events
      .map((e) => e.ts)
      .sort()
      .at(-1) ?? start.ts;
  yield {
    type: "session.end",
    ts: lastTs,
    sessionId,
    agentPath: [MAIN],
    vendor: VENDOR,
    origin: "observed",
    refs: [],
  };
}
