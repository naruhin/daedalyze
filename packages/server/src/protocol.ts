/**
 * Protocol of the local server: JSON-RPC 2.0 over stdio (IDE shells) and over
 * HTTP and WebSocket on loopback (browser). The UI imports these types
 * and the pure modules with an entry of their own; it never imports the engine. Every number carries its origin where it is
 * not obvious: `observed` (from logs) or `computed` (from the config).
 *
 * Versioning: new methods and new optional fields keep `PROTOCOL_VERSION`;
 * renames and removals bump it.
 */

import type { EditField, EditValue, IRPatchOp } from "@daedalyze/adapter-kit";
import type {
  BudgetFinding,
  BudgetLine,
  BudgetReport,
  CoverageReport,
  DriftReport,
  FindingFix,
  LintLevel,
  TrendComparison,
  TrendWeekValues,
} from "@daedalyze/engine";
import type {
  HarnessIR,
  IRNode,
  NodeKind,
  SourceRef,
  TraceEvent,
  TraceEventType,
} from "@daedalyze/ir";
import type {
  ArmComparison,
  Estimate,
  RuleStatusRow,
  RunCoverageReport,
  Spent,
} from "@daedalyze/runner";
import type { LabelChange, SessionLabel, SessionSummary } from "@daedalyze/store";
import type { BlueprintName } from "./blueprints.ts";
import type { HintKind, HintLimits } from "./hints.ts";

export const PROTOCOL_VERSION = 1;

/** JSON-RPC error codes. -32000..-32099 are the server's own. */
export const ErrorCodes = {
  ParseError: -32700,
  InvalidRequest: -32600,
  MethodNotFound: -32601,
  InvalidParams: -32602,
  InternalError: -32603,
  /** Configuration or environment problem: a bad `.daedalyze/config.yaml`, an unknown vendor. */
  ConfigError: -32001,
  /** The session, vendor or agent asked for does not exist. */
  NotFound: -32002,
  /** Another `trace/import`, or another batch of scenario runs, is running. */
  Busy: -32003,
  /** `edit/apply`, `runs/start`: the files changed since the preview or plan. Make a new one. */
  Stale: -32004,
  /** The client cancelled the request (LSP `RequestCancelled`). */
  Cancelled: -32800,
} as const;

// ---------- initialize, workspace ----------

export interface VendorInfo {
  /** Adapter id: `claude-code`, `codex`, `custom`. */
  adapter: string;
  /** Vendor ids the adapter produced nodes for. */
  vendors: string[];
  /** Files that made the adapter detect the vendor, repo-relative. */
  files: string[];
  /** Node kinds the vendor can express; absent when it can express all. */
  kinds?: NodeKind[];
  /** The adapter imports session logs. */
  traces: boolean;
  /** What counts for the vendor but is in no file, as a sentence for the user. */
  notInFiles?: string;
}

export interface InitializeResult {
  protocolVersion: number;
  serverVersion: string;
  /** Version of the IR schema of `workspace/ir`. */
  irSchemaVersion: string;
  root: string;
  launchDir: string;
  layers: string[];
  roots: string[];
  /**
   * Directories that the sources of the config describe, without those of the home directory;
   * `""` is the whole repository. An IDE shell watches them besides the files of the vendors.
   */
  sourceRoots: string[];
  /** Without `vendors`: directories in which a tool would find a harness if it was started there. */
  nested?: { dir: string; file: string }[];
  vendors: VendorInfo[];
  /** How tokens are counted: a local estimate or the provider API. */
  tokens: { method: "local" | "api"; id: string };
  /** Vendors `create/plan` can create something for. */
  creates: Creates[];
  /** Workflows `init/plan` can start with. */
  blueprints: BlueprintInfo[];
  watch: WatchState;
}

/** `workspace/layers`: which layers this server reads from now on, until it stops. */
export interface LayersParams {
  /** Also the user layer (`~/.claude`, `~/.codex`) and the managed layer, as with `--user`. */
  user: boolean;
}

export interface IrParams {
  /** Include rule nodes and their `contains` edges. Default false. */
  rules?: boolean;
}

/**
 * `workspace/changed` notification: the server reloaded the harness, imported or
 * labelled sessions. An import that finds nothing new sends none. `files`: it saw a change of the harness on the disk and read it again.
 */
export interface ChangedNotification {
  /** `runs`: a batch of scenario runs has started or ended here. */
  reason: "reload" | "import" | "label" | "files" | "runs";
  /** With the reason `files`: what changed, as far as it is known. */
  files?: ChangedFile[];
  /** With the reason `files`: tokens of each vendor's main agent at session start; absent when not counted. */
  tokens?: StartChange[];
}

export interface StartChange {
  vendor: string;
  /** null: the vendor was, or is, not in the harness. */
  before: number | null;
  after: number | null;
}

export interface ChangedFile {
  /** As in `SourceRef`: repo-relative, `~/`- or `managed:`-prefixed. */
  file: string;
  change: "added" | "changed" | "removed";
}

/** Whether the server watches the harness files; also the `workspace/watch` notification. */
export interface WatchState {
  /** `failed`: it tried and could not, or cannot any more; `workspace/reload` still works. */
  state: "off" | "on" | "failed";
  /** Why it failed, or why the harness cannot be read as it is now: the last good one is shown. */
  message?: string;
}

// ---------- findings ----------

export type FindingSource = "lint" | "budget" | "trace" | "drift";

/** A finding of any analysis, in one shape for the Problems panel and the overview. */
export interface Finding {
  source: FindingSource;
  code: string;
  level: LintLevel;
  message: string;
  recommendation?: string;
  nodeId?: string;
  /** Repo-relative file and 1-based line range. */
  location?: SourceRef;
  /** Other nodes involved: the other copies of a duplicate, the counterpart of a drift. */
  related?: string[];
  /**
   * Example sessions, for findings from the logs. `eventIndex`: the event the finding
   * is about, as in `sessions/events`; absent when it is about the whole session.
   */
  sessions?: (SessionRef & { eventIndex?: number })[];
  /** For `trace/never-used`: the sessions it was looked for in. */
  searched?: number;
  /** For budget findings: the vendor and agent (`null`: main agent; absent: about one MCP server). */
  vendor?: string;
  agent?: string | null;
  /** What the finding costs, for ranking the Fix queue; absent when not known. */
  impact?: FindingImpact;
  /**
   * Ways to repair it, each a patch for `edit/preview`; absent when there is no safe one.
   * With `input`, the `value` of the operation `input.op` is typed by the user first.
   */
  fixes?: FindingFix[];
}

