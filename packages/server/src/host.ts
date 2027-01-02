import { existsSync, statSync } from "node:fs";
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { adapter as claudeCode } from "@daedalyze/adapter-claude-code";
import { adapter as codex } from "@daedalyze/adapter-codex";
import { adapter as copilotCli } from "@daedalyze/adapter-copilot-cli";
import { adapter as cursor } from "@daedalyze/adapter-cursor";
import { adapter as custom, customSources, usedByPlaces } from "@daedalyze/adapter-custom";
import {
  CONFIG_FILE,
  type ContextPoint,
  type DaedalyzeConfig,
  discoverRoots,
  type FoldedIR,
  foldShared,
  type HarnessAdapter,
  HOME_PREFIX,
  type HomeVariable,
  homePathOf,
  isOutsideRepo,
  type LayerSet,
  linkReferences,
  type MinedPrompt,
  type MovedHome,
  managedFile,
  mergeIR,
  type ReadLog,
  type RepoRef,
  readConfig,
  readText,
  recordReads,
  type SourceDiagnostic,
  type TraceGaps,
  type TraceSource,
  textLinkDiagnostics,
  textLinks,
  toPosix,
  type VendorBuiltins,
} from "@daedalyze/adapter-kit";
import { adapter as opencode } from "@daedalyze/adapter-opencode";
import {
  type AcceptedFinding,
  type BindOptions,
  type BudgetReport,
  bindEvents,
  budgetConfig,
  type CoverageReport,
  computeBudget,
  coverage,
  type DriftReport,
  drift,
  driftConfig,
  judge,
  type LintFinding,
  type LintVendor,
  lintConfig,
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
import { validateDataset } from "@daedalyze/runner";
import type { SessionSummary, SourceFile, TraceStore } from "@daedalyze/store";
import { customReach, usedBySource } from "./custom-budget.ts";
import { knownSize, readMcpSizes, serverDigest, sharedServerOf } from "./mcp-sizes.ts";
import type { ChangedFile } from "./protocol.ts";
import {
  launchHint,
  type NestedHarness,
  nestedDiagnostics,
  nestedHarnesses,
  nestedText,
  unreadPlugins,
} from "./unreached.ts";

/**
 * What the CLI and the server share: loading a harness and the analyses that
 * need the concrete adapters. The engine stays free of vendor packages.
 */

/** Built-in adapters. Third-party adapters load only from explicit config (phase 1+). */
export const ADAPTERS: readonly HarnessAdapter[] = [
  claudeCode,
  codex,
  copilotCli,
  cursor,
  opencode,
  custom,
];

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
  /**
   * Vendors that would only read the files of others and may not be used here
   * (`Detection.apart`): no part of `ir` and `diagnostics`, but with a budget on
   * request. One that the config names under `usedBy` is in `parts`.
   */
  apart: LoadedPart[];
  /** With no `parts`: directories in which a tool would find a harness if it was started there. */
  nested: NestedHarness[];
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
    ADAPTERS.flatMap((a) => {
      const dirs = a.managedDir?.(process.platform) ?? {};
      return typeof dirs === "string" ? [[a.id, dirs]] : Object.entries(dirs);
    }),
  );
}

/**
 * What the variables of the vendors move out of the home of this machine. One
 * without a value counts as not set, a relative one starts at the working
 * directory, as with the vendors.
 */
export function movedHomeOf(env: NodeJS.ProcessEnv = process.env): Record<string, MovedHome> {
  return Object.fromEntries(
    ADAPTERS.flatMap((adapter): [string, MovedHome][] =>
      homeVariablesOf(adapter)
        // The first one that is set has the last word.
        .toReversed()
        .flatMap(({ name, below = "", directory, files = [] }): [string, MovedHome][] => {
          const value = env[name];
          if (!value) return [];
          const path = resolve(value, below);
          return [
            [directory, { path }],
            ...files.map((file): [string, MovedHome] => [
              file,
              { path: join(path, file), file: true },
            ]),
          ];
        }),
    ),
  );
}

/** The variables that move something of a vendor out of the home, the strongest first. */
export const homeVariablesOf = ({ homeVariable }: HarnessAdapter): readonly HomeVariable[] =>
  homeVariable === undefined ? [] : [homeVariable].flat();

