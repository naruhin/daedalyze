import { readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import {
  asObject,
  digestOf,
  firstJsonLine,
  homeDirOf,
  isPathUnder,
  type JsonLine,
  type JsonObject,
  type MinedPrompt,
  type RepoRef,
  type RunName,
  readJsonLines,
  type TraceSource,
  type TraceSourceOptions,
  utf8Size,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";

/**
 * Import of Codex CLI session logs ("rollouts").
 *
 * Codex writes `~/.codex/sessions/YYYY/MM/DD/rollout-<time>-<uuid>.jsonl`
 * (newer builds may compress to `.jsonl.zst`). Since v0.33 every line is
 * `{timestamp, type, payload}`; the first is `session_meta`. Files are not
 * grouped by project, so finding the sessions of a repository means reading
 * the first line of each file for its `cwd`; nothing else of other sessions is
 * read. Files written before v0.33 have no timestamps and are skipped.
 *
 * What Codex does not log: hook runs, approvals, which AGENTS.md files were
 * loaded. Skills show up as reads of their SKILL.md; edited files come from
 * the `apply_patch` text. Subagents write their own rollout, linked to the
 * parent by `session_meta.source.subagent.thread_spawn.parent_thread_id`; it
 * may begin with a copy of the parent's history, which is skipped.
 *
 * Privacy: prompts, tool arguments and outputs are reduced to sizes and
 * digests; only tool names, file paths and turn-abort reasons are kept.
 */

const VENDOR = "codex";
export const MAIN = "main";

type Json = JsonObject;
const obj = asObject;
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;

function parseJson(text: string | undefined): Json | undefined {
  if (!text) return undefined;
  try {
    return obj(JSON.parse(text));
  } catch {
    return undefined;
  }
}

/** Text of a tool output: a string, or a list of content items. */
function outputText(output: unknown): string {
  if (typeof output === "string") return output;
  if (Array.isArray(output)) {
    return output.map((item) => str(obj(item)?.text) ?? "").join("");
  }
  return output === undefined ? "" : JSON.stringify(output);
}

export interface Meta {
  id?: string;
  cwd?: string;
  parent?: string;
  role?: string;
  /** Lines at the start that a subagent took over from its parent. */
  copied?: number;
}

/** Thread id and parent thread of a `session_meta` payload. */
export function metaOf(entry: Json | undefined): Meta {
  const payload = obj(entry?.payload);
  if (entry?.type !== "session_meta" || !payload) return {};
  const spawn = obj(obj(obj(payload.source)?.subagent)?.thread_spawn);
  const parent = str(spawn?.parent_thread_id) ?? str(payload.parent_thread_id);
  // Not the nickname: it is drawn at random and names the run, not the agent.
  const role = str(spawn?.agent_role) ?? str(payload.agent_role);
  // `session_id` of a subagent is that of its root session (seen in 0.166 and 0.180).
  const id = str(payload.id) ?? str(payload.session_id);
  const copied = int(payload.subagent_history_start_ordinal);
  return {
    ...(id ? { id } : {}),
    ...(str(payload.cwd) ? { cwd: str(payload.cwd) } : {}),
    ...(parent ? { parent } : {}),
    ...(role ? { role } : {}),
    ...(copied ? { copied } : {}),
  };
}

export const isRollout = (name: string) => /^rollout-.+\.jsonl(?:\.zst)?$/.test(name);

export async function rolloutFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await rolloutFiles(path)));
    else if (isRollout(entry.name)) out.push(path);
  }
  return out.sort();
}

interface Header {
  file: string;
  id: string;
  cwd?: string;
  parent?: string;
}

async function headers(files: string[]): Promise<Header[]> {
  const out: Header[] = [];
  for (const file of files) {
    const meta = metaOf(await firstJsonLine(file, (e) => e.type === "session_meta", 1));
    if (meta.id)
      out.push({
        file,
        id: meta.id,
        ...(meta.cwd ? { cwd: meta.cwd } : {}),
        ...(meta.parent ? { parent: meta.parent } : {}),
      });
  }
  return out;
}

