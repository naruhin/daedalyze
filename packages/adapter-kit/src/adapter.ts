import { createHash } from "node:crypto";
import type {
  AgentNode,
  HarnessIR,
  HookNode,
  IRNode,
  Layer,
  McpServerNode,
  NodeKind,
  Origin,
  SourceRef,
  TraceEvent,
} from "@daedalyze/ir";

/**
 * A repository on disk. All paths an adapter reports are relative to `root`,
 * except files of the user layer, which start with `~/` and are relative to
 * `homeDir`, and files of the managed layer (see `MANAGED_PREFIX`).
 */
export interface RepoRef {
  root: string;
  /**
   * Repo-relative POSIX directory the vendor CLI is started in. Default: the
   * root. It decides which nested configuration is loaded at start and which
   * only on demand.
   */
  launchDir?: string;
  /**
   * Home directory the user layer is read from. Default: the current user's
   * home directory. Tests point it at a fake home.
   */
  homeDir?: string;
  /**
   * What vendors keep elsewhere than in the home directory, by its path there
   * (`.codex`). Source files keep that path (`~/.codex/config.toml`), so a moved
   * directory gives the same IR and the same private places as one in the home.
   * See `HarnessAdapter.homeVariable`.
   */
  movedHome?: Readonly<Record<string, MovedHome>>;
  /**
   * Per vendor id, the system directory its managed layer is read from. A
   * vendor without an entry has no managed layer. See `HarnessAdapter.managedDir`.
   */
  managedDirs?: Readonly<Record<string, string>>;
}

export interface MovedHome {
  /** Absolute path. */
  path: string;
  /** It is a file, not a directory. */
  file?: true;
}

/** An environment variable that names another place for the directory of a vendor. */
export interface HomeVariable {
  name: string;
  /** The directory is this one below the value of the variable: `opencode` of `XDG_CONFIG_HOME`. */
  below?: string;
  /** The directory it stands for, relative to the home: `.codex`. */
  directory: string;
  /** Files next to that directory which move into it. */
  files?: readonly string[];
}

/** Layers to read. Adapters read `project` and `local` by default; `user` and `managed` on request. */
export type LayerSet = readonly Layer[];

export interface Detection {
  vendor: string;
  /** Repo-relative files that made the adapter recognise the vendor. */
  files: string[];
  /**
   * Nothing in the repository is written for this vendor: it only reads files of
   * another one, or is set up in the home of the user (with the layer `user`).
   * Its context can be computed, but it is not taken for a vendor the
   * repository supports: `drift` and scenario runs leave it out unless asked.
   */
  borrowed?: true;
  /**
   * With `borrowed`: nearly every repository has such files, so they do not show
   * that this vendor is used here. Its part then stands next to the harness, for
   * those who ask for it, and is no part of the findings and edits.
   */
  apart?: true;
  /** Version of the vendor CLI, when it is installed and was asked. */
  cliVersion?: string;
}

/** A point in a session at which the context composition is asked for. */
export type ContextPoint =
  | { phase: "session-start"; agent?: string }
  | { phase: "file-access"; path: string; agent?: string }
  | { phase: "skill-invoke"; skill: string; agent?: string };

export interface LoadedItem {
  nodeId: string;
  /**
   * `full` = the node's content; `metadata` = name and description (skills,
   * agents, commands listed for selection); `name` = only the name and the
   * file path (e.g. deferred MCP tools, Codex skill listing without
   * descriptions).
   */
  part: "full" | "metadata" | "name";
  /** The vendor cuts the text to this size, e.g. a per-file or per-description limit. */
  truncate?: { unit: "chars" | "bytes"; max: number };
  reason: string;
  /** `unknown` marks an assumption the vendor docs do not confirm. */
  origin: Origin;
}

/**
 * Something the adapter could not read, or read as nothing. Such gaps leave no
 * node behind, so `parse` has nowhere to report them. Also what only a look at
 * the files can tell about a node.
 * - `nothing-matched`: the config names files that are not there;
 * - `invalid-metadata`: a file whose metadata cannot be parsed;
 * - `unread-link`: a link that leads outside the repository or to nothing;
 * - `links-as-text`: links that git checked out as text files, which hold the path of their target;
 * - `undeclared-directory`: looks like a harness, but no source describes it;
 * - `nested-harness`: nothing is found from the launch directory, but from others below or beside it;
 * - `unread-plugins`: the repository offers plugins, and it does not load them itself;
 * - `home-not-read`: a source is in the home directory, and the user layer is not read;
 * - `shared-files`: a described source names files a vendor reads itself, and they are counted there;
 * - `hook-not-approved`: the vendor runs a hook only after the user has reviewed it, which is open;
 * - `missing-hook-script`: a hook runs a file of the repository that is not there;
 * - `unrestricted-shell`: the settings let the agent run any command unasked or without a sandbox.
 */
