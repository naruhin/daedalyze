import { existsSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import { adapter as claudeCode } from "@daedalyze/adapter-claude-code";
import { adapter as codex } from "@daedalyze/adapter-codex";
import { adapter as custom } from "@daedalyze/adapter-custom";
import {
  type ContextPoint,
  type DaedalyzeConfig,
  discoverRoots,
  type HarnessAdapter,
  type LayerSet,
  linkReferences,
  type MinedPrompt,
  mergeIR,
  type RepoRef,
  readConfig,
  type SourceDiagnostic,
  type TraceGaps,
  type VendorBuiltins,
} from "@daedalyze/adapter-kit";
import {
  type BudgetReport,
  budgetConfig,
  type CoverageReport,
  computeBudget,
  coverage,
  type DriftReport,
  drift,
  driftConfig,
  SourceReader,
  type TokenCounter,
  type TraceSession,
} from "@daedalyze/engine";
import {
  type HarnessIR,
  IR_SCHEMA_VERSION,
  type IRNode,
  type NodeKind,
  type TraceEvent,
} from "@daedalyze/ir";
import type { SessionSummary, SourceFile, TraceStore } from "@daedalyze/store";

/**
 * What the CLI and the server share: loading a harness and the analyses that
 * need the concrete adapters. The engine stays free of vendor packages.
 */

/** Built-in adapters. Third-party adapters load only from explicit config (phase 1+). */
export const ADAPTERS: readonly HarnessAdapter[] = [claudeCode, codex, custom];

/** An error of configuration or environment: exit code 3, JSON-RPC error `ConfigError`. */
export class UsageError extends Error {}

export interface HarnessOptions {
  path?: string;
  launch?: string;
  user?: boolean;
  home?: string;
  /** System directories of the managed layer by vendor. Default: those of this machine, unless `home` is set. */
  managedDirs?: Record<string, string>;
}

export interface LoadedPart {
  adapter: HarnessAdapter;
  ir: HarnessIR;
  files: string[];
  /** See `Detection.borrowed`. */
  borrowed?: true;
}

export interface Harness {
  repo: RepoRef;
  layers: LayerSet;
  config: DaedalyzeConfig;
  roots: string[];
  parts: LoadedPart[];
  /** What the adapters skipped or could not read, for `lint`. */
  diagnostics: SourceDiagnostic[];
  /** All parts merged, with `references` edges between vendors. */
  ir: HarnessIR;
}

/** A given home stands for another machine, whose policy is not this one's. */
function managedDirsOf(options: HarnessOptions): Record<string, string> {
  if (options.managedDirs) return options.managedDirs;
  if (options.home) return {};
  return Object.fromEntries(
    ADAPTERS.flatMap((a) => (a.managedDir ? [[a.id, a.managedDir(process.platform)]] : [])),
  );
}

export async function loadHarness(options: HarnessOptions): Promise<Harness> {
  const root = resolve(options.path ?? process.cwd());
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new UsageError(`not a directory: ${root}`);
  }
  const repo: RepoRef = {
    root,
    ...(options.launch ? { launchDir: options.launch } : {}),
    ...(options.home ? { homeDir: resolve(options.home) } : {}),
    ...(options.user ? { managedDirs: managedDirsOf(options) } : {}),
  };
  const layers: LayerSet = options.user
    ? ["managed", "user", "project", "local"]
    : ["project", "local"];
  const config = await readConfig(root);

  const parts: LoadedPart[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  for (const adapter of ADAPTERS) {
    if (adapter.diagnose) diagnostics.push(...(await adapter.diagnose(repo)));
    const detection = await adapter.detect(repo);
    if (!detection) continue;
    parts.push({
      adapter,
      ir: await adapter.parse(repo, layers),
      files: detection.files,
      ...(detection.borrowed ? { borrowed: true } : {}),
    });
  }
  const merged = parts.length > 0 ? mergeIR(parts.map((part) => part.ir)) : emptyIR();
  return {
    repo,
    layers,
    config,
    roots: await discoverRoots(repo),
    parts,
    diagnostics,
    ir: await linkReferences(merged, repo),
  };
}

function emptyIR(): HarnessIR {
  return { schemaVersion: IR_SCHEMA_VERSION, vendors: [], nodes: [], edges: [] };
}

// ---------- adapter facts by vendor ----------

export const builtinsByVendor = (): Record<string, VendorBuiltins> =>
  Object.fromEntries(
    ADAPTERS.filter((a) => a.builtins).map((a) => [a.id, a.builtins as VendorBuiltins]),
  );

export const gapsByVendor = (): Record<string, TraceGaps> =>
  Object.fromEntries(
    ADAPTERS.filter((a) => a.traceGaps).map((a) => [a.id, a.traceGaps as TraceGaps]),
  );

export const kindsByVendor = (): Record<string, readonly NodeKind[]> =>
  Object.fromEntries(ADAPTERS.filter((a) => a.kinds).map((a) => [a.id, a.kinds as NodeKind[]]));

// ---------- budget ----------

/** Agents of one vendor part, by the name `resolveContext` expects. */
export const agentsOf = (ir: HarnessIR): IRNode[] =>
  ir.nodes.filter((node) => node.kind === "agent" && node.load !== "never");

export interface BudgetSelection {
  vendor?: string;
  agent?: string;
}

export interface VendorReport {
  vendor: string;
  report: BudgetReport;
}

/** Name of the agent a report is for; `null` for the main agent. */
export const agentOf = (report: BudgetReport): string | null =>
  report.at.phase === "session-start" && report.at.agent ? report.at.agent : null;

/** Budget of the main agent and of every agent (or one), per vendor. */
export async function budgetReports(
  harness: Harness,
  options: BudgetSelection,
  counter: TokenCounter,
  lenient = false,
): Promise<VendorReport[]> {
  const budgets = budgetConfig(harness.config);
  const reader = new SourceReader(harness.repo);
  // Each vendor is its own session; `custom` sources are only read when told to.
  const parts = harness.parts.filter(
    (part) =>
      part.adapter.id !== "custom" && (!options.vendor || part.adapter.id === options.vendor),
  );
  // The base may predate a vendor or an agent: then it simply has no report.
  if (options.vendor && parts.length === 0 && !lenient) {
    throw new UsageError(`vendor ${options.vendor} is not detected in ${harness.repo.root}`);
  }
  const reports: VendorReport[] = [];
  for (const part of parts) {
    const agents = options.agent
      ? agentsOf(part.ir).filter(
          (a) => a.name === options.agent || a.name.endsWith(`:${options.agent}`),
        )
      : agentsOf(part.ir);
    const points: ContextPoint[] = [
      ...(options.agent ? [] : [{ phase: "session-start" as const }]),
      ...agents.map((a) => ({ phase: "session-start" as const, agent: a.name })),
    ];
    for (const at of points) {
      const report = await computeBudget(part.ir, part.adapter.resolveContext, at, {
        repo: harness.repo,
        counter,
        budgets,
        reader,
      });
      reports.push({ vendor: part.adapter.id, report });
    }
  }
  return reports;
}

// ---------- drift ----------

export function driftReport(harness: Harness): Promise<DriftReport> {
  // A vendor that only borrows another one's files has nothing to keep in line.
  const borrowed = new Set(harness.parts.filter((p) => p.borrowed).flatMap((p) => p.ir.vendors));
  const ir = { ...harness.ir, nodes: harness.ir.nodes.filter((n) => !borrowed.has(n.vendor)) };
  return drift(ir, new SourceReader(harness.repo), {
    config: driftConfig(harness.config),
    kinds: kindsByVendor(),
  });
}

// ---------- sessions and coverage ----------

/** Sessions of the repository in the store, newest first, optionally limited by id prefix. */
export function findSessions(store: TraceStore, root: string, id?: string): SessionSummary[] {
  const all = store.sessions({ under: root });
  if (!id) return all;
  const matches = all.filter((s) => s.sessionId.startsWith(id));
  if (matches.length === 0)
    throw new UsageError(`no imported session ${id} under ${root}; run daedalyze trace import`);
  const exact = matches.filter((s) => s.sessionId === id);
  if (exact.length > 0) return exact;
  if (matches.length > 1) {
    throw new UsageError(
      `session id ${id} is ambiguous: ${matches.map((s) => s.sessionId).join(", ")}`,
    );
  }
  return matches;
}

/** Every imported session of the repository with its events. */
export function repositorySessions(store: TraceStore, root: string): TraceSession[] {
  return store.sessions({ under: root }).map((s) => ({
    vendor: s.vendor,
    sessionId: s.sessionId,
    events: store.events(s.vendor, s.sessionId),
  }));
}

/** Home directory against which logged `~/` paths are compared, if the user layer is read. */
export const homeOf = (harness: Harness): string | undefined =>
  harness.repo.homeDir ?? (harness.layers.includes("user") ? homedir() : undefined);

export function coverageReport(
  harness: Harness,
  sessions: readonly TraceSession[],
  options: { minSessions?: number } = {},
): CoverageReport {
  const home = homeOf(harness);
  return coverage(harness.ir, sessions, {
    root: harness.repo.root,
    ...(home ? { home } : {}),
    builtins: builtinsByVendor(),
    gaps: gapsByVendor(),
    budgets: budgetConfig(harness.config),
    minSessions: options.minSessions ?? 5,
    userLayer: harness.layers.includes("user"),
  });
}

// ---------- trace import ----------

export interface ImportOptions {
  /** A log file or directory instead of the vendor's default location. */
  from?: string;
  /** Home directory with the vendor logs. Default: the user's home. */
  home?: string;
  vendor?: string;
}

export interface ImportResult {
  imported: number;
  unchanged: number;
  failed: { session: string; error: string }[];
}

export interface ImportProgress {
  vendor: string;
  done: number;
  total: number;
}

async function sourceFiles(files: readonly string[]): Promise<SourceFile[]> {
  return Promise.all(
    files.map(async (path) => {
      const info = await stat(path);
      return { path, size: info.size, mtimeMs: Math.trunc(info.mtimeMs) };
    }),
  );
}

/**
 * Imports the session logs of the repository into the store. Only sessions
 * whose files or importer changed are read again. Logs are parsed, never
 * copied: the store keeps the normalised events (sizes and digests).
 */
export async function importTraces(
  root: string,
  store: TraceStore,
  options: ImportOptions = {},
  hooks: { progress?: (p: ImportProgress) => void; signal?: AbortSignal } = {},
): Promise<ImportResult> {
  const repo: RepoRef = { root, homeDir: options.home ? resolve(options.home) : homedir() };
  const adapters = ADAPTERS.filter(
    (a) => a.traceSources && a.importTrace && (!options.vendor || a.id === options.vendor),
  );
  if (adapters.length === 0)
    throw new UsageError(
      `no adapter imports traces${options.vendor ? ` for ${options.vendor}` : ""}`,
    );
  const result: ImportResult = { imported: 0, unchanged: 0, failed: [] };
  for (const adapter of adapters) {
    hooks.signal?.throwIfAborted();
    const sources =
      (await adapter.traceSources?.(repo, options.from ? { from: resolve(options.from) } : {})) ??
      [];
    let done = 0;
    for (const source of sources) {
      hooks.signal?.throwIfAborted();
      const sessionId = source.sessionId ?? source.path;
      try {
        const files = await sourceFiles(source.files);
        const importer = String(adapter.traceVersion ?? 0);
        if (source.sessionId && store.isCurrent(adapter.id, source.sessionId, files, importer)) {
          result.unchanged += 1;
        } else {
          const events: TraceEvent[] = [];
          for await (const event of adapter.importTrace?.(source) ?? []) events.push(event);
          const start = events.find((e) => e.type === "session.start");
          // An empty log has no session.
          if (start?.type === "session.start") {
            store.putSession({
              vendor: adapter.id,
              sessionId: start.sessionId,
              ...(start.cwd ? { cwd: start.cwd } : {}),
              sources: files,
              importer,
              events,
            });
            result.imported += 1;
          }
        }
      } catch (error) {
        result.failed.push({ session: sessionId, error: (error as Error).message });
      }
      done += 1;
      hooks.progress?.({ vendor: adapter.id, done, total: sources.length });
    }
  }
  return result;
}

export interface TraceState {
  vendor: string;
  /** Session logs of the repository. */
  logs: number;
  /** Those the store does not hold in their present state. */
  pending: number;
}

/** What `importTraces` would find, by vendor. Imports nothing; without a store every log is pending. */
export async function traceState(
  root: string,
  store: TraceStore | null,
  options: Pick<ImportOptions, "home"> = {},
): Promise<TraceState[]> {
  const repo: RepoRef = { root, homeDir: options.home ? resolve(options.home) : homedir() };
  const states: TraceState[] = [];
  for (const adapter of ADAPTERS) {
    if (!adapter.traceSources || !adapter.importTrace) continue;
    const sources = await adapter.traceSources(repo, {});
    const importer = String(adapter.traceVersion ?? 0);
    let pending = 0;
    for (const source of sources) {
      // A log that went away since the listing, or cannot be read, is not imported either.
      const files = await sourceFiles(source.files).catch(() => null);
      const current =
        files &&
        source.sessionId &&
        store?.isCurrent(adapter.id, source.sessionId, files, importer);
      if (!current) pending += 1;
    }
    states.push({ vendor: adapter.id, logs: sources.length, pending });
  }
  return states;
}

/** A typed prompt with the events of the turn it opened. */
export interface SessionPrompt extends MinedPrompt {
  vendor: string;
  /** Events of the prompt's turn, subagents included; for suggested graders. */
  events: TraceEvent[];
}

export interface MineResult {
  prompts: SessionPrompt[];
  sessions: number;
  failed: { session: string; error: string }[];
}

/**
 * Reads the prompts typed in the sessions of the repository, straight from
 * the vendor logs: the store keeps no prompt text. The text stays in memory;
 * the caller shows it for confirmation before writing anything.
 */
export async function minePrompts(root: string, options: ImportOptions = {}): Promise<MineResult> {
  const repo: RepoRef = { root, homeDir: options.home ? resolve(options.home) : homedir() };
  const adapters = ADAPTERS.filter(
    (a) => a.traceSources && a.minePrompts && (!options.vendor || a.id === options.vendor),
  );
  if (adapters.length === 0)
    throw new UsageError(
      `no adapter reads prompts${options.vendor ? ` for ${options.vendor}` : ""}`,
    );
  const result: MineResult = { prompts: [], sessions: 0, failed: [] };
  for (const adapter of adapters) {
    const sources =
      (await adapter.traceSources?.(repo, options.from ? { from: resolve(options.from) } : {})) ??
      [];
    for (const source of sources) {
      try {
        const prompts: MinedPrompt[] = [];
        for await (const p of adapter.minePrompts?.(source) ?? []) prompts.push(p);
        if (prompts.length === 0) continue;
        const events: TraceEvent[] = [];
        for await (const e of adapter.importTrace?.(source) ?? []) events.push(e);
        result.sessions += 1;
        for (const p of prompts) {
          result.prompts.push({
            ...p,
            vendor: adapter.id,
            events: events.filter((e) => e.turn === p.turn),
          });
        }
      } catch (error) {
        result.failed.push({
          session: source.sessionId ?? source.path,
          error: (error as Error).message,
        });
      }
    }
  }
  return result;
}
