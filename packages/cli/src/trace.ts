import { existsSync } from "node:fs";
import { basename, resolve } from "node:path";
import {
  type CoverageReport,
  relativeToRepo,
  type UsageCoverage,
  usageCoverage,
} from "@daedalyze/engine";
import type { IRNode, TraceEvent } from "@daedalyze/ir";
import {
  bindSession,
  coverageReport,
  findSessions,
  type ImportResult,
  importTraces,
  repositorySessions,
  type SessionHint,
  type SessionListItem,
  sessionHints,
  storedSessionStats,
} from "@daedalyze/server";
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
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  hookLabel,
  type IO,
  json,
  pad,
  padStart,
  withCommon,
} from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { runCoverageReport, runCoverageText } from "./run-coverage.ts";
import { plainText } from "./style.ts";
import { basisText, fewText, idsText, usageOption } from "./usage.ts";
import { coverageView, sessionsView } from "./views.ts";

interface StoreOptions {
  store?: string;
}

const storeOption = () =>
  new Option("--store <file>", "trace store database (default: in the user cache)");
const openStore = (options: StoreOptions) => TraceStore.open(options.store ?? defaultStoreFile());

/** Own names and pins, by `labelKey`; sessions are listed without them when they cannot be read. */
async function readLabels(io: IO): Promise<Map<string, SessionLabel>> {
  const file = defaultLabelStoreFile();
  if (!existsSync(file)) return new Map();
  try {
    const labels = await LabelStore.open(file);
    try {
      return labels.all();
    } finally {
      labels.close();
    }
  } catch (error) {
    io.stderr(`daedalyze: own session names left out: ${(error as Error).message}\n`);
    return new Map();
  }
}

export const shortId = (id: string) => (id.length > 12 ? id.slice(0, 8) : id);
const day = (ts: string | null | undefined) => (ts ? ts.replace("T", " ").slice(0, 16) : "-");

/** A hint on two lines: when, who and what; then what to do. */
export function hintLines(h: SessionHint, when: string): [string, string] {
  const agent = h.agentPath.length > 1 ? ` (${h.agentPath.at(-1)?.split("#")[0]})` : "";
  return [
    `${when}  ${plainText(h.title + agent)}`,
    `${" ".repeat(when.length)}    ${plainText(h.advice)}`,
  ];
}

export function describeEvent(event: TraceEvent, root: string): string {
  const rel = (p: string) => relativeToRepo(p, { root });
  switch (event.type) {
    case "session.start":
      return `${event.model ?? "?"} ${event.vendorVersion ? `v${event.vendorVersion}` : ""}`.trim();
    case "prompt.submitted":
      return `${event.bytes ?? "?"} bytes`;
    case "model.call":
      return `${event.model} in ${event.inputTokens} + cache ${event.cachedTokens ?? 0}/${event.cacheWriteTokens ?? 0}, out ${event.outputTokens}`;
    case "tool.call":
      return `${event.tool}${event.paths ? ` ${event.paths.map(rel).join(", ")}` : ""}`;
    case "tool.result":
      return `${event.tool} ${event.status}${event.resultBytes !== undefined ? `, ${event.resultBytes} bytes` : ""}`;
    case "skill.invoked":
      return `${event.skill}${event.by ? ` by ${event.by}` : ""}`;
    case "agent.spawned":
      return event.agent;
    case "agent.returned":
      return `${event.agent}${event.returnedTokens !== undefined ? `, ${event.returnedTokens} tokens back` : ""}`;
    case "hook.fired":
      return `${event.hookName ?? event.rawEvent} ${event.decision}`;
    case "mcp.call":
      return `${event.server}.${event.tool}`;
    case "instruction.loaded":
      return `${event.file ? rel(event.file) : "?"} (${event.reason})`;
    case "context.compacted":
      return `${event.tokensBefore} -> ${event.tokensAfter ?? "?"} tokens${event.trigger ? `, ${event.trigger}` : ""}`;
    case "permission.requested":
      return `${event.tool} ${event.decision}`;
    case "error":
      return `${event.errorType}: ${event.message}`;
    default:
      return "";
  }
}

/** Widest component name in the coverage table. */
const MAX_NAME = 80;