/** Groups subagent rollouts (at any depth) under their root session. */
function group(all: Header[], roots: Header[]): TraceSource[] {
  const children = new Map<string, Header[]>();
  for (const h of all) if (h.parent) children.set(h.parent, [...(children.get(h.parent) ?? []), h]);
  return roots.map((root) => {
    const files = [root.file];
    const queue = [root.id];
    const seen = new Set(queue);
    while (queue.length > 0) {
      for (const child of children.get(queue.shift() as string) ?? []) {
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        files.push(child.file);
        queue.push(child.id);
      }
    }
    return { path: root.file, sessionId: root.id, files };
  });
}

/**
 * Codex sessions whose start directory is the repository or below it. Codex
 * keeps rollouts by date, so this reads the first line of every rollout.
 */
export async function traceSources(
  repo: RepoRef,
  options: TraceSourceOptions = {},
): Promise<TraceSource[]> {
  let files: string[];
  if (options.from) {
    files = isRollout(posix.basename(options.from.replace(/\\/g, "/")))
      ? [options.from]
      : await rolloutFiles(options.from);
  } else {
    files = await rolloutFiles(join(homeDirOf(repo), ".codex", "sessions"));
  }
  const all = await headers(files);
  const roots = all.filter((h) => !h.parent || !all.some((p) => p.id === h.parent));
  const mine = options.from ? roots : roots.filter((h) => h.cwd && isPathUnder(h.cwd, repo.root));
  return group(all, mine);
}

// ---------- shell commands ----------

const READERS = new Set(["cat", "sed", "head", "tail", "nl", "bat", "less", "more"]);

/** Splits a shell command into words; enough for reading paths, not a shell parser. */
function words(command: string): string[] {
  const out: string[] = [];
  const re = /'([^']*)'|"((?:\\.|[^"\\])*)"|(\S+)/g;
  for (let m = re.exec(command); m; m = re.exec(command)) out.push(m[1] ?? m[2] ?? m[3] ?? "");
  return out;
}

/** Files a shell command reads with a plain reader (`cat`, `sed -n`, `head`, ...). */
export function shellReadPaths(command: string): string[] {
  const paths: string[] = [];
  for (const segment of command.split(/&&|\|\||;|\||\n/)) {
    const [program, ...args] = words(segment.trim());
    if (!program || !READERS.has(posix.basename(program))) continue;
    for (const arg of args) {
      if (arg.startsWith("-") || arg.startsWith(">") || arg.startsWith("<")) continue;
      // A path has a slash or an extension; `1,80p` (a sed script) has neither.
      if (/[/\\]/.test(arg) || /\.[A-Za-z0-9]+$/.test(arg)) paths.push(arg);
    }
  }
  return paths;
}

/** Files an `apply_patch` text adds, updates, moves or deletes. */
export function patchPaths(patch: string): string[] {
  const out: string[] = [];
  for (const m of patch.matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)) {
    if (m[1]) out.push(m[1].trim());
  }
  return out;
}

/** The command string of a shell-like call, whatever the tool generation. */
function commandOf(name: string, args: Json | undefined, action?: Json): string | undefined {
  if (name === "exec_command") return str(args?.cmd);
  if (name === "shell_command") return str(args?.command);
  const argv = Array.isArray(args?.command)
    ? args.command
    : Array.isArray(action?.command)
      ? action.command
      : undefined;
  if (!argv) return undefined;
  const list = argv.map((a) => String(a));
  // ["bash", "-lc", "<script>"] runs the script; otherwise the argv is the command.
  if (list.length >= 3 && /^-\w*c$/.test(list[1] ?? "")) return list.slice(2).join(" ");
  return list.join(" ");
}

const absolute = (path: string, cwd: string | undefined): string =>
  /^(?:[A-Za-z]:)?[/\\]/.test(path) || !cwd
    ? path
    : posix.join(cwd.replace(/\\/g, "/"), path.replace(/\\/g, "/"));