export interface SourceDiagnostic {
  code:
    | "nothing-matched"
    | "invalid-metadata"
    | "unread-link"
    | "links-as-text"
    | "undeclared-directory"
    | "nested-harness"
    | "unread-plugins"
    | "home-not-read"
    | "shared-files"
    | "hook-not-approved"
    | "missing-hook-script"
    | "unrestricted-shell";
  /** Instead of the default level of the rule, when this case is graver or milder. */
  level?: "error" | "warn" | "info";
  message: string;
  recommendation: string;
  source: SourceRef;
  /** Vendor of the nodes concerned, when there is one. */
  vendor?: string;
  /** The node concerned, when it is known. */
  nodeId?: string;
  /** For `undeclared-directory`: the directory as `describe` of a patch takes it. */
  directory?: string;
}

/** What the settings of a vendor allow of the permissions that a policy forbids. */
export interface ForbiddenGrants {
  grants: ForbiddenGrant[];
  /** Patterns that mean nothing to this vendor, so nothing can be said of them. */
  unread: string[];
  /** Patterns the vendor knows and the files do not settle, each with the reason. */
  unsure?: { denied: string; reason: string; recommendation: string }[];
}

export interface ForbiddenGrant {
  /** The pattern of the policy. */
  denied: string;
  /** `rule`: an allow rule; `mode`: the permission mode; `default`: the vendor never asks for it. */
  by: "rule" | "mode" | "default";
  /**
   * `ruleDigest` of the rule. Its text stays in the adapter, since rules may
   * hold tokens.
   */
  digest: string;
  /** Absent for `default`, which is written nowhere. */
  source?: SourceRef;
  /** The component that brings the rule, when it is not the settings. */
  nodeId?: string;
  /** What in the shared files settles it with this vendor; else a deny rule for it does. */
  settledBy?: string;
}

/** Something the vendor runs on the machine that the IR has no node for. */
export interface OtherRun {
  /** The setting, or the component whose metadata brings it. */
  name: string;
  /** As configured. May hold a token: for a digest and to find files in it, not to be shown. */
  value: unknown;
  source: SourceRef;
}

/** What a session of a vendor starts with, as far as the files tell. */
export interface SessionDefaults {
  /** The value in force of each setting that is set; `name` in the words of the vendor. */
  settings: { name: string; value: string; layer: Layer }[];
  /** The permission rules that count, as `ruleDigest` of their text, which stays in the adapter. */
  rules: { effect: RuleEffect; digest: string; layer: Layer }[];
  /** There may be more rules, in a file that is not read. */
  partial?: true;
}

export type RuleEffect = "allow" | "ask" | "deny";

/** Stands for a permission rule that must not be shown; the same for the same text. */
export const ruleDigest = (rule: string): string =>
  `sha256:${createHash("sha256").update(rule.trim()).digest("hex").slice(0, 16)}`;

export interface AdapterCapabilities {
  /** Whether "instruction X was loaded" is seen in traces or derived from vendor rules. */
  instructionLoad: "observed" | "computed" | "unknown";
  /** `code` = hooks are programs (OpenCode plugins) and cannot be analysed statically. */
  hooks: "declarative" | "code" | "none";
  traceImport: boolean;
  headlessRun: boolean;
  mcpMock: boolean;
  write: boolean;
}

// The types below are placeholders for phases 1 to 3. Their shape is fixed by
// the spec; fields are added when the corresponding engine part lands.

/**
 * A name the vendor provides itself. A trailing `*` matches a prefix. With
 * `since` (inclusive) and `until` (exclusive) it applies only to sessions of
 * those vendor versions; sessions without a version match every entry.
 */
export type BuiltinName = string | { name: string; since?: string; until?: string };

/**
 * For a vendor that logs the event its hooks run at, not each hook. An event
 * is then taken for a run of every hook whose event and matcher fit, and one
 * that fits none is no sign of a missing hook.
 */
