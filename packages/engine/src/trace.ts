import {
  type BuiltinName,
  hookLogGap,
  isBuiltin,
  type RepoRef,
  type TraceGaps,
  type VendorBuiltins,
} from "@daedalyze/adapter-kit";
import type { HarnessIR, HookNode, IRNode, SourceRef, TraceEvent } from "@daedalyze/ir";
import type { BudgetConfig } from "./budget.ts";
import { carriedByVendor } from "./lint.ts";

/**
 * Binding of trace events to IR nodes and the reports built on it.
 *
 * Name-based binding (skills, agents, MCP servers, hooks) stays within the
 * vendor of the session. Path-based binding (a file the session loaded or a
 * tool read) works across vendors: a Claude Code session may read a file that
 * the `custom` adapter describes.
 */

export interface TraceSession {
  vendor: string;
  sessionId: string;
  events: TraceEvent[];
}

export interface BindOptions {
  /** Repository root; logged absolute paths under it are compared repo-relative. */
  root: string;
  /** Home directory; logged paths under it are compared as `~/...`. */
  home?: string;
  /** Directories vendors keep elsewhere, by their usual path in the home; see `RepoRef.movedHome`. */
  moved?: RepoRef["movedHome"];
  /** Components each vendor ships, by vendor id. */
  builtins?: Record<string, VendorBuiltins>;
}

export type BindKind = "skill" | "agent" | "mcpServer" | "hook" | "instruction";

/** An event that names a component the config does not have. */
export interface UnboundRef {
  kind: BindKind;
  name: string;
  event: TraceEvent;
}

const caseless = process.platform === "win32";
const slashes = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");
/** Comparison key of a path: forward slashes, and case-insensitive on Windows. */
const normPath = (path: string): string => (caseless ? slashes(path).toLowerCase() : slashes(path));

/** Repo-relative (or `~/`) form of a logged path, comparable with `SourceRef.file`. */
export function relativeToRepo(
  path: string,
  options: Pick<BindOptions, "root" | "home" | "moved">,
): string {
  const file = slashes(path);
  const root = slashes(options.root);
  if (normPath(file).startsWith(`${normPath(root)}/`)) return file.slice(root.length + 1);
  for (const [name, moved] of Object.entries(options.moved ?? {})) {
    const dir = slashes(moved.path);
    if (!moved.file && normPath(file).startsWith(`${normPath(dir)}/`))
      return `~/${name}/${file.slice(dir.length + 1)}`;
  }
  if (options.home) {
    const home = slashes(options.home);
    if (normPath(file).startsWith(`${normPath(home)}/`)) return `~/${file.slice(home.length + 1)}`;
  }
  return file;
}

/** Kinds a user may keep in the user layer; an instruction names its file. */
const PERSONAL_KINDS: ReadonlySet<string> = new Set([
  "skill",
  "agent",
  "command",
  "hook",
  "mcpServer",
]);

/** `a` names `b`: equal, or one is the qualified form (`owner:name`, `plugin:name`) of the other. */
const sameName = (a: string, b: string): boolean =>
  a === b || a.endsWith(`:${b}`) || b.endsWith(`:${a}`);

function byName<T extends IRNode>(nodes: T[], name: string): T[] {
  const exact = nodes.filter((n) => n.name === name);
  return inUse(exact.length > 0 ? exact : nodes.filter((n) => sameName(n.name, name)));
}

/** Of several components that fit, the ones that load: an overridden one was not the one used. */
function inUse<T extends IRNode>(nodes: T[]): T[] {
  const live = nodes.filter((n) => n.load !== "never");
  return live.length > 0 ? live : nodes;
}

function matcherAccepts(matcher: string | undefined, tool: string | undefined): boolean {
  if (!matcher || /^\*+$/.test(matcher) || tool === undefined) return true;
  try {
    return new RegExp(`^(?:${matcher})$`).test(tool);
  } catch {
    return matcher === tool;
  }
}

class Index {
  private readonly byKind = new Map<string, IRNode[]>();
  private readonly byFile = new Map<string, IRNode[]>();