interface CoverageTextOptions {
  nodes: ReadonlyMap<string, IRNode>;
  /** Whether the user layer (`~/.claude`, `~/.codex`) was part of the config. */
  userLayer: boolean;
}

function coverageText(report: CoverageReport, options: CoverageTextOptions): string {
  const out: string[] = [];
  out.push(
    `${report.sessions} sessions${report.from ? `, ${day(report.from)} .. ${day(report.to)}` : ""}`,
  );
  if (report.sessions === 0) {
    out.push("no imported sessions for this repository: run daedalyze trace import");
    return `${out.join("\n")}\n`;
  }
  // The same name can come from several layers (a project and a user Stop hook).
  const names = report.rows.map((row) => {
    const layer = row.layer === "project" ? "" : ` (${row.layer})`;
    const label =
      row.kind === "hook" ? hookLabel(options.nodes.get(row.nodeId), row.name) : row.name;
    const full = `${row.vendor} ${row.kind} ${label}`;
    const room = MAX_NAME - layer.length;
    return (full.length > room ? `${full.slice(0, room - 1)}…` : full) + layer;
  });
  const width = Math.max("component".length, ...names.map((n) => n.length));
  out.push(
    "",
    `${pad("component", width)} ${padStart("sessions", 8)} ${padStart("uses", 6)}  last used`,
  );
  report.rows.forEach((row, i) => {
    const atLeast = row.partial ? "≥" : "";
    const sessions = row.observable || row.uses > 0 ? `${atLeast}${row.sessions}` : "n/a";
    out.push(
      `${pad(names[i] ?? "", width)} ${padStart(sessions, 8)} ${padStart(`${atLeast}${row.uses}`, 6)}  ${day(row.lastUsed)}`,
    );
  });
  if (report.unbound.length > 0) {
    out.push("", "used but not in the config:");
    for (const u of report.unbound) {
      const where = u.example.file
        ? `${basename(u.example.file)}:${u.example.line}`
        : u.example.sessionId;
      out.push(
        `  ${u.vendor} ${u.kind} ${u.name}: ${u.sessions} sessions, ${u.uses} uses (e.g. ${where})`,
      );
    }
  }
  if (report.unbound.length > 0 && !options.userLayer) {
    out.push(
      "  (user-level skills, agents and MCP servers are not in the config: add --user to include them)",
    );
  }
  if (report.findings.length > 0) {
    out.push("");
    for (const f of report.findings) {
      const at = f.source ? `${f.source.file}:${f.source.range[0]}  ` : "";
      out.push(`${pad(f.level, 5)} ${at}${f.message}  [${f.code}]`);
    }
  }
  if (report.rows.length === 0) out.push("(no components of these vendors in the config)");
  if (report.vendorsWithoutComponents.length > 0) {
    out.push(
      "",
      `sessions of ${report.vendorsWithoutComponents.join(", ")}, but the config has no components of it`,
    );
  }
  if (report.vendorsWithoutSessions.length > 0) {
    out.push(
      "",
      `no sessions of ${report.vendorsWithoutSessions.join(", ")}: their components are not listed`,
    );
  }
  out.push(
    "",
    "n/a: the vendor does not log this (always-loaded and path-triggered instructions, some hook events)",
  );
  if (report.rows.some((r) => r.partial)) {
    out.push(
      "≥: some sessions ran a vendor version that logs only part of these hook runs (e.g. not the ones that printed nothing)",
    );
  }
  return `${out.join("\n")}\n`;
}

/** What the counts of a team rest on, and where they and the harness do not meet. */
function teamText({ basis, gone, notCounted }: UsageCoverage): string {
  const few = fewText(basis);
  return `${[
    "",
    `counted over ${basisText(basis)}; your own components are not in such a file`,
    ...(few ? [few] : []),
    ...(notCounted.length > 0
      ? [`in no export, e.g. newer than they are: ${idsText(notCounted)}`]
      : []),
    ...(gone.length > 0 ? [`counted, but no longer in the harness: ${idsText(gone)}`] : []),
  ].join("\n")}\n`;
}