export interface HookRuns {
  /** Names of events in config files that differ from those in the logs. */
  events?: Readonly<Record<string, string>>;
  /** By event as named in the config: the names a matcher may also use for a tool of the logs. */
  tools?: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

/** What a vendor says about one component having an agent started. */
export interface HandsOn {
  /** `unknown`: the vendor does not say, or it depends on what no file here shows. */
  can: "yes" | "no" | "unknown";
  /** What decides it, as a clause: "its list of tools has no Agent". */
  reason: string;
  /** The list of tools that would allow it, when the present one does not. */
  tools?: string[];
}

/** Names the vendor provides without any config file. */
export interface VendorBuiltins {
  agents?: readonly BuiltinName[];
  /** Skills and commands, as they appear in `skill.invoked`. */
  skills?: readonly BuiltinName[];
  /** MCP servers that come from the vendor account, not from a config file. */
  mcpServers?: readonly BuiltinName[];
  /**
   * Built-in tools as named in `tool.call` events, for checks written by a
   * model. A tool whose input has a shell command is marked `shell`.
   */
  tools?: readonly { name: string; shell?: boolean; about: string }[];
  /** What tool names in `tool.call` events mean, names of older versions included. */
  toolUse?: {
    /** Tools that change the files in `paths`. */
    edits?: readonly string[];
    /** Tools that run a shell command. */
    commands?: readonly string[];
  };
  hookRuns?: HookRuns;
}

/** Compares dotted numeric versions (`2.1.10` > `2.1.9`); a pre-release or build suffix is ignored. */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) =>
    v
      .split(/[-+]/)[0]
      ?.split(".")
      .map((p) => Number.parseInt(p, 10) || 0) ?? [];
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** Whether no version of the vendor logs any hook run. */
export const logsNoHooks = (gaps: TraceGaps | undefined): boolean =>
  (gaps?.hooks ?? []).some(
    (g) => g.missing === "all" && !g.since && !g.until && !g.events && !g.except,
  );

/** The gap that applies to runs of `rawEvent` in a session of `version`, the widest first. */
export function hookLogGap(
  gaps: TraceGaps | undefined,
  rawEvent: string,
  version: string | undefined,
): HookLogGap["missing"] | undefined {
  let found: HookLogGap["missing"] | undefined;
  for (const gap of gaps?.hooks ?? []) {
    if (gap.events && !gap.events.includes(rawEvent)) continue;
    if (gap.except?.includes(rawEvent)) continue;
    // A session of unknown version is only hit by gaps of every version.
    if (version === undefined ? gap.since || gap.until : false) continue;
    if (version !== undefined && gap.since && compareVersions(version, gap.since) < 0) continue;
    if (version !== undefined && gap.until && compareVersions(version, gap.until) >= 0) continue;
    if (gap.missing === "all") return "all";
    found = "silent";
  }
  return found;
}

/** Whether `name` is one of the built-in names for a session of `version`. */
export function isBuiltin(
  name: string,
  list: readonly BuiltinName[] | undefined,
  version?: string,
): boolean {
  return (list ?? []).some((entry) => {
    const b = typeof entry === "string" ? { name: entry } : entry;
    const matches = b.name.endsWith("*") ? name.startsWith(b.name.slice(0, -1)) : b.name === name;
    if (!matches || version === undefined) return matches;
    if (b.since && compareVersions(version, b.since) < 0) return false;
    if (b.until && compareVersions(version, b.until) >= 0) return false;
    return true;
  });
}

/**
 * Hook runs a vendor's logs leave out, for some vendor versions. Coverage shows
 * hooks hit by an `all` gap in every session as not observable, and marks
 * counts as lower bounds where a session had any gap.
 */
export interface HookLogGap {
  /** First vendor version with the gap (inclusive); from the start when absent. */
  since?: string;
  /** First version without it (exclusive); still open when absent. */
  until?: string;
  /** Raw hook events affected; every event when absent. */
  events?: readonly string[];
  /** Raw hook events not affected. */
  except?: readonly string[];
  /** `all`: no run is logged; `silent`: runs that printed nothing are not logged. */
  missing: "all" | "silent";
}

export interface TraceGaps {
  hooks?: readonly HookLogGap[];
  /** Nothing the vendor writes says that a running session waits for a permission or an answer. */
  waits?: true;
}

/** One session in the vendor logs. */
export interface TraceSource {
  /** The main log file of the session. */
  path: string;
  /** Vendor session id, when known without reading the file. */
  sessionId?: string;
  /**
   * Every file the session is read from (the main file first, then subagent
   * logs). The store compares their size and mtime to skip unchanged sessions.
   */
  files: string[];
  /**
   * Another value whenever the session changed; compared in place of size and
   * mtime, where many sessions share one file.
   */
  revision?: string;
  /** Names of the configured MCP servers, where a log has only the tools that carry them. */
  mcpServers?: readonly string[];
}

