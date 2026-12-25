import { readdir } from "node:fs/promises";
import { basename, join, posix } from "node:path";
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
  shellReadPaths,
  type TraceSource,
  type TraceSourceOptions,
  utf8Size,
} from "@daedalyze/adapter-kit";
import type { TraceEvent } from "@daedalyze/ir";
import { VENDOR } from "./common.ts";

/**
 * Import of Copilot CLI session logs, as version 1.0.129 writes them.
 *
 * Each session has a directory `~/.copilot/session-state/<id>/`; its
 * `events.jsonl` has a line per event, `{type, data, id, timestamp, parentId}`,
 * and a resumed session goes on in the same file. Subagents, at any depth,
 * write into the file of their session: their lines carry an `agentId`. Of
 * sessions that ran elsewhere only the first line is read, for its `cwd`.
 *
 * Hooks are logged by event, not by hook: one pair of lines says that the
 * hooks of `preToolUse` were due for these tool calls, not which of them had a
 * matching `matcher`. So `hook.fired` names the event and the tool, and the
 * engine finds the hooks (`builtins.hookRuns`).
 *
 * Privacy: prompts, tool arguments and results are reduced to sizes and
 * digests; only names, file paths and error messages of the session are kept.
 */

const MAIN = "main";
export const LOG = "events.jsonl";

const obj = asObject;
const str = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined);
const int = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : undefined;
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const absolute = (path: string, cwd: string | undefined): string =>
  /^(?:~|[A-Za-z]:)?[/\\]/.test(path) || !cwd
    ? path
    : posix.join(cwd.replace(/\\/g, "/"), path.replace(/\\/g, "/"));

// ---------- sources ----------

/** The logs in a directory of sessions, or that of one session. */
async function logsIn(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    if (entries.some((e) => e.isFile() && e.name === LOG)) return [join(dir, LOG)];
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => join(dir, e.name, LOG))
      .sort();
  } catch {
    return [];
  }
}

/** Copilot sessions that were started in the repository or below it. */
export async function traceSources(
  repo: RepoRef,
  options: TraceSourceOptions = {},
): Promise<TraceSource[]> {
  const { from } = options;
  const files =
    from && basename(from) === LOG
      ? [from]
      : await logsIn(from ?? join(homeDirOf(repo), ".copilot", "session-state"));
  const sources = await Promise.all(
    files.map(async (path): Promise<TraceSource[]> => {
      // A directory without a log, or one that cannot be read, is no session.
      const first = await firstJsonLine(path, (e) => e.type === "session.start", 1);
      const data = obj(first?.data);
      const sessionId = str(data?.sessionId);
      const cwd = str(obj(data?.context)?.cwd);
      if (!sessionId || !(from || (cwd && isPathUnder(cwd, repo.root)))) return [];
      return [{ path, sessionId, files: [path] }];
    }),
  );
  return sources.flat();
}

// ---------- reader ----------

type Returned = Extract<TraceEvent, { type: "agent.returned" }>;
type Call = Extract<TraceEvent, { type: "tool.call" }>;

/** An agent of the session: the main one, or a run of a subagent. */
interface Agent {
  path: string[];
  turn?: number;
  /** Id of the run of a subagent. */
  id?: string;
}

/** Tools the `command` of which is a shell command. */
export const SHELLS: readonly string[] = ["bash", "powershell"];

/** The argument that says what a call was asked to do. */
const INPUT_TEXT = new Map([
  ...SHELLS.map((tool) => [tool, "command"] as const),
  ["grep", "pattern"],
  ["rg", "pattern"],
  ["glob", "pattern"],
  ["web_fetch", "url"],
  ["web_search", "query"],
  ["task", "description"],
]);

/** Texts a reader gives out besides its events, which hold none. */
export interface TextListener {
  /** The text of each prompt; only for `minePrompts`. */
  prompt?: (prompt: MinedPrompt) => void;
  /** What a call was asked to do; only for `followTrace` with `texts`. */
  call?: (event: TraceEvent, text: string) => void;
  /** What a started subagent is called; only for `followTrace`. */
  run?: (event: TraceEvent, name: RunName) => void;
}