export function registerTraceCommands(root: Command, io: IO, onExit: (code: number) => void): void {
  const trace = root
    .command("trace")
    .description("import and inspect past sessions of the vendor CLIs");

  trace
    .command("import")
    .description(
      "import session logs of the repository into the local store (sizes and digests only)",
    )
    .argument("[path]", "repository", ".")
    .option(
      "--from <path>",
      "a session log file or directory to import instead of the vendor's default location",
    )
    .option("--home <dir>", "home directory with the vendor logs (default: your home)")
    .option("--vendor <id>", "only this vendor")
    .addOption(storeOption())
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        path: string,
        options: StoreOptions & { from?: string; home?: string; vendor?: string; format: string },
      ) => {
        const store = await openStore(options);
        let result: ImportResult;
        try {
          result = await importTraces(resolve(path), store, {
            ...(options.from ? { from: options.from } : {}),
            ...(options.home ? { home: options.home } : {}),
            ...(options.vendor ? { vendor: options.vendor } : {}),
          });
        } finally {
          store.close();
        }
        if (options.format === "json") io.stdout(json(result));
        else {
          io.stdout(
            `imported ${result.imported} sessions, ${result.unchanged} unchanged, ${result.failed.length} failed\n`,
          );
          for (const f of result.failed) io.stderr(`daedalyze: ${f.session}: ${f.error}\n`);
        }
        onExit(result.failed.length > 0 ? EXIT.partial : EXIT.ok);
      },
    );

  trace
    .command("list")
    .description("imported sessions of the repository by name, newest first")
    .argument("[path]", "repository", ".")
    .option("--limit <n>", "show at most n sessions", "20")
    .addOption(storeOption())
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(async (path: string, options: StoreOptions & { limit: string; format: string }) => {
      const repoRoot = resolve(path);
      const store = await openStore(options);
      const styled = options.format === "text" ? io.terminal : undefined;
      let total = 0;
      let sessions: SessionListItem[];
      try {
        const labels = await readLabels(io);
        const all = store.sessions({ under: repoRoot }).map((s) => {
          const label = labels.get(labelKey(s.vendor, s.sessionId));
          return label ? { ...s, label } : s;
        });
        total = all.length;
        const pinned = (s: SessionListItem) => s.label?.pinned === true;
        // For a person the pinned ones come first; scripts rely on the newest being first.
        const ordered = styled ? [...all.filter(pinned), ...all.filter((s) => !pinned(s))] : all;
        sessions = ordered
          .slice(0, Number(options.limit) || 20)
          .map((s) => ({ ...s, summary: storedSessionStats(store, s, repoRoot) }));
      } finally {
        store.close();
      }
      if (options.format === "json") io.stdout(json({ sessions }));
      else if (sessions.length === 0)
        io.stdout("no imported sessions for this repository: run daedalyze trace import\n");
      else if (styled) io.stdout(sessionsView(sessions, total, repoRoot, styled));
      else {
        for (const s of sessions) {
          const name = plainText(s.label?.name ?? s.summary?.name ?? "");
          const where = s.cwd ? relativeToRepo(s.cwd, { root: repoRoot }) : "";
          io.stdout(
            `${day(s.startedAt)}  ${pad(s.vendor, 12)} ${pad(shortId(s.sessionId), 10)} ${pad(s.model ?? "?", 20)} ${padStart(s.events, 6)} events  ${[where === s.cwd ? "" : where || ".", name, s.label?.pinned ? "(pinned)" : ""].filter(Boolean).join("  ")}\n`,
          );
        }
      }
      onExit(EXIT.ok);
    });

  trace
    .command("show")
    .description("timeline of one session: agents, tools, skills, hooks, context")
    .argument("<session>", "session id or its prefix")
    .argument("[path]", "repository", ".")
    .addOption(storeOption())
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(async (id: string, path: string, options: StoreOptions & { format: string }) => {
      const harness = await loadHarness({ path });
      const store = await openStore(options);
      let session: SessionSummary | undefined;
      let events: TraceEvent[] = [];
      try {
        session = findSessions(store, harness.repo.root, id)[0];
        if (session) events = store.events(session.vendor, session.sessionId);
      } finally {
        store.close();
      }
      if (!session) throw new UsageError(`no session ${id}`);
      const bound = bindSession(harness, events);
      const hints = sessionHints(harness, session.vendor, bound.events);
      if (options.format === "json") {
        io.stdout(
          json({
            session,
            hints,
            events: bound.events,
            unbound: bound.unbound.map(({ kind, name }) => ({ kind, name })),
          }),
        );
        onExit(EXIT.ok);
        return;
      }
      const t0 = Date.parse(events[0]?.ts ?? "");
      const out = [
        `${session.vendor} session ${session.sessionId}, ${day(session.startedAt)}, ${session.events} events`,
      ];
      const agents = [...new Set(events.map((e) => e.agentPath.join(" > ")))];
      out.push(`agents: ${agents.join("; ")}`, "");
      // Subagent logs are read after the main log; show everything in time order.
      const offsetOf = (ts: string) =>
        Number.isFinite(t0) ? `+${Math.round((Date.parse(ts) - t0) / 1000)}s` : "";
      const timeline = bound.events
        .map((event, i) => ({ event, i }))
        .sort((a, b) => a.event.ts.localeCompare(b.event.ts) || a.i - b.i)
        .map(({ event }) => event);
      for (const event of timeline) {
        const indent = "  ".repeat(event.agentPath.length - 1);
        const mark = event.refs.length > 0 ? " *" : "";
        out.push(
          `${padStart(offsetOf(event.ts), 7)} ${padStart(event.turn ?? "", 3)}  ${indent}${pad(event.type, 20)} ${describeEvent(event, harness.repo.root)}${mark}`,
        );
      }
      out.push("", "* bound to a component of the current config", "");
      out.push(hints.length > 0 ? "hints:" : "hints: none");
      for (const h of hints) out.push(...hintLines(h, padStart(offsetOf(h.ts), 7)));
      io.stdout(`${out.join("\n")}\n`);
      onExit(EXIT.ok);
    });

  withCommon(
    root
      .command("coverage")
      .description(
        "which components past sessions used (imported logs), or which the scenarios exercised (stored runs)",
      ),
    ["text", "json"],
  )
    .addOption(storeOption())
    .addOption(
      new Option("--source <source>", "imported session logs, or stored scenario runs")
        .choices(["sessions", "runs"])
        .default("sessions"),
    )
    .option(
      "--min-sessions <n>",
      "sessions needed before a component is reported as never used",
      "5",
    )
    .option(
      "--usage <file>",
      "the counts of a team (`usage merge`) instead of the sessions of this machine",
    )
    .option("--batches <n>", "with --source runs: runs of the last n batches", "20")
    .addOption(
      new Option(
        "--run-store <file>",
        "run results database (default: in the user data directory)",
      ),
    )
    .action(
      async (
        path: string,
        options: CommonOptions &
          StoreOptions & {
            minSessions: string;
            source: "sessions" | "runs";
            batches: string;
            runStore?: string;
            usage?: string;
          },
      ) => {
        if (options.usage && options.source === "runs")
          throw new UsageError("--usage has counts of sessions; it does not go with --source runs");
        const harness = await loadHarness(harnessOptions(path, options));
        if (options.source === "runs") {
          const batches = Number(options.batches);
          if (!Number.isInteger(batches) || batches < 1)
            throw new UsageError("--batches must be a whole number from 1");
          const runStore = await RunStore.open(options.runStore ?? defaultRunStoreFile());
          try {
            const report = await runCoverageReport(
              harness.repo.root,
              harness.ir,
              runStore,
              batches,
            );
            io.stdout(
              options.format === "json"
                ? json({ batches, ...report })
                : runCoverageText(report, batches),
            );
          } finally {
            runStore.close();
          }
          onExit(EXIT.ok);
          return;
        }
        const limits = { minSessions: Number(options.minSessions) || 5 };
        const team = options.usage
          ? usageCoverage(harness.ir, usageOption(options.usage), limits)
          : undefined;
        const imported = async (): Promise<CoverageReport> => {
          const store = await openStore(options);
          try {
            return coverageReport(harness, repositorySessions(store, harness.repo.root), limits);
          } finally {
            store.close();
          }
        };
        const report = team ?? (await imported());
        const about = {
          nodes: new Map(harness.ir.nodes.map((n) => [n.id, n])),
          userLayer: harness.layers.includes("user"),
        };
        if (options.format === "json") io.stdout(json(report));
        else if (io.terminal) io.stdout(coverageView(report, about, io.terminal));
        else io.stdout(coverageText(report, about));
        if (team && options.format !== "json") io.stdout(teamText(team));
        onExit(report.findings.some((f) => f.level === "error") ? EXIT.findings : EXIT.ok);
      },
    );
}