export interface TraceSourceOptions {
  /**
   * A log file or directory to read instead of the vendor's default location.
   * Sessions found there are taken as they are, without matching the repository.
   */
  from?: string;
}

/** A session of the vendor CLI that is running now. */
export interface LiveSession {
  sessionId: string;
  /** Directory the session works in. */
  cwd: string;
  /**
   * `busy`: the model or a tool is working; `waiting`: stopped in the middle of
   * its work until the user answers; `idle`: waiting for the next prompt;
   * `unknown`: the vendor does not say.
   */
  status: "busy" | "waiting" | "idle" | "unknown";
  /** With `waiting`: `permission` to do something, an `answer` to a question, `other`. */
  waitingFor?: "permission" | "answer" | "other";
  /** When it got this status, ISO 8601; absent when the vendor does not say. */
  since?: string;
  /** Title the vendor shows for it. May quote the prompt: show it, never store it. */
  name?: string;
  /** ISO 8601. */
  startedAt?: string;
  vendorVersion?: string;
  /** Where it runs, in the vendor's words: `cli`, `claude-vscode`. */
  entrypoint?: string;
  /** `registry`: the vendor lists it as running; `log`: guessed from a log written just now. */
  via: "registry" | "log";
  /** Its log; absent until the vendor has created the file. */
  source?: TraceSource;
}

/**
 * What a session calls one of its subagent runs. Written by the model, like the
 * title of a session: show it, never store it.
 */
export interface RunName {
  /** What the run was started for, in a few words. */
  name?: string;
  /** Runs started together for one purpose: a phase of a workflow. */
  group?: { id: string; name: string };
}

/** An event of a followed session. The same `seq` again replaces the event sent before. */
export interface FollowedEvent {
  seq: number;
  event: TraceEvent;
  /**
   * Only with `FollowOptions.texts`, on calls that have one: what the call was
   * asked to do, as logged. Not part of the event, so it cannot get into a store.
   */
  text?: string;
  /** On `agent.spawned`, when the log names the run. Not part of the event either. */
  run?: RunName;
}

export interface FollowOptions {
  /**
   * Also give the text of calls: a shell command, a search pattern, a URL. It
   * may hold secrets; the caller cuts them out, shows it and stores nothing.
   */
  texts?: boolean;
  /** The session has ended: nothing more is written, so wait for nothing. */
  ended?: boolean;
}

export interface FollowBatch {
  /** The log was rewritten: forget every earlier event, `events` start over. */
  reset: boolean;
  /** New and changed events, by `seq`. */
  events: FollowedEvent[];
}

/** Reads a session log while it is being written. */
export interface TraceFollower {
  /** What was appended since the last call; the first call reads the log from its start. */
  poll(): Promise<FollowBatch>;
}

/**
 * A prompt the user typed in a session, with its text. Only `minePrompts`
 * returns text; the caller shows it for confirmation before anything is
 * written, and never stores it with the trace.
 */
export interface MinedPrompt {
  sessionId: string;
  /** Turn the prompt opened, as numbered by `importTrace`. */
  turn: number;
  ts: string;
  text: string;
}

/** One headless run of a scenario prompt in a working copy of the repository. */
export interface RunRequest {
  /** Unique id of the run; the session id of its events. */
  runId: string;
  prompt: string;
  /** Working copy of the repository the run may modify; the vendor CLI starts here. */
  workdir: string;
  /**
   * To be called by a driver that changed the copy itself, before the agent
   * starts: so its changes do not count as work of the agent.
   */
  prepared?: () => Promise<void>;
  model?: string;
  maxTurns: number;
  /** Cost the run may still spend, in USD; a CLI that can stop itself at a cost uses it. */
  maxCostUsd?: number;
  timeoutSeconds: number;
  /** Tool permission entries in the vendor's syntax; empty: the vendor's defaults. */
  allowedTools: readonly string[];
  disallowedTools: readonly string[];
  /** Extra environment of the run (`EVAL_*` keys only). */
  env: Readonly<Record<string, string>>;
  /**
   * MCP servers replaced by mocks: server name → mock definition (the
   * runner's format, handed to the mock server as it is). Every other MCP
   * server of the harness is off during the run.
   */
  mcpMocks?: Readonly<Record<string, unknown>>;
  signal?: AbortSignal;
}