/** What the matcher of an event is compared with, by its name in the input of the hook. */
const SUBJECTS = ["toolName", "agentName", "notificationType", "trigger"];

/** What a hook decided, from what Copilot hands on of its output. */
function decisionOf(output: unknown): "allow" | "block" | "modify" | "none" {
  if (typeof output === "string") return /^denied/i.test(output) ? "block" : "none";
  const answer = obj(output);
  if (!answer) return "none";
  const word = str(answer.permissionDecision) ?? str(answer.behavior) ?? str(answer.decision);
  if (word === "deny" || word === "block") return "block";
  if (answer.modifiedArgs !== undefined || answer.modifiedResult !== undefined) return "modify";
  return word === "allow" ? "allow" : "none";
}

/** Reads the lines of one session in order. No line depends on a later one. */
export class SessionReader {
  readonly events: TraceEvent[] = [];
  /** Events changed after they were made; a follower empties it. */
  readonly changed = new Set<TraceEvent>();
  private readonly main: Agent = { path: [MAIN] };
  private readonly agents = new Map<string, Agent>();
  private readonly calls = new Map<string, Call>();
  private readonly hooks = new Map<string, { ts: string; input: JsonObject }>();
  /** Returns of subagents whose call has no result yet, by the id of the call. */
  private readonly returns = new Map<string, Returned>();
  private readonly answered = new Set<string>();
  /** What the model called the subagents it starts, by the id of the call. */
  private readonly runNames = new Map<string, string>();
  private trigger: string | undefined;
  private cwd: string | undefined;
  private gitRoot: string | undefined;
  private opening: { no: number; ts: string; data: JsonObject; branch?: string } | undefined;
  /** The line being read, and the agent that wrote it. */
  private no = 0;
  private ts = "";
  private agent = this.main;

  constructor(
    private readonly file: string,
    private readonly sessionId: string,
    private readonly listener: TextListener = {},
  ) {}

  start(): TraceEvent | undefined {
    if (!this.opening) return undefined;
    const { no, ts, data, branch } = this.opening;
    return this.event({
      ts,
      agentPath: [MAIN],
      source: { file: this.file, line: no },
      type: "session.start",
      from: "log",
      vendorVersion: str(data.copilotVersion),
      model: str(data.selectedModel),
      cwd: str(obj(data.context)?.cwd),
      gitBranch: branch,
    });
  }

  end(): TraceEvent {
    return this.event({ ts: this.ts, agentPath: [MAIN], type: "session.end" });
  }

  read(lines: readonly JsonLine[]): void {
    for (const { no, entry } of lines) {
      const ts = str(entry.timestamp);
      const data = obj(entry.data);
      if (!ts || !data) continue;
      this.no = no;
      this.ts = ts;
      const agentId = str(entry.agentId);
      if (entry.type === "subagent.started" && agentId) this.subagentStart(agentId, data);
      this.agent = agentId ? this.agentOf(agentId) : this.main;
      this.line(str(entry.type), data);
    }
  }

  private event(fields: JsonObject & { type: TraceEvent["type"] }): TraceEvent {
    const event: JsonObject = {
      sessionId: this.sessionId,
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      ...fields,
    };
    for (const [key, value] of Object.entries(event)) if (value === undefined) delete event[key];
    return event as unknown as TraceEvent;
  }

  private push(fields: JsonObject & { type: TraceEvent["type"] }, agent = this.agent): TraceEvent {
    const event = this.event({
      ts: this.ts,
      turn: agent.turn,
      agentPath: agent.path,
      source: { file: this.file, line: this.no },
      ...fields,
    });
    this.events.push(event);
    return event;
  }

