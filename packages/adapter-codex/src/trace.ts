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
 * parent by `session_meta.source.subagent.thread_spawn.parent_thread_id`.
 *
 * Privacy: prompts, tool arguments and outputs are reduced to sizes and
 * digests; only tool names, file paths and turn-abort reasons are kept.
 */

const VENDOR = "codex";
const MAIN = "main";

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

/** Session id and parent thread of a `session_meta` payload. */
function metaOf(entry: Json | undefined): {
  id?: string;
  cwd?: string;
  parent?: string;
  role?: string;
} {
  const payload = obj(entry?.payload);
  if (entry?.type !== "session_meta" || !payload) return {};
  const spawn = obj(obj(obj(payload.source)?.subagent)?.thread_spawn);
  const parent = str(spawn?.parent_thread_id) ?? str(payload.parent_thread_id);
  const role =
    str(spawn?.agent_role) ??
    str(payload.agent_role) ??
    str(spawn?.agent_nickname) ??
    str(payload.agent_nickname);
  return {
    ...((str(payload.session_id) ?? str(payload.id))
      ? { id: str(payload.session_id) ?? str(payload.id) }
      : {}),
    ...(str(payload.cwd) ? { cwd: str(payload.cwd) } : {}),
    ...(parent ? { parent } : {}),
    ...(role ? { role } : {}),
  };
}

const isRollout = (name: string) => /^rollout-.+\.jsonl(?:\.zst)?$/.test(name);