/**
 * Context tokens a finding costs (estimate, from the config). `per: "session"`:
 * paid at every session start; `"once"`: a one-time cost.
 * - `trace/never-used`: tokens of the component at session start; `sessions` = starts in the logs.
 * - `budget/*`: tokens over the crossed threshold.
 * - `context/duplicate-rule`: tokens of the duplicated rule.
 * - `triggers/duplicate-description`: tokens of the duplicated listing at start.
 */
export interface FindingImpact {
  tokens: number;
  per: "session" | "once";
  sessions?: number;
}

/** A finding that an exception of `.daedalyze/config.yaml` accepts. */
export interface AcceptedResult {
  code: string;
  level: LintLevel;
  message: string;
  nodeId?: string;
  location: SourceRef;
  reason: string;
  /** The day it comes back. */
  until?: string;
}

export interface FindingsResult {
  findings: Finding[];
  counts: Record<LintLevel, number>;
  /** Absent in answers of older servers. */
  accepted?: AcceptedResult[];
}

// ---------- context ----------

export interface ContextSummary {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  /** Known tokens at session start. */
  total: number;
  /** Lines whose size is not known statically. */
  unknown: number;
  /** Worst budget finding level, if a threshold is crossed. */
  level?: BudgetFinding["level"];
  /** Threshold configured for this agent, crossed or not; absent when none is set. */
  threshold?: { warn?: number; fail?: number };
  /** Node id of the agent; absent for the main agent. */
  nodeId?: string;
  /** Tokens per node kind. */
  byKind: BudgetReport["byKind"];
  /**
   * Lines loaded at start whose component is observable, enabled and has no use
   * in the imported sessions: tokens (known sizes summed) and lines. Absent when
   * the vendor has no imported sessions.
   */
  deadWeight?: { tokens: number; items: number };
}

export interface ContextListResult {
  counter: BudgetReport["counter"] | null;
  contexts: ContextSummary[];
}

export interface ContextParams {
  vendor: string;
  /** Agent name; omitted or `null` for the main agent. */
  agent?: string | null;
}

/** Use of a component in the imported sessions, from the coverage report (logs). */
export interface LineUsage {
  /** Events that referred to it; `null` when the logs cannot show its use. */
  uses: number | null;
  /** Sessions in which it was used. */
  sessions: number;
  observable: boolean;
  /** The vendor did not log every run: the counts are lower bounds. */
  partial?: boolean;
  lastUsed?: string;
}

export type ContextLine = BudgetLine & {
  /** Absent when the component is not judged: its vendor has no imported sessions. */
  usage?: LineUsage;
};

export interface ContextResult {
  vendor: string;
  agent: string | null;
  report: Omit<BudgetReport, "lines"> & { lines: ContextLine[] };
  /** Imported sessions of the vendor. */
  sessions: number;
}

// ---------- coverage, drift ----------

export interface CoverageParams {
  /** Sessions needed before a component is reported as never used. Default 5. */
  minSessions?: number;
}

export type CoverageResult = CoverageReport;
export type DriftResult = DriftReport;

// ---------- overview ----------

export interface Overview {
  root: string;
  vendors: string[];
  components: {
    total: number;
    byKind: Partial<Record<NodeKind, number>>;
    /** The same counts per vendor. */
    byVendor?: Record<string, Partial<Record<NodeKind, number>>>;
  };
  contexts: ContextSummary[];
  findings: {
    counts: Record<LintLevel, number>;
    /** Most severe first, at most 20. */
    top: Finding[];
  };
  coverage: {
    sessions: number;
    /** Vendors whose components could not be judged: no imported sessions. */
    vendorsWithoutSessions: string[];
    from?: string;
    to?: string;
    /** Observable, enabled components with at least one use. */
    used: number;
    /** Observable, enabled components with no use in any session. */
    unused: number;
    /** Components switched off in the config (`load: "never"`, hooks aside): not counted as used or unused. */
    disabled: number;
    /** Components the logs cannot show (always-loaded instructions, hooks the vendor does not log). */
    notObservable: number;
    /** Components named in logs but absent from the config. */
    unknown: number;
  };
  drift: {
    vendors: string[];
    /** One entry per pair of vendors. */
    pairs: DriftPair[];
  };
}

export interface DriftPair {
  a: string;
  b: string;
  same: number;
  diverged: number;
  /** In one vendor only, not marked as meant for one vendor. */
  only: number;
  /** In one vendor only and listed in `drift.single`. */
  intended: number;
  /** The other vendor has no such kind of component. */
  noCounterpart: number;
}

// ---------- sessions ----------

/** `issues`: errors, failed or denied tool calls; `compacted`: at least one compaction. */
export type SessionOutcomeFilter = "all" | "issues" | "compacted";
/** `newest` first, or the largest main-agent context (`peakContext`) first. */
export type SessionOrder = "newest" | "peak";

export interface SessionsParams {
  vendor?: string;
  /** Default `all`. */
  outcome?: SessionOutcomeFilter;
  /** Default `newest`. */
  sort?: SessionOrder;
  /** Pinned sessions before the others, each part in the order of `sort`. Default off. */
  pinnedFirst?: boolean;
  /** Sessions started at or after this time (ISO 8601); sessions without a start are left out. */
  from?: string;
  /** Sessions started before this time (ISO 8601). */
  to?: string;
  /** Default 50, at most 500. */
  limit?: number;
  offset?: number;
}

/**
 * Totals of one session from its events (logs). The store keeps no prompt or
 * tool-result text, so `name` is made of paths, counts and times.
 */
export interface SessionStats {
  /**
   * Name from the files, tools and times of the session, never from its texts:
   * `Edits in packages/ui · 3 subagents · 42 min`.
   */
  name: string;
  /** Time with work in it: pauses of more than 10 minutes are left out. */
  activeMs?: number;
  /** From the first to the last event. */
  durationMs?: number;
  prompts: number;
  modelCalls: number;
  toolCalls: number;
  /** Subagent runs started. */
  subagents: number;
  /** `error` events. */
  errors: number;
  /** Tool results with status `error`. */
  toolFailures: number;
  /** Tool results with status `denied`. */
  denied: number;
  compactions: number;
  /** Largest context of one main-agent model call; `null` without model calls. */
  peakContext: number | null;
  /** Models of the model calls, in order of first use. */
  models: string[];
  /** Git branch at session start, when logged. */
  branch?: string;
  /** Skill invoked most often, by its logged name. */
  topSkill?: string;
  /**
   * Main-agent context per model call, downsampled to at most 24 points (largest
   * value of each bucket). `null` = unknown, never 0.
   */
  sparkline: (number | null)[];
}

