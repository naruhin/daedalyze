import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { harnessDirectories, sourceRoots } from "@daedalyze/adapter-custom";
import { isBuiltin, ReadLog, readOnce, WriteError } from "@daedalyze/adapter-kit";
import {
  bindEvents,
  type CoverageRow,
  type FixableFinding,
  graphView,
  localCounter,
  orderEvents,
  type TokenCounter,
  withTokens,
} from "@daedalyze/engine";
import {
  type HarnessIR,
  IR_SCHEMA_VERSION,
  type IRNode,
  type NodeKind,
  type TraceEvent,
} from "@daedalyze/ir";
import {
  defaultLabelStoreFile,
  defaultRunStoreFile,
  defaultStoreFile,
  LabelStore,
  labelKey,
  RunStore,
  type SessionLabel,
  type SessionSummary,
  TraceStore,
} from "@daedalyze/store";
import { blueprintInfos } from "./blueprints.ts";
import { createPlan, createsOf } from "./create.ts";
import { describePlan } from "./describe.ts";
import {
  applyEdit,
  type Change,
  type FixesOf,
  fixesFor,
  previewEdit,
  StalePreviewError,
  StoppedError,
} from "./edit.ts";
import { matchesSearch, searchWords } from "./event-search.ts";
import { handOffPlan, handOffsOf } from "./handoff.ts";
import { hintConfig } from "./hint-config.ts";
import {
  ADAPTERS,
  agentOf,
  bindSession,
  budgetReports,
  builtinsByVendor,
  changedFiles,
  coverageReport,
  driftReport,
  type Harness,
  type HarnessOptions,
  homeOf,
  importTraces,
  lintHarness,
  loadHarness,
  readHarness,
  repositorySessions,
  sameReading,
  UsageError,
  type VendorReport,
} from "./host.ts";
import { initPlan } from "./init.ts";
import { LAYOUT_FILE, LayoutError, readLayout, saveLayout } from "./layout.ts";
import { LiveSessions } from "./live.ts";
import { mcpSizesStamp } from "./mcp-sizes.ts";
import {
  type AgentRun,
  type ChangedNotification,
  type CompactionLimit,
  type ComponentParams,
  type ComponentResult,
  type ComponentUsage,
  type ContextLine,
  type ContextListResult,
  type ContextParams,
  type ContextResult,
  type ContextSample,
  type ContextSummary,
  type CoverageParams,
  type CoverageResult,
  type CreatePlan,
  type CreateRefusal,
  type DescribeResult,
  type DriftPair,
  type DriftResult,
  type EditApplied,
  type EditApplyParams,
  type EditParams,
  type EditResult,
  ErrorCodes,
  type EventsParams,
  type EventsResult,
  type Finding,
  type FindingsResult,
  type HandOffParams,
  type HandOffPlan,
  type HarnessDirectories,
  type HintsResult,
  type ImportParams,
  type ImportProgressNotification,
  type ImportResultMessage,
  type InitializeResult,
  type InitParams,
  type InitPlanResult,
  type IrParams,
  type LabelParams,
  type LayersParams,
  type LayoutParams,
  type LayoutSaved,
  type LineUsage,
  type LiveCrewsResult,
  type LiveEventsParams,
  type LiveEventsResult,
  type LiveLimitsParams,
  type LiveLimitsResult,
  type LiveListParams,
  type LiveListResult,
  type MarksParams,
  type MarksResult,
  type NewComponent,
  type Overview,
  PROTOCOL_VERSION,
  type RulesParams,
  type RulesResult,
  type RunBatch,
  type RunParams,
  type RunPlan,
  type RunStartParams,
  type SessionDetail,
  type SessionMark,
  type SessionRef,
  type SessionStats,
  type SessionsParams,
  type SessionsResult,
  type StartChange,
  type StructureAgent,
  type StructureEnd,
  type StructureItem,
  type StructureLink,
  type StructureLinkType,
  type StructureParams,
  type StructureResult,
  type TestsParams,
  type TestsResult,
  type TransferParams,
  type TransferPlan,
  type TrendsCompareParams,
  type TrendsCompareResult,
  type TrendsParams,
  type TrendsResult,
  type TwinStatus,
  type UsageMapEdge,
  type UsageMapItem,
  type UsageMapParams,
  type UsageMapResult,
  type UsedVendor,
  type WatchState,
} from "./protocol.ts";
import type { RunHooks } from "./sandbox.ts";
import { BatchBusyError, ScenarioRuns, StalePlanError } from "./scenario-runs.ts";
import { agentKey, sessionHints } from "./session-hints.ts";
import { type NameContext, nameFacts, sessionName } from "./session-name.ts";
import { rulesResult, testsResult } from "./tests.ts";
import { transferPlan } from "./transfer.ts";
import { compareCommit, type TrendCache, trendsOf } from "./trends.ts";
import { usedVendors } from "./used.ts";
import { HarnessWatcher, type WatchOptions } from "./watch.ts";

export const SERVER_VERSION = "0.0.0";

/** A JSON-RPC error with a code of `ErrorCodes`. */
export class RpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message);
  }
}

export interface ServiceOptions extends HarnessOptions {
  /** Trace store file. Default: the user cache. `":memory:"` for tests. */
  store?: string;
  /** Token counter. Default: the local estimate; the API counter is opt-in by the caller. */
  counter?: TokenCounter;
  /** Home directory with vendor session logs, for `trace/import`. Default: the user's home. */
  logsHome?: string;
  /** Run results file. Default: the user data directory. */
  runStore?: string;
  /** Own names and pins of sessions. Default: the user data directory. */
  labels?: string;
  /** Stand-ins for Docker, the vendor CLIs and the judge, for tests. */
  runHooks?: RunHooks;
  /** How the user starts the CLI, for the commands the UI shows. Default: `daedalyze`. */
  command?: string;
}

/** Tokens of the main agent at session start by vendor. */
type StartTokens = ReadonlyMap<string, number>;

function startChanges(before?: StartTokens, after?: StartTokens): StartChange[] | undefined {
  if (!before || !after) return undefined;
  return [...new Set([...before.keys(), ...after.keys()])].map((vendor) => ({
    vendor,
    before: before.get(vendor) ?? null,
    after: after.get(vendor) ?? null,
  }));
}

type Listener = (notification: ChangedNotification) => void;

/** A harness that cannot be read is read again: this often, after this many ms. */
const RETRIES = 3;
const RETRY_AFTER = 500;
const LEVEL_ORDER = { error: 0, warn: 1, info: 2 } as const;
const MAX_SESSIONS = 500;
const MAX_EVENTS = 5000;
/** Bound events of recently opened sessions: the Sessions screen pages through one at a time. */
const SESSION_CACHE = 4;
/** Coverage reports kept per `minSessions` value, for the current store contents. */
const COVERAGE_CACHE = 4;
/** Most marks `sessions/marks` returns: a whole session for the swimlane. */
export const MAX_MARKS = 20_000;
/** Totals of sessions for `sessions/list`, by session and import time: a re-import changes the key. */
const STATS_CACHE = 5000;
/** Newest sessions searched for compactions, and compactions of one model that count. */
const LIMIT_SESSIONS = 50;
const LIMIT_POINTS = 20;
/** Fewer compactions of a model give no limit: single ones come much earlier than usual. */
const LIMIT_AFTER = 3;
const LIMIT_TYPES: TraceEvent["type"][] = ["model.call", "context.compacted"];
/** Points of a session's context sparkline. */
const SPARKLINE_POINTS = 24;
/** Sessions listed per component by `component/get`. */
const COMPONENT_SESSIONS = 50;
/** Sessions per item in `usage/map`. */
const MAP_SESSIONS = 20;
/** Event types the session totals need; hook runs, loads and returns are skipped for speed. */
const STAT_TYPES = [
  "session.start",
  "prompt.submitted",
  "model.call",
  "tool.call",
  "tool.result",
  "skill.invoked",
  "agent.spawned",
  "context.compacted",
  "error",
] as const;
/** Edge types by which a node brings another into play. */
const LOADING_EDGES = new Set(["contains", "references", "canDelegate", "canUse", "canInvoke"]);

/** Least recently used entry first; `get` moves an entry to the end. */
class Lru<V> {
  private readonly map = new Map<string, V>();
  constructor(private readonly size: number) {}
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) {
      this.map.delete(key);
      this.map.set(key, value);
    }
    return value;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.size) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  delete(key: string, value?: V): void {
    if (value === undefined || this.map.get(key) === value) this.map.delete(key);
  }
  clear(): void {
    this.map.clear();
  }
}

interface BoundSession {
  summary: SessionDetail["session"];
  events: (TraceEvent & { index: number })[];
  unbound: { kind: string; name: string }[];
}

/** Who used what in all imported sessions of the repository: events bound to the config. */
interface UsageIndex {
  agents: Map<
    string,
    { key: string; vendor: string; agent: string | null; nodeId?: string; sessions: Set<string> }
  >;
  /** By agent key and node id. */
  edges: Map<string, { agent: string; nodeId: string; uses: number; sessions: Set<string> }>;
  /** By node id: uses per session key and per agent name (`""` for the main agent). */
  byNode: Map<string, { sessions: Map<string, number>; agents: Map<string, number> }>;
  /** By session key. */
  sessions: Map<string, { vendor: string; sessionId: string; startedAt?: string }>;
}

/**
 * The analyses of one repository behind the protocol. Results are cached until
 * `reload` (config changed) or an import (logs changed); the store is
 * re-checked on every call, so an import by the CLI is picked up too.
 */