  private line(type: string | undefined, data: JsonObject): void {
    switch (type) {
      case "session.start":
        this.opening ??= { no: this.no, ts: this.ts, data };
        this.context(obj(data.context));
        break;
      case "session.resume":
        this.context(obj(data.context));
        break;
      case "session.context_changed":
        this.context(data);
        break;
      case "user.message":
        this.prompt(data);
        break;
      case "session.usage_record":
        this.modelCall(obj(data.usage));
        break;
      case "tool.execution_start":
        this.toolCall(data);
        break;
      case "tool.execution_complete":
        this.toolResult(data);
        break;
      case "permission.completed": {
        const tool = this.calls.get(str(data.toolCallId) ?? "")?.tool;
        const kind = str(obj(data.result)?.kind);
        if (!tool || !kind) break;
        const decision = kind.startsWith("denied") ? "deny" : "allow";
        this.push({ type: "permission.requested", tool, decision });
        break;
      }
      case "hook.start": {
        const id = str(data.hookInvocationId);
        if (id) this.hooks.set(id, { ts: this.ts, input: obj(data.input) ?? {} });
        break;
      }
      case "hook.end":
        this.hookEnd(data);
        break;
      case "skill.invoked": {
        const skill = str(data.name);
        const by = str(data.trigger)?.startsWith("user") ? "user" : "model";
        if (skill) this.push({ type: "skill.invoked", skill, by });
        break;
      }
      case "system.notification": {
        const kind = obj(data.kind);
        const path = str(kind?.sourcePath);
        if (kind?.type !== "instruction_discovered" || !path) break;
        const file = absolute(path, this.gitRoot ?? this.cwd);
        this.push({ type: "instruction.loaded", reason: "lazy-path", file });
        break;
      }
      case "subagent.completed":
      case "subagent.failed":
        this.subagentEnd(data);
        break;
      case "session.compaction_start":
        this.trigger = str(data.trigger);
        break;
      case "session.compaction_complete":
        this.compaction(data);
        break;
      case "session.error":
        this.error(str(data.errorType) ?? "session", str(data.message));
        break;
      case "abort":
        this.error("turn_aborted", str(data.reason));
        break;
      default:
        break;
    }
  }

  private error(errorType: string, message = ""): void {
    this.push({ type: "error", errorType, message: message.slice(0, 300) });
  }

  private context(context: JsonObject | undefined): void {
    this.cwd = str(context?.cwd) ?? this.cwd;
    this.gitRoot = str(context?.gitRoot) ?? this.gitRoot;
    const branch = str(context?.branch);
    if (this.opening && branch) this.opening.branch ??= branch;
  }

  /** What Copilot or another agent says in place of the user has a `source`. */
  private prompt(data: JsonObject): void {
    const source = str(data.source);
    if (this.agent !== this.main || (source !== undefined && source !== "user")) return;
    const { sessionId, ts } = this;
    const text = str(data.content) ?? "";
    const turn = (this.main.turn ?? 0) + 1;
    this.main.turn = turn;
    this.push({ type: "prompt.submitted", bytes: utf8Size(text) });
    this.listener.prompt?.({ sessionId, turn, ts, text });
  }

  private modelCall(usage: JsonObject | undefined): void {
    if (!usage) return;
    const cached = int(usage.cacheReadTokens) ?? 0;
    this.push({
      type: "model.call",
      model: str(usage.model) ?? "unknown",
      // Copilot counts cached tokens inside `inputTokens`; the schema keeps them apart.
      inputTokens: Math.max(0, (int(usage.inputTokens) ?? 0) - cached),
      outputTokens: int(usage.outputTokens) ?? 0,
      cachedTokens: cached,
      cacheWriteTokens: int(usage.cacheWriteTokens),
      durationMs: int(usage.duration),
    });
  }

  private compaction(data: JsonObject): void {
    const trigger = this.trigger === "auto" || this.trigger === "manual" ? this.trigger : undefined;
    this.trigger = undefined;
    if (data.success !== true) return;
    // The call that writes the summary has no usage record of its own.
    this.modelCall(obj(data.compactionTokensUsed));
    this.push({
      type: "context.compacted",
      tokensBefore: int(data.preCompactionTokens) ?? 0,
      tokensAfter: int(data.postCompactionTokens),
      trigger,
    });
  }