export interface LiveLimitsParams {
  vendor: string;
}

/** At what size the contexts of a model were compacted, from the imported sessions. */
export interface CompactionLimit {
  model: string;
  /** Median context before a compaction the vendor started by itself. */
  tokens: number;
  /** Compactions behind it: the newest ones, three at least. */
  compactions: number;
}

export interface LiveLimitsResult {
  limits: CompactionLimit[];
}

export type { SessionLabel };

/** `label`: the own name and pin of the user; absent when there are none. */
export type SessionListItem = SessionSummary & { summary?: SessionStats; label?: SessionLabel };

export interface SessionsResult {
  total: number;
  sessions: SessionListItem[];
}

export interface SessionRef {
  vendor: string;
  sessionId: string;
}

/** An own name or a pin for a session, imported or running. The answer is the label as it is then. */
export interface LabelParams extends SessionRef, LabelChange {}

/** One agent of a session: the root, or a subagent run. */
export interface AgentRun {
  /** `agentPath` of its events; the root agent has a path of one element. */
  path: string[];
  /** Subagent type for subagents (`code-reviewer`), `main` for the root. */
  name: string;
  /** Node id of the agent in the current config, if bound. */
  nodeId?: string;
  events: number;
  firstTs?: string;
  lastTs?: string;
  /** Tokens the agent's model calls read and wrote, summed. */
  usage: { input: number; cached: number; cacheWrite: number; output: number; calls: number };
  /** Peak context of one model call: input with cache reads and writes. */
  peakContext: number;
  children: AgentRun[];
}

/** One point of the context-growth chart: a model call. */
export interface ContextSample {
  ts: string;
  /** Index of the event in the session's time-ordered events. */
  index: number;
  agentPath: string[];
  turn?: number;
  /**
   * Input with cache reads and writes: what the model saw. `null` after a
   * compaction whose resulting size the vendor did not log (always for Codex).
   */
  context: number | null;
  output: number;
  /** Set on a compaction: the context before it. */
  compactedFrom?: number;
}

export interface SessionDetail {
  session: SessionSummary;
  /** Totals as in `sessions/list`; absent from older servers. */
  summary?: SessionStats;
  label?: SessionLabel;
  agents: AgentRun;
  context: ContextSample[];
  counts: Partial<Record<TraceEventType, number>>;
  /** Components named in the session but absent from the config. */
  unbound: { kind: string; name: string; uses: number }[];
}

export interface EventsParams extends SessionRef {
  /** Default 0. */
  offset?: number;
  /** Default 1000, at most 5000. */
  limit?: number;
  /** Only events of this agent (exact `agentPath`). */
  agentPath?: string[];
  types?: TraceEventType[];
  /**
   * Only events with every word of this text (case does not matter) in their type,
   * names, paths, command, message, figures or linked components. At most 500 characters.
   */
  text?: string;
}

export interface EventsResult {
  /** Events matching the filter, before paging. */
  total: number;
  /** Time-ordered, with `refs` bound to the current config. */
  events: (TraceEvent & { index: number })[];
}

export interface MarksParams extends SessionRef {
  /** Default and maximum 20000. */
  limit?: number;
}

/** One event of a session, reduced for the swimlane. */
export interface SessionMark {
  /** Index of the event, as in `sessions/events`. */
  i: number;
  /** Milliseconds from the session start. */
  t: number;
  agentPath: string[];
  type: TraceEventType;
  /** First config node the event refers to. */
  nodeId?: string;
  /**
   * Tokens the event carries: context of a model call, size of a tool or MCP
   * result, of a prompt, of a loaded file, returned by a subagent, the context
   * after a compaction (`null` when not logged).
   */
  tokens?: number | null;
  /** Tool result status; `blocked` for a hook that blocked; `error` for an error event. */
  status?: "ok" | "error" | "denied" | "blocked";
}

export interface MarksResult {
  /** Events of the session. */
  total: number;
  /** The first `limit` events, time-ordered. */
  marks: SessionMark[];
}

/** A hint in words and figures, for a person and for JSON. */
export interface SessionHint {
  kind: HintKind;
  /** What happened, and what can be done about it. */
  title: string;
  advice: string;
  /** When it was first worth saying, and when it grew last. */
  ts: string;
  lastAt: string;
  /** Index of the event at which it was first worth saying. */
  event: number;
  agentPath: string[];
  /** Component it is about. */
  nodeId?: string;
  path?: string;
  count: number;
  of?: number;
  tokens?: number;
  share?: number;
}

export interface HintsResult {
  /** In the order in which they came up. */
  hints: SessionHint[];
}

// ---------- components ----------

export interface ComponentParams {
  nodeId: string;
}

/** Where a component loads at session start: one line of a context report (estimate). */
export interface ComponentAtStart {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  tokens: number | null;
  /** As in the report of that context. */
  share?: number;
  rank?: number;
  /** Lines of known size in that context: the rank is one of them. */
  ranked: number;
  part: BudgetLine["part"];
  reason: string;
}

/** Use of a component in the imported sessions (coverage and the usage index). */
export interface ComponentUsage {
  /** False also when its vendor has no imported sessions (`vendorSessions` 0). */
  observable: boolean;
  partial?: boolean;
  uses: number;
  /** Sessions in which it was used. */
  sessions: number;
  /** Imported sessions of its vendor. */
  vendorSessions: number;
  lastUsed?: string;
  /** Sessions that used it, newest first: at most 50 in `component/get`, 20 in `usage/map`. */
  bySession: { vendor: string; sessionId: string; startedAt?: string; uses: number }[];
}

export type TwinStatus = "same" | "diverged" | "only" | "intended" | "noCounterpart";

export interface ComponentResult {
  /** IR node with tokens of its whole text. */
  node: IRNode;
  atStart: ComponentAtStart[];
  /** Tokens of the whole text (estimate); `null` when not countable statically. */
  bodyTokens: number | null;
  usage: ComponentUsage & {
    /** Uses per agent that used it (`null`: main agent), most first. */
    byAgent: { agent: string | null; uses: number }[];
  };
  findings: Finding[];
  /** Counterpart in another vendor, from the drift report. */
  twin?: {
    nodeId?: string;
    vendor: string;
    status: TwinStatus;
    /** How the pair was found. */
    by?: "manual" | "name" | "text" | "similar";
    /** Word overlap of the two texts, 0..1. */
    similarity?: number;
  };
  /** Nodes that contain, reference, delegate to, use or invoke it. */
  loadedBy: string[];
}