export class HarnessService {
  private harness?: Promise<Harness>;
  private store?: Promise<TraceStore>;
  private labelStore?: Promise<LabelStore>;
  /** Results that depend on the config only; cleared by `reload` and imports. */
  private readonly cache = new Map<string, Promise<unknown>>();
  /** IR with token counts, per loaded harness: a load that a reload overtook cannot leak in. */
  private readonly counted = new WeakMap<Harness, Promise<HarnessIR>>();
  /** Per loaded harness too: which fixes the adapters accept. */
  private readonly offered = new WeakMap<Harness, Promise<FixesOf>>();
  /** Results that also depend on the store; dropped when its contents change. */
  private stamp?: string;
  private readonly coverageCache = new Lru<Promise<CoverageResult>>(COVERAGE_CACHE);
  private readonly sessions = new Lru<BoundSession>(SESSION_CACHE);
  private readonly stats = new Lru<SessionStats>(STATS_CACHE);
  private readonly compactions = new Lru<CompactionPoint[]>(STATS_CACHE);
  private usageIndex?: Promise<UsageIndex>;
  /** Sessions as the trends count them, per loaded harness. */
  private readonly trending = new WeakMap<Harness, TrendCache>();
  private readonly listeners = new Set<Listener>();
  /** What was read for a harness. */
  private readonly logs = new WeakMap<Harness, ReadLog>();
  /** Tokens at session start per loaded harness, while watching. */
  private readonly starts = new WeakMap<Harness, Promise<StartTokens | undefined>>();
  private watcher?: HarnessWatcher;
  private watching: WatchState = { state: "off" };
  private readonly watchListeners = new Set<(state: WatchState) => void>();
  /** One check at a time. */
  private checking: Promise<void> = Promise.resolve();
  private failures = 0;
  private retry?: ReturnType<typeof setTimeout>;
  private importing = false;
  /** The imported sessions as the clients may know them: at the start or the last `import` note. */
  private announced?: string;
  private writing: Promise<unknown> = Promise.resolve();
  private readonly live: LiveSessions;
  private readonly runs: ScenarioRuns;
  readonly counter: TokenCounter;

  constructor(private options: ServiceOptions) {
    this.counter = options.counter ?? localCounter();
    this.live = new LiveSessions(
      () => this.load(),
      options.logsHome,
      async (ref) => {
        try {
          return (await this.bound(ref)).events.map(({ index: _, ...event }) => event);
        } catch (error) {
          if (error instanceof RpcError && error.code === ErrorCodes.NotFound) return undefined;
          throw error;
        }
      },
      () => this.labels(),
    );
    const { path, launch, home, managedDirs } = options;
    this.runs = new ScenarioRuns({
      harness: {
        ...(path ? { path } : {}),
        ...(launch ? { launch } : {}),
        ...(home ? { home } : {}),
        ...(managedDirs ? { managedDirs } : {}),
      },
      runStore: options.runStore,
      hooks: options.runHooks,
      // No analysis depends on runs: the caches stay.
      changed: () => {
        for (const listener of this.listeners) listener({ reason: "runs" });
      },
    });
  }