/** A mock MCP server as the CLI starts it inside the sandbox (stdio). */
export interface SandboxMcpServer {
  name: string;
  command: string;
  args: string[];
}

/** Paths and MCP servers of the sandbox, as the CLI sees them. */
export interface SandboxInfo {
  home: string;
  workdir: string;
  /** The only MCP servers the run may start; every server of the harness is replaced or off. */
  mcp: readonly SandboxMcpServer[];
}

/**
 * What a run produced. Events follow the trace schema (`session.start` has
 * `from: "run"`). The other fields serve the graders and stay in memory:
 * the store keeps events, verdicts and cost, never the reply or tool inputs.
 */
export interface RunOutcome {
  /** `budget`: the vendor CLI stopped the run at the cost limit it was given (`maxCostUsd`). */
  status: "completed" | "max-turns" | "timeout" | "budget" | "error";
  events: TraceEvent[];
  /** Final reply of the main agent. */
  lastMessage?: string;
  /** The session as JSON lines, for `regex` graders on `trace`. */
  transcript?: string;
  /** Tool inputs by call id, for `input_match` and argument patterns. */
  toolInputs?: ReadonlyMap<string, unknown>;
  /** Cost the vendor reported, in USD. */
  costUsd?: number;
  error?: string;
  /** The working directory as the run saw it, when it differs from the request (a container). */
  workdir?: string;
  /** Network targets the sandbox refused (`host:port`, `http://host`); set by the sandbox driver. */
  blocked?: string[];
}

/** How to start the vendor CLI for one headless run inside a sandbox. */
export interface HeadlessInvocation {
  /** Command and arguments, started in the working copy. */
  argv: string[];
  /** Environment without secrets. */
  env: Record<string, string>;
  /**
   * Credentials: variable in the sandbox → host variables to take it from, in
   * order. Values are passed through the environment, never the command line.
   */
  secrets: Record<string, readonly string[]>;
  /** Files written into the run's empty home directory first, relative to it. */
  homeFiles: Record<string, string>;
  /** Hosts the run may reach (port 443); everything else is blocked. */
  egress: string[];
}

/** What the sandbox hands back after the CLI exits. */
export interface HeadlessExit {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Host paths of the run's home directory and working copy. */
  home: string;
  workdir: string;
  /** The same two paths as the CLI saw them inside the sandbox. */
  sandboxHome: string;
  sandboxWorkdir: string;
}

/**
 * A vendor CLI that can run a prompt non-interactively. The runner builds the
 * sandbox (container image, network, mounts); the adapter knows the flags,
 * the credentials, and how to read the outcome back from the CLI's output
 * and session logs.
 */
export interface HeadlessCli {
  /** npm package that installs the CLI into the sandbox image. */
  install: { npm: string; version: string };
  /** Host variables that can authenticate the CLI; one must be set. */
  credentials: readonly string[];
  /** How to get one of them, a sentence for a person who has none. */
  credentialsHelp?: string;
  /** Request fields the CLI enforces; the runner warns about the others before a batch. */
  supports: { maxTurns: boolean; maxCost: boolean; toolLists: boolean; reportsCost: boolean };
  /**
   * Adjusts the working copy (a host path) before the run, when flags alone
   * cannot express the sandbox's rules. It may only change the copy.
   */
  prepare?(workdir: string): Promise<void>;
  /** May read the working copy (`request.workdir`, a host path); changes nothing. */
  invocation(
    request: RunRequest,
    sandbox: SandboxInfo,
  ): HeadlessInvocation | Promise<HeadlessInvocation>;
  collect(exit: HeadlessExit, request: RunRequest): Promise<RunOutcome>;
}

/**
 * One model call without tools, for judge votes and dataset generation. The
 * reply format is stated in the prompt and checked by the caller.
 */
export interface ModelCall {
  system: string;
  prompt: string;
  model: string;
  /** Reasoning effort, where the CLI takes one. */
  effort?: "low" | "medium" | "high";
  /** Spending cap of the call, where the CLI enforces one. */
  maxCostUsd?: number;
}

export interface ModelReply {
  /** The model's final text. */
  text: string;
  costUsd?: number;
}

/** A command the runner starts on the host, in an empty temporary directory. */
export interface HostCommand {
  command: string;
  args: string[];
  /** Written to the command's standard input; carries the prompt. */
  stdin: string;
  env?: Record<string, string>;
}