// ---------- trends ----------

/** The weeks shown when none are asked for, and the most of them. */
export const DEFAULT_WEEKS = 12;
export const MAX_WEEKS = 52;

export interface TrendsParams {
  vendor?: string;
  /** Calendar weeks up to now. Default `DEFAULT_WEEKS`. */
  weeks?: number;
}

/** A commit that changed files of a vendor's harness. */
export interface HarnessCommit {
  sha: string;
  /** When it was committed, ISO 8601: a merge counts as one commit, at the time of the merge. */
  at: string;
  /** First line of its message; of a merge the first line below, where there is one. */
  title: string;
  /** Changed harness files relative to the repository, at most `MAX_COMMIT_FILES`. */
  files: { file: string; change: "added" | "changed" | "removed" }[];
  fileCount: number;
}
export const MAX_COMMIT_FILES = 50;

/** Sessions that can be compared on each side of a commit, up to the limit of a comparison. */
export interface TrendCommit extends HarnessCommit {
  before: number;
  after: number;
}

export interface VendorTrends {
  vendor: string;
  /** Imported sessions that called the model, in the weeks shown. */
  sessions: number;
  /** One for each of `TrendsResult.weeks`. */
  weeks: TrendWeekValues[];
  /** Newest first. */
  commits: TrendCommit[];
}

/**
 * `read`: the history of git; `cut`: a shallow clone, older commits are not
 * here; `none`: no git repository or no commit; `failed`: git reported an error.
 */
export type HistoryState = "read" | "cut" | "none" | "failed";

export interface TrendsResult {
  /** Weeks from Monday in local time, oldest first, ISO 8601; the last one is not over. */
  weeks: { from: string; to: string }[];
  /** A week or a side with fewer sessions is marked `few`. */
  fewSessions: number;
  /** Vendors with imported sessions of this repository, most sessions first. */
  vendors: VendorTrends[];
  /** Vendors of the harness whose sessions are not read. */
  withoutLogs: string[];
  history: HistoryState;
}

export interface TrendsCompareParams {
  vendor: string;
  /** Full or short id of a commit. */
  commit: string;
}

export interface TrendsCompareResult extends TrendComparison {
  vendor: string;
  commit: HarnessCommit;
  /** Sessions taken from each side, at most. */
  limit: number;
  /** Sessions that ran while the commit was made: they are on neither side. */
  across: number;
  /** Other harness commits between the first and the last session compared, newest first. */
  others: Pick<HarnessCommit, "sha" | "at" | "title">[];
}

// ---------- usage map ----------

export interface UsageMapParams {
  vendor?: string;
}

export interface UsageMapAgent {
  /** Opaque key: `<vendor>:main` or `<vendor>:agent:<name>`. */
  key: string;
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  nodeId?: string;
  /** Comes with the vendor's CLI, so it is in no config. */
  builtin?: true;
  /** Sessions in which the agent ran. */
  sessions: number;
}

export interface UsageMapItem {
  nodeId: string;
  kind: NodeKind;
  name: string;
  vendor: string;
  /**
   * Tokens at session start: in the main agent of its vendor, else the largest
   * agent context; `null` when loaded with unknown size; absent when not loaded at start.
   */
  tokensAtStart?: number | null;
  /** Its use in the logs, as in `component/get` (newest 20 sessions); absent from older servers. */
  usage?: ComponentUsage;
}

export interface UsageMapEdge {
  /** `UsageMapAgent.key`. */
  agent: string;
  nodeId: string;
  /** Events of the agent that referred to the node (logs). */
  uses: number;
  /** Sessions with at least one such event. */
  sessions: number;
  /** The node is in the agent's context at session start (config). */
  atStart?: true;
}

export interface UsageMapResult {
  agents: UsageMapAgent[];
  /** Every component of the selected vendors but rules, with or without edges. */
  items: UsageMapItem[];
  edges: UsageMapEdge[];
}

// ---------- structure ----------

export interface StructureParams {
  vendor?: string;
}

/** An agent with its own context at session start: the main agent or a subagent. */
export interface StructureAgent {
  /** Same key as `UsageMapAgent.key`: `<vendor>:main` or `<vendor>:agent:<name>`. */
  key: string;
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  nodeId?: string;
  /** File of its node. */
  file?: string;
  /** Known tokens at its session start. */
  total: number;
  /** Items loaded at its start whose size is unknown. */
  unknown: number;
  /** Imported sessions in which it ran. */
  sessions?: number;
  /** Ran in the logs under this name, but no agent of the config has it (`total` is 0). */
  ghost?: true;
}

/** A component of the config that is not an agent of `agents`; rules count in their file. */
export interface StructureItem {
  nodeId: string;
  kind: NodeKind;
  name: string;
  vendor: string;
  layer: IRNode["layer"];
  load: IRNode["load"];
  file: string;
  /** Tokens of the whole text (estimate); `null` when not countable statically. */
  tokens: number | null;
  /** Rules found in it (instructions). */
  rules?: number;
  /** Globs that bring a conditional item into context. */
  scope?: string[];
  /** Hooks: the vendor's event name and the tool matcher. */
  event?: string;
  matcher?: string;
  /** Hooks and MCP servers: why the vendor does not run it although it is configured. */
  off?: string;
  /** Its use in the imported sessions; absent when its vendor has none. */
  usage?: LineUsage;
}

/** One end of a link: an agent of `agents` or an item of `items`. */
export type StructureEnd = { agent: string } | { node: string };

/**
 * `loads`: in the agent's context at session start (the whole text, or only
 * names for `part: "name"`). `canInvoke`: a skill or command the agent may
 * pick (listed at start), or an IR `canInvoke` edge. `canDelegate`: a subagent
 * it may hand work to. `used`: the agent referred to the target in the logs and
 * no link of the config joins them. `asks`: the text of the source asks to start
 * the agent, and nothing makes the model do it. The rest are IR edges as they are.
 */
export type StructureLinkType =
  | "loads"
  | "used"
  | "asks"
  | "canInvoke"
  | "canDelegate"
  | "canUse"
  | "contains"
  | "references"
  | "matches"
  | "overrides"
  | "scopedTo";