  /** Subscribes to `workspace/changed`; returns the unsubscribe function. */
  onChanged(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async close(): Promise<void> {
    this.watcher?.close();
    this.watcher = undefined;
    clearTimeout(this.retry);
    await this.runs.close();
    const store = this.store;
    this.store = undefined;
    if (store) (await store.catch(() => undefined))?.close();
    const labels = this.labelStore;
    this.labelStore = undefined;
    if (labels) (await labels.catch(() => undefined))?.close();
  }

  // ---------- caches ----------

  /** Reads the harness; the watcher learns what was read, also when it fails. */
  private async read(): Promise<Harness> {
    const log = new ReadLog();
    const done = this.watcher?.begin();
    try {
      const harness = await readHarness(this.options, log);
      this.logs.set(harness, log);
      void done?.(log);
      return harness;
    } catch (error) {
      void done?.(log, true);
      throw error;
    }
  }

  private load(): Promise<Harness> {
    if (!this.harness) {
      const loading = this.read();
      this.harness = loading;
      // A failed load is not cached: fixing the config and calling again must work.
      loading.catch(() => {
        if (this.harness === loading) this.harness = undefined;
      });
      this.countStart(loading);
    }
    return this.harness;
  }

  private openStore(): Promise<TraceStore> {
    if (!this.store) {
      const opening = TraceStore.open(this.options.store ?? defaultStoreFile()).then(
        async (store) => {
          const harness = await this.load().catch(() => undefined);
          if (harness) this.announced ??= stampOf(store, harness.repo.root);
          return store;
        },
      );
      this.store = opening;
      opening.catch(() => {
        if (this.store === opening) this.store = undefined;
      });
    }
    return this.store;
  }

  private openLabels(): Promise<LabelStore> {
    if (!this.labelStore) {
      const opening = LabelStore.open(this.options.labels ?? defaultLabelStoreFile());
      this.labelStore = opening;
      opening.catch(() => {
        if (this.labelStore === opening) this.labelStore = undefined;
      });
    }
    return this.labelStore;
  }

  /**
   * The own names and pins as they are now, in the field `label`. Reading makes no
   * file. Labels that cannot be read must not hide the sessions: they are left
   * out, and `label` says why when one is to be changed.
   */
  private async labels(): Promise<(ref: SessionRef) => { label?: SessionLabel }> {
    let all: Map<string, SessionLabel> | undefined;
    if (this.labelStore || existsSync(this.options.labels ?? defaultLabelStoreFile())) {
      all = await this.openLabels()
        .then((store) => store.all())
        .catch(() => undefined);
    }
    return ({ vendor, sessionId }) => {
      const label = all?.get(labelKey(vendor, sessionId));
      return label ? { label } : {};
    };
  }

  private memo<T>(key: string, make: () => Promise<T>): Promise<T> {
    let value = this.cache.get(key) as Promise<T> | undefined;
    if (!value) {
      const made = make();
      value = made;
      this.cache.set(key, made);
      made.catch(() => {
        if (this.cache.get(key) === made) this.cache.delete(key);
      });
    }
    return value;
  }

  /**
   * Checks whether the sessions of the repository changed since the last call,
   * by us or by an import from the CLI, and drops what depended on them.
   */
  private async checkStore(): Promise<void> {
    const harness = await this.load();
    const stamp = stampOf(await this.openStore(), harness.repo.root);
    if (stamp !== this.stamp) {
      this.stamp = stamp;
      this.coverageCache.clear();
      this.sessions.clear();
      this.usageIndex = undefined;
    }
  }

  // ---------- watching ----------

  /**
   * Watches the harness files and sends `workspace/changed` with the reason
   * `files` after a change. Off until this is called: the IDE shells watch
   * themselves and call `workspace/reload`. Resolves when `watchState` is known.
   */
  async watch(options: Pick<WatchOptions, "quiet" | "maxWait" | "recursive" | "watch"> = {}) {
    if (this.watcher) return;
    const watcher = new HarnessWatcher(resolve(this.options.path ?? process.cwd()), {
      ...options,
      onDue: () => void this.checkNext(),
      onFail: (error) => {
        this.watcher = undefined;
        this.setWatch({ state: "failed", message: error.message });
      },
    });
    this.watcher = watcher;
    this.setWatch({ state: "on" });
    if (this.harness) this.countStart(this.harness);
    // Read it with the watcher listening; what was loaded before stays until it differs.
    await this.checkNext();
    await watcher.settled();
  }

  private checkNext(): Promise<void> {
    this.checking = this.checking.then(() => this.check());
    return this.checking;
  }

  get watchState(): WatchState {
    return this.watching;
  }

  /** Subscribes to changes of `watchState`; returns the unsubscribe function. */
  onWatch(listener: (state: WatchState) => void): () => void {
    this.watchListeners.add(listener);
    return () => this.watchListeners.delete(listener);
  }

  private setWatch(state: WatchState): void {
    if (state.state === this.watching.state && state.message === this.watching.message) return;
    this.watching = state;
    for (const listener of this.watchListeners) listener(state);
  }

  /** Reads the harness again and takes it over when it is another one. */
  private async check(): Promise<void> {
    const watcher = this.watcher;
    if (!watcher) return;
    const loaded = this.harness;
    const before = await loaded?.catch(() => undefined);
    let after: Harness;
    try {
      after = await this.read();
    } catch (error) {
      if (this.watcher !== watcher) return;
      // An editor may hold the file for a moment: look again a few times.
      if (++this.failures <= RETRIES) this.retry = setTimeout(() => watcher.poke(), RETRY_AFTER);
      this.setWatch({ state: "on", message: (error as Error).message });
      return;
    }
    if (this.watcher !== watcher) return;
    this.failures = 0;
    clearTimeout(this.retry);
    this.setWatch({ state: "on" });
    // Loaded anew meanwhile, by a reload or an edit: that one is as fresh.
    if (this.harness !== loaded) return watcher.poke();
    const [was, is] = [before && this.logs.get(before), this.logs.get(after)];
    if (before && was && is) {
      const [old, now] = [
        { harness: before, log: was },
        { harness: after, log: is },
      ];
      if (sameReading(old, now)) return;
      const taken = this.replace(after);
      const tokens = startChanges(await this.starts.get(before), await this.starts.get(after));
      // Reloaded while the tokens were counted: that was reported.
      if (this.harness !== taken) return;
      this.changed("files", {
        files: changedFiles(old, now),
        ...(tokens ? { tokens } : {}),
      });
      return;
    }
    this.replace(after);
    // Nothing was loaded: nobody has seen another state, unless loading it failed.
    if (loaded) this.changed("files", { files: [] });
  }

  private replace(harness: Harness): Promise<Harness> {
    const taken = Promise.resolve(harness);
    this.harness = taken;
    this.starts.set(harness, this.startOf(harness));
    this.live.clear();
    return taken;
  }

  /** Counts a harness while its files are as it was read: the next change is compared with it. */
  private countStart(loading: Promise<Harness>): void {
    if (!this.watcher) return;
    loading.then(
      (harness) => this.starts.set(harness, this.startOf(harness)),
      () => {},
    );
  }

  private startOf(harness: Harness): Promise<StartTokens | undefined> {
    return budgetReports(harness, {}, this.counter).then(
      (reports) =>
        new Map(
          reports.flatMap(({ vendor, report }) =>
            agentOf(report) === null ? [[vendor, report.total] as const] : [],
          ),
        ),
      // The note does without them; the screens show why they cannot be counted.
      () => undefined,
    );
  }

  private changed(
    reason: ChangedNotification["reason"],
    details: Omit<ChangedNotification, "reason"> = {},
  ): void {
    this.cache.clear();
    this.stamp = undefined;
    this.coverageCache.clear();
    this.sessions.clear();
    this.usageIndex = undefined;
    for (const listener of this.listeners) listener({ reason, ...details });
  }

  // ---------- methods ----------

  async initialize(): Promise<InitializeResult> {
    const harness = await this.load();
    return {
      protocolVersion: PROTOCOL_VERSION,
      serverVersion: SERVER_VERSION,
      irSchemaVersion: IR_SCHEMA_VERSION,
      root: harness.repo.root,
      launchDir: harness.repo.launchDir ?? ".",
      layers: [...harness.layers],
      roots: harness.roots,
      sourceRoots: sourceRoots(harness.config),
      ...(harness.nested.length > 0 ? { nested: harness.nested } : {}),
      vendors: harness.parts.map((part) => ({
        adapter: part.adapter.id,
        vendors: part.ir.vendors,
        files: part.files,
        ...(part.adapter.kinds ? { kinds: [...part.adapter.kinds] } : {}),
        traces: Boolean(part.adapter.traceSources && part.adapter.importTrace),
        ...(part.adapter.notInFiles ? { notInFiles: part.adapter.notInFiles } : {}),
      })),
      tokens: { method: this.counter.method === "api" ? "api" : "local", id: this.counter.id },
      creates: createsOf(harness),
      blueprints: blueprintInfos(),
      watch: this.watching,
    };
  }

  async reload(): Promise<InitializeResult> {
    this.harness = undefined;
    this.live.clear();
    this.changed("reload");
    return this.initialize();
  }

  /** Reads the user layer too, or no longer; the choice is not kept anywhere. */
  async layers({ user }: LayersParams): Promise<InitializeResult> {
    this.options = { ...this.options, user };
    return this.reload();
  }

  ir(params: IrParams = {}): Promise<HarnessIR> {
    return this.memo(`ir:${params.rules === true}`, async () => {
      const harness = await this.load();
      let counted = this.counted.get(harness);
      if (!counted) {
        counted = withTokens(harness.ir, { repo: harness.repo, counter: this.counter });
        this.counted.set(harness, counted);
      }
      return graphView(await counted, { rules: params.rules === true });
    });
  }

  private budgets(): Promise<VendorReport[]> {
    // `dz budget --measure-mcp` in a terminal changes them without a change of the files.
    return this.memo(`budgets:${mcpSizesStamp()}`, async () =>
      budgetReports(await this.load(), {}, this.counter),
    );
  }

  /** Imported sessions of the repository per vendor. */
  private async vendorSessions(): Promise<Map<string, number>> {
    await this.checkStore();
    const harness = await this.load();
    const store = await this.openStore();
    const counts = new Map<string, number>();
    for (const s of store.sessions({ under: harness.repo.root })) {
      counts.set(s.vendor, (counts.get(s.vendor) ?? 0) + 1);
    }
    return counts;
  }

  async contextList(): Promise<ContextListResult> {
    const harness = await this.load();
    const [reports, coverage, counts] = await Promise.all([
      this.budgets(),
      this.coverage(),
      this.vendorSessions(),
    ]);
    const rows = rowIndex(coverage);
    return {
      counter: reports[0]?.report.counter ?? null,
      contexts: reports.map((r) => {
        const summary = summarize(r, agentNode(harness, r));
        if (!counts.get(r.vendor)) return summary;
        const dead = r.report.lines.filter((line) => isDeadWeight(rows.get(line.nodeId)));
        const tokens = dead.reduce((sum, line) => sum + (line.tokens ?? 0), 0);
        return { ...summary, deadWeight: { tokens, items: dead.length } };
      }),
    };
  }

  async context(params: ContextParams): Promise<ContextResult> {
    const agent = params.agent ?? null;
    const reports = await this.budgets();
    const match = reports.find(
      (r) =>
        r.vendor === params.vendor &&
        (agentOf(r.report) === agent ||
          (agent !== null && agentOf(r.report)?.endsWith(`:${agent}`) === true)),
    );
    if (!match) {
      throw new RpcError(
        ErrorCodes.NotFound,
        `no context for ${params.vendor}${agent ? ` agent ${agent}` : ""}`,
      );
    }
    const [coverage, counts] = await Promise.all([this.coverage(), this.vendorSessions()]);
    const rows = rowIndex(coverage);
    const lines = match.report.lines.map((line): ContextLine => {
      const row = rows.get(line.nodeId);
      return row ? { ...line, usage: lineUsage(row) } : line;
    });
    return {
      vendor: match.vendor,
      agent: agentOf(match.report),
      report: { ...match.report, lines },
      sessions: counts.get(match.vendor) ?? 0,
    };
  }

  async coverage(params: CoverageParams = {}): Promise<CoverageResult> {
    await this.checkStore();
    const key = String(params.minSessions ?? 5);
    let report = this.coverageCache.get(key);
    if (!report) {
      const making = (async () => {
        const harness = await this.load();
        const store = await this.openStore();
        return coverageReport(harness, repositorySessions(store, harness.repo.root), {
          minSessions: params.minSessions ?? 5,
        });
      })();
      report = making;
      this.coverageCache.set(key, making);
      making.catch(() => this.coverageCache.delete(key, making));
    }
    return report;
  }

  /** Scenarios and stored runs: read on each call, since runs also start from the CLI. */
  async tests(params: TestsParams = {}): Promise<TestsResult> {
    const harness = await this.load();
    const store = await RunStore.open(this.options.runStore ?? defaultRunStoreFile());
    try {
      return await testsResult(
        harness.repo.root,
        harness.ir,
        store,
        params.batches ?? 20,
        this.options.command ?? "daedalyze",
      );
    } finally {
      store.close();
    }
  }

  async rules(params: RulesParams = {}): Promise<RulesResult> {
    const harness = await this.load();
    const store = await RunStore.open(this.options.runStore ?? defaultRunStoreFile());
    try {
      return await rulesResult(
        harness.repo.root,
        harness.ir,
        store,
        params.batches ?? 20,
        params.threshold ?? 1,
        this.options.command ?? "daedalyze",
      );
    } finally {
      store.close();
    }
  }

  /** What a batch of scenario runs would do and cost. Starts nothing. */
  runPlan(params: RunParams): Promise<RunPlan> {
    return this.runs.plan(params);
  }

  /** The one method that spends money: it starts the plan the user has seen, and no other. */
  async runStart(params: RunStartParams): Promise<RunBatch> {
    return asRpc(() => this.runs.start(params));
  }

  async runState(): Promise<{ batch: RunBatch | null }> {
    return { batch: this.runs.state() };
  }

  async runCancel({ batchId }: { batchId: string }): Promise<RunBatch> {
    return asRpc(async () => this.runs.cancel(batchId));
  }

  /** Writes where the nodes of the Structure graph stand. The harness stays as it is. */
  async saveLayout(params: LayoutParams): Promise<LayoutSaved> {
    try {
      return await saveLayout(await this.load(), params);
    } catch (error) {
      if (error instanceof LayoutError) throw new RpcError(ErrorCodes.ConfigError, error.message);
      if (error instanceof WriteError)
        throw new RpcError(
          ErrorCodes.Stale,
          `${LAYOUT_FILE} was not written: ${error.code === "stale" ? "it has just changed, or it lies behind a link" : error.message}`,
        );
      throw error;
    }
  }

  /** For whom a new component is, as a patch for `edit/preview`. Writes nothing. */
  createPlan(params: NewComponent): Promise<CreatePlan> {
    return createPlan(this.options, params);
  }

  /** Vendors whose logs have sessions of this repository, but whose files do not show it. */
  async usedVendors(): Promise<UsedVendor[]> {
    return usedVendors(await this.load());
  }

  /** Directories to choose from for the description of a harness of one's own. */
  async harnessDirectories(): Promise<HarnessDirectories> {
    return readOnce(async () => harnessDirectories((await loadHarness(this.options)).repo));
  }

  /** What is in these directories; `describe` of a patch adds them. Writes nothing. */
  async describePlan({ dirs }: { dirs: string[] }): Promise<DescribeResult> {
    const plan = await describePlan(this.options, dirs);
    if ("refused" in plan) return { refused: plan.refused.map(({ reason }) => ({ reason })) };
    const { root, rows, leftOut } = plan;
    return { root, rows, leftOut };
  }

  /** How a component is carried over to another vendor, as a patch for `edit/preview`. Writes nothing. */
  transferPlan(params: TransferParams): Promise<TransferPlan> {
    return transferPlan(this.options, params);
  }

  /** Who hands work to whom, changed, as a patch for `edit/preview`. Writes nothing. */
  handOffPlan(params: HandOffParams): Promise<HandOffPlan> {
    return handOffPlan(this.options, params);
  }

  /** What a workflow of several agents would create here. Writes nothing. */
  async initPlan(params: InitParams): Promise<InitPlanResult> {
    const plan = await initPlan(this.options, params);
    if ("refused" in plan) return plan;
    const { change: _, ...facts } = plan;
    return facts;
  }

  /** The files of a workflow come from the server alone, never from a client. */
  private async changeOf(params: EditParams): Promise<Change | { refused: CreateRefusal[] }> {
    if ("ops" in params) return { ops: params.ops };
    if ("limit" in params) return { ops: [], limit: params.limit };
    const plan = await initPlan(this.options, params.init);
    return "refused" in plan ? plan : plan.change;
  }

  editPreview(params: EditParams): Promise<EditResult> {
    return readOnce(async () => {
      const change = await this.changeOf(params);
      if ("refused" in change)
        return { refused: change.refused.map(({ reason }) => ({ op: 0, reason })) };
      return previewEdit(this.options, change, this.counter);
    });
  }

  /** Writes to the repository: the only method that does. One call at a time. */
  editApply(params: EditApplyParams): Promise<EditApplied> {
    const work = this.writing.then(async () => {
      try {
        const change = await this.changeOf(params);
        if ("refused" in change)
          throw new StalePreviewError(change.refused.map((r) => r.reason).join("; "));
        const files = await applyEdit(this.options, change, params.id, params);
        if (files.length > 0) await this.reload();
        return { files };
      } catch (error) {
        if (error instanceof StalePreviewError) throw new RpcError(ErrorCodes.Stale, error.message);
        if (error instanceof StoppedError)
          throw new UsageError(`${error.message}. Nothing was written; it takes your insistence`);
        throw error;
      }
    });
    this.writing = work.catch(() => undefined);
    return work;
  }

  drift(): Promise<DriftResult> {
    return this.memo("drift", async () => driftReport(await this.load()));
  }

  private fixes(harness: Harness): Promise<FixesOf> {
    let fixes = this.offered.get(harness);
    if (!fixes) {
      fixes = fixesFor(harness);
      this.offered.set(harness, fixes);
    }
    return fixes;
  }

  async findings(): Promise<FindingsResult> {
    const harness = await this.load();
    const [budgets, coverage, drift, counted] = await Promise.all([
      this.budgets(),
      this.coverage(),
      this.drift(),
      this.ir({ rules: true }),
    ]);
    const atStart = startTokens(budgets);
    const bodyOf = new Map(counted.nodes.map((n) => [n.id, n.tokens?.count]));
    const vendorOfNode = new Map(harness.ir.nodes.map((n) => [n.id, n.vendor]));
    const perSession = (tokens: number | null | undefined): Finding["impact"] | undefined =>
      tokens ? { tokens, per: "session" } : undefined;
    const findings: Finding[] = [];
    /** What fixes are worked out from besides the finding itself. */
    const basis = new Map<Finding, Pick<FixableFinding, "field" | "directory">>();
    const { findings: fromLint, accepted } = await lintHarness(harness);
    for (const f of fromLint) {
      // A duplicate costs its own size again at every start it is loaded at.
      const impact =
        f.code === "context/duplicate-rule" && f.nodeId
          ? perSession(bodyOf.get(f.nodeId))
          : f.code === "triggers/duplicate-description" && f.nodeId
            ? perSession(atStart.get(f.nodeId))
            : undefined;
      const finding: Finding = {
        source: "lint",
        code: f.code,
        level: f.level,
        message: f.message,
        recommendation: f.recommendation,
        ...(f.nodeId ? { nodeId: f.nodeId } : {}),
        ...(f.vendor ? { vendor: f.vendor } : {}),
        location: f.source,
        ...(f.related?.length ? { related: f.related } : {}),
        ...(impact ? { impact } : {}),
      };
      findings.push(finding);
      basis.set(finding, { field: f.field, directory: f.directory });
    }
    for (const entry of budgets) {
      const agent = agentNode(harness, entry);
      for (const f of entry.report.findings) {
        const server = harness.ir.nodes.find((n) => f.nodeId !== undefined && n.id === f.nodeId);
        const node = server ?? agent;
        findings.push({
          source: "budget",
          code: f.code,
          level: f.level,
          message: f.message,
          recommendation: f.recommendation,
          ...(node ? { nodeId: node.id, location: node.source } : {}),
          vendor: entry.vendor,
          ...(f.nodeId ? {} : { agent: agentOf(entry.report) }),
          ...(f.tokens > f.threshold
            ? { impact: { tokens: f.tokens - f.threshold, per: "session" as const } }
            : {}),
        });
      }
    }
    // Trace findings name example sessions by id; the protocol refers to a session by vendor too.
    const store = await this.openStore();
    const vendorOf = new Map<string, string>();
    const starts = new Map<string, number>();
    for (const session of store.sessions({ under: harness.repo.root })) {
      vendorOf.set(session.sessionId, session.vendor);
      starts.set(session.vendor, (starts.get(session.vendor) ?? 0) + 1);
    }
    for (const f of coverage.findings) {
      const tokens = f.code === "trace/never-used" && f.nodeId ? atStart.get(f.nodeId) : undefined;
      const nodeVendor = f.nodeId ? vendorOfNode.get(f.nodeId) : undefined;
      const finding: Finding = {
        source: "trace",
        code: f.code,
        level: f.level,
        message: f.message,
        recommendation: f.recommendation,
        ...(f.nodeId ? { nodeId: f.nodeId } : {}),
        ...(f.source ? { location: f.source } : {}),
        ...(f.searched !== undefined ? { searched: f.searched } : {}),
        sessions: f.sessions.flatMap((sessionId) => {
          const vendor = vendorOf.get(sessionId);
          const eventIndex = f.eventIndex?.[sessionId];
          return vendor
            ? [{ vendor, sessionId, ...(eventIndex !== undefined ? { eventIndex } : {}) }]
            : [];
        }),
        ...(tokens
          ? {
              impact: {
                tokens,
                per: "session" as const,
                sessions: nodeVendor ? (starts.get(nodeVendor) ?? 0) : 0,
              },
            }
          : {}),
      };
      findings.push(finding);
    }
    for (const f of drift.findings) {
      findings.push({
        source: "drift",
        code: f.code,
        level: f.level,
        message: f.message,
        recommendation: f.recommendation,
        ...(f.nodeId ? { nodeId: f.nodeId } : {}),
        ...(f.source ? { location: f.source } : {}),
        ...(f.related?.length ? { related: f.related } : {}),
      });
    }
    const fixesOf = await this.fixes(harness);
    await Promise.all(
      findings.map(async (finding) => {
        const fixes = await fixesOf({ ...finding, ...basis.get(finding) });
        if (fixes.length > 0) finding.fixes = fixes;
      }),
    );
    findings.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
    const counts = { error: 0, warn: 0, info: 0 };
    for (const f of findings) counts[f.level] += 1;
    return {
      findings,
      counts,
      accepted: accepted.map(({ code, level, message, nodeId, source, reason, until }) => ({
        code,
        level,
        message,
        ...(nodeId ? { nodeId } : {}),
        location: source,
        reason,
        ...(until ? { until } : {}),
      })),
    };
  }

  async overview(): Promise<Overview> {
    const harness = await this.load();
    const [contexts, findings, coverage, drift] = await Promise.all([
      this.contextList(),
      this.findings(),
      this.coverage(),
      this.drift(),
    ]);
    const byKind: Partial<Record<NodeKind, number>> = {};
    const byVendor: Record<string, Partial<Record<NodeKind, number>>> = {};
    for (const node of harness.ir.nodes) {
      byKind[node.kind] = (byKind[node.kind] ?? 0) + 1;
      const kinds = byVendor[node.vendor] ?? {};
      kinds[node.kind] = (kinds[node.kind] ?? 0) + 1;
      byVendor[node.vendor] = kinds;
    }
    // Hooks are never context, so `load: "never"` is their normal mode; for other kinds it
    // means switched off (a disabled MCP server, an AGENTS.md off the launch path).
    const disabled = (r: CoverageResult["rows"][number]) => r.load === "never" && r.kind !== "hook";
    const observable = coverage.rows.filter((r) => r.observable && !disabled(r));
    return {
      root: harness.repo.root,
      vendors: harness.ir.vendors,
      components: { total: harness.ir.nodes.length, byKind, byVendor },
      contexts: contexts.contexts,
      findings: { counts: findings.counts, top: findings.findings.slice(0, 20) },
      coverage: {
        sessions: coverage.sessions,
        ...(coverage.from ? { from: coverage.from } : {}),
        ...(coverage.to ? { to: coverage.to } : {}),
        vendorsWithoutSessions: coverage.vendorsWithoutSessions,
        used: observable.filter((r) => r.uses > 0).length,
        unused: observable.filter((r) => r.uses === 0).length,
        disabled: coverage.rows.filter(disabled).length,
        notObservable: coverage.rows.filter((r) => !r.observable && !disabled(r)).length,
        unknown: coverage.unbound.length,
      },
      drift: { vendors: drift.vendors, pairs: driftPairs(drift) },
    };
  }

  async sessionList(params: SessionsParams = {}): Promise<SessionsResult> {
    const harness = await this.load();
    const store = await this.openStore();
    const from = params.from === undefined ? undefined : Date.parse(params.from);
    const to = params.to === undefined ? undefined : Date.parse(params.to);
    const started = (s: SessionSummary) => (s.startedAt ? Date.parse(s.startedAt) : Number.NaN);
    const labelled = await this.labels();
    let all = store
      .sessions({ under: harness.repo.root })
      .filter((s) => !params.vendor || s.vendor === params.vendor)
      .filter((s) => from === undefined || started(s) >= from)
      .filter((s) => to === undefined || started(s) < to)
      .map((s) => ({ ...s, ...labelled(s) }));
    const pinnedFirst = <T extends { label?: SessionLabel }>(list: T[]): T[] =>
      params.pinnedFirst
        ? [...list.filter((s) => s.label?.pinned), ...list.filter((s) => !s.label?.pinned)]
        : list;
    const offset = params.offset ?? 0;
    const limit = Math.min(params.limit ?? 50, MAX_SESSIONS);
    const outcome = params.outcome ?? "all";
    if (outcome === "all" && (params.sort ?? "newest") === "newest") {
      all = pinnedFirst(all);
      return {
        total: all.length,
        sessions: all
          .slice(offset, offset + limit)
          .map((s) => ({ ...s, summary: this.sessionStats(store, s, harness.repo.root) })),
      };
    }
    // Filters and orders by totals need the totals of every session (cached per import).
    let rows = all.map((s) => ({ ...s, summary: this.sessionStats(store, s, harness.repo.root) }));
    if (outcome === "issues") {
      rows = rows.filter(({ summary: t }) => t.errors > 0 || t.toolFailures > 0 || t.denied > 0);
    } else if (outcome === "compacted") {
      rows = rows.filter(({ summary: t }) => t.compactions > 0);
    }
    if (params.sort === "peak") {
      // Stable: sessions of the same peak stay newest first.
      rows.sort((a, b) => (b.summary.peakContext ?? -1) - (a.summary.peakContext ?? -1));
    }
    rows = pinnedFirst(rows);
    return { total: rows.length, sessions: rows.slice(offset, offset + limit) };
  }

  /** Names or pins a session of this repository, imported or running. */
  async label({ vendor, sessionId, ...change }: LabelParams): Promise<SessionLabel> {
    const harness = await this.load();
    const store = await this.openStore();
    const same = (s: SessionRef) => s.vendor === vendor && s.sessionId === sessionId;
    if (
      !store.sessions({ under: harness.repo.root, vendor }).some(same) &&
      !(await this.live.list()).sessions.some(same)
    ) {
      throw new RpcError(
        ErrorCodes.NotFound,
        `no session ${vendor} ${sessionId} for this repository`,
      );
    }
    const label = (await this.openLabels()).set(vendor, sessionId, change);
    this.live.relabelled({ vendor, sessionId });
    // No analysis depends on labels: the caches stay.
    for (const listener of this.listeners) listener({ reason: "label" });
    return label;
  }

  /** Totals of one session, read once per import of it. */
  private sessionStats(store: TraceStore, session: SessionSummary, root: string): SessionStats {
    const key = `${session.vendor}\u0000${session.sessionId}\u0000${session.importedAt}`;
    let stats = this.stats.get(key);
    if (!stats) {
      stats = storedSessionStats(store, session, root);
      this.stats.set(key, stats);
    }
    return stats;
  }

  /** Events of one session, time-ordered and bound to the current config. */
  private async bound(ref: SessionRef): Promise<BoundSession> {
    await this.checkStore();
    const key = `${ref.vendor}\u0000${ref.sessionId}`;
    const hit = this.sessions.get(key);
    if (hit) return hit;
    const harness = await this.load();
    const store = await this.openStore();
    const summary = store
      .sessions({ under: harness.repo.root, vendor: ref.vendor })
      .find((s) => s.sessionId === ref.sessionId);
    if (!summary) {
      throw new RpcError(
        ErrorCodes.NotFound,
        `no imported session ${ref.vendor} ${ref.sessionId} for this repository`,
      );
    }
    const raw = store.events(ref.vendor, ref.sessionId);
    const { events, unbound } = bindSession(harness, raw);
    const ordered = orderEvents(events).map((event, index) => ({ ...event, index }));
    const value: BoundSession = {
      summary,
      events: ordered,
      unbound: unbound.map(({ kind, name }) => ({ kind, name })),
    };
    this.sessions.set(key, value);
    return value;
  }

  async session(ref: SessionRef): Promise<SessionDetail> {
    const { summary, events, unbound } = await this.bound(ref);
    const counts: SessionDetail["counts"] = {};
    for (const e of events) counts[e.type] = (counts[e.type] ?? 0) + 1;
    const uses = new Map<string, { kind: string; name: string; uses: number }>();
    for (const u of unbound) {
      const key = `${u.kind}\u0000${u.name}`;
      const entry = uses.get(key) ?? { ...u, uses: 0 };
      entry.uses += 1;
      uses.set(key, entry);
    }
    const harness = await this.load();
    const labelled = await this.labels();
    return {
      session: summary,
      summary: this.sessionStats(await this.openStore(), summary, harness.repo.root),
      ...labelled(ref),
      agents: agentTree(events),
      context: contextSamples(events),
      counts,
      unbound: [...uses.values()],
    };
  }

  async events(params: EventsParams): Promise<EventsResult> {
    const { events } = await this.bound(params);
    const path = params.agentPath ? JSON.stringify(params.agentPath) : undefined;
    const types = params.types ? new Set<string>(params.types) : undefined;
    const words = searchWords(params.text ?? "");
    const matching =
      path || types || words.length > 0
        ? events.filter(
            (e) =>
              (!path || JSON.stringify(e.agentPath) === path) &&
              (!types || types.has(e.type)) &&
              matchesSearch(e, words),
          )
        : events;
    const offset = params.offset ?? 0;
    const limit = Math.min(params.limit ?? 1000, MAX_EVENTS);
    return { total: matching.length, events: matching.slice(offset, offset + limit) };
  }

  /** Apart from the session, so that a wrong threshold in the config does not hide the rest of it. */
  async hints(ref: SessionRef): Promise<HintsResult> {
    const { events } = await this.bound(ref);
    return { hints: sessionHints(await this.load(), ref.vendor, events) };
  }

  async marks(params: MarksParams): Promise<MarksResult> {
    const { summary, events } = await this.bound(params);
    const start = Date.parse(summary.startedAt ?? events[0]?.ts ?? "");
    const limit = Math.min(params.limit ?? MAX_MARKS, MAX_MARKS);
    return { total: events.length, marks: events.slice(0, limit).map((e) => markOf(e, start)) };
  }

  /** Bound events of every imported session, reduced to who used what; one per store state. */
  private async usage(): Promise<UsageIndex> {
    await this.checkStore();
    if (!this.usageIndex) {
      const making = (async () => {
        const harness = await this.load();
        const store = await this.openStore();
        return usageIndex(harness, store);
      })();
      this.usageIndex = making;
      making.catch(() => {
        if (this.usageIndex === making) this.usageIndex = undefined;
      });
    }
    return this.usageIndex;
  }

  /** Weeks of the imported sessions, and the commits that changed the harness. */
  async trends(params: TrendsParams = {}): Promise<TrendsResult> {
    const harness = await this.load();
    return trendsOf(harness, await this.openStore(), params, { cache: this.trendCache(harness) });
  }

  /** The sessions before and after a commit. */
  async trendsCompare(params: TrendsCompareParams): Promise<TrendsCompareResult> {
    const harness = await this.load();
    const cache = this.trendCache(harness);
    return compareCommit(harness, await this.openStore(), params, { cache });
  }

  private trendCache(harness: Harness): TrendCache {
    let cache = this.trending.get(harness);
    if (!cache) {
      cache = new Map();
      this.trending.set(harness, cache);
    }
    return cache;
  }

  async usageMap(params: UsageMapParams = {}): Promise<UsageMapResult> {
    const harness = await this.load();
    const [index, reports] = await Promise.all([this.usage(), this.budgets()]);
    const wanted = (vendor: string) => !params.vendor || vendor === params.vendor;
    const builtins = builtinsByVendor();
    const agents = new Map<string, UsageMapResult["agents"][number]>();
    for (const a of index.agents.values()) {
      if (!wanted(a.vendor)) continue;
      agents.set(a.key, {
        key: a.key,
        vendor: a.vendor,
        agent: a.agent,
        ...(a.nodeId ? { nodeId: a.nodeId } : {}),
        ...(!a.nodeId && a.agent && isBuiltin(a.agent, builtins[a.vendor]?.agents)
          ? { builtin: true as const }
          : {}),
        sessions: a.sessions.size,
      });
    }
    const edges = new Map<string, UsageMapEdge>();
    for (const [key, e] of index.edges) {
      if (!agents.has(e.agent)) continue;
      edges.set(key, { agent: e.agent, nodeId: e.nodeId, uses: e.uses, sessions: e.sessions.size });
    }
    for (const r of reports) {
      if (!wanted(r.vendor)) continue;
      const agent = agentOf(r.report);
      const key = agentKey(r.vendor, agent);
      if (!agents.has(key)) {
        const node = agentNode(harness, r);
        agents.set(key, {
          key,
          vendor: r.vendor,
          agent,
          ...(node ? { nodeId: node.id } : {}),
          sessions: 0,
        });
      }
      for (const nodeId of new Set(r.report.lines.map((line) => line.nodeId))) {
        const edgeKey = `${key}\u0000${nodeId}`;
        const edge = edges.get(edgeKey) ?? { agent: key, nodeId, uses: 0, sessions: 0 };
        edges.set(edgeKey, { ...edge, atStart: true });
      }
    }
    const [coverage, counts] = await Promise.all([this.coverage(), this.vendorSessions()]);
    const rows = rowIndex(coverage);
    const atStart = startTokens(reports);
    const items = new Map<string, UsageMapItem>();
    // Every component of the vendors, with or without wires: one never used and not
    // loaded at start is exactly what the map must show. Rules belong to their file.
    for (const node of harness.ir.nodes) {
      if (node.kind === "rule" || !wanted(node.vendor)) continue;
      items.set(node.id, {
        nodeId: node.id,
        kind: node.kind,
        name: node.name,
        vendor: node.vendor,
        ...(atStart.has(node.id) ? { tokensAtStart: atStart.get(node.id) ?? null } : {}),
        usage: usageOf(node, rows.get(node.id), counts, index, MAP_SESSIONS),
      });
    }
    return {
      agents: [...agents.values()].sort(
        (a, b) =>
          a.vendor.localeCompare(b.vendor) ||
          Number(a.agent !== null) - Number(b.agent !== null) ||
          (a.agent ?? "").localeCompare(b.agent ?? ""),
      ),
      items: [...items.values()].sort(
        (a, b) =>
          a.vendor.localeCompare(b.vendor) ||
          a.kind.localeCompare(b.kind) ||
          a.name.localeCompare(b.name),
      ),
      edges: [...edges.values()]
        .filter((e) => items.has(e.nodeId))
        .sort((a, b) => a.agent.localeCompare(b.agent) || a.nodeId.localeCompare(b.nodeId)),
    };
  }

  /**
   * The harness as a graph: each agent with its own start context, every other
   * component, and the links between them. Agent links come from the vendor's
   * context model (what loads at start, which skills, commands and subagents
   * are listed for the agent to pick); the rest are the IR edges. Uses in the
   * imported sessions ride on the agent links and the items.
   */
  async structure(params: StructureParams = {}): Promise<StructureResult> {
    const harness = await this.load();
    const hints = hintConfig(harness.config);
    const counted = await this.ir({ rules: true });
    const [reports, index, coverage, counts, layout] = await Promise.all([
      this.budgets(),
      this.usage(),
      this.coverage(),
      this.vendorSessions(),
      readLayout(harness.repo.root),
    ]);
    const wanted = (vendor: string) => !params.vendor || vendor === params.vendor;
    const rows = rowIndex(coverage);

    const agents: StructureAgent[] = [];
    const agentOfNode = new Map<string, string>();
    for (const r of reports) {
      if (!wanted(r.vendor)) continue;
      const agent = agentOf(r.report);
      const node = agentNode(harness, r);
      const key = agentKey(r.vendor, agent);
      agents.push({
        key,
        vendor: r.vendor,
        agent,
        ...(node ? { nodeId: node.id, file: node.source.file } : {}),
        total: r.report.total,
        unknown: r.report.unknown.length,
      });
      if (node) agentOfNode.set(node.id, key);
    }

    const byId = new Map(counted.nodes.map((n) => [n.id, n]));
    const rules = new Map<string, number>();
    for (const e of counted.edges) {
      if (e.type === "contains" && byId.get(e.to)?.kind === "rule") {
        rules.set(e.from, (rules.get(e.from) ?? 0) + 1);
      }
    }
    const items: StructureItem[] = [];
    for (const node of counted.nodes) {
      if (node.kind === "rule" || !wanted(node.vendor) || agentOfNode.has(node.id)) continue;
      const row = rows.get(node.id);
      items.push({
        nodeId: node.id,
        kind: node.kind,
        name: node.name,
        vendor: node.vendor,
        layer: node.layer,
        load: node.load,
        file: node.source.file,
        tokens: node.tokens?.count ?? null,
        ...(rules.get(node.id) ? { rules: rules.get(node.id) } : {}),
        ...(node.scope?.paths.length ? { scope: node.scope.paths } : {}),
        ...(node.kind === "hook"
          ? { event: node.rawEvent, ...(node.matcher ? { matcher: node.matcher } : {}) }
          : {}),
        ...((node.kind === "hook" || node.kind === "mcpServer") && node.ext?.notLoaded
          ? { off: String(node.ext.notLoaded) }
          : {}),
        ...(row && counts.get(node.vendor) ? { usage: lineUsage(row) } : {}),
      });
    }
    const itemIds = new Set(items.map((i) => i.nodeId));
    const end = (id: string): StructureEnd | undefined => {
      const agent = agentOfNode.get(id);
      if (agent) return { agent };
      return itemIds.has(id) ? { node: id } : undefined;
    };

    const links = new Map<string, StructureLink>();
    const linkKey = (type: string, from: StructureEnd, to: StructureEnd) =>
      `${type}\u0000${JSON.stringify(from)}\u0000${JSON.stringify(to)}`;
    for (const r of reports) {
      if (!wanted(r.vendor)) continue;
      const key = agentKey(r.vendor, agentOf(r.report));
      const from: StructureEnd = { agent: key };
      for (const line of r.report.lines) {
        const to = end(line.nodeId);
        if (!to || ("agent" in to && to.agent === key)) continue;
        const kind = byId.get(line.nodeId)?.kind;
        const type: StructureLinkType =
          "agent" in to
            ? "canDelegate"
            : (kind === "skill" || kind === "command") && line.part !== "full"
              ? "canInvoke"
              : "loads";
        const k = linkKey(type, from, to);
        const known = links.get(k);
        if (known) {
          // One node in several lines of one context: the sizes add up.
          known.tokens =
            known.tokens == null || line.tokens === null ? null : known.tokens + line.tokens;
          continue;
        }
        const uses = index.edges.get(`${key}\u0000${line.nodeId}`)?.uses;
        links.set(k, {
          type,
          from,
          to,
          part: line.part,
          reason: line.reason,
          origin: line.origin,
          tokens: line.tokens,
          ...(uses ? { uses } : {}),
        });
      }
    }
    for (const e of counted.edges) {
      const from = end(e.from);
      const to = end(e.to);
      if (!from || !to) continue;
      // An agent that names what it loads anyway: the link with the size says it already.
      if (e.type === "references" && links.has(linkKey("loads", from, to))) continue;
      const k = linkKey(e.type, from, to);
      if (!links.has(k)) links.set(k, { type: e.type, from, to });
    }

    for (const { from: source, to: agent, asked } of await handOffsOf(harness)) {
      const from = end(source.id);
      const to = end(agent.id);
      if (!from || !to) continue;
      const delegates = links.has(linkKey("canDelegate", from, to));
      const uses =
        "agent" in from && !delegates
          ? index.edges.get(`${from.agent}\u0000${agent.id}`)?.uses
          : undefined;
      links.set(linkKey("asks", from, to), {
        type: "asks",
        from,
        to,
        asked,
        ...(uses ? { uses } : {}),
      });
    }

    // The logs: sessions per agent, agents only the logs know, and uses no link explains.
    for (const a of agents) {
      const ran = index.agents.get(a.key)?.sessions.size;
      if (ran) a.sessions = ran;
    }
    const agentKeys = new Set(agents.map((a) => a.key));
    for (const a of index.agents.values()) {
      if (agentKeys.has(a.key) || !wanted(a.vendor)) continue;
      agentKeys.add(a.key);
      agents.push({
        key: a.key,
        vendor: a.vendor,
        agent: a.agent,
        ...(a.nodeId ? { nodeId: a.nodeId } : {}),
        total: 0,
        unknown: 0,
        sessions: a.sessions.size,
        ghost: true,
      });
    }
    const linked = new Set(
      [...links.values()].map((l) => `${JSON.stringify(l.from)}\u0000${JSON.stringify(l.to)}`),
    );
    for (const e of index.edges.values()) {
      if (!agentKeys.has(e.agent)) continue;
      const to = end(e.nodeId);
      if (!to || ("agent" in to && to.agent === e.agent)) continue;
      const from: StructureEnd = { agent: e.agent };
      if (linked.has(`${JSON.stringify(from)}\u0000${JSON.stringify(to)}`)) continue;
      links.set(linkKey("used", from, to), { type: "used", from, to, uses: e.uses });
    }

    const vendors = [...new Set([...agents, ...items].map((x) => x.vendor))].sort();
    const sessions: Record<string, number> = {};
    for (const vendor of vendors) {
      const n = counts.get(vendor);
      if (n) sessions[vendor] = n;
    }
    const endText = (x: StructureEnd) => ("agent" in x ? `a${x.agent}` : `n${x.node}`);
    return {
      vendors,
      agents: agents.sort(
        (a, b) =>
          a.vendor.localeCompare(b.vendor) ||
          Number(a.agent !== null) - Number(b.agent !== null) ||
          (a.agent ?? "").localeCompare(b.agent ?? ""),
      ),
      items: items.sort(
        (a, b) =>
          a.vendor.localeCompare(b.vendor) ||
          a.kind.localeCompare(b.kind) ||
          a.name.localeCompare(b.name),
      ),
      links: [...links.values()].sort(
        (a, b) =>
          a.type.localeCompare(b.type) ||
          endText(a.from).localeCompare(endText(b.from)) ||
          // The steps of a text in their order.
          (a.asked?.line ?? 0) - (b.asked?.line ?? 0) ||
          endText(a.to).localeCompare(endText(b.to)),
      ),
      sessions,
      ...("hints" in harness.config ? { hints } : {}),
      ...(layout.places.size > 0 ? { layout: Object.fromEntries(layout.places) } : {}),
      ...(layout.problem ? { layoutProblem: layout.problem } : {}),
    };
  }

  async component(params: ComponentParams): Promise<ComponentResult> {
    const harness = await this.load();
    const counted = await this.ir({ rules: true });
    const node = counted.nodes.find((n) => n.id === params.nodeId);
    if (!node) throw new RpcError(ErrorCodes.NotFound, `no component ${params.nodeId}`);
    const [reports, coverage, counts, index, findings, drift] = await Promise.all([
      this.budgets(),
      this.coverage(),
      this.vendorSessions(),
      this.usage(),
      this.findings(),
      this.drift(),
    ]);
    const atStart: ComponentResult["atStart"] = [];
    for (const r of reports) {
      const ranked = r.report.lines.filter((line) => line.tokens !== null).length;
      for (const line of r.report.lines) {
        if (line.nodeId !== node.id) continue;
        atStart.push({
          vendor: r.vendor,
          agent: agentOf(r.report),
          tokens: line.tokens,
          ...(line.share !== undefined ? { share: line.share, rank: line.rank } : {}),
          ranked,
          part: line.part,
          reason: line.reason,
        });
      }
    }
    const row = coverage.rows.find((r) => r.nodeId === node.id);
    const used = index.byNode.get(node.id);
    const byAgent = [...(used?.agents ?? [])]
      .map(([agent, uses]) => ({ agent: agent === "" ? null : agent, uses }))
      .sort((a, b) => b.uses - a.uses || (a.agent ?? "").localeCompare(b.agent ?? ""));
    const twin = twinOf(drift, node.id);
    return {
      node,
      atStart,
      bodyTokens: node.tokens?.count ?? null,
      usage: {
        ...usageOf(node, row, counts, index, COMPONENT_SESSIONS),
        byAgent,
      },
      findings: findings.findings.filter((f) => f.nodeId === node.id),
      ...(twin ? { twin } : {}),
      loadedBy: [
        ...new Set(
          harness.ir.edges
            .filter((e) => e.to === node.id && LOADING_EDGES.has(e.type))
            .map((e) => e.from),
        ),
      ].sort(),
    };
  }

  /** Sessions of the vendor CLIs running now in the repository; see `LiveListParams.waitMs`. */
  liveList(params?: LiveListParams, signal?: AbortSignal): Promise<LiveListResult> {
    return this.live.list(params, signal);
  }

  /** What each running session of the repository has called so far. */
  liveCrews(): Promise<LiveCrewsResult> {
    return this.live.crews();
  }

  /** Where the contexts of a vendor's models were compacted in the imported sessions. */
  async liveLimits(params: LiveLimitsParams): Promise<LiveLimitsResult> {
    const harness = await this.load();
    const store = await this.openStore();
    const points: CompactionPoint[] = [];
    // Newest first, as `compactionLimits` wants them.
    for (const s of store
      .sessions({ under: harness.repo.root, vendor: params.vendor })
      .slice(0, LIMIT_SESSIONS)) {
      const key = `${s.vendor}\u0000${s.sessionId}\u0000${s.importedAt}`;
      let own = this.compactions.get(key);
      if (!own) {
        own = compactionPoints(store.events(s.vendor, s.sessionId, { types: LIMIT_TYPES }));
        this.compactions.set(key, own);
      }
      points.push(...own);
    }
    return { limits: compactionLimits(points) };
  }

  /** Events of a running session (with `past` also of an ended one) after the cursor; see `LiveEventsParams.waitMs`. */
  async liveEvents(params: LiveEventsParams, signal?: AbortSignal): Promise<LiveEventsResult> {
    const result = await this.live.events(params, signal);
    if (!result)
      throw new RpcError(
        ErrorCodes.NotFound,
        `no running session ${params.vendor} ${params.sessionId}`,
      );
    return result;
  }

  async importTraces(
    params: ImportParams = {},
    hooks: { progress?: (p: ImportProgressNotification) => void; signal?: AbortSignal } = {},
  ): Promise<ImportResultMessage> {
    if (this.importing) throw new RpcError(ErrorCodes.Busy, "an import is already running");
    if (params.vendor && !ADAPTERS.some((a) => a.id === params.vendor)) {
      throw new UsageError(`unknown vendor ${params.vendor}`);
    }
    this.importing = true;
    try {
      const { root } = (await this.load()).repo;
      const store = await this.openStore();
      try {
        return await importTraces(
          root,
          store,
          {
            ...(params.vendor ? { vendor: params.vendor } : {}),
            ...(this.options.logsHome ? { home: this.options.logsHome } : {}),
          },
          hooks,
        );
      } finally {
        // Also when it broke off halfway, or another program has imported sessions meanwhile.
        // Without a new one the screens stay as they are.
        const now = stampOf(store, root);
        if (now !== this.announced) {
          this.announced = now;
          this.changed("import");
        }
      }
    } finally {
      this.importing = false;
    }
  }
}

async function asRpc<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof StalePlanError) throw new RpcError(ErrorCodes.Stale, error.message);
    if (error instanceof BatchBusyError) throw new RpcError(ErrorCodes.Busy, error.message);
    throw error;
  }
}