/** Result status from the output text formats of the shell tools. */
function statusOf(text: string): "ok" | "error" | "denied" {
  if (/^(?:exec command|patch) rejected by user/.test(text)) return "denied";
  if (/^execution error:/.test(text)) return "error";
  const json = parseJson(text);
  const exitText =
    /Process exited with code (\d+)/.exec(text)?.[1] ?? /^Exit code: (\d+)/m.exec(text)?.[1];
  const exit =
    int(obj(json?.metadata)?.exit_code) ?? (exitText !== undefined ? Number(exitText) : undefined);
  return exit !== undefined && exit !== 0 ? "error" : "ok";
}

/**
 * Size of the text of a UserMessage item: its content is a list of inputs
 * (`{ type: "text", text }`, images, mentions); only text counts.
 */
function inputText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (typeof part === "string" ? part : (str(obj(part)?.text) ?? "")))
    .filter((t) => t !== "")
    .join("\n");
}

function inputSize(content: unknown): number {
  if (typeof content === "string") return utf8Size(content);
  if (!Array.isArray(content)) return 0;
  let bytes = 0;
  for (const part of content) {
    if (typeof part === "string") bytes += utf8Size(part);
    else bytes += utf8Size(str(obj(part)?.text) ?? "");
  }
  return bytes;
}

// ---------- reader ----------

export interface RolloutLog {
  file: string;
  /** Session the events belong to: the root one, also for subagents. */
  sessionId: string;
  path: string[];
  /** Thread id of a subagent; its prompts are tasks, not turns. */
  child?: string;
  /** Turn of the parent a subagent was started in. */
  turn?: number;
  /** Leading lines that repeat the parent's history. */
  copied?: number;
}

/** What the log says beside the events. It is shown or searched, never stored with the trace. */
export interface TextListener {
  /** The text of each prompt; only for `minePrompts`. */
  prompt?: (prompt: { turn: number; ts: string; text: string }) => void;
  /** The command of a shell call; only for `followTrace` with `texts`. */
  call?: (event: TraceEvent, text: string) => void;
  /** What a started subagent is called; only for `followTrace`. */
  run?: (event: TraceEvent, name: RunName) => void;
}

type SpawnEvent = Extract<TraceEvent, { type: "agent.spawned" }>;

/** Names the type of a subagent that was started without one. */
const UNNAMED = "agent";

/**
 * Reads one rollout, whole or in the parts it is written in: the events are the
 * same. So no line may depend on a later one, only the other way round.
 */
export class RolloutReader {
  readonly events: TraceEvent[] = [];
  /** Events changed after they were made; a follower empties it. */
  readonly changed = new Set<TraceEvent>();
  private readonly tools = new Map<string, string>();
  private readonly mcpCalls = new Set<string>();
  private readonly spawns = new Map<string, SpawnEvent>();
  private turn: number | undefined;
  private model: string | undefined;
  private cwd: string | undefined;
  private lastInput = 0;
  private lastTotal = "";
  /** This build writes a usage record per response; `token_count` only repeats it. */
  private records = false;
  /** Prompts logged one way that the other way may still repeat; negative: as items. */
  private unpaired = 0;
  /** The last compaction, until the agent goes on: it may be logged both ways. */
  private compacted = false;
  private opening: { no: number; meta: Json; model?: string } | undefined;
  private firstTs: string | undefined;

  constructor(
    private readonly log: RolloutLog,
    private readonly listener: TextListener = {},
  ) {
    this.turn = log.turn;
  }

  /** The start event of the session, as far as it is known. */
  start(): Extract<TraceEvent, { type: "session.start" }> | undefined {
    if (!this.opening || !this.firstTs) return undefined;
    const { no, meta, model } = this.opening;
    const version = str(meta.cli_version);
    const cwd = str(meta.cwd);
    const branch = str(obj(meta.git)?.branch);
    return {
      type: "session.start",
      ts: this.firstTs,
      sessionId: this.log.sessionId,
      agentPath: [MAIN],
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      source: { file: this.log.file, line: no },
      from: "log",
      ...(version ? { vendorVersion: version } : {}),
      ...(model ? { model } : {}),
      ...(cwd ? { cwd } : {}),
      ...(branch ? { gitBranch: branch } : {}),
    };
  }