export interface StructureLink {
  type: StructureLinkType;
  from: StructureEnd;
  to: StructureEnd;
  /** Links from the vendor's context model: what of the target is in context and why. */
  part?: BudgetLine["part"];
  reason?: string;
  origin?: BudgetLine["origin"];
  /** Tokens the target adds to the agent's start context; `null` unknown. */
  tokens?: number | null;
  /** Events of the source agent that referred to the target (logs). */
  uses?: number;
  /** `asks`: the words that ask for it, and whether the vendor allows it. */
  asked?: AskedLink;
}

export interface AskedLink {
  file: string;
  line: number;
  quote: string;
  /** Set for a step `handoff/plan` can change and take away; others were written by hand. */
  step?: { number: number; task?: string };
  can: HandOffHold["can"];
  reason: string;
}

/** Where a node of the graph stands; the middle of the graph is about 0, 0. */
export interface NodePlace {
  x: number;
  y: number;
}

/**
 * Places by the key of a node in the graph: `a:` and the key of an agent, `n:` and
 * the id of a component, `g:` and the path of a group.
 */
export type GraphLayout = Record<string, NodePlace>;

export interface LayoutParams {
  /** What changed; `null` lets a node go. The others keep their places. */
  nodes: Record<string, NodePlace | null>;
}

export interface LayoutSaved {
  layout: GraphLayout;
  /** Not saved: they are not from a file of the repository. */
  skipped: string[];
}

export interface StructureResult {
  vendors: string[];
  agents: StructureAgent[];
  items: StructureItem[];
  links: StructureLink[];
  /** Imported sessions per vendor; a vendor without any is absent. */
  sessions: Record<string, number>;
  /** Thresholds of the hints on a session; absent: the config has none, the defaults apply. */
  hints?: HintLimits;
  /** The places of `.daedalyze/layout.json`; absent without one. */
  layout?: GraphLayout;
  /** Why that file is not understood. */
  layoutProblem?: string;
}

// ---------- trace import ----------

export interface ImportParams {
  vendor?: string;
}

export interface ImportResultMessage {
  imported: number;
  unchanged: number;
  failed: { session: string; error: string }[];
}

/** `trace/progress` notification during `trace/import`. */
export interface ImportProgressNotification {
  vendor: string;
  done: number;
  total: number;
}

// ---------- live sessions ----------

/** A session of a vendor CLI that is running now, or was when it was attached to. */
export interface LiveSessionInfo extends SessionRef {
  /** Directory it works in, as the vendor recorded it. */
  cwd: string;
  /** `false`: it ended while it was followed; its events are complete. */
  running: boolean;
  /**
   * `busy`: the model or a tool works; `waiting`: stopped until the user answers;
   * `idle`: waits for the next prompt; `unknown`: not told.
   */
  status: "busy" | "waiting" | "idle" | "unknown";
  /** With `waiting`: `permission` to do something, an `answer` to a question, `other`. */
  waitingFor?: "permission" | "answer" | "other";
  /** When it got this status; absent when the vendor does not say. */
  since?: string;
  /** Title given by the vendor. May quote the prompt; never stored. */
  name?: string;
  /** Own name and pin of the user, as in `sessions/list`. */
  label?: SessionLabel;
  startedAt?: string;
  vendorVersion?: string;
  /** Where it runs, in the vendor's words: `cli`, `claude-vscode`. */
  entrypoint?: string;
  /** `registry`: listed by the vendor as running; `log`: guessed from a log written just now. */
  via: "registry" | "log";
  /** It has a log: work has begun. */
  started: boolean;
  /**
   * What the vendor tells nobody: that the session `waits` for a permission or an
   * answer, that `hooks` run. To be named, not shown as "does not" or zero.
   */
  untold?: ("waits" | "hooks")[];
}

export interface LiveListParams {
  /** `cursor` of the last response. */
  cursor?: string;
  /** With `cursor`: wait up to this long until the list differs from that response. */
  waitMs?: number;
}

export interface LiveListResult {
  /** Names this state of the list. */
  cursor: string;
  /** Newest first. */
  sessions: LiveSessionInfo[];
  /** Vendors whose running sessions can be followed. */
  vendors: string[];
}

/** A component the main agent of a running session has called. */
export interface LiveCrewMember {
  /** As in the model of the session. */
  key: string;
  kind: string;
  label: string;
  /** How often it was called. */
  uses: number;
  /** `open`: a call to it runs now, or the subagent works; `held`: the call waits for the user. */
  state?: "open" | "held";
}

/** What a running session has called so far: enough for a small picture of it. */
export interface LiveCrew extends SessionRef {
  /** Calls so far, those of its subagents too. */
  calls: number;
  /** Components the main agent has called. */
  size: number;
  /** At most 16 of them: those in use now, then those called most. */
  members: LiveCrewMember[];
}

export interface LiveCrewsResult {
  /** Of the running sessions of the repository that have a log. */
  crews: LiveCrew[];
}

export interface LiveEventsParams extends SessionRef {
  /** `cursor` of the last response; omitted: from the start of the session. */
  cursor?: string;
  /** Wait this long for news before an empty response; at most 25 000. Default 0. */
  waitMs?: number;
  /** Also send what the calls were asked to do (`text`); its cursors are separate. Default off. */
  texts?: boolean;
  /**
   * Also a session that does not run: its log, or the imported events when the log
   * is gone or the vendor's sessions cannot be followed. Default off.
   */
  past?: boolean;
}

export interface LiveEventsResult {
  session: LiveSessionInfo;
  cursor: string;
  /** Forget the events received before: these start from the beginning. */
  reset: boolean;
  /**
   * New and changed events; a known `seq` replaces the event sent before.
   * Subagents write their own logs: order by `ts` for a timeline.
   */
  events: {
    seq: number;
    event: TraceEvent;
    /**
     * Only with `texts`: the command, pattern or URL of a `tool.call`, one line without
     * known secrets and home paths. To be shown, not stored.
     */
    text?: string;
    /**
     * On `agent.spawned`: what the session calls the run, and the runs it belongs
     * with (a phase of a workflow). Like the title of a session: shown, not stored.
     */
    run?: { name?: string; group?: { id: string; name: string } };
  }[];
  /** More events are ready: ask again at once. */
  more: boolean;
}

// ---------- tests, rules ----------

export interface TestsParams {
  /** Runs of the last n batches; default 20. */
  batches?: number;
}

export interface Problem {
  level: "error" | "warn";
  file: string;
  line?: number;
  message: string;
}

export interface ScenarioInfo {
  dataset: string;
  name: string;
  /** Repo-relative scenario file. */
  file: string;
  description?: string;
  /** Vendors it is limited to; absent: every vendor of the harness. */
  vendors?: string[];
  /** Runs per vendor. */
  runs: number;
  /** Labels of its graders. */
  graders: string[];
}