/** Tells whether the imported sessions of a repository are still the same. */
function stampOf(store: TraceStore, root: string): string {
  const hash = createHash("sha256");
  for (const s of store.sessions({ under: root })) {
    hash.update(`${s.vendor}\u0000${s.sessionId}\u0000${s.importedAt}\u0000`);
  }
  return hash.digest("hex");
}

/** The agent node a budget report is for; none for the main agent. */
function agentNode(harness: Harness, { vendor, report }: VendorReport): IRNode | undefined {
  const agent = agentOf(report);
  if (agent === null) return undefined;
  const part = harness.parts.find((p) => p.adapter.id === vendor);
  return part?.ir.nodes.find((n) => n.kind === "agent" && n.name === agent);
}

function summarize({ vendor, report }: VendorReport, node: IRNode | undefined): ContextSummary {
  const levels = report.findings.map((f) => f.level);
  const level = levels.includes("error") ? "error" : levels.includes("warn") ? "warn" : undefined;
  return {
    vendor,
    agent: agentOf(report),
    total: report.total,
    unknown: report.unknown.length,
    ...(level ? { level } : {}),
    ...(report.threshold ? { threshold: report.threshold } : {}),
    ...(node ? { nodeId: node.id } : {}),
    byKind: report.byKind,
  };
}