  constructor(ir: HarnessIR) {
    for (const node of ir.nodes) {
      if (node.kind === "rule") continue;
      const key = `${node.vendor}\u0000${node.kind}`;
      this.byKind.set(key, [...(this.byKind.get(key) ?? []), node]);
      const file = normPath(node.source.file);
      this.byFile.set(file, [...(this.byFile.get(file) ?? []), node]);
    }
  }

  kind<K extends IRNode["kind"]>(vendor: string, ...kinds: K[]): Extract<IRNode, { kind: K }>[] {
    return kinds.flatMap(
      (k) => (this.byKind.get(`${vendor}\u0000${k}`) ?? []) as Extract<IRNode, { kind: K }>[],
    );
  }

  /**
   * Nodes whose whole file is the given one (instructions, skills, agents, documents), and
   * `instructed` nodes that share it: reading the file is how each of them gets read.
   */
  file(rel: string): IRNode[] {
    return (this.byFile.get(normPath(rel)) ?? []).filter(
      (n) => n.source.range[0] === 1 || n.load === "instructed",
    );
  }
}

/** Fills `refs` of each event; returns the events that name components missing from the config. */
export function bindEvents(
  ir: HarnessIR,
  events: readonly TraceEvent[],
  options: BindOptions,
): { events: TraceEvent[]; unbound: UnboundRef[] } {
  const index = new Index(ir);
  const unbound: UnboundRef[] = [];
  const builtins = (vendor: string) => options.builtins?.[vendor] ?? {};
  // Built-in names depend on the vendor version the session ran.
  const versionOf = new Map<string, string>();
  for (const e of events) {
    if (e.type === "session.start" && e.vendorVersion) versionOf.set(e.sessionId, e.vendorVersion);
  }
  const ids = (nodes: IRNode[]) => [...new Set(nodes.map((n) => n.id))];

  const bound = events.map((event): TraceEvent => {
    let refs: string[] = [];
    const miss = (kind: BindKind, name: string, builtin?: readonly BuiltinName[]) => {
      if (!isBuiltin(name, builtin, versionOf.get(event.sessionId))) {
        unbound.push({ kind, name, event });
      }
    };
    switch (event.type) {
      case "skill.invoked": {
        refs = ids(byName(index.kind(event.vendor, "skill", "command"), event.skill));
        if (refs.length === 0) miss("skill", event.skill, builtins(event.vendor).skills);
        break;
      }
      case "agent.spawned":
      case "agent.returned": {
        refs = ids(byName(index.kind(event.vendor, "agent"), event.agent));
        if (refs.length === 0 && event.type === "agent.spawned") {
          miss("agent", event.agent, builtins(event.vendor).agents);
        }
        break;
      }
      case "mcp.call": {
        refs = ids(
          inUse(index.kind(event.vendor, "mcpServer").filter((n) => n.name === event.server)),
        );
        if (refs.length === 0) miss("mcpServer", event.server, builtins(event.vendor).mcpServers);
        break;
      }
      case "hook.fired": {
        const tool = event.hookName?.includes(":")
          ? event.hookName.slice(event.hookName.indexOf(":") + 1)
          : undefined;
        const runs = builtins(event.vendor).hookRuns;
        let hooks: HookNode[] = index
          .kind(event.vendor, "hook")
          .filter((n) => (runs?.events?.[n.rawEvent] ?? n.rawEvent) === event.rawEvent);
        if (runs) {
          // A hook that is switched off did not run, whatever its matcher says.
          const live = hooks.filter((n) => n.ext?.notLoaded === undefined);
          const names = (n: HookNode) => [tool, ...(runs.tools?.[n.rawEvent]?.[tool ?? ""] ?? [])];
          refs = ids(live.filter((n) => names(n).some((name) => matcherAccepts(n.matcher, name))));
          if (hooks.length === 0) miss("hook", event.rawEvent);
          break;
        }
        if (event.command) {
          const command = event.command.trim();
          hooks = hooks.filter(
            (n) => n.handler.type === "command" && n.handler.command.trim() === command,
          );
        }
        hooks = hooks.filter((n) => matcherAccepts(n.matcher, tool));
        refs = ids(hooks);
        if (refs.length === 0) miss("hook", event.hookName ?? event.rawEvent);
        break;
      }
      case "instruction.loaded": {
        if (!event.file) break;
        const rel = relativeToRepo(event.file, options);
        refs = ids(index.file(rel));
        if (refs.length === 0) miss("instruction", rel);
        break;
      }
      case "tool.call": {
        // A file tool touching a component's file: how `instructed` files get read.
        refs = ids((event.paths ?? []).flatMap((p) => index.file(relativeToRepo(p, options))));
        break;
      }
      default:
        break;
    }
    return refs.length > 0 ? { ...event, refs } : event;
  });
  return { events: bound, unbound };
}