/** The home of this machine, or the given one as it is: the variables say nothing about that. */
export const homeRef = (home?: string): Pick<RepoRef, "homeDir" | "movedHome"> =>
  home ? { homeDir: resolve(home) } : { homeDir: homedir(), movedHome: movedHomeOf() };

export async function loadHarness(options: HarnessOptions): Promise<Harness> {
  const root = resolve(options.path ?? process.cwd());
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    throw new UsageError(`not a directory: ${root}`);
  }
  const repo: RepoRef = {
    root,
    ...(options.launch ? { launchDir: options.launch } : {}),
    ...(options.home ? { homeDir: resolve(options.home) } : { movedHome: movedHomeOf() }),
    ...(options.user ? { managedDirs: managedDirsOf(options) } : {}),
  };
  const layers: LayerSet = options.user
    ? ["managed", "user", "project", "local"]
    : ["project", "local"];
  const config = await readConfig(root);

  const parts: LoadedPart[] = [];
  const diagnostics: SourceDiagnostic[] = [];
  const apart: LoadedPart[] = [];
  const named = new Set([...config.usedBy, ...Object.values(usedBySource({ config })).flat()]);
  for (const adapter of ADAPTERS) {
    const detection = await adapter.detect(repo, layers);
    const aside = detection?.apart === true && !named.has(adapter.id);
    if (adapter.diagnose && !aside) diagnostics.push(...(await adapter.diagnose(repo, layers)));
    if (!detection) continue;
    (aside ? apart : parts).push({
      adapter,
      ir: await adapter.parse(repo, layers),
      files: detection.files,
      ...(detection.borrowed ? { borrowed: true } : {}),
    });
  }
  const roots = await discoverRoots(repo);
  const links = await textLinks(
    repo,
    roots,
    parts.flatMap(({ ir }) => ir.nodes.map((n) => n.source.file)).filter((f) => !isOutsideRepo(f)),
  );
  const paths = new Set(links.map(({ file }) => file));
  if (paths.size > 0) {
    // What a tool makes of a path is told once, not about every component.
    for (const part of [...parts, ...apart]) part.ir = withoutFiles(part.ir, paths);
    const others = diagnostics.filter((d) => !paths.has(d.source.file));
    diagnostics.splice(0, diagnostics.length, ...textLinkDiagnostics(links), ...others);
  }
  const merged = parts.length > 0 ? mergeIR(parts.map((part) => part.ir)) : emptyIR();
  const { ir: once, folded } = foldShared(merged, describedVendors(parts));
  const ir = markLoadedElsewhere(once, config);
  const nested =
    parts.length > 0 ? [] : await nestedHarnesses(repo, roots, knownAdapters(), layers);
  const own = describedVendors(parts);
  diagnostics.push(
    ...sharedFiles(merged, folded),
    ...(await strangeUsers(repo, config, parts)),
    ...(await namedInVain(repo, config, parts)),
    ...nestedDiagnostics(repo, nested),
    // Of all adapters: a tool that is not used here may still get plugins from here.
    ...(await unreadPlugins(
      repo,
      ADAPTERS,
      merged.nodes.filter((n) => own.has(n.vendor)),
    )),
  );
  return {
    repo,
    layers,
    config,
    roots,
    parts,
    apart,
    nested,
    diagnostics,
    ir: await linkReferences(ir, repo),
  };
}