  // ---------- tools ----------

  private toolCall(data: JsonObject): void {
    const callId = str(data.toolCallId);
    const tool = str(data.toolName);
    if (!callId || !tool) return;
    const args = obj(data.arguments);
    const command = SHELLS.includes(tool) ? str(args?.command) : undefined;
    const path = str(args?.path);
    const paths = command ? shellReadPaths(command) : path ? [path] : [];
    const call = this.push({
      type: "tool.call",
      callId,
      tool,
      inputDigest: digestOf(data.arguments ?? null),
      paths: paths.length > 0 ? paths.map((p) => absolute(p, this.cwd)) : undefined,
    });
    this.calls.set(callId, call as Call);
    const text = str(args?.[INPUT_TEXT.get(tool) ?? ""]);
    if (text) this.listener.call?.(call, text);
    const run = tool === "task" ? str(args?.description) || str(args?.name) : undefined;
    if (run) this.runNames.set(callId, run);
    // `mcpServerName` may have other characters than the name in the config.
    const server = str(data.mcpConfigServerName) ?? str(data.mcpServerName);
    if (server)
      this.push({ type: "mcp.call", server, tool: str(data.mcpToolName) ?? tool, callId });
  }

  private toolResult(data: JsonObject): void {
    const callId = str(data.toolCallId);
    if (!callId) return;
    const call = this.calls.get(callId);
    // `apply_patch` names its files in the text of the patch only.
    const edited = list(data.fileEdits).flatMap((edit) => str(obj(edit)?.path) ?? []);
    if (call && !call.paths && edited.length > 0) {
      call.paths = edited.map((path) => absolute(path, this.cwd));
      this.changed.add(call);
    }
    const error = obj(data.error);
    // A command that fails is a success of the tool.
    const failed = data.success !== true || !!int(obj(data.shellExecution)?.exitCode);
    const text = str(obj(data.result)?.content) ?? str(error?.message) ?? "";
    const resultTokens = int(obj(obj(data.toolTelemetry)?.metrics)?.result_token_count);
    this.push({
      type: "tool.result",
      callId,
      tool: call?.tool ?? "unknown",
      status: error?.code === "denied" ? "denied" : failed ? "error" : "ok",
      resultTokens,
      resultBytes: utf8Size(text),
    });
    // The result of the call that started a subagent is what it handed back.
    const returned = this.returns.get(callId);
    if (returned && resultTokens !== undefined) {
      returned.returnedTokens = resultTokens;
      this.changed.add(returned);
    }
    this.returns.delete(callId);
    this.answered.add(callId);
  }

  // ---------- hooks ----------

  private hookEnd(data: JsonObject): void {
    const id = str(data.hookInvocationId) ?? "";
    const rawEvent = str(data.hookType);
    const run = this.hooks.get(id);
    if (!rawEvent || !run) return;
    this.hooks.delete(id);
    const { input } = run;
    const code = /failed with code (\d+)/.exec(str(obj(data.error)?.message) ?? "")?.[1];
    // The call does not run when a hook before it fails.
    const stopped = data.success === false && rawEvent === "preToolUse";
    const fired = (subject: string | undefined, callId: string | undefined, output: unknown) =>
      this.push({
        type: "hook.fired",
        rawEvent,
        hookName: subject === undefined ? undefined : `${rawEvent}:${subject}`,
        decision: stopped ? "block" : decisionOf(output),
        exitCode: code === undefined ? undefined : Number(code),
        durationMs: Math.max(0, Date.parse(this.ts) - Date.parse(run.ts)),
        callId,
      });
    // `preToolUse` of calls made at once is one run, with an answer for each call.
    const calls = list(input.toolCalls).flatMap((call): JsonObject[] => {
      const known = obj(call);
      return known ? [known] : [];
    });
    for (const call of calls) {
      const callId = str(call.id);
      fired(str(call.name), callId, callId && obj(data.output)?.[callId]);
    }
    if (calls.length > 0) return;
    const subject = SUBJECTS.flatMap((key) => str(input[key]) ?? [])[0];
    fired(subject, str(input.toolCallId), data.output);
  }