/** Money for people, always in one form. */
export const usd = (n: number): string => `$${n > 0 && n < 0.01 ? n.toFixed(4) : n.toFixed(2)}`;

/** The cost of runs in a table: `≥$0.12` and `?` where the vendor did not tell all of it. */
export const spentShort = ({ costUsd, unpriced }: Spent): string =>
  !unpriced ? usd(costUsd) : costUsd > 0 ? `≥${usd(costUsd)}` : "?";

/** The same in a sentence. */
export function spentText({ costUsd, unpriced }: Spent): string {
  if (!unpriced) return usd(costUsd);
  const runs = `${unpriced} run${unpriced === 1 ? "" : "s"}`;
  return costUsd > 0 ? `at least ${usd(costUsd)}, not known for ${runs}` : `not known for ${runs}`;
}

export interface BatchInfo extends Spent {
  batchId: string;
  startedAt: string;
  status: "completed" | "partial";
  stopped?: string;
  runs: number;
  /** Components it ran without, for ablation. */
  ablated?: string[];
  /** Models it compared. */
  models?: string[];
}

/**
 * The Tests screen: what is there and what ran. Runs start with `runs/start`,
 * or from a terminal with the `commands`.
 */
export interface TestsResult {
  scenarios: ScenarioInfo[];
  /** Problems of the scenario, mock and rule check files. */
  diagnostics: Problem[];
  /** Newest first. */
  batches: BatchInfo[];
  /** Scenario × component over the baseline runs; see `daedalyze coverage --source runs`. */
  coverage: RunCoverageReport;
  /** The newest batch with ablation arms. */
  ablation?: {
    batchId: string;
    startedAt: string;
    arms: (ArmComparison & { label: string })[];
  };
  commands: { dryRun: string; run: string; mine: string; validate: string };
}

/** `runs/plan`: what a batch of scenario runs would do and cost. Starts nothing. */
export interface RunParams {
  /** As `dataset/name`. */
  scenarios: string[];
  /** Only these. Default: the vendors of each scenario. */
  vendors?: string[];
  /** Runs of each scenario on each vendor. Default: what the scenario says. */
  runs?: number;
  /** No run starts once the batch has cost this much. */
  maxCostUsd: number;
}

export type RunStartParams = RunParams & {
  /** `RunPlan.id` of the plan the user confirmed. */
  id: string;
};

/** A command of a `script` grader, as a plan shows it. */
export interface PlannedCheck {
  /** Only where the scenario gives one. */
  name?: string;
  run: string;
  cwd: string;
  timeoutSeconds: number;
  image?: string;
  files?: { dir: string; count: number };
  /** Every scenario with this command has a solution to try it on. */
  solution: boolean;
}

export interface RunPlan {
  /** Names exactly this plan; `runs/start` takes it. */
  id: string;
  /** Vendors of the harness that scenarios can run on. */
  vendors: string[];
  scenarios: { dataset: string; scenario: string; vendor: string; model?: string; runs: number }[];
  /** Scenarios that name a vendor without a harness here. */
  skipped: { scenario: string; vendor: string; reason: string }[];
  /** All of them together. */
  runs: number;
  estimate: Estimate;
  maxCostUsd: number;
  /** The model that judges, started on this machine; null when no grader needs one. */
  judge: {
    graders: number;
    runs: number;
    ruleChecks: number;
    model: string;
    command: string;
  } | null;
  /** Commands that check the results, tried without the agent before the first run; absent without any. */
  checks?: PlannedCheck[];
  /** The sandbox image is built first, which takes a few minutes. */
  buildsImage: boolean;
  /** Why it cannot start now. */
  blocked: string[];
  /** Vendors without credentials in the environment of the server: one of the variables is needed. */
  missingKeys: { vendor: string; variables: string[]; help?: string }[];
  /** To know before a start, such as a vendor whose cost no limit can stop. */
  warnings: string[];
  notes: string[];
}

/** A scenario on a vendor in a batch that runs. */
export interface RunScenario {
  dataset: string;
  scenario: string;
  vendor: string;
  model?: string;
  runs: number;
  /** Runs that ran. */
  ended: number;
  /** Runs that never started: a limit was reached, or the batch was stopped. */
  skipped: number;
  running: boolean;
  /** Mean over the runs so far. */
  score: number | null;
  /** With the judge. */
  costUsd: number;
  unpriced?: number;
  /** Graders that failed in some run. */
  failed: { label: string; fail: number; runs: number }[];
  /** Errors, second tries and blocked addresses, each once. */
  notes: string[];
}

/** What trying a command without the agent has shown, where that is worth a look. */
export interface RunCheckNote {
  dataset: string;
  scenario: string;
  /** Label of the grader. */
  label: string;
  /** With `error` no run is started. `info`: nothing has shown yet that it can pass. */
  level: "info" | "warn" | "error";
  notes: string[];
  /** The last lines the command wrote. They are only here, never in the stored batch. */
  output: string[];
}

/** The batch the server runs, or the last one it ran. */
export interface RunBatch extends Spent {
  batchId: string;
  /**
   * `building`: the sandbox image. `checking`: the commands of the checks are
   * tried without the agent. `stopping`: the containers are being stopped.
   */
  phase: "building" | "checking" | "running" | "stopping" | "ended";
  startedAt: string;
  endedAt?: string;
  runs: number;
  /** Runs that are over, with those that never started. */
  ended: number;
  maxCostUsd: number;
  scenarios: RunScenario[];
  /** The commands of the checks; absent without any. */
  checks?: { tried: number; total: number; notes: RunCheckNote[] };
  /** Why it ended before all its runs. */
  stopped?: string;
}

export interface RulesParams {
  batches?: number;
  /** Share of passed checks a rule needs to hold; default 1. */
  threshold?: number;
}

export interface RuleCheckInfo {
  name: string;
  /** Text fragment or id it binds to. */
  rule: string;
  file: string;
  check: string;
  applies?: string;
}

/** The Rules screen: `daedalyze rules --format json` plus the check files. */
export interface RulesResult {
  threshold: number;
  batches: number;
  /** Baseline runs the statuses come from. */
  runs: number;
  rules: RuleStatusRow[];
  checks: RuleCheckInfo[];
  diagnostics: Problem[];
  commands: { suggest: string; ablate: string };
}

// ---------- method table ----------