  /** The turn this agent was in at a time: a subagent started then belongs to it. */
  turnAt(ts: string): number | undefined {
    const depth = this.log.path.length;
    return this.events.findLast((e) => e.agentPath.length === depth && e.ts <= ts)?.turn;
  }

  private push(
    no: number,
    ts: string,
    fields: Record<string, unknown> & { type: TraceEvent["type"] },
  ): TraceEvent {
    const event = {
      ts,
      sessionId: this.log.sessionId,
      ...(this.turn !== undefined ? { turn: this.turn } : {}),
      agentPath: this.log.path,
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      source: { file: this.log.file, line: no },
      ...fields,
    } as TraceEvent;
    this.events.push(event);
    return event;
  }

  read(lines: readonly JsonLine[]): void {
    for (const { no, entry } of lines) {
      const ts = str(entry.timestamp);
      const payload = obj(entry.payload);
      if (ts) this.firstTs ??= ts;
      if (payload && entry.type === "session_meta") this.opening ??= { no, meta: payload };
      if (no <= (this.log.copied ?? 0)) continue;
      if (!ts || !payload) continue;
      switch (entry.type) {
        case "session_meta":
          this.cwd = str(payload.cwd) ?? this.cwd;
          break;
        case "turn_context":
          this.model = str(payload.model) ?? this.model;
          this.cwd = str(payload.cwd) ?? this.cwd;
          if (this.opening && this.model) this.opening.model ??= this.model;
          break;
        case "event_msg":
          this.eventMsg(no, ts, payload);
          break;
        case "token_usage_record": {
          const usage = obj(payload.usage);
          this.records = true;
          if (usage) this.modelCall(no, ts, usage, str(payload.model));
          break;
        }
        case "response_item":
          this.responseItem(no, ts, payload);
          break;
        case "compacted":
          this.compaction(no, ts);
          break;
        default:
          break;
      }
    }
  }

  /** The agent went on: what comes now repeats nothing from before. */
  private wentOn(): void {
    this.unpaired = 0;
    this.compacted = false;
  }

  /** Remote compactions are logged as an item, local ones as a line, some as both. */
  private compaction(no: number, ts: string): void {
    if (this.compacted) return;
    this.push(no, ts, { type: "context.compacted", tokensBefore: this.lastInput });
    this.compacted = true;
  }

  /**
   * Builds log a typed prompt as a `user_message`, clients of the app server
   * (0.16x) as an item, some both ways: the second one is skipped.
   */
  private repeats(asItem: boolean): boolean {
    const step = asItem ? -1 : 1;
    const twin = this.unpaired * step < 0;
    this.unpaired += step;
    return twin;
  }

  /** A typed prompt opens the next turn. */
  private prompt(no: number, ts: string, text: string, bytes = utf8Size(text)): void {
    this.turn = (this.turn ?? 0) + 1;
    this.push(no, ts, { type: "prompt.submitted", bytes });
    this.listener.prompt?.({ turn: this.turn, ts, text });
  }

  private modelCall(no: number, ts: string, usage: Json, model?: string): void {
    const input = int(usage.input_tokens) ?? 0;
    const cached = int(usage.cached_input_tokens) ?? 0;
    const write = int(usage.cache_write_input_tokens);
    this.lastInput = input;
    // Codex counts cached tokens inside input_tokens; the schema keeps them apart.
    this.push(no, ts, {
      type: "model.call",
      model: model ?? this.model ?? "unknown",
      inputTokens: Math.max(0, input - cached),
      outputTokens: int(usage.output_tokens) ?? 0,
      cachedTokens: cached,
      ...(write !== undefined ? { cacheWriteTokens: write } : {}),
    });
  }