/**
 * The timeline of one session: subagent logs are read after the main log, so
 * order by time, stable. The start of the session opens it even when a hook
 * line before it has an earlier time. An event's position here is its index
 * in the protocol (`sessions/events`).
 */
export function orderEvents<T extends TraceEvent>(events: readonly T[]): T[] {
  const first = (e: TraceEvent) => (e.type === "session.start" && e.agentPath.length <= 1 ? 0 : 1);
  return events
    .map((event, i) => ({ event, i }))
    .sort(
      (a, b) =>
        first(a.event) - first(b.event) || a.event.ts.localeCompare(b.event.ts) || a.i - b.i,
    )
    .map(({ event }) => event);
}

/** The earliest event behind a finding, per session. */
class Examples {
  private readonly bySession = new Map<TraceSession, TraceEvent>();

  add(session: TraceSession, event: TraceEvent): this {
    const known = this.bySession.get(session);
    if (!known || event.ts < known.ts) this.bySession.set(session, event);
    return this;
  }

  /** The first sessions, each with the position of its event in the timeline. */
  take(count: number): Pick<TraceFinding, "sessions" | "eventIndex"> {
    const picked = [...this.bySession].slice(0, count);
    return {
      sessions: picked.map(([session]) => session.sessionId),
      eventIndex: Object.fromEntries(
        picked.map(([session, event]) => [
          session.sessionId,
          orderEvents(session.events).indexOf(event),
        ]),
      ),
    };
  }
}

// ---------- coverage ----------

export interface CoverageRow {
  nodeId: string;
  vendor: string;
  kind: IRNode["kind"];
  name: string;
  layer: IRNode["layer"];
  load: IRNode["load"];
  source: SourceRef;
  /** Sessions in which an event referred to the node. */
  sessions: number;
  /** Events that referred to the node. */
  uses: number;
  /** Sessions whose logs would have shown a use. */
  searched: number;
  lastUsed?: string;
  /**
   * False when logs cannot show the node being used. Always-loaded
   * instructions are in every session without an event, and vendors log
   * path-triggered loads only partly (Claude Code: nested CLAUDE.md, not rules).
   * Instructed files are observable: the agent reads them with a file tool.
   */
  observable: boolean;
  /**
   * The vendor did not log every run in some sessions (hooks that printed
   * nothing, versions that dropped hook lines): the counts are lower bounds.
   */
  partial?: boolean;
}

export interface UnboundSummary {
  kind: BindKind;
  vendor: string;
  name: string;
  sessions: number;
  uses: number;
  /** Where it was first seen in the logs. */
  example: { sessionId: string; file?: string; line?: number };
}

export type TraceFindingLevel = "error" | "warn" | "info";

export interface TraceFinding {
  code: string;
  level: TraceFindingLevel;
  message: string;
  recommendation: string;
  nodeId?: string;
  source?: SourceRef;
  /** Example sessions. */
  sessions: string[];
  /** Per example session, the position in its timeline of the event the finding is about. */
  eventIndex?: Record<string, number>;
  /** For `trace/never-used`: the sessions it was looked for in. */
  searched?: number;
}

const versionOfSession = (session: TraceSession): string | undefined => {
  const start = session.events.find((e) => e.type === "session.start");
  return start?.type === "session.start" ? start.vendorVersion : undefined;
};