/** Requests: method → [params, result]. */
export interface Methods {
  initialize: [Record<string, never> | undefined, InitializeResult];
  "workspace/reload": [Record<string, never> | undefined, InitializeResult];
  "workspace/layers": [LayersParams, InitializeResult];
  "workspace/ir": [IrParams | undefined, HarnessIR];
  "workspace/overview": [Record<string, never> | undefined, Overview];
  "findings/list": [Record<string, never> | undefined, FindingsResult];
  "context/list": [Record<string, never> | undefined, ContextListResult];
  "context/get": [ContextParams, ContextResult];
  "coverage/get": [CoverageParams | undefined, CoverageResult];
  "drift/get": [Record<string, never> | undefined, DriftResult];
  "sessions/list": [SessionsParams | undefined, SessionsResult];
  "sessions/get": [SessionRef, SessionDetail];
  "sessions/label": [LabelParams, SessionLabel];
  "sessions/events": [EventsParams, EventsResult];
  "sessions/marks": [MarksParams, MarksResult];
  "sessions/hints": [SessionRef, HintsResult];
  "component/get": [ComponentParams, ComponentResult];
  "usage/map": [UsageMapParams | undefined, UsageMapResult];
  "structure/get": [StructureParams | undefined, StructureResult];
  "structure/layout": [LayoutParams, LayoutSaved];
  "trends/get": [TrendsParams | undefined, TrendsResult];
  "trends/compare": [TrendsCompareParams, TrendsCompareResult];
  "trace/import": [ImportParams | undefined, ImportResultMessage];
  "live/list": [LiveListParams | undefined, LiveListResult];
  "live/crews": [Record<string, never> | undefined, LiveCrewsResult];
  "live/limits": [LiveLimitsParams, LiveLimitsResult];
  "live/events": [LiveEventsParams, LiveEventsResult];
  "tests/get": [TestsParams | undefined, TestsResult];
  "rules/get": [RulesParams | undefined, RulesResult];
  "runs/plan": [RunParams, RunPlan];
  "runs/start": [RunStartParams, RunBatch];
  "runs/state": [Record<string, never> | undefined, { batch: RunBatch | null }];
  "runs/cancel": [{ batchId: string }, RunBatch];
  "workspace/used": [Record<string, never> | undefined, UsedVendor[]];
  "create/plan": [NewComponent, CreatePlan];
  "describe/directories": [Record<string, never> | undefined, HarnessDirectories];
  "describe/plan": [{ dirs: string[] }, DescribeResult];
  "transfer/plan": [TransferParams, TransferPlan];
  "handoff/plan": [HandOffParams, HandOffPlan];
  "init/plan": [InitParams, InitPlanResult];
  "edit/preview": [EditParams, EditResult];
  "edit/apply": [EditApplyParams, EditApplied];
}

export type Method = keyof Methods;
export type ParamsOf<M extends Method> = Methods[M][0];
export type ResultOf<M extends Method> = Methods[M][1];

// ---------- edits ----------

/**
 * A patch of the harness, see `IRPatchOp` of the adapter contract; or what
 * `init/plan` creates, which the server works out itself: it brings scenario
 * files, and a client cannot write those with contents of its own; or a token
 * limit in the config.
 */
export type EditParams = { ops: IRPatchOp[] } | { init: InitParams } | { limit: LimitParams };

/** The token limit of an agent at session start; one of the two numbers at least. */
export interface LimitParams {
  /** `null`: the main agent, of every vendor. */
  agent: string | null;
  warn?: number;
  fail?: number;
}

export type EditApplyParams = EditParams & {
  /** `EditPreview.id` of the preview the user confirmed. */
  id: string;
  /** The user has read `EditPreview.stopped` and wants the change all the same. */
  insist?: boolean;
};

/** The preview, or why the patch cannot be written; `op` is an index in `ops`. */
export type EditResult = { preview: EditPreview } | { refused: { op: number; reason: string }[] };

export interface EditFile {
  /** Repo-relative path. */
  file: string;
  /** The file that is written when `file` is reached through a link. */
  target?: string;
  change: "created" | "changed" | "deleted";
  /** A link is deleted, not a file: where it leads. */
  link?: string;
  /** Unified diff; empty for a link. */
  diff: string;
  /**
   * The present text against the last commit, absent for a new file. Anything
   * but `committed` means that git cannot bring back exactly this text.
   */
  git?: "committed" | "modified" | "untracked" | "none";
}

export type EditFinding = Pick<
  Finding,
  "source" | "code" | "level" | "message" | "recommendation" | "nodeId" | "location" | "related"
>;

interface EditComponent {
  id: string;
  kind: NodeKind;
  name: string;
}

/** A hook or an MCP server that would run after the change. To be shown before the files. */
export interface EditRun {
  nodeId: string;
  vendor: string;
  kind: "hook" | "mcpServer";
  /** The command line, or the address. */
  what: string;
  /** It is reached at an address, and nothing is started here. */
  remote?: true;
  when: string;
  /** With which rights, and who is asked before; sentences. */
  rights: string;
  /** Variables it is given from the environment of the user. */
  variables: string[];
  /** Why it may not run as meant. */
  warnings: string[];
}

export interface EditPreview {
  /** Names exactly this change; `edit/apply` takes it. */
  id: string;
  /** Absent when nothing is added that runs code. */
  runs?: EditRun[];
  /** Findings about `runs` that stop the change: it is written only with `insist`. */
  stopped?: EditFinding[];
  /** Empty when the patch changes nothing. */
  files: EditFile[];
  /** A rule whose text changes is removed under its old id and added under a new one. */
  components: { added: EditComponent[]; removed: EditComponent[] };
  /** Lint and drift findings; those from session logs are not foreseen. */
  findings: { added: EditFinding[]; fixed: EditFinding[] };
  /** Tokens at session start, of the contexts that change; `agent: null` is the main agent. */
  budget: {
    counter: { id: string; method: string } | null;
    contexts: {
      vendor: string;
      agent: string | null;
      base: number | null;
      head: number | null;
      delta: number;
    }[];
  };
}

export interface EditApplied {
  /** Repo-relative files that were written or deleted. */
  files: string[];
}

/** Kinds that can be created as a file of their own. */
export const NEW_FILE_KINDS = ["skill", "agent", "command", "instruction"] as const;
export type NewFileKind = (typeof NEW_FILE_KINDS)[number];
/** Kinds that can be created. Hooks and MCP servers run code: their preview has `runs`. */
export const NEW_KINDS = [...NEW_FILE_KINDS, "hook", "mcpServer"] as const;
export type NewKind = (typeof NEW_KINDS)[number];