  private eventMsg(no: number, ts: string, payload: Json): void {
    const { child } = this.log;
    switch (payload.type) {
      case "task_started":
      case "turn_started":
        this.wentOn();
        break;
      case "user_message": {
        // The typed text only; injected context arrives as response items.
        if (child || this.repeats(false)) break;
        this.prompt(no, ts, str(payload.message) ?? "");
        break;
      }
      case "item_completed": {
        const item = obj(payload.item);
        if (item) this.spawned(item);
        if (child || !/^user_?message$/i.test(str(item?.type) ?? "") || this.repeats(true)) break;
        this.prompt(no, ts, inputText(item?.content), inputSize(item?.content));
        break;
      }
      case "token_count": {
        const info = obj(payload.info);
        const last = obj(info?.last_token_usage);
        if (this.records || !info || !last) break;
        // token_count repeats after rate-limit updates; a new response changes the total.
        const total = JSON.stringify(info.total_token_usage ?? null);
        if (total === this.lastTotal) break;
        this.lastTotal = total;
        this.modelCall(no, ts, last);
        break;
      }
      case "mcp_tool_call_end": {
        const callId = str(payload.call_id);
        const invocation = obj(payload.invocation);
        const server = str(invocation?.server);
        const tool = str(invocation?.tool);
        if (!server || !tool || (callId && this.mcpCalls.has(callId))) break;
        if (callId) this.mcpCalls.add(callId);
        this.push(no, ts, { type: "mcp.call", server, tool, ...(callId ? { callId } : {}) });
        break;
      }
      case "turn_aborted":
        this.push(no, ts, {
          type: "error",
          errorType: "turn_aborted",
          message: (str(payload.reason) ?? "").slice(0, 300),
        });
        this.returned(no, ts, payload);
        break;
      case "task_complete":
      case "turn_complete": {
        const error = payload.error;
        if (error) {
          const message = str(error) ?? str(obj(error)?.message) ?? "turn failed";
          this.push(no, ts, {
            type: "error",
            errorType: "turn",
            message: message.slice(0, 300),
          });
        }
        this.returned(no, ts, payload);
        break;
      }
      default:
        break;
    }
  }

  /** A subagent has no result of its own in the log; the end of its turn is its return. */
  private returned(no: number, ts: string, payload: Json): void {
    const { child, path } = this.log;
    if (!child) return;
    const durationMs = int(payload.duration_ms);
    this.push(no, ts, {
      type: "agent.returned",
      agentPath: path.slice(0, -1),
      agent: (path.at(-1) ?? UNNAMED).split("#")[0],
      agentId: child,
      ...(durationMs !== undefined ? { durationMs } : {}),
    });
  }

  /** The item that says which thread a `spawn_agent` call started; both generations of the tool. */
  private spawned(item: Json): void {
    const event = this.spawns.get(str(item.id) ?? "");
    if (!event) return;
    const [receiver] = Array.isArray(item.receiver_agents) ? item.receiver_agents : [];
    const agentId =
      str(item.agent_thread_id) ??
      (Array.isArray(item.receiver_thread_ids) ? str(item.receiver_thread_ids[0]) : undefined);
    if (!agentId) return;
    event.agentId = agentId;
    this.changed.add(event);
    // `/root/fix_login`: the name the model gave the task; else the nickname Codex shows.
    const name =
      str(item.agent_path)?.split("/").filter(Boolean).at(-1) ?? str(obj(receiver)?.agent_nickname);
    if (name) this.listener.run?.(event, { name });
  }