/** The use of one node in the logs: coverage counts and the newest sessions that used it. */
function usageOf(
  node: { id: string; vendor: string },
  row: CoverageRow | undefined,
  counts: ReadonlyMap<string, number>,
  index: UsageIndex,
  limit: number,
): ComponentUsage {
  const used = index.byNode.get(node.id);
  const bySession = [...(used?.sessions ?? [])]
    .flatMap(([key, uses]) => {
      const s = index.sessions.get(key);
      return s ? [{ ...s, uses }] : [];
    })
    .sort((a, b) => (b.startedAt ?? "").localeCompare(a.startedAt ?? ""))
    .slice(0, limit);
  return {
    observable: row?.observable ?? false,
    ...(row?.partial ? { partial: true } : {}),
    uses: row?.uses ?? 0,
    sessions: row?.sessions ?? 0,
    vendorSessions: counts.get(node.vendor) ?? 0,
    ...(row?.lastUsed ? { lastUsed: row.lastUsed } : {}),
    bySession,
  };
}

const rowIndex = (coverage: CoverageResult): Map<string, CoverageRow> =>
  new Map(coverage.rows.map((row) => [row.nodeId, row]));

/** Loaded at start, observable, enabled and never used in the imported sessions. */
const isDeadWeight = (row: CoverageRow | undefined): boolean =>
  row?.observable === true && row.uses === 0 && (row.load !== "never" || row.kind === "hook");