  // ---------- subagents ----------

  /** A subagent that was not announced is one all the same. */
  private agentOf(id: string): Agent {
    return this.agents.get(id) ?? this.addAgent(id, "agent", this.main);
  }

  private addAgent(id: string, name: string, parent: Agent): Agent {
    const agent: Agent = {
      id,
      path: [...parent.path, `${name}#${id}`],
      ...(parent.turn !== undefined ? { turn: parent.turn } : {}),
    };
    this.agents.set(id, agent);
    return agent;
  }

  private subagentStart(id: string, data: JsonObject): void {
    const name = str(data.agentName);
    if (!name) return;
    const parent = this.agents.get(str(data.parentId) ?? "") ?? this.main;
    this.addAgent(id, name, parent);
    const callId = str(data.toolCallId);
    const event = this.push({ type: "agent.spawned", agent: name, agentId: id, callId }, parent);
    const run = this.runNames.get(callId ?? "");
    if (run) this.listener.run?.(event, { name: run });
  }

  private subagentEnd(data: JsonObject): void {
    const { id, path } = this.agent;
    const callId = str(data.toolCallId);
    const name = str(data.agentName);
    if (!id || !name) return;
    const error = str(data.error);
    if (error !== undefined) this.error("subagent", error);
    const event = this.push({
      type: "agent.returned",
      agentPath: path.slice(0, -1),
      agent: name,
      agentId: id,
      callId,
      totalTokens: int(data.totalTokens),
      durationMs: int(data.durationMs),
    });
    // One in the background gave its call a result long before, and that is only its id.
    if (callId && !this.answered.has(callId)) this.returns.set(callId, event as Returned);
  }
}

async function readSession(
  source: TraceSource,
  listener?: TextListener,
): Promise<SessionReader | undefined> {
  const lines = await readJsonLines(source.path);
  const start = lines.find(({ entry }) => entry.type === "session.start");
  const sessionId = str(obj(start?.entry.data)?.sessionId);
  if (!sessionId) return undefined;
  const reader = new SessionReader(source.path, sessionId, listener);
  reader.read(lines);
  return reader;
}

/** Events of one session, those of its subagents between them. */
export async function* importTrace(source: TraceSource): AsyncIterable<TraceEvent> {
  const reader = await readSession(source);
  const start = reader?.start();
  if (!reader || !start) return;
  yield start;
  yield* reader.events;
  yield reader.end();
}

/**
 * Tool inputs and the final reply of a headless run, for the graders. They
 * stay in memory; `importTrace` keeps digests only.
 */
export async function runDetails(
  source: TraceSource,
): Promise<{ toolInputs: Map<string, unknown>; lastMessage?: string }> {
  const toolInputs = new Map<string, unknown>();
  let lastMessage: string | undefined;
  for (const { entry } of await readJsonLines(source.path)) {
    const data = obj(entry.data);
    const callId = str(data?.toolCallId);
    if (entry.type === "tool.execution_start" && callId)
      toolInputs.set(callId, data?.arguments ?? null);
    // What a subagent says is no reply to the user.
    if (entry.type === "assistant.message" && !entry.agentId)
      lastMessage = str(data?.content) || lastMessage;
  }
  return { toolInputs, ...(lastMessage !== undefined ? { lastMessage } : {}) };
}

/** Prompts the user typed; tasks of subagents and notices of Copilot are none. */
export async function* minePrompts(source: TraceSource): AsyncIterable<MinedPrompt> {
  const prompts: MinedPrompt[] = [];
  await readSession(source, { prompt: (prompt) => prompts.push(prompt) });
  yield* prompts;
}