function withoutFiles(ir: HarnessIR, files: ReadonlySet<string>): HarnessIR {
  const nodes = ir.nodes.filter((n) => !files.has(n.source.file));
  const ids = new Set(nodes.map((n) => n.id));
  const gone = new Set(ir.nodes.filter((n) => !ids.has(n.id)).map((n) => n.id));
  return { ...ir, nodes, edges: ir.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
}

/**
 * The lint findings of the harness, and those that an exception accepts. With
 * `judgedBy` the rules, exceptions and policy of that config count: a pull
 * request is judged by its base, so that it cannot excuse itself.
 */
export async function lintHarness(
  harness: Harness,
  judgedBy?: DaedalyzeConfig,
): Promise<{ findings: LintFinding[]; accepted: AcceptedFinding[] }> {
  // Read in any case, so that a mistake in it is not found only after the merge.
  const own = lintConfig(harness.config);
  const config = judgedBy ? lintConfig(judgedBy) : own;
  const denied = config.policy?.denied.map((d) => d.pattern) ?? [];
  const vendors = await Promise.all(
    harness.parts
      .filter((part) => !part.borrowed && part.adapter.id !== custom.id)
      .map(async ({ adapter, ir }): Promise<LintVendor> => {
        const permissions =
          denied.length > 0
            ? await adapter.forbiddenGrants?.(ir, harness.repo, harness.layers, denied)
            : undefined;
        return {
          id: adapter.id,
          ...(adapter.kinds ? { kinds: adapter.kinds } : {}),
          ...(permissions ? { permissions } : {}),
        };
      }),
  );
  return judge(harness.ir, config, harness.diagnostics, { vendors, own });
}

/** Vendors that are sources of the config, not products with files of their own. */
const describedVendors = (parts: readonly LoadedPart[]): ReadonlySet<string> =>
  new Set(parts.filter((p) => p.adapter.id === custom.id).flatMap((p) => p.ir.vendors));

/** Adapters of products, as `usedBy` may name them. */
const knownAdapters = (): HarnessAdapter[] => ADAPTERS.filter((a) => a.id !== custom.id);
const knownVendors = (): string[] => knownAdapters().map((a) => a.id);

/**
 * Notes in `ext.offered` what is meant for others, and in `ext.loadedElsewhere` which tools use a source when none of them has
 * an adapter: such a tool may load the files by itself, and nothing here can tell.
 */
function markLoadedElsewhere(ir: HarnessIR, config: DaedalyzeConfig): HarnessIR {
  const known = knownVendors();
  const elsewhere = new Map(
    Object.entries(usedBySource({ config })).filter(
      ([, usedBy]) => !usedBy.some((vendor) => known.includes(vendor)),
    ),
  );
  const offered = new Set(customSources(config).flatMap((s) => (s.offered ? [s.id] : [])));
  if (elsewhere.size === 0 && offered.size === 0) return ir;
  return {
    ...ir,
    nodes: ir.nodes.map((node) => {
      if (node.load !== "instructed") return node;
      const tools = elsewhere.get(node.vendor);
      const ext = {
        ...(tools ? { loadedElsewhere: [...tools] } : {}),
        ...(offered.has(node.vendor) ? { offered: true } : {}),
      };
      return Object.keys(ext).length > 0 ? { ...node, ext: { ...node.ext, ...ext } } : node;
    }),
  };
}

/** Names under the `usedBy` of the whole repository that change nothing. */
async function namedInVain(
  repo: RepoRef,
  { usedBy }: DaedalyzeConfig,
  parts: readonly LoadedPart[],
): Promise<SourceDiagnostic[]> {
  const known = knownVendors();
  const vain = usedBy.filter((vendor) => !parts.some((p) => p.adapter.id === vendor));
  if (vain.length === 0) return [];
  const lines = ((await readText(repo.root, CONFIG_FILE)) ?? "").split("\n");
  const line = lines.findIndex((text) => /^["']?usedBy["']?\s*:/.test(text)) + 1 || 1;
  return vain.map((vendor) => ({
    code: "nothing-matched",
    level: "info",
    message: known.includes(vendor)
      ? `usedBy names ${vendor}, which loads no file of this repository`
      : `usedBy names ${vendor}, which is not one of ${known.join(", ")}`,
    recommendation: known.includes(vendor)
      ? "Add a file that this tool reads, or leave the name out."
      : "Fix the name, or leave it out: nothing is counted for a tool without an adapter.",
    source: { file: CONFIG_FILE, range: [line, line] },
    vendor,
  }));
}

/** Names under the `usedBy` of a source that nothing here can answer to. */
async function strangeUsers(
  repo: RepoRef,
  config: DaedalyzeConfig,
  parts: readonly LoadedPart[],
): Promise<SourceDiagnostic[]> {
  const sources = Object.entries(usedBySource({ config }));
  if (sources.length === 0) return [];
  const known = knownVendors();
  const places = await usedByPlaces(repo);
  return sources.flatMap(([id, usedBy]) =>
    usedBy.flatMap((vendor): SourceDiagnostic[] => {
      if (known.includes(vendor) && parts.some((p) => p.adapter.id === vendor)) return [];
      return [
        {
          code: "nothing-matched",
          level: "info",
          message: known.includes(vendor)
            ? `custom source ${id}: usedBy names ${vendor}, which has no files here, so nothing tells it to read these`
            : `custom source ${id}: usedBy names ${vendor}, which is not one of ${known.join(", ")}`,
          recommendation: known.includes(vendor)
            ? "Point at the source from an instruction of that tool, or leave the name out."
            : "If it is a typo, fix it. A tool without an adapter can stay; nothing is counted for it.",
          source: places.get(id) ?? { file: CONFIG_FILE, range: [1, 1] },
          vendor: id,
        },
      ];
    }),
  );
}

/** Tells why files of a source are not listed under it. */
function sharedFiles(ir: HarnessIR, folded: FoldedIR["folded"]): SourceDiagnostic[] {
  const files = new Map<string, Set<string>>();
  const owners = new Map<string, Set<string>>();
  for (const node of ir.nodes) {
    const same = folded.get(node.id);
    if (!same) continue;
    files.set(node.vendor, (files.get(node.vendor) ?? new Set()).add(node.source.file));
    const of = owners.get(node.vendor) ?? new Set();
    for (const { vendor } of same) of.add(vendor);
    owners.set(node.vendor, of);
  }
  return [...files].map(([vendor, shared]) => {
    const readBy = [...(owners.get(vendor) ?? [])].sort().join(" and ");
    const [first] = shared;
    const which = shared.size === 1 ? `${first} is` : `${shared.size} files (${first}, ...) are`;
    return {
      code: "shared-files",
      message: `custom source ${vendor}: ${which} read by ${readBy} already and counted there only`,
      recommendation:
        "Nothing is lost. To say it in the config, leave these files out of the source.",
      source: { file: CONFIG_FILE, range: [1, 1] },
      vendor,
    };
  });
}

/** What a reading of the harness found, for a comparison with the next one. */
export interface Reading {
  harness: Harness;
  log: ReadLog;
}

/** Loads the harness and the scenarios, noting in `log` what is read, also when it fails. */
export function readHarness(options: HarnessOptions, log: ReadLog): Promise<Harness> {
  return recordReads(log, async () => {
    const harness = await loadHarness(options);
    // Read again on every call, so only their files matter here.
    await validateDataset({ root: harness.repo.root, ir: harness.ir });
    return harness;
  });
}

/** Whether two readings show the same harness, to the last letter of its files. */
export function sameReading(a: Reading, b: Reading): boolean {
  const digests = ({ log }: Reading) =>
    JSON.stringify(
      [...log.files].flatMap(([path, { digest }]) => (digest ? [[path, digest]] : [])).sort(),
    );
  const facts = ({ harness: { config, roots, parts, apart, diagnostics, ir } }: Reading) =>
    JSON.stringify([
      config,
      roots,
      parts.map((p) => [p.adapter.id, p.files, p.borrowed]),
      apart.map((p) => [p.adapter.id, p.files, p.ir]),
      diagnostics,
      ir,
    ]);
  return digests(a) === digests(b) && facts(a) === facts(b);
}

/** The files that differ between two readings of one repository. */
export function changedFiles(before: Reading, after: Reading): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (const path of new Set([...before.log.files.keys(), ...after.log.files.keys()])) {
    const [was, is] = [before.log.files.get(path)?.digest, after.log.files.get(path)?.digest];
    if (was === is || (!was && !is)) continue;
    const file = shownPath(after.harness.repo, path);
    if (was && is) files.push({ file, change: "changed" });
    // Only the reference to it is gone, or new: the file itself is as it was.
    else if (was && !existsSync(path)) files.push({ file, change: "removed" });
    else if (is && !before.log.dirs.get(dirname(path))?.entries.has(basename(path)))
      files.push({ file, change: "added" });
  }
  return files.sort((a, b) => a.file.localeCompare(b.file, "en"));
}

/** An absolute path as the IR writes it. */
function shownPath(repo: RepoRef, path: string): string {
  const bases: [string, string][] = [
    [repo.root, ""],
    ...Object.entries(repo.managedDirs ?? {}).map(([vendor, dir]): [string, string] => [
      dir,
      managedFile(vendor, ""),
    ]),
  ];
  for (const [dir, prefix] of bases) {
    const rel = relative(dir, path);
    if (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
      return prefix + toPosix(rel);
  }
  const inHome = homePathOf(repo, path);
  return inHome === null ? toPosix(path) : HOME_PREFIX + inHome;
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
  /** The repository this harness is another state of: the sizes of its MCP servers hold here too. */
  measuredIn?: string;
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
  const sizes = await readMcpSizes();
  const root = options.measuredIn ?? harness.repo.root;
  // Each vendor is its own session; `custom` sources are only read when told to.
  const parts = [...harness.parts, ...(options.vendor ? harness.apart : [])].filter(
    (part) =>
      part.adapter.id !== "custom" && (!options.vendor || part.adapter.id === options.vendor),
  );
  if (options.vendor && describedVendors(harness.parts).has(options.vendor) && !lenient) {
    throw new UsageError(
      `${options.vendor} is a custom source and has no sessions of its own; its files are in the budget of the tools that use it`,
    );
  }
  // The base may predate a vendor or an agent: then it simply has no report.
  if (options.vendor && parts.length === 0 && !lenient) {
    const asked = ADAPTERS.filter((a) => a.id === options.vendor);
    const nested = await nestedHarnesses(harness.repo, harness.roots, asked, harness.layers);
    const place = harness.repo.launchDir
      ? `${harness.repo.launchDir} of ${harness.repo.root}`
      : harness.repo.root;
    throw new UsageError(
      `vendor ${options.vendor} is not detected in ${place}${
        nested.length > 0
          ? `; it has files in ${nestedText(nested)}: try ${launchHint(nested)}`
          : ""
      }`,
    );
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
      const reach = customReach(
        harness,
        part.adapter.id,
        at.phase === "session-start" ? at.agent : undefined,
      );
      const ir = { ...part.ir, nodes: [...part.ir.nodes, ...reach.nodes] };
      const resolveContext = () => [...part.adapter.resolveContext(part.ir, at), ...reach.atStart];
      const report = await computeBudget(ir, resolveContext, at, {
        linked: reach.linked,
        repo: harness.repo,
        counter,
        budgets,
        reader,
        measured: (node, loaded) => {
          if (node.kind !== "mcpServer") return undefined;
          const shared = sharedServerOf(part.adapter, node);
          return "server" in shared
            ? knownSize(sizes, serverDigest(root, shared.server), counter.id, loaded)
            : undefined;
        },
      });
      reports.push({ vendor: part.adapter.id, report });
    }
  }
  return reports;
}

/** What to do when no harness is found from the launch directory, but in others; undefined without those. */
export const nestedHint = ({ nested }: Harness): string | undefined =>
  nested.length === 0
    ? undefined
    : `There is a harness in ${nestedText(nested)}: name the directory the tool is started in, as in ${launchHint(nested)}.`;

/** Why there is no budget although there is a harness; undefined when there is one, or none of either. */
export function noBudgetReason(harness: Harness): string | undefined {
  if (harness.nested.length > 0) return `No harness is found here. ${nestedHint(harness)}`;
  const sources = [...describedVendors(harness.parts)];
  if (sources.length === 0 || harness.parts.some((p) => p.adapter.id !== custom.id))
    return undefined;
  return `No tool loads ${sources.join(", ")} by itself, and no file of a tool that leads there is found (CLAUDE.md, AGENTS.md), so nothing is in the context at start.`;
}

// ---------- drift ----------

export async function driftReport(harness: Harness): Promise<DriftReport> {
  // A vendor that only borrows another one's files has nothing to keep in line.
  const borrowed = new Set(harness.parts.filter((p) => p.borrowed).flatMap((p) => p.ir.vendors));
  // A file counted once is still in both harnesses: without it the source would seem to lack it.
  const merged = harness.parts.length > 0 ? mergeIR(harness.parts.map((p) => p.ir)) : emptyIR();
  const { folded } = foldShared(merged, describedVendors(harness.parts));
  const ir = {
    ...merged,
    nodes: merged.nodes.filter((n) => !borrowed.has(n.vendor)),
  };
  const report = await drift(ir, new SourceReader(harness.repo), {
    config: driftConfig(harness.config),
    kinds: kindsByVendor(),
  });
  if (folded.size === 0) return report;
  // What is true of a file is told once, about the vendor it belongs to.
  const known = new Set(harness.ir.nodes.map((n) => n.id));
  return {
    ...report,
    items: report.items.filter(({ sides }) => sides.every((side) => known.has(side.nodeId))),
    findings: report.findings.filter(
      ({ nodeId, related }) =>
        (!nodeId || known.has(nodeId)) && (related ?? []).every((id) => known.has(id)),
    ),
  };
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

/** Where logged paths are compared as `~/` ones, if the user layer is read. */
export function homeOf({ repo, layers }: Harness): Partial<Pick<BindOptions, "home" | "moved">> {
  const home = repo.homeDir ?? (layers.includes("user") ? homedir() : undefined);
  return home === undefined ? {} : { home, ...(repo.movedHome ? { moved: repo.movedHome } : {}) };
}

/** The harness with the vendors that stand apart: what their sessions name is not missing. */
const withApart = ({ ir, apart }: Harness): HarnessIR =>
  apart.length > 0 ? mergeIR([ir, ...apart.map((part) => part.ir)]) : ir;

/** Events of one session with `refs` into the harness, and the names it does not have. */
export function bindSession(
  harness: Harness,
  events: readonly TraceEvent[],
): ReturnType<typeof bindEvents> {
  const bound = bindEvents(withApart(harness), events, {
    root: harness.repo.root,
    ...homeOf(harness),
    builtins: builtinsByVendor(),
  });
  if (harness.apart.length === 0) return bound;
  const known = new Set(harness.ir.nodes.map((node) => node.id));
  const inHarness = (event: TraceEvent): TraceEvent => ({
    ...event,
    refs: event.refs.filter((id) => known.has(id)),
  });
  return { ...bound, events: bound.events.map(inHarness) };
}

export function coverageReport(
  harness: Harness,
  sessions: readonly TraceSession[],
  options: { minSessions?: number } = {},
): CoverageReport {
  const aside = new Map(
    harness.apart.flatMap(({ ir }) => ir.nodes.map((node) => [node.id, node.vendor])),
  );
  const vendors = new Set(aside.values());
  const report = coverage(withApart(harness), sessions, {
    root: harness.repo.root,
    ...homeOf(harness),
    builtins: builtinsByVendor(),
    gaps: gapsByVendor(),
    budgets: budgetConfig(harness.config),
    minSessions: options.minSessions ?? 5,
    userLayer: harness.layers.includes("user"),
    usedBy: usedBySource(harness),
  });
  return {
    ...report,
    rows: report.rows.filter((row) => !aside.has(row.nodeId)),
    findings: report.findings.filter((f) => !f.nodeId || !aside.has(f.nodeId)),
    vendorsWithoutSessions: report.vendorsWithoutSessions.filter((v) => !vendors.has(v)),
    vendorsWithoutComponents: [
      ...report.vendorsWithoutComponents,
      ...[...vendors].filter((v) => sessions.some((s) => s.vendor === v)),
    ].sort(),
  };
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

/** What the store compares to tell whether a session changed. */
async function sourceFiles({ files, revision }: TraceSource): Promise<SourceFile[]> {
  return Promise.all(
    files.map(async (path) => {
      if (revision !== undefined) return { path, size: 0, mtimeMs: 0, revision };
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
  const repo: RepoRef = { root, ...homeRef(options.home) };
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
        const files = await sourceFiles(source);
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
  const repo: RepoRef = { root, ...homeRef(options.home) };
  const states: TraceState[] = [];
  for (const adapter of ADAPTERS) {
    if (!adapter.traceSources || !adapter.importTrace) continue;
    const sources = await adapter.traceSources(repo, {});
    const importer = String(adapter.traceVersion ?? 0);
    let pending = 0;
    for (const source of sources) {
      // A log that went away since the listing, or cannot be read, is not imported either.
      const files = await sourceFiles(source).catch(() => null);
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
  const repo: RepoRef = { root, ...homeRef(options.home) };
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