  private responseItem(no: number, ts: string, item: Json): void {
    switch (item.type) {
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call": {
        this.wentOn();
        const callId = str(item.call_id);
        if (!callId) break;
        const namespace = str(item.namespace)?.replace(/_+$/, "");
        const rawName =
          str(item.name) ?? (item.type === "local_shell_call" ? "local_shell" : "unknown");
        const args = item.type === "function_call" ? parseJson(str(item.arguments)) : undefined;
        const input = str(item.input);
        const action = obj(item.action);
        const name = namespace?.startsWith("mcp__")
          ? `${namespace}__${rawName}`
          : namespace
            ? `${namespace}.${rawName}`
            : rawName;
        this.tools.set(callId, name);

        const cwd = str(args?.workdir) ?? str(action?.working_directory) ?? this.cwd;
        const command = commandOf(rawName, args, action);
        let paths: string[] = [];
        if (rawName === "apply_patch") {
          paths = patchPaths(input ?? str(args?.input) ?? "");
        } else if (command) {
          paths = command.startsWith("apply_patch") ? patchPaths(command) : shellReadPaths(command);
        }
        paths = paths.map((p) => absolute(p, cwd));
        const call = this.push(no, ts, {
          type: "tool.call",
          callId,
          tool: name,
          inputDigest: digestOf(item.arguments ?? input ?? action ?? null),
          ...(paths.length > 0 ? { paths } : {}),
        });
        // A patch in a shell command is file content.
        if (command && !command.startsWith("apply_patch")) this.listener.call?.(call, command);

        // Skills: read through the skills tool, or SKILL.md read with a shell command.
        if (namespace === "skills" && rawName === "read") {
          const skill = str(args?.package);
          if (skill) this.push(no, ts, { type: "skill.invoked", skill, by: "model", callId });
        }
        for (const path of paths) {
          const skill = /\/([^/]+)\/SKILL\.md$/i.exec(path)?.[1];
          if (skill && rawName !== "apply_patch")
            this.push(no, ts, { type: "skill.invoked", skill, by: "model", callId });
        }
        if (rawName === "spawn_agent") {
          const agent =
            str(args?.agent_type) ??
            str(args?.agent_role) ??
            str(args?.role) ??
            str(args?.agent) ??
            UNNAMED;
          const event = this.push(no, ts, { type: "agent.spawned", agent, callId });
          this.spawns.set(callId, event as SpawnEvent);
        }
        const mcp = namespace?.startsWith("mcp__")
          ? { server: namespace.slice(5), tool: rawName }
          : rawName.startsWith("mcp__") && rawName.lastIndexOf("__") > 5
            ? {
                server: rawName.slice(5, rawName.lastIndexOf("__")),
                tool: rawName.slice(rawName.lastIndexOf("__") + 2),
              }
            : undefined;
        if (mcp && !this.mcpCalls.has(callId)) {
          this.mcpCalls.add(callId);
          this.push(no, ts, { type: "mcp.call", ...mcp, callId });
        }
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const callId = str(item.call_id);
        if (!callId) break;
        const text = outputText(item.output);
        this.push(no, ts, {
          type: "tool.result",
          callId,
          tool: this.tools.get(callId) ?? "unknown",
          status: statusOf(text),
          resultBytes: utf8Size(text),
        });
        break;
      }
      case "compaction":
        this.compaction(no, ts);
        break;
      case "message":
        if (item.role === "assistant") this.wentOn();
        break;
      default:
        break;
    }
  }
}

/**
 * Tool inputs and the final reply of a headless run, for the graders. They
 * stay in memory; `importTrace` keeps digests only. Shell calls get a
 * `command` string so `Bash(...)`-style patterns match whatever the tool generation.
 */
export async function runDetails(
  source: TraceSource,
): Promise<{ toolInputs: Map<string, unknown>; lastMessage?: string }> {
  const toolInputs = new Map<string, unknown>();
  let lastMessage: string | undefined;
  for (const file of source.files) {
    for (const { entry } of await readJsonLines(file)) {
      const payload = obj(entry.payload);
      if (!payload) continue;
      const main = file === source.path;
      if (entry.type === "event_msg" && payload.type === "agent_message" && main) {
        const text = str(payload.message);
        if (text) lastMessage = text;
        continue;
      }
      if (entry.type !== "response_item") continue;
      if (payload.type === "message" && payload.role === "assistant" && main) {
        const text = inputText(payload.content);
        if (text) lastMessage = text;
        continue;
      }
      const callId = str(payload.call_id);
      if (!callId) continue;
      const action = obj(payload.action);
      if (payload.type === "function_call") {
        const raw = str(payload.arguments);
        const args = parseJson(raw);
        const command = commandOf(str(payload.name) ?? "", args, action);
        toolInputs.set(callId, args ? { ...args, ...(command ? { command } : {}) } : (raw ?? null));
      } else if (payload.type === "custom_tool_call") {
        toolInputs.set(callId, { input: str(payload.input) ?? "" });
      } else if (payload.type === "local_shell_call") {
        const command = commandOf("local_shell", undefined, action);
        toolInputs.set(callId, { ...(action ?? {}), ...(command ? { command } : {}) });
      }
    }
  }
  return { toolInputs, ...(lastMessage !== undefined ? { lastMessage } : {}) };
}