export type NewComponent = NewFile | NewHook | NewServer;

interface NewFor {
  /** Default: the vendors that have files of their own here. */
  vendors?: readonly string[];
  /** The layer that is not shared with others. */
  local?: boolean;
}

export interface NewHook extends NewFor {
  kind: "hook";
  /** A common name such as `pre-tool-use`, or the vendor's own such as `PreToolUse`. */
  event: string;
  matcher?: string;
  command: string;
}

export interface NewServer extends NewFor {
  kind: "mcpServer";
  name: string;
  /** Started with `command`, or reached at `url`. */
  server: {
    /** A command line; it is started without a shell. */
    command?: string;
    /** `NAME` hands a variable on from the environment, `NAME=value` sets it. */
    variables?: readonly string[];
    url?: string;
    /** Name of the variable with the bearer token. */
    bearer?: string;
  };
}

export interface NewFile extends NewFor {
  kind: NewFileKind;
  /** Of an instruction: its path in the repository. */
  name: string;
  fields?: Partial<Record<EditField, EditValue>>;
  /** Default: a start with lines to fill in. */
  text?: string;
}

/** Kinds that can be carried over to another vendor. */
export const TRANSFER_KINDS = [
  "instruction",
  "rule",
  "skill",
  "command",
  "agent",
  "hook",
  "mcpServer",
] as const;

/** `transfer/plan`: carry a component over to another vendor. */
export interface TransferParams {
  id: string;
  /** Vendor that gets it. */
  to: string;
  /** For a component without one, where the target needs it. */
  description?: string;
}

/** Something of the component the other vendor will not have. */
export interface TransferLoss {
  what: string;
  reason: string;
}

export type TransferPlan =
  | {
      patch: { ops: IRPatchOp[] };
      /** The counterpart that is changed; absent when a new component is made. */
      replaces?: string;
      losses: TransferLoss[];
      notes: string[];
      /** `drift` calls the two the same afterwards. */
      same: boolean;
    }
  | {
      refused: string;
      /** It can be done once this is given. */
      needs?: "description";
    };

/** `handoff/plan`: have a skill, command or agent hand work to an agent, or no longer. */
export interface HandOffParams {
  /** Node id of the one that hands on; its counterparts of the other vendors go with it. */
  from: string;
  /** Name of the agent. */
  to: string;
  /** Default: every vendor that has both. */
  vendors?: readonly string[];
  /** What the agent is to do. Default: what the step says already. */
  task?: string;
  /** The agent it comes before; `null`: the last one. Default: where it is, or the last one. */
  before?: string | null;
  /** Take the step away instead. */
  remove?: true;
}

/** Whether a vendor allows a hand-off that a text asks for. */
export interface HandOffHold {
  vendor: string;
  can: "yes" | "no" | "unknown";
  reason: string;
}

export type HandOffPlan =
  | {
      patch: { ops: IRPatchOp[] };
      /** The vendors it is for. */
      vendors: string[];
      /** After the change; empty when the step is taken away. */
      holds: HandOffHold[];
      notes: CreateNote[];
    }
  | { refused: CreateRefusal[] };

/** A workflow of several agents to start with, for people to choose from. */
export interface BlueprintInfo {
  name: BlueprintName;
  summary: string;
  /** The skill that starts it and hands on the work. */
  skill: string;
  /** `chain`: one agent after the other. `loop`: they take turns until it is right. */
  order: "chain" | "loop";
  agents: { name: string; description: string; readOnly: boolean }[];
}

/** `init/plan`: what a workflow would create here. */
export interface InitParams {
  blueprint: BlueprintName;
  /** Default: the vendors that have files of their own here. */
  vendors?: readonly string[];
}

/** What to know before the files; the files are shown by `edit/preview` with the same `init`. */
export interface InitFacts {
  /** The vendors it is for. */
  vendors: string[];
  /** Who needs no file, and what stays as it is. */
  notes: string[];
  /** What a vendor has no place for. */
  losses: (TransferLoss & { vendor: string })[];
  /** The skill that starts a blueprint, and what only the texts ask for. */
  start?: string;
  asked: string[];
  /** What the vendors hold themselves to, by the list of tools of an agent. */
  held: string[];
  /** The dataset of the scenarios. */
  dataset?: string;
}

export type InitPlanResult = InitFacts | { refused: CreateRefusal[] };

/** A vendor something can be created for. */
export interface Creates {
  vendor: string;
  /** It has files of its own here, so it gets new components unless others are named. */
  here: boolean;
}

export interface CreateNote {
  vendor: string;
  text: string;
}

export interface CreateRefusal {
  /** Absent when it is not about one vendor. */
  vendor?: string;
  reason: string;
}

/** A vendor with sessions of this repository that is no part of its harness. */
export interface UsedVendor {
  vendor: string;
  /** Sessions in its logs on this machine. */
  sessions: number;
  /** What it reads here, all written for others; empty when it loads nothing. */
  files: string[];
}

/** Where the parts of a harness of one's own may be, by the names of the directories. */
export interface HarnessDirectories {
  /** Those that look like it and that no source reads yet; `holds` are the names that say so. */
  likely: { dir: string; holds: string[] }[];
  /** The others at the top of the repository. */
  others: string[];
}

/** Files of one's own harness that are read in one way; the kind can be corrected in the `describe` of a patch. */
export interface DescribedRow {
  /** Names the line in `kinds` of the operation. */
  id: string;
  /** Pattern, relative to `root`. */
  files: string;
  kind: NodeKind;
  /** Kinds it can be; only its own where the fields of the files say it. */
  choices: readonly NodeKind[];
  /** Files. */
  count: number;
  example: string;
}

export type DescribeResult =
  | {
      /** The directory that holds all of them, `.` for the repository. */
      root: string;
      rows: DescribedRow[];
      /** What is not read, and why. */
      leftOut: { reason: string; count: number; example: string }[];
    }
  | { refused: { reason: string }[] };

export type CreatePlan =
  | {
      patch: { ops: IRPatchOp[] };
      /** Vendors that get a file of their own. */
      vendors: string[];
      /** Vendors that get none, and why. */
      notes: CreateNote[];
      /** The text is the start given here, not one of the user. */
      starter: boolean;
    }
  | {
      refused: CreateRefusal[];
      /** Vendors that would take it. */
      accepted: string[];
    };

/** Server → client notifications. */
export interface Notifications {
  "workspace/changed": ChangedNotification;
  "workspace/watch": WatchState;
  "trace/progress": ImportProgressNotification;
}