async function rolloutFiles(dir: string): Promise<string[]> {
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

interface Context {
  file: string;
  path: string[];
  sessionId: string;
}

class RolloutReader {
  readonly events: TraceEvent[] = [];

  /** `onPrompt` receives the text of each prompt; only `minePrompts` passes it. */
  constructor(
    private readonly onPrompt?: (prompt: { turn: number; ts: string; text: string }) => void,
  ) {}

  private readonly tools = new Map<string, string>();
  private readonly mcpCalls = new Set<string>();
  private turn: number | undefined;
  private model: string | undefined;
  private cwd: string | undefined;
  private lastInput = 0;

  private push(
    ctx: Context,
    no: number,
    ts: string,
    fields: Record<string, unknown> & { type: TraceEvent["type"] },
  ): void {
    this.events.push({
      ts,
      sessionId: ctx.sessionId,
      ...(this.turn !== undefined ? { turn: this.turn } : {}),
      agentPath: ctx.path,
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      source: { file: ctx.file, line: no },
      ...fields,
    } as TraceEvent);
  }

  read(ctx: Context, lines: JsonLine[], child: boolean, turn: number | undefined): void {
    this.turn = turn;
    this.model = undefined;
    const hasRecords = lines.some((l) => l.entry.type === "token_usage_record");
    const hasCompacted = lines.some((l) => l.entry.type === "compacted");
    // Clients of the app server (0.16x) log the typed prompt as a UserMessage item only.
    const promptItems = !lines.some(
      (l) => l.entry.type === "event_msg" && obj(l.entry.payload)?.type === "user_message",
    );
    let lastTotal = "";

    for (const { no, entry } of lines) {
      const ts = str(entry.timestamp);
      const payload = obj(entry.payload);
      if (!ts || !payload) continue;
      switch (entry.type) {
        case "session_meta":
          this.cwd = str(payload.cwd) ?? this.cwd;
          break;
        case "turn_context":
          this.model = str(payload.model) ?? this.model;
          this.cwd = str(payload.cwd) ?? this.cwd;
          break;
        case "event_msg":
          this.eventMsg(ctx, no, ts, payload, child, hasRecords, promptItems, (total) => {
            if (total === lastTotal) return false;
            lastTotal = total;
            return true;
          });
          break;
        case "token_usage_record": {
          const usage = obj(payload.usage);
          if (usage) this.modelCall(ctx, no, ts, usage, str(payload.model));
          break;
        }
        case "response_item":
          this.responseItem(ctx, no, ts, payload, hasCompacted);
          break;
        case "compacted":
          this.push(ctx, no, ts, { type: "context.compacted", tokensBefore: this.lastInput });
          break;
        default:
          break;
      }
    }
  }

  /** A typed prompt opens the next turn. */
  private prompt(ctx: Context, no: number, ts: string, text: string, bytes = utf8Size(text)): void {
    this.turn = (this.turn ?? 0) + 1;
    this.push(ctx, no, ts, { type: "prompt.submitted", bytes });
    this.onPrompt?.({ turn: this.turn, ts, text });
  }

  private modelCall(ctx: Context, no: number, ts: string, usage: Json, model?: string): void {
    const input = int(usage.input_tokens) ?? 0;
    const cached = int(usage.cached_input_tokens) ?? 0;
    const write = int(usage.cache_write_input_tokens);
    this.lastInput = input;
    // Codex counts cached tokens inside input_tokens; the schema keeps them apart.
    this.push(ctx, no, ts, {
      type: "model.call",
      model: model ?? this.model ?? "unknown",
      inputTokens: Math.max(0, input - cached),
      outputTokens: int(usage.output_tokens) ?? 0,
      cachedTokens: cached,
      ...(write !== undefined ? { cacheWriteTokens: write } : {}),
    });
  }

  private eventMsg(
    ctx: Context,
    no: number,
    ts: string,
    payload: Json,
    child: boolean,
    hasRecords: boolean,
    promptItems: boolean,
    changed: (total: string) => boolean,
  ): void {
    switch (payload.type) {
      case "user_message": {
        // The typed text only; injected context arrives as response items.
        if (child) break;
        this.prompt(ctx, no, ts, str(payload.message) ?? "");
        break;
      }
      case "item_completed": {
        const item = obj(payload.item);
        if (child || !promptItems || !/^user_?message$/i.test(str(item?.type) ?? "")) break;
        this.prompt(ctx, no, ts, inputText(item?.content), inputSize(item?.content));
        break;
      }
      case "token_count": {
        const info = obj(payload.info);
        const last = obj(info?.last_token_usage);
        if (hasRecords || !info || !last) break;
        // token_count repeats after rate-limit updates; a new response changes the total.
        if (!changed(JSON.stringify(info.total_token_usage ?? null))) break;
        this.modelCall(ctx, no, ts, last);
        break;
      }
      case "mcp_tool_call_end": {
        const callId = str(payload.call_id);
        const invocation = obj(payload.invocation);
        const server = str(invocation?.server);
        const tool = str(invocation?.tool);
        if (!server || !tool || (callId && this.mcpCalls.has(callId))) break;
        if (callId) this.mcpCalls.add(callId);
        this.push(ctx, no, ts, { type: "mcp.call", server, tool, ...(callId ? { callId } : {}) });
        break;
      }
      case "turn_aborted":
        this.push(ctx, no, ts, {
          type: "error",
          errorType: "turn_aborted",
          message: (str(payload.reason) ?? "").slice(0, 300),
        });
        break;
      case "task_complete":
      case "turn_complete": {
        const error = payload.error;
        if (error) {
          const message = str(error) ?? str(obj(error)?.message) ?? "turn failed";
          this.push(ctx, no, ts, {
            type: "error",
            errorType: "turn",
            message: message.slice(0, 300),
          });
        }
        break;
      }
      default:
        break;
    }
  }

  private responseItem(
    ctx: Context,
    no: number,
    ts: string,
    item: Json,
    hasCompacted: boolean,
  ): void {
    switch (item.type) {
      case "function_call":
      case "custom_tool_call":
      case "local_shell_call": {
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
        this.push(ctx, no, ts, {
          type: "tool.call",
          callId,
          tool: name,
          inputDigest: digestOf(item.arguments ?? input ?? action ?? null),
          ...(paths.length > 0 ? { paths } : {}),
        });

        // Skills: read through the skills tool, or SKILL.md read with a shell command.
        if (namespace === "skills" && rawName === "read") {
          const skill = str(args?.package);
          if (skill) this.push(ctx, no, ts, { type: "skill.invoked", skill, by: "model", callId });
        }
        for (const path of paths) {
          const skill = /\/([^/]+)\/SKILL\.md$/i.exec(path)?.[1];
          if (skill && rawName !== "apply_patch")
            this.push(ctx, no, ts, { type: "skill.invoked", skill, by: "model", callId });
        }
        if (rawName === "spawn_agent") {
          const agent =
            str(args?.agent_type) ??
            str(args?.agent_role) ??
            str(args?.role) ??
            str(args?.agent) ??
            "agent";
          this.push(ctx, no, ts, { type: "agent.spawned", agent, callId });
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
          this.push(ctx, no, ts, { type: "mcp.call", ...mcp, callId });
        }
        break;
      }
      case "function_call_output":
      case "custom_tool_call_output": {
        const callId = str(item.call_id);
        if (!callId) break;
        const text = outputText(item.output);
        this.push(ctx, no, ts, {
          type: "tool.result",
          callId,
          tool: this.tools.get(callId) ?? "unknown",
          status: statusOf(text),
          resultBytes: utf8Size(text),
        });
        break;
      }
      case "compaction":
        // Remote compaction; local compaction writes a `compacted` line instead.
        if (!hasCompacted)
          this.push(ctx, no, ts, { type: "context.compacted", tokensBefore: this.lastInput });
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
  const reader = new RolloutReader((p) => prompts.push({ sessionId, ...p }));
  reader.read({ file: source.path, path: [MAIN], sessionId }, lines, false, undefined);
  yield* prompts;
}

/** Events of one session: the root rollout, then each subagent rollout under its parent. */
export async function* importTrace(source: TraceSource): AsyncIterable<TraceEvent> {
  const files = await Promise.all(
    source.files.map(async (file) => {
      const lines = await readJsonLines(file);
      const first = lines.find((l) => l.entry.type === "session_meta");
      return { file, lines, meta: metaOf(first?.entry), payload: obj(first?.entry.payload) };
    }),
  );
  const root = files.find((f) => f.file === source.path);
  if (!root?.meta.id || !root.payload) return; // before v0.33: no envelope, no timestamps
  const sessionId = root.meta.id;
  const firstTs = root.lines.map((l) => str(l.entry.timestamp)).find((t) => t !== undefined);
  if (!firstTs) return;
  const model = root.lines
    .filter((l) => l.entry.type === "turn_context")
    .map((l) => str(obj(l.entry.payload)?.model))
    .find((m) => m !== undefined);
  const git = obj(root.payload.git);

  const reader = new RolloutReader();
  reader.read({ file: root.file, path: [MAIN], sessionId }, root.lines, false, undefined);

  // Subagents: place each under its parent; the spawning call itself is not linked in the log.
  const paths = new Map<string, string[]>([[sessionId, [MAIN]]]);
  const pending = files.filter((f) => f !== root && f.meta.id);
  let progress = true;
  while (pending.length > 0 && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const f = pending[i];
      const parent = f?.meta.parent ? paths.get(f.meta.parent) : undefined;
      if (!f?.meta.id || !parent) continue;
      const path = [...parent, `${f.meta.role ?? "agent"}#${f.meta.id}`];
      paths.set(f.meta.id, path);
      // The child runs within the parent's turn that was current when it started.
      const start = f.lines.map((l) => str(l.entry.timestamp)).find((t) => t !== undefined) ?? "";
      const turn = reader.events
        .filter((e) => e.agentPath.join(">") === parent.join(">") && e.ts <= start)
        .at(-1)?.turn;
      reader.read({ file: f.file, path, sessionId }, f.lines, true, turn);
      pending.splice(i, 1);
      i -= 1;
      progress = true;
    }
  }

  yield {
    type: "session.start",
    ts: firstTs,
    sessionId,
    agentPath: [MAIN],
    vendor: VENDOR,
    origin: "observed",
    refs: [],
    source: { file: root.file, line: root.lines[0]?.no ?? 1 },
    from: "log",
    ...(str(root.payload.cli_version) ? { vendorVersion: str(root.payload.cli_version) } : {}),
    ...(model ? { model } : {}),
    ...(root.meta.cwd ? { cwd: root.meta.cwd } : {}),
    ...(str(git?.branch) ? { gitBranch: str(git?.branch) } : {}),
  };
  yield* reader.events;
  yield {
    type: "session.end",
    ts:
      reader.events
        .map((e) => e.ts)
        .sort()
        .at(-1) ?? firstTs,
    sessionId,
    agentPath: [MAIN],
    vendor: VENDOR,
    origin: "observed",
    refs: [],
  };
}