/** Prompts typed in the root rollout of one session; subagent rollouts hold tasks. */
export async function* minePrompts(source: TraceSource): AsyncIterable<MinedPrompt> {
  const lines = await readJsonLines(source.path);
  const meta = metaOf(lines.find((l) => l.entry.type === "session_meta")?.entry);
  // A subagent rollout: its first message is the task its parent wrote.
  if (!meta.id || meta.parent) return;
  const sessionId = meta.id;
  const prompts: MinedPrompt[] = [];
  const reader = new RolloutReader(
    { file: source.path, path: [MAIN], sessionId },
    { prompt: (p) => prompts.push({ sessionId, ...p }) },
  );
  reader.read(lines);
  yield* prompts;
}

/** Reads the rollout of a subagent, given the reader of its parent. */
export function childReader(
  file: string,
  meta: Meta & { id: string },
  startedAt: string,
  parent: { reader: RolloutReader; path: string[] },
  sessionId: string,
  listener?: TextListener,
): { reader: RolloutReader; path: string[] } {
  const path = [...parent.path, `${meta.role ?? UNNAMED}#${meta.id}`];
  const turn = parent.reader.turnAt(startedAt);
  const reader = new RolloutReader(
    {
      file,
      sessionId,
      path,
      child: meta.id,
      ...(turn !== undefined ? { turn } : {}),
      ...(meta.copied ? { copied: meta.copied } : {}),
    },
    listener,
  );
  return { reader, path };
}

/** Events of one session: the root rollout, then each subagent rollout under its parent. */
export async function* importTrace(source: TraceSource): AsyncIterable<TraceEvent> {
  const files = await Promise.all(
    source.files.map(async (file) => {
      const lines = await readJsonLines(file);
      return {
        file,
        lines,
        meta: metaOf(lines.find((l) => l.entry.type === "session_meta")?.entry),
      };
    }),
  );
  const root = files.find((f) => f.file === source.path);
  const sessionId = root?.meta.id;
  if (!root || !sessionId) return; // before v0.33: no envelope, no timestamps
  const main = new RolloutReader({ file: root.file, path: [MAIN], sessionId });
  main.read(root.lines);
  const start = main.start();
  if (!start) return;

  const readers = new Map([[sessionId, { reader: main, path: [MAIN] }]]);
  const pending = files.filter((f) => f !== root && f.meta.id);
  for (let progress = true; progress; ) {
    progress = false;
    for (const f of [...pending]) {
      const parent = f.meta.parent ? readers.get(f.meta.parent) : undefined;
      const { id } = f.meta;
      if (!id || !parent) continue;
      const startedAt = str(f.lines[0]?.entry.timestamp) ?? "";
      const child = childReader(f.file, { ...f.meta, id }, startedAt, parent, sessionId);
      child.reader.read(f.lines);
      readers.set(id, child);
      pending.splice(pending.indexOf(f), 1);
      progress = true;
    }
  }

  yield start;
  const events = [...readers.values()].flatMap((r) => r.reader.events);
  yield* events;
  yield {
    type: "session.end",
    ts:
      events
        .map((e) => e.ts)
        .sort()
        .at(-1) ?? start.ts,
    sessionId,
    agentPath: [MAIN],
    vendor: VENDOR,
    origin: "observed",
    refs: [],
  };
}