const lineUsage = (row: CoverageRow): LineUsage => ({
  uses: row.observable ? row.uses : null,
  sessions: row.sessions,
  observable: row.observable,
  ...(row.partial ? { partial: true } : {}),
  ...(row.lastUsed ? { lastUsed: row.lastUsed } : {}),
});

/**
 * Tokens of each node at session start: in the main agent of its vendor where
 * it loads there, else the largest agent context. Lines of one node in one
 * context are summed; `null` when no line of it has a known size.
 */
export function startTokens(reports: readonly VendorReport[]): Map<string, number | null> {
  const main = new Map<string, number | null>();
  const agents = new Map<string, number | null>();
  for (const { report } of reports) {
    const here = new Map<string, number | null>();
    for (const line of report.lines) {
      const prev = here.get(line.nodeId) ?? null;
      here.set(line.nodeId, line.tokens === null ? prev : (prev ?? 0) + line.tokens);
    }
    const target = agentOf(report) === null ? main : agents;
    for (const [id, tokens] of here) {
      const prev = target.get(id);
      target.set(
        id,
        prev === undefined || prev === null
          ? tokens
          : tokens === null
            ? prev
            : Math.max(prev, tokens),
      );
    }
  }
  for (const [id, tokens] of agents) if (!main.has(id)) main.set(id, tokens);
  return main;
}