/**
 * The vendor CLI as a plain model, with the user's own login: no tools, no
 * MCP servers, no session saved, no project settings (it starts in an empty
 * directory). Used for the `llm` grader and `dataset generate`.
 */
export interface HeadlessModel {
  /** Model used when the user names none; pinned so judge verdicts stay comparable. */
  defaultModel: string;
  command(call: ModelCall, hostEnv: Readonly<Record<string, string | undefined>>): HostCommand;
  /** Reads the reply from the command's output; throws when the call failed. */
  parse(exit: { code: number | null; stdout: string; stderr: string }): ModelReply;
}

/**
 * Metadata a patch can set, in terms of the IR; the adapter knows what the
 * vendor calls it and where it is kept. `paths` is `scope.paths`.
 */
export type EditField = "description" | "tools" | "model" | "paths";

export type EditValue = string | readonly string[];

/**
 * One change to the harness.
 *
 * - `remove` takes a component out.
 * - `setText` replaces the text of a rule, or the body of another component;
 *   its metadata stays.
 * - `setField` sets a metadata field; `null` deletes it.
 * - `relink` renames an entry that leads nowhere, `from`, in the list of
 *   references `field` of a component. The adapter lists such entries in
 *   `ext.unresolved` by field, and the kinds they may name in `ext.unresolvedKinds`.
 * - `describe` adds a directory of the repository that nothing reads to the
 *   sources of the config, or several as one source. The adapter works out from
 *   the files what is in them; `kinds` corrects that, by the lines it names.
 * - `create` adds a component. A rule goes into an existing instruction, `in`.
 *   `copies` are files that go next to a skill, taken from another skill of the
 *   repository: `path` in the directory of the new one, `from` in the repository.
 *   A hook or an MCP server goes into a file of settings and runs code: what it
 *   holds is checked before the adapter is asked, and shown apart from the diff.
 */
export type IRPatchOp =
  | { op: "remove"; id: string }
  | { op: "setText"; id: string; text: string }
  | { op: "setField"; id: string; field: EditField; value: EditValue | null }
  | { op: "relink"; id: string; field: string; from: string; to: string }
  | { op: "describe"; dirs: string[]; kinds?: Readonly<Record<string, string>> }
  | { op: "create"; vendor: string; kind: "rule"; in: string; text: string }
  | {
      op: "create";
      vendor: string;
      kind: "instruction" | "skill" | "agent" | "command";
      layer: "project" | "local";
      name: string;
      fields?: Partial<Record<EditField, EditValue>>;
      text: string;
      copies?: readonly { path: string; from: string }[];
    }
  | {
      op: "create";
      vendor: string;
      kind: "hook";
      layer: "project" | "local";
      /** A `HookEvent`, or the vendor's own name of one. */
      event: string;
      matcher?: string;
      /** One line, for the shell the vendor uses. */
      command: string;
    }
  | {
      op: "create";
      vendor: string;
      kind: "mcpServer";
      layer: "project" | "local";
      name: string;
      server: NewServerSpec;
    };

/** An MCP server to create: a program that is started, or an address. Secrets only by the name of a variable. */
export type NewServerSpec =
  | {
      command: string;
      args?: readonly string[];
      /** Values that go into the file. */
      env?: Readonly<Record<string, string>>;
      /** Variables handed on from the environment of the user. */
      envVars?: readonly string[];
    }
  | {
      url: string;
      /** Variable with the token of the `Authorization` header. */
      bearerVar?: string;
    };

/** A hook or an MCP server as a `create` operation takes it, whoever the vendor is. */
export type NewRun =
  | { kind: "hook"; event: string; matcher?: string; command: string }
  | { kind: "mcpServer"; name: string; server: NewServerSpec };

/** Something of a component that is not carried over; without a reason it is a field of its vendor. */
export interface LeftOut {
  what: string;
  reason?: string;
}

/** See `HarnessAdapter.asRun`. */
export type SharedRun = { run: NewRun; left: LeftOut[] } | { cannot: string };

/** What a person has to know of a vendor before a hook or an MCP server is added. */
export interface RunFacts {
  /** Names a matcher of this event, as the config calls it, can use for the vendor's own tools. */
  hookTools(rawEvent: string): readonly string[];
  /** With which rights it runs and who is asked before, in sentences. */
  rights: {
    hook: string;
    /** A server that is started here. */
    program: string;
    /** A server that is reached at an address. */
    address: string;
  };
}