export interface CoverageOptions extends BindOptions {
  /** Per vendor, what its logs leave out. */
  gaps?: Record<string, TraceGaps>;
  budgets?: BudgetConfig;
  /** Sessions needed before "never used" is reported. Default 5. */
  minSessions?: number;
  /** Whether the user layer (and with it, plugins) was read: changes the advice for unknown components. */
  userLayer?: boolean;
  /**
   * Vendors whose agents work with the files of a source that has no sessions of its own, by the id
   * of the source. Not given: any vendor may.
   */
  usedBy?: Record<string, readonly string[]>;
}

export interface CoverageReport {
  sessions: number;
  /** Vendors with components in the config but no imported sessions; their components are not in `rows`. */
  vendorsWithoutSessions: string[];
  /** Vendors with imported sessions but no components in the config. */
  vendorsWithoutComponents: string[];
  from?: string;
  to?: string;
  rows: CoverageRow[];
  unbound: UnboundSummary[];
  findings: TraceFinding[];
}

/** Kinds whose use is counted. */
export const usageKinds: ReadonlySet<IRNode["kind"]> = new Set<IRNode["kind"]>([
  "skill",
  "command",
  "agent",
  "mcpServer",
  "hook",
  "instruction",
  "document",
]);
const EXAMPLES = 3;

const observable = (node: IRNode): boolean =>
  !(node.kind === "instruction" || node.kind === "document") || node.load === "instructed";

/** A file of a source without sessions of its own: agents of any vendor read it by its path. */
const onlyRead = (node: IRNode, vendors: ReadonlySet<string>): boolean =>
  node.load === "instructed" && !vendors.has(node.vendor);

/**
 * Components without a use, looked for in at least `minSessions` sessions.
 * `vendors`: those that have sessions.
 */
export function neverUsed(
  ir: HarnessIR,
  rows: readonly CoverageRow[],
  vendors: ReadonlySet<string>,
  minSessions: number,
): TraceFinding[] {
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const carried = carriedByVendor(ir);
  return rows.flatMap((row): TraceFinding[] => {
    const hook = row.kind === "hook";
    const node = byId.get(row.nodeId);
    const linked = node !== undefined && onlyRead(node, vendors);
    // It is in the context by the way of a vendor's file.
    if (linked && carried(node)) return [];
    const pool = row.searched;
    // `never` is the normal load mode of hooks; for other kinds it means switched off.
    const off = row.load === "never" && (!hook || node?.ext?.notLoaded !== undefined);
    if (!row.observable || off || row.uses > 0 || pool < minSessions) return [];
    return [
      {
        code: "trace/never-used",
        level: row.load === "always" ? "warn" : "info",
        message: hook
          ? `hook ${row.name} did not run in any of ${pool} sessions whose logs show all its runs`
          : `${row.kind} ${row.name} was not used in any of ${pool} sessions${row.load === "always" ? ", but is in context at every start" : ""}`,
        recommendation: hook
          ? "Check its event and matcher: a hook that never matches does nothing."
          : linked && row.layer === "user"
            ? "Sessions of other repositories are not counted here. If this one needs it, say in an instruction when to read it."
            : linked
              ? "Say in an instruction when to read it, or remove it if the work no longer needs it."
              : "Check its description and triggers, or remove it if the work no longer needs it.",
        nodeId: row.nodeId,
        source: row.source,
        sessions: [],
        searched: pool,
      },
    ];
  });
}