/** At most `points` values: the largest known value of each bucket, `null` when none is known. */
export function downsample(
  values: readonly (number | null)[],
  points = SPARKLINE_POINTS,
): (number | null)[] {
  if (values.length <= points) return [...values];
  const out: (number | null)[] = [];
  for (let b = 0; b < points; b++) {
    const from = Math.floor((b * values.length) / points);
    const to = Math.floor(((b + 1) * values.length) / points);
    let best: number | null = null;
    for (let i = from; i < to; i++) {
      const v = values[i] ?? null;
      if (v !== null && (best === null || v > best)) best = v;
    }
    out.push(best);
  }
  return out;
}

interface CompactionPoint {
  model: string;
  tokens: number;
}

/** The compactions the vendor started by itself, newest first, with the model that filled the context. */
export function compactionPoints(events: readonly TraceEvent[]): CompactionPoint[] {
  const models = new Map<string, string>();
  const points: CompactionPoint[] = [];
  for (const e of [...events].sort((a, b) => a.ts.localeCompare(b.ts))) {
    const agent = e.agentPath.join("/");
    if (e.type === "model.call") models.set(agent, e.model);
    if (e.type !== "context.compacted" || e.trigger === "manual" || e.tokensBefore <= 0) continue;
    const model = models.get(agent);
    if (model) points.unshift({ model, tokens: e.tokensBefore });
  }
  return points;
}

/** Per model with enough of them the median of the newest compactions; `points` newest first. */
export function compactionLimits(points: readonly CompactionPoint[]): CompactionLimit[] {
  const byModel = new Map<string, number[]>();
  for (const { model, tokens } of points) {
    const list = byModel.get(model) ?? [];
    if (list.length < LIMIT_POINTS) list.push(tokens);
    byModel.set(model, list);
  }
  return [...byModel].flatMap(([model, list]) => {
    if (list.length < LIMIT_AFTER) return [];
    const sorted = [...list].sort((a, b) => a - b);
    return [
      {
        model,
        tokens: sorted[Math.floor((sorted.length - 1) / 2)] as number,
        compactions: list.length,
      },
    ];
  });
}

/** Totals and automatic name of an imported session, read from the store. */
export function storedSessionStats(
  store: TraceStore,
  session: SessionSummary,
  root: string,
): SessionStats {
  const events = store.events(session.vendor, session.sessionId, { types: STAT_TYPES });
  const tools = ADAPTERS.find((a) => a.id === session.vendor)?.builtins?.toolUse;
  return sessionStats(events, session, { root, ...(tools ? { tools } : {}) });
}

/** Totals of one session from its events; see `SessionStats`. */
export function sessionStats(
  events: readonly TraceEvent[],
  session: Pick<SessionSummary, "startedAt" | "endedAt" | "model"> & { cwd?: string | null },
  naming: NameContext = {},
): SessionStats {
  const stats: SessionStats = {
    name: "",
    prompts: 0,
    modelCalls: 0,
    toolCalls: 0,
    subagents: 0,
    errors: 0,
    toolFailures: 0,
    denied: 0,
    compactions: 0,
    peakContext: null,
    models: [],
    sparkline: [],
  };
  const models = new Set<string>();
  const skills = new Map<string, number>();
  const main: { ts: string; context: number | null }[] = [];
  for (const e of events) {
    switch (e.type) {
      case "session.start":
        if (e.gitBranch && e.agentPath.length <= 1) stats.branch ??= e.gitBranch;
        break;
      case "prompt.submitted":
        stats.prompts += 1;
        break;
      case "model.call": {
        stats.modelCalls += 1;
        models.add(e.model);
        if (e.agentPath.length <= 1) {
          const context = contextOf(e);
          main.push({ ts: e.ts, context: context > 0 ? context : null });
          if (context > 0) stats.peakContext = Math.max(stats.peakContext ?? 0, context);
        }
        break;
      }
      case "tool.call":
        stats.toolCalls += 1;
        break;
      case "tool.result":
        if (e.status === "error") stats.toolFailures += 1;
        else if (e.status === "denied") stats.denied += 1;
        break;
      case "skill.invoked":
        skills.set(e.skill, (skills.get(e.skill) ?? 0) + 1);
        break;
      case "agent.spawned":
        stats.subagents += 1;
        break;
      case "context.compacted":
        stats.compactions += 1;
        break;
      case "error":
        stats.errors += 1;
        break;
      default:
        break;
    }
  }
  if (models.size === 0 && session.model) models.add(session.model);
  stats.models = [...models];
  let top: [string, number] | undefined;
  for (const entry of skills) if (!top || entry[1] > top[1]) top = entry;
  if (top) stats.topSkill = top[0];
  const start = session.startedAt ? Date.parse(session.startedAt) : Number.NaN;
  const end = session.endedAt ? Date.parse(session.endedAt) : Number.NaN;
  if (Number.isFinite(start) && Number.isFinite(end) && end >= start)
    stats.durationMs = end - start;
  // Subagent logs may be stored before the main log ends: order by time, stable.
  const ordered = main
    .map((point, i) => ({ point, i }))
    .sort((a, b) => a.point.ts.localeCompare(b.point.ts) || a.i - b.i);
  stats.sparkline = downsample(ordered.map(({ point }) => point.context));
  const facts = nameFacts(events, stats, session.cwd ?? undefined, naming);
  if (facts.activeMs !== undefined) stats.activeMs = facts.activeMs;
  stats.name = sessionName(facts);
  return stats;
}