export interface IRPatch {
  ops: IRPatchOp[];
}

/**
 * A change to one repo-relative file: lines `range` (1-based, inclusive)
 * replaced by `newText` (`""` removes them), a new file (`executable`: a script
 * that is started by its name), or a file deleted.
 * A range that ends before it starts, `[n, n - 1]`, is empty: `newText` is
 * inserted before line `n`.
 */
export type FileEdit =
  | { file: string; range: [start: number, end: number]; newText: string }
  | { file: string; create: string; executable?: true }
  | { file: string; delete: true };

/** Why an operation of a patch cannot be done; `op` is its index in the patch. */
export interface WriteRefusal {
  op: number;
  reason: string;
}

/**
 * Edits for the whole patch, to be applied in order, or the reasons it cannot
 * be written. A patch is never done in part: one refused operation refuses it.
 */
export type WriteResult = { edits: FileEdit[] } | { refused: WriteRefusal[] };

/** See `HarnessAdapter.ownParts`. */
export interface OwnParts {
  /** Names of metadata fields. */
  fields: string[];
  /** Pieces of the text, as written there. */
  syntax: string[];
}

/**
 * One vendor = one adapter. The engine holds the entities; everything about
 * how a vendor loads, prioritises and runs them lives behind this interface.
 */
/**
 * Places of harness files, as globs with `*` and `**` only: git gets them too.
 * They tell which commits changed the harness, also where a file is gone by
 * now. Files outside them that were parsed (an import, say) count as well.
 */
export interface HarnessFiles {
  /** Read in the launch directory and in those above it, up to the repository root. */
  upward: readonly string[];
  /** Read in any directory of the repository. */
  anywhere?: readonly string[];
}

export interface HarnessAdapter {
  /** Vendor id: "claude-code", "codex", "copilot-cli", "cursor", "opencode", ... */
  id: string;
  /** Semver range of the vendor CLI this adapter was verified against. */
  upstream: string;
  capabilities: AdapterCapabilities;
  /**
   * Node kinds the vendor can express at all. `drift` reports a component of
   * a kind the other vendor lacks as having no counterpart, not as missing.
   */
  kinds?: readonly NodeKind[];
  /**
   * What counts for the vendor but is in no file, as a sentence for the user:
   * numbers without it would look complete.
   */
  notInFiles?: string;
  /** Files of a repository the vendor takes its harness from. */
  harnessFiles?: HarnessFiles;

  /**
   * Components the vendor ships itself. Trace events that name them are not
   * reported as components missing from the config. The lists may lag behind
   * the vendor; a stale entry only makes such a finding disappear.
   */
  builtins?: VendorBuiltins;

  /**
   * The file with which a repository offers plugins for this vendor to others:
   * JSON with a list `plugins`, where a `source` that is a string is a
   * directory of the repository, below `metadata.pluginRoot` if there is one.
   */
  marketplace?: string;

  /**
   * How the user moves the vendor's directory out of the home; for `RepoRef.movedHome`.
   * Of several for one directory the first that is set counts.
   */
  homeVariable?: HomeVariable | readonly HomeVariable[];

  /**
   * System directory an organization deploys configuration to, for
   * `RepoRef.managedDirs`. A vendor with several names each one by a key of its
   * own, which starts with the vendor id.
   */
  managedDir?(platform: NodeJS.Platform): string | Readonly<Record<string, string>>;

  /**
   * Finds vendor files. Never executes anything from the repository. `layers`
   * are those of `parse`; files outside the repository are looked at only for them.
   */
  detect(repo: RepoRef, layers?: LayerSet): Promise<Detection | null>;
  /** Builds the IR from files. Never executes hooks, plugins or MCP servers. */
  parse(repo: RepoRef, layers?: LayerSet): Promise<HarnessIR>;
  /**
   * What was skipped or could not be read. Called also when `detect` found
   * nothing, since a typo in the config is a reason for that. `layers` are
   * those of `parse`; files outside the repository are looked at only for them.
   */
  diagnose?(repo: RepoRef, layers?: LayerSet): Promise<SourceDiagnostic[]>;
  /**
   * Which of the `denied` permissions the agent has without being asked, in the
   * rule syntax of the vendor. A shared rule that denies one or asks for it
   * settles it. Absent when the permissions of the vendor are not read.
   */
  forbiddenGrants?(
    ir: HarnessIR,
    repo: RepoRef,
    layers: LayerSet,
    denied: readonly string[],
  ): Promise<ForbiddenGrants>;
  /** The model, the permission mode and the permission rules of a session; for `dz snapshot`. */
  sessionDefaults?(repo: RepoRef, layers: LayerSet): Promise<SessionDefaults>;
  /**
   * What a session runs by the files of the repository besides the hooks and
   * MCP servers of the IR, such as a command for the status line. Only reads.
   */
  otherRuns?(ir: HarnessIR, repo: RepoRef): Promise<OtherRun[]>;
  /** Vendor loading semantics: what is in context at the given point. */
  resolveContext(ir: HarnessIR, at: ContextPoint): LoadedItem[];