/** Which components the sessions used, and the findings the spec derives from that. */
export function coverage(
  ir: HarnessIR,
  sessions: readonly TraceSession[],
  options: CoverageOptions,
): CoverageReport {
  const uses = new Map<string, { sessions: Set<string>; uses: number; last?: string }>();
  const unbound = new Map<string, UnboundSummary & { examples: Examples; ids: Set<string> }>();
  const findings: TraceFinding[] = [];
  const returnLimit = options.budgets?.subagent_return_tokens;
  const hookStats = new Map<string, { fired: number; blocked: number; examples: Examples }>();
  const times: string[] = [];

  for (const session of sessions) {
    const { events, unbound: missing } = bindEvents(ir, session.events, options);
    for (const [i, event] of events.entries()) {
      // The event as logged: `bindEvents` keeps the order and copies what it binds.
      const logged = session.events[i] ?? event;
      times.push(event.ts);
      for (const ref of new Set(event.refs)) {
        const use = uses.get(ref) ?? { sessions: new Set<string>(), uses: 0 };
        use.sessions.add(session.sessionId);
        use.uses += 1;
        if (!use.last || event.ts > use.last) use.last = event.ts;
        uses.set(ref, use);
        if (event.type === "hook.fired") {
          const stat = hookStats.get(ref) ?? { fired: 0, blocked: 0, examples: new Examples() };
          stat.fired += 1;
          // Of several hooks behind one logged event it is not known which one blocked.
          const known = event.refs.length === 1 || !options.builtins?.[event.vendor]?.hookRuns;
          if (event.decision === "block" && known) {
            stat.blocked += 1;
            stat.examples.add(session, logged);
          }
          hookStats.set(ref, stat);
        }
      }
      if (event.type === "agent.returned" && returnLimit && event.returnedTokens !== undefined) {
        const level =
          returnLimit.fail !== undefined && event.returnedTokens > returnLimit.fail
            ? "error"
            : undefined;
        const warn =
          returnLimit.warn !== undefined && event.returnedTokens > returnLimit.warn
            ? "warn"
            : undefined;
        const hit = level ?? warn;
        if (hit) {
          const node = ir.nodes.find((n) => event.refs.includes(n.id));
          findings.push({
            code: "trace/subagent-return",
            level: hit,
            message: `agent ${event.agent} returned ${event.returnedTokens} tokens to its parent (threshold ${hit === "error" ? returnLimit.fail : returnLimit.warn})`,
            recommendation:
              "Ask the agent for a shorter summary, or write details to a file and return the path.",
            ...(node ? { nodeId: node.id, source: node.source } : {}),
            ...new Examples().add(session, logged).take(1),
          });
        }
      }
    }
    for (const miss of missing) {
      const key = `${miss.kind}\u0000${miss.event.vendor}\u0000${miss.name}`;
      const entry =
        unbound.get(key) ??
        ({
          kind: miss.kind,
          vendor: miss.event.vendor,
          name: miss.name,
          sessions: 0,
          uses: 0,
          ids: new Set<string>(),
          examples: new Examples(),
          example: {
            sessionId: session.sessionId,
            ...(miss.event.source
              ? { file: miss.event.source.file, line: miss.event.source.line }
              : {}),
          },
        } satisfies UnboundSummary & { examples: Examples; ids: Set<string> });
      entry.uses += 1;
      entry.ids.add(session.sessionId);
      entry.examples.add(session, miss.event);
      entry.sessions = entry.ids.size;
      unbound.set(key, entry);
    }
  }

  const vendors = new Set(sessions.map((s) => s.vendor));
  const carried = carriedByVendor(ir);
  const readByPath = (node: IRNode) => onlyRead(node, vendors);
  /** Sessions that could have read an `instructed` file. */
  const readers = (node: IRNode) => {
    const usedBy = options.usedBy?.[node.vendor];
    return usedBy ? sessions.filter((s) => usedBy.includes(s.vendor)) : sessions;
  };
  // Components of vendors without sessions cannot be judged; files read by path can, from any session
  // of those who use them. A skill that agents get as a vendor's copy is judged there.
  const judged = (node: IRNode) =>
    vendors.has(node.vendor) ||
    (readByPath(node) &&
      readers(node).length > 0 &&
      (node.kind === "instruction" || node.kind === "document" || !carried(node)));
  // What a hook prints into the context, nobody has to read.
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const printed = new Set(
    ir.edges
      .filter((edge) => edge.type === "references" && byId.get(edge.from)?.kind === "hook")
      .map((edge) => edge.to),
  );
  // Hooks: what the logs of each session of the vendor could show.
  const hookVisibility = (node: IRNode): { observable: boolean; partial?: true } => {
    if (node.kind !== "hook")
      return { observable: observable(node) && !(printed.has(node.id) && !uses.has(node.id)) };
    const ofVendor = sessions.filter((s) => s.vendor === node.vendor);
    const missing = ofVendor.map((s) =>
      hookLogGap(options.gaps?.[node.vendor], node.rawEvent, versionOfSession(s)),
    );
    if (missing.length > 0 && missing.every((m) => m === "all")) return { observable: false };
    return missing.some((m) => m !== undefined)
      ? { observable: true, partial: true }
      : { observable: true };
  };
  // A hook counts only sessions whose logs show every run of it: where runs
  // that printed nothing are dropped, zero logged runs proves nothing.
  const searched = (node: IRNode): number => {
    if (node.kind === "hook")
      return sessions.filter(
        (s) =>
          s.vendor === node.vendor &&
          hookLogGap(options.gaps?.[node.vendor], node.rawEvent, versionOfSession(s)) === undefined,
      ).length;
    // Path-bound kinds can be used from any vendor's session.
    if (readByPath(node)) return readers(node).length;
    return node.kind === "instruction" || node.kind === "document"
      ? sessions.length
      : sessions.filter((s) => s.vendor === node.vendor).length;
  };
  const rows: CoverageRow[] = ir.nodes
    .filter((node) => usageKinds.has(node.kind) && judged(node))
    .map((node) => {
      const use = uses.get(node.id);
      return {
        nodeId: node.id,
        vendor: node.vendor,
        kind: node.kind,
        name: node.name,
        layer: node.layer,
        load: node.load,
        source: node.source,
        sessions: use?.sessions.size ?? 0,
        uses: use?.uses ?? 0,
        searched: searched(node),
        ...(use?.last ? { lastUsed: use.last } : {}),
        ...hookVisibility(node),
      };
    })
    .sort(
      (a, b) =>
        a.vendor.localeCompare(b.vendor) ||
        a.kind.localeCompare(b.kind) ||
        a.name.localeCompare(b.name),
    );

  findings.push(...neverUsed(ir, rows, vendors, options.minSessions ?? 5));

  for (const entry of unbound.values()) {
    // Without the user layer nothing says that it is missing: it may be one of the user's own.
    const personal = !options.userLayer && PERSONAL_KINDS.has(entry.kind);
    findings.push({
      code: "trace/unknown-component",
      level: personal ? "info" : "warn",
      message: `${entry.kind} ${entry.name} was used in ${entry.sessions} session${entry.sessions === 1 ? "" : "s"} but is not in the config`,
      recommendation: !PERSONAL_KINDS.has(entry.kind)
        ? "The file was removed, moved or renamed after those sessions."
        : options.userLayer
          ? "It was removed or renamed after those sessions, or it comes from a plugin that is no longer installed or enabled."
          : "It was removed or renamed after those sessions, or it comes from the user's home directory (user settings, skills, plugins), which is not read now: read it too (--user, or the settings of the UI or the IDE) to tell.",
      ...entry.examples.take(EXAMPLES),
    });
  }

  for (const [nodeId, stat] of hookStats) {
    if (stat.fired < 5 || stat.blocked / stat.fired < 0.5) continue;
    const node = ir.nodes.find((n) => n.id === nodeId);
    findings.push({
      code: "trace/hook-blocks",
      level: "info",
      message: `hook ${node?.name ?? nodeId} blocked ${stat.blocked} of ${stat.fired} runs`,
      recommendation:
        "A hook that blocks most calls costs a model turn each time; tell the agent the rule up front.",
      nodeId,
      ...(node ? { source: node.source } : {}),
      ...stat.examples.take(EXAMPLES),
    });
  }

  const order = { error: 0, warn: 1, info: 2 } as const;
  findings.sort(
    (a, b) =>
      order[a.level] - order[b.level] ||
      a.code.localeCompare(b.code) ||
      a.message.localeCompare(b.message),
  );
  times.sort();
  return {
    sessions: sessions.length,
    vendorsWithoutSessions: [...new Set(ir.nodes.map((n) => n.vendor))]
      .filter((v) => !vendors.has(v) && !rows.some((row) => row.vendor === v))
      .sort(),
    vendorsWithoutComponents: [...vendors]
      .filter((v) => !ir.nodes.some((n) => n.vendor === v))
      .sort(),
    ...(times[0] ? { from: times[0] } : {}),
    ...(times.at(-1) ? { to: times.at(-1) } : {}),
    rows,
    unbound: [...unbound.values()].map(({ ids: _ids, examples: _examples, ...rest }) => rest),
    findings,
  };
}