/** One event reduced for the swimlane; `start` is the session start in epoch ms. */
export function markOf(e: TraceEvent & { index: number }, start: number): SessionMark {
  const at = Date.parse(e.ts);
  const mark: SessionMark = {
    i: e.index,
    t: Number.isFinite(at) && Number.isFinite(start) ? Math.max(0, at - start) : 0,
    agentPath: e.agentPath,
    type: e.type,
  };
  if (e.refs[0]) mark.nodeId = e.refs[0];
  switch (e.type) {
    case "model.call":
      mark.tokens = contextOf(e);
      break;
    case "tool.result":
      mark.status = e.status;
      if (e.resultTokens !== undefined) mark.tokens = e.resultTokens;
      break;
    case "mcp.call":
      if (e.resultTokens !== undefined) mark.tokens = e.resultTokens;
      break;
    case "prompt.submitted":
    case "instruction.loaded":
      if (e.tokens !== undefined) mark.tokens = e.tokens;
      break;
    case "agent.returned":
      if (e.returnedTokens !== undefined) mark.tokens = e.returnedTokens;
      break;
    case "context.compacted":
      mark.tokens = e.tokensAfter ?? null;
      break;
    case "hook.fired":
      if (e.decision === "block") mark.status = "blocked";
      break;
    case "permission.requested":
      if (e.decision === "deny") mark.status = "denied";
      break;
    case "error":
      mark.status = "error";
      break;
    default:
      break;
  }
  return mark;
}

/** Key of an agent in the usage map. */
/** Agent of each run of a session, by `agentPath`: its config name where bound, else the logged one. */
function runAgents(
  events: readonly (TraceEvent & { index: number })[],
  nameOf: (nodeId: string) => string | undefined,
): Map<string, { agent: string | null; nodeId?: string }> {
  const runs = new Map<string, { agent: string | null; nodeId?: string }>();
  const walk = (run: AgentRun) => {
    const name = run.nodeId ? nameOf(run.nodeId) : undefined;
    runs.set(
      JSON.stringify(run.path),
      run.path.length <= 1
        ? { agent: null }
        : { agent: name ?? run.name, ...(run.nodeId ? { nodeId: run.nodeId } : {}) },
    );
    for (const child of run.children) walk(child);
  };
  if (events.length > 0) walk(agentTree(events));
  return runs;
}

/** Who used what in all imported sessions of the repository. */
function usageIndex(harness: Harness, store: TraceStore): UsageIndex {
  const index: UsageIndex = {
    agents: new Map(),
    edges: new Map(),
    byNode: new Map(),
    sessions: new Map(),
  };
  const names = new Map(harness.ir.nodes.map((n) => [n.id, n.name]));
  const options = {
    root: harness.repo.root,
    ...homeOf(harness),
    builtins: builtinsByVendor(),
  };
  for (const session of store.sessions({ under: harness.repo.root })) {
    const sessionKey = `${session.vendor}\u0000${session.sessionId}`;
    index.sessions.set(sessionKey, {
      vendor: session.vendor,
      sessionId: session.sessionId,
      ...(session.startedAt ? { startedAt: session.startedAt } : {}),
    });
    const raw = store.events(session.vendor, session.sessionId);
    const events = bindEvents(harness.ir, raw, options).events.map((e, i) => ({ ...e, index: i }));
    const runs = runAgents(events, (id) => names.get(id));
    const root = events[0]?.agentPath[0] ?? "main";
    for (const e of events) {
      const path = e.agentPath.length > 0 ? e.agentPath : [root];
      const run = runs.get(JSON.stringify(path)) ?? { agent: null };
      const key = agentKey(session.vendor, run.agent);
      let agent = index.agents.get(key);
      if (!agent) {
        agent = {
          key,
          vendor: session.vendor,
          agent: run.agent,
          ...(run.nodeId ? { nodeId: run.nodeId } : {}),
          sessions: new Set(),
        };
        index.agents.set(key, agent);
      }
      agent.sessions.add(sessionKey);
      for (const ref of new Set(e.refs)) {
        const edgeKey = `${key}\u0000${ref}`;
        const edge = index.edges.get(edgeKey) ?? {
          agent: key,
          nodeId: ref,
          uses: 0,
          sessions: new Set<string>(),
        };
        edge.uses += 1;
        edge.sessions.add(sessionKey);
        index.edges.set(edgeKey, edge);
        const byNode = index.byNode.get(ref) ?? { sessions: new Map(), agents: new Map() };
        byNode.sessions.set(sessionKey, (byNode.sessions.get(sessionKey) ?? 0) + 1);
        const name = run.agent ?? "";
        byNode.agents.set(name, (byNode.agents.get(name) ?? 0) + 1);
        index.byNode.set(ref, byNode);
      }
    }
  }
  return index;
}

const TWIN: Record<string, TwinStatus> = {
  same: "same",
  diverged: "diverged",
  only: "only",
  "no-counterpart": "noCounterpart",
};

/** The counterpart of a node in another vendor, from the drift report. */
function twinOf(drift: DriftResult, nodeId: string): ComponentResult["twin"] | undefined {
  const item = drift.items.find((i) => i.sides.some((side) => side.nodeId === nodeId));
  if (!item) return undefined;
  const other = item.sides.find((side) => side.nodeId !== nodeId);
  const vendor = other?.vendor ?? item.missingIn;
  if (!vendor) return undefined;
  const status =
    item.status === "only" && item.intended ? "intended" : (TWIN[item.status] ?? "only");
  return {
    ...(other ? { nodeId: other.nodeId } : {}),
    vendor,
    status,
    ...(item.by ? { by: item.by } : {}),
    ...(item.similarity !== undefined ? { similarity: item.similarity } : {}),
  };
}

/** Drift counts per pair of vendors, as `daedalyze drift` prints them. */
export function driftPairs(report: DriftResult): DriftPair[] {
  const pairs: DriftPair[] = [];
  for (let i = 0; i < report.vendors.length; i++) {
    for (let j = i + 1; j < report.vendors.length; j++) {
      const a = report.vendors[i] ?? "";
      const b = report.vendors[j] ?? "";
      const pair: DriftPair = {
        a,
        b,
        same: 0,
        diverged: 0,
        only: 0,
        intended: 0,
        noCounterpart: 0,
      };
      for (const item of report.items) {
        const vendors = item.sides.map((side) => side.vendor);
        const inPair =
          item.sides.length === 2
            ? vendors.includes(a) && vendors.includes(b)
            : (vendors[0] === a && item.missingIn === b) ||
              (vendors[0] === b && item.missingIn === a);
        if (!inPair) continue;
        if (item.status === "same") pair.same += 1;
        else if (item.status === "diverged") pair.diverged += 1;
        else if (item.status === "no-counterpart") pair.noCounterpart += 1;
        else if (item.intended) pair.intended += 1;
        else pair.only += 1;
      }
      pairs.push(pair);
    }
  }
  return pairs;
}

/** Context the model saw in one call: input with cache reads and writes. */
const contextOf = (e: Extract<TraceEvent, { type: "model.call" }>): number =>
  e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0);

/** `code-reviewer#a1b2c3` → `code-reviewer`. */
const runName = (segment: string): string => segment.replace(/#[^#]*$/, "");

export function agentTree(events: readonly (TraceEvent & { index: number })[]): AgentRun {
  const runs = new Map<string, AgentRun>();
  // A run finds its config node through the spawn event: by the vendor agent id
  // where the log has one (Claude Code), else by parent path and agent name (Codex).
  const byId = new Map<string, string>();
  const byName = new Map<string, string>();
  for (const e of events) {
    if (e.type !== "agent.spawned" || !e.refs[0]) continue;
    if (e.agentId) byId.set(e.agentId, e.refs[0]);
    const key = JSON.stringify([...e.agentPath, e.agent]);
    if (!byName.has(key)) byName.set(key, e.refs[0]);
  }
  const runOf = (path: string[]): AgentRun => {
    const key = JSON.stringify(path);
    let run = runs.get(key);
    if (!run) {
      const last = path[path.length - 1] ?? "main";
      const id = last.includes("#") ? last.slice(last.lastIndexOf("#") + 1) : undefined;
      const nodeId =
        (id ? byId.get(id) : undefined) ??
        (path.length > 1
          ? byName.get(JSON.stringify([...path.slice(0, -1), runName(last)]))
          : undefined);
      run = {
        path,
        name: path.length <= 1 ? "main" : runName(last),
        ...(nodeId ? { nodeId } : {}),
        events: 0,
        usage: { input: 0, cached: 0, cacheWrite: 0, output: 0, calls: 0 },
        peakContext: 0,
        children: [],
      };
      runs.set(key, run);
      if (path.length > 1) runOf(path.slice(0, -1)).children.push(run);
    }
    return run;
  };
  const root = runOf([events[0]?.agentPath[0] ?? "main"]);
  for (const e of events) {
    const run = e.agentPath.length > 0 ? runOf(e.agentPath) : root;
    run.events += 1;
    run.firstTs ??= e.ts;
    run.lastTs = e.ts;
    if (e.type === "model.call") {
      run.usage.input += e.inputTokens;
      run.usage.cached += e.cachedTokens ?? 0;
      run.usage.cacheWrite += e.cacheWriteTokens ?? 0;
      run.usage.output += e.outputTokens;
      run.usage.calls += 1;
      run.peakContext = Math.max(run.peakContext, contextOf(e));
    }
  }
  return root;
}

export function contextSamples(
  events: readonly (TraceEvent & { index: number })[],
): ContextSample[] {
  const samples: ContextSample[] = [];
  for (const e of events) {
    if (e.type === "model.call") {
      samples.push({
        ts: e.ts,
        index: e.index,
        agentPath: e.agentPath,
        ...(e.turn !== undefined ? { turn: e.turn } : {}),
        context: contextOf(e),
        output: e.outputTokens,
      });
    } else if (e.type === "context.compacted") {
      samples.push({
        ts: e.ts,
        index: e.index,
        agentPath: e.agentPath,
        ...(e.turn !== undefined ? { turn: e.turn } : {}),
        context: e.tokensAfter ?? null,
        output: 0,
        compactedFrom: e.tokensBefore,
      });
    }
  }
  return samples;
}