  /**
   * Sessions in the vendor logs that ran in the repository or below it. Reads
   * directory listings and the working directory recorded in each log; never
   * opens logs of other projects.
   */
  traceSources?(repo: RepoRef, options?: TraceSourceOptions): Promise<TraceSource[]>;
  /**
   * Version of `importTrace`. Bump it when a fix changes the events of logs
   * that did not change; stored sessions of an older version are re-imported.
   */
  traceVersion?: number;
  /** What the vendor's logs leave out; see `HookLogGap`. */
  traceGaps?: TraceGaps;
  /**
   * Normalises one session into trace events. Prompts and tool results are
   * reduced to sizes and digests; their text never leaves this method.
   */
  importTrace?(source: TraceSource): AsyncIterable<TraceEvent>;
  /**
   * Sessions running now in the repository or below it. Reads the vendor's own
   * list of running sessions where there is one; starts and signals nothing.
   */
  liveSessions?(repo: RepoRef): Promise<LiveSession[]>;
  /**
   * Follows a session log. The events are those of `importTrace` with the same
   * reductions, in the order they become known and without `session.end`.
   * The text of calls comes next to them, and only when it is asked for.
   */
  followTrace?(source: TraceSource, options?: FollowOptions): TraceFollower;
  /**
   * Prompts the user typed in the main agent of one session, numbered by turn
   * as `importTrace` numbers them. Injected context, tool results, subagent
   * tasks and local commands are not prompts. For `daedalyze dataset mine`.
   */
  minePrompts?(source: TraceSource): AsyncIterable<MinedPrompt>;
  /**
   * Runs a prompt headless with the project harness loaded (`headlessRun`).
   * Isolation (container, network) is the caller's; the adapter only drives
   * its CLI in `workdir`.
   */
  run?(request: RunRequest): Promise<RunOutcome>;
  /** The vendor CLI's non-interactive mode, run by the runner in a sandbox. */
  headless?: HeadlessCli;
  /** The vendor CLI as a plain model on the host; see `HeadlessModel`. */
  model?: HeadlessModel;
  /** The CLI a person works in, for `daedalyze launch`: its command, as typed in a terminal. */
  cli?: { command: string };
  /**
   * Turns a patch of the IR into file edits; reads the files, writes none.
   * Throws when the adapter cannot express an operation.
   */
  write?(ir: HarnessIR, patch: IRPatch, repo: RepoRef): Promise<WriteResult>;
  /**
   * Where this vendor keeps an instruction for a directory (`""`: the root), or
   * for the files `paths` match; `name` is a word for the file where it needs one.
   * For carrying over an instruction of another vendor.
   */
  instructionFile?(about: {
    dir: string;
    name: string;
    paths?: readonly string[];
  }): string | { cannot: string };
  /**
   * What of a component means something to this vendor only: metadata the IR has
   * no field for, and syntax in its text. Named when it is carried over.
   */
  ownParts?(node: IRNode, text: string): OwnParts;
  /**
   * A hook or an MCP server of this vendor in the words of a `create` operation,
   * with what does not fit into them, for carrying it over to another vendor. The
   * names of tools in a matcher stay as they are.
   */
  asRun?(node: HookNode | McpServerNode): SharedRun;
  /**
   * The tools that read files and cannot change them, as the vendor names them
   * in the list of an agent. Absent when one agent cannot be limited.
   */
  readTools?: readonly string[];
  /**
   * Whether the vendor lets a component have an agent started. That it does so
   * is up to the model: only the text asks for it. Absent when it is not known.
   */
  handsOn?(from: IRNode, to: AgentNode): HandsOn;
  /** For the preview of a new hook or MCP server. */
  runs?: RunFacts;
  /** JSON Schemas the editor builds its forms from. */
  entitySchemas?(): Partial<Record<NodeKind, unknown>>;
}
