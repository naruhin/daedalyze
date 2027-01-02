import { join } from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { ConfigError } from "@daedalyze/adapter-kit";
import {
  type AcceptedFinding,
  anthropicCounter,
  type BudgetReport,
  CachedCounter,
  graphView,
  type LintFinding,
  localCounter,
  type TokenCounter,
  toDot,
  toMermaid,
  toSarif,
  withTokens,
} from "@daedalyze/engine";
import type { HarnessIR } from "@daedalyze/ir";
import type { Driver, ModelFn } from "@daedalyze/runner";
import {
  type BudgetDelta,
  borrowedText,
  budgetDelta,
  budgetReports,
  lintHarness,
  nestedHint,
  noBudgetReason,
  type SandboxHooks,
  SHARE_OF,
  shareText,
  type UsedVendor,
  usedText,
  usedVendors,
} from "@daedalyze/server";
import { cacheDir } from "@daedalyze/store";
import { Command, CommanderError, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  LEVELS,
  pad,
  padStart,
  processIO,
  withCommon,
} from "./common.ts";
import { registerDatasetCommands } from "./dataset.ts";
import { registerRunCommand } from "./dataset-run.ts";
import { registerDescribeCommand } from "./describe.ts";
import { registerDoctorCommand } from "./doctor.ts";
import { registerDriftCommand } from "./drift.ts";
import { previewAndWrite, registerEditCommand } from "./edit.ts";
import { baseTree } from "./git.ts";
import { registerHandOffCommand } from "./handoff.ts";
import { type Harness, loadHarness, UsageError } from "./harness.ts";
import { registerInitCommand } from "./init.ts";
import { type LaunchHooks, registerLaunchCommand } from "./launch.ts";
import { mechanicalFixes } from "./lint-fix.ts";
import { registerLiveCommand } from "./live.ts";
import { type Measured, type MeasureHooks, measureServers } from "./measure.ts";
import { registerNewCommand } from "./new.ts";
import { registerOptimizeCommand } from "./optimize.ts";
import { registerOverviewCommand } from "./overview.ts";
import { registerPolicyCommands } from "./policy.ts";
import { registerProveCommand } from "./prove.ts";
import { registerReportCommand } from "./report.ts";
import { registerRulesCommands } from "./rules.ts";
import { registerRunsCommands } from "./runs.ts";
import { registerServeCommand, type ServeHooks, signals } from "./serve.ts";
import { registerSnapshotCommand } from "./snapshot.ts";
import { printSummary } from "./summary.ts";
import { registerTraceCommands } from "./trace.ts";
import { registerTransferCommand } from "./transfer.ts";
import { registerTrendsCommand } from "./trends.ts";
import { registerUsageCommands } from "./usage.ts";
import {
  acceptedLines,
  budgetDeltaView,
  budgetView,
  linkedTokens,
  lintView,
  measuredText,
  notInFiles,
  scanView,
} from "./views.ts";

export { loadHarness, UsageError } from "./harness.ts";
export { LOWER, REPORT_MARKER, SCENARIOS_END, SCENARIOS_START } from "./report-markdown.ts";

export const VERSION = "0.6.3";
export { EXIT, FORMAT_VERSION, type IO } from "./common.ts";

interface LintOptions extends CommonOptions {
  failOn: string;
  fix?: boolean;
  confirm?: string;
}

function counterFor(options: { tokens: string; model?: string; cache: boolean }): TokenCounter {
  const inner =
    options.tokens === "api"
      ? anthropicCounter(options.model ? { model: options.model } : {})
      : localCounter();
  return options.cache ? new CachedCounter(inner, join(cacheDir(), "tokens.json")) : inner;
}

async function saveCounter(counter: TokenCounter): Promise<void> {
  if (counter instanceof CachedCounter) await counter.save();
}

// ---------- scan ----------

function scanText(harness: Harness, ir: HarnessIR, used: readonly UsedVendor[]): string {
  const out: string[] = [];
  const counted = ir.nodes.some((node) => node.tokens);
  out.push(`repository: ${harness.repo.root}`);
  out.push(
    `launch directory: ${harness.repo.launchDir ?? "."}   layers: ${harness.layers.join(", ")}`,
  );
  out.push(`harness roots: ${harness.roots.join(", ") || "none"}`);
  if (harness.parts.length === 0) {
    const hint = nestedHint(harness);
    out.push("", "no harness found", ...(hint ? [hint] : []), ...used.map((v) => usedText(v)));
    return `${out.join("\n")}\n`;
  }
  for (const part of harness.parts) {
    const nodes = ir.nodes.filter((node) => part.ir.vendors.includes(node.vendor));
    out.push(
      "",
      `${part.adapter.id} [${part.ir.vendors.join(", ")}]: ${nodes.length} nodes${part.borrowed ? `, ${borrowedText(part.files)}` : ""}`,
    );
    const groups = new Map<string, { count: number; tokens: number }>();
    for (const node of nodes) {
      const key = `${node.kind} (${node.load})`;
      const group = groups.get(key) ?? { count: 0, tokens: 0 };
      group.count += 1;
      group.tokens += node.tokens?.count ?? 0;
      groups.set(key, group);
    }
    for (const [key, group] of [...groups].sort()) {
      const tokens = counted ? `   ${padStart(group.tokens, 6)} tokens` : "";
      out.push(`  ${pad(key, 28)} ${padStart(group.count, 4)}${tokens}`);
    }
    if (part.adapter.notInFiles) out.push(`  ${part.adapter.notInFiles}`);
  }
  for (const { adapter, files } of harness.apart)
    out.push(
      "",
      `${adapter.id} would also read ${files.join(", ")} (budget --vendor ${adapter.id})`,
    );
  if (used.length > 0) out.push("", ...used.map((v) => usedText(v)));
  const edges = new Map<string, number>();
  for (const edge of ir.edges) edges.set(edge.type, (edges.get(edge.type) ?? 0) + 1);
  out.push(
    "",
    `edges: ${
      [...edges]
        .sort()
        .map(([t, n]) => `${t} ${n}`)
        .join(", ") || "none"
    }`,
  );
  const unresolved = ir.nodes.filter((node) => node.ext && "unresolved" in node.ext).length;
  if (unresolved > 0) out.push(`nodes with unresolved links: ${unresolved} (see daedalyze lint)`);
  const method = ir.nodes.find((node) => node.tokens)?.tokens?.method;
  if (method === "local") out.push("token counts are a local estimate (approximate)");
  return `${out.join("\n")}\n`;
}

// ---------- lint ----------

function lintText(findings: LintFinding[], accepted: readonly AcceptedFinding[]): string {
  const out = findings.map(
    (f) =>
      `${pad(f.level, 5)} ${f.source.file}:${f.source.range[0]}  ${f.message}  [${f.code}]\n      ${f.recommendation}`,
  );
  const count = (level: string) => findings.filter((f) => f.level === level).length;
  out.push(
    `${findings.length === 0 ? "no findings" : `${findings.length} findings`}: ${count("error")} errors, ${count("warn")} warnings, ${count("info")} info`,
  );
  out.push(...acceptedLines(accepted));
  return `${out.join("\n")}\n`;
}

// ---------- budget ----------

function budgetText(reports: { vendor: string; report: BudgetReport }[], nothing?: string): string {
  const out: string[] = reports.length === 0 && nothing ? [nothing] : [];
  for (const { vendor, report } of reports) {
    const who =
      report.at.phase === "session-start" && report.at.agent
        ? `agent ${report.at.agent}`
        : "main agent";
    out.push(`${vendor}, ${who}, session start: ${report.total} tokens`);
    for (const line of report.lines) {
      const tokens = line.tokens === null ? "?" : String(line.tokens);
      const share = line.share === undefined ? "" : shareText(line.share);
      const rank = line.rank === undefined ? "" : `#${line.rank}`;
      const flags = `${line.part}${line.cut && line.truncate ? `, cut at ${line.truncate.max} ${line.truncate.unit}` : ""}${line.origin === "unknown" ? ", assumed" : ""}${line.reason.startsWith("printed by") ? `, ${line.reason}` : ""}${measuredText(line)}`;
      out.push(
        `  ${padStart(tokens, 6)} ${padStart(share, 4)} ${padStart(rank, 4)}  ${pad(line.kind, 11)} ${pad(line.name, 40)} ${flags}`,
      );
    }
    const kinds = Object.entries(report.byKind)
      .map(([kind, n]) => `${kind} ${n}`)
      .join(", ");
    out.push(`  by kind: ${kinds || "none"}`);
    if (report.unknown.length > 0) {
      out.push(
        `  unknown size: ${report.unknown.length} (MCP tool schemas; budget --measure-mcp asks the servers)`,
      );
    }
    const { linked = [] } = report;
    if (linked.length > 0) {
      out.push(`  read only when a link is followed: ${linkedTokens(linked)} tokens`);
      for (const line of linked)
        out.push(
          `  ${padStart(line.tokens === null ? "?" : String(line.tokens), 6)}  ${pad(line.kind, 11)} ${pad(line.name, 40)} ${line.reason}`,
        );
    }
    for (const finding of report.findings) out.push(`  ${finding.level}: ${finding.message}`);
    const more = notInFiles(vendor);
    if (more) out.push(`  ${more}`);
    out.push("");
  }
  if (reports.length > 0) out.push(`shares are ${SHARE_OF}`);
  const method = reports[0]?.report.counter;
  if (method?.method === "local") {
    out.push(
      "counts are a local estimate (o200k_base); for Claude it runs low, use --tokens api for exact numbers",
    );
  } else if (method) {
    out.push(`counts from ${method.id}`);
  }
  return `${out.join("\n")}\n`;
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

function budgetDeltaText(delta: BudgetDelta): string {
  const out = [`budget change against ${delta.ref} (${delta.commit.slice(0, 10)}):`];
  for (const e of delta.entries) {
    const who = e.agent ? `agent ${e.agent}` : "main agent";
    const totals =
      e.base === null
        ? `new, ${e.head} tokens`
        : e.head === null
          ? `gone, was ${e.base} tokens`
          : e.delta === 0 && e.lines.length === 0
            ? `unchanged, ${e.head} tokens`
            : `${e.base} -> ${e.head} (${signed(e.delta)})`;
    out.push(`${e.vendor}, ${who}: ${totals}`);
    for (const line of e.lines) {
      const what = line.change === "changed" ? "" : ` (${line.change})`;
      out.push(`  ${padStart(signed(line.delta), 7)}  ${pad(line.kind, 11)} ${line.name}${what}`);
    }
  }
  return `${out.join("\n")}\n`;
}

// ---------- program ----------

/** Replaceable parts of the CLI, for tests and embedding. */
export interface ProgramHooks {
  /** Drivers by vendor id; default: each adapter's `run`, else its headless CLI in Docker. */
  drivers?: Readonly<Record<string, Driver>>;
  /** The `docker` command and the host environment the Docker drivers use. */
  sandbox?: SandboxHooks;
  /** Answers judge and generation calls instead of a vendor CLI on the host. */
  model?: ModelFn;
  /** The machine, the questions and the start of `launch`. */
  launch?: Partial<LaunchHooks>;
  /** The machine and the question of `budget --measure-mcp`. */
  measure?: Partial<MeasureHooks>;
}

export function program(
  io: IO = processIO,
  onExit: (code: number) => void = () => {},
  serve: Partial<ServeHooks> = {},
  hooks: ProgramHooks = {},
): Command {
  const root = new Command("daedalyze")
    .description("Daedalyze: see, measure, lint and test an agentic harness")
    .version(VERSION)
    .exitOverride()
    .configureOutput({ writeOut: io.stdout, writeErr: io.stderr });

  withCommon(
    root.command("scan").description("inventory of harness components by vendor and layer"),
    ["text", "json"],
  )
    .addOption(
      new Option("--tokens <method>", "token counting")
        .choices(["local", "api", "off"])
        .default("local"),
    )
    .option("--model <id>", "model whose tokenizer --tokens api uses")
    .option("--no-cache", "do not use the token cache")
    .action(
      async (
        path: string,
        options: CommonOptions & { tokens: string; model?: string; cache: boolean },
      ) => {
        const harness = await loadHarness(harnessOptions(path, options));
        let ir = harness.ir;
        if (options.tokens !== "off") {
          const counter = counterFor(options);
          ir = await withTokens(ir, { repo: harness.repo, counter });
          await saveCounter(counter);
        }
        const used = await usedVendors(harness);
        if (options.format === "json") {
          io.stdout(
            json({
              repository: harness.repo.root,
              launchDir: harness.repo.launchDir ?? ".",
              layers: harness.layers,
              roots: harness.roots,
              ...(used.length > 0 ? { used } : {}),
              ...(harness.nested.length > 0 ? { nested: harness.nested } : {}),
              adapters: harness.parts.map((p) => ({
                id: p.adapter.id,
                vendors: p.ir.vendors,
                files: p.files,
              })),
              ir,
            }),
          );
        } else {
          io.stdout(
            io.terminal ? scanView(harness, ir, used, io.terminal) : scanText(harness, ir, used),
          );
        }
        onExit(EXIT.ok);
      },
    );

  withCommon(root.command("lint").description("static findings, no model calls"), [
    "text",
    "json",
    "sarif",
  ])
    .addOption(
      new Option("--fail-on <level>", "lowest finding level that makes the exit code 1")
        .choices([...LEVELS, "never"])
        .default("error"),
    )
    .option("--fix", "show the fixes that leave nothing to decide, and write them once you confirm")
    .option("--confirm <id>", "with --fix: write the change with this preview id, without asking")
    .action(async (path: string, options: LintOptions) => {
      if (options.confirm !== undefined && !options.fix)
        throw new UsageError("--confirm goes with --fix");
      if (options.fix && options.format === "sarif")
        throw new UsageError("--fix prints text or json, not sarif");
      const harness = await loadHarness(harnessOptions(path, options));
      const { findings, accepted } = await lintHarness(harness);
      if (options.fix) {
        const { patch, undecided } = await mechanicalFixes(harness, findings);
        if (options.format !== "json" && undecided > 0)
          io.stderr(
            `${undecided} more finding${undecided === 1 ? " has a fix that needs" : "s have a fix that needs"} your decision: see Fix in dz ui\n`,
          );
        await previewAndWrite(patch, path, options, io, onExit);
        return;
      }
      if (options.format === "json") io.stdout(json({ findings, accepted }));
      else if (options.format === "sarif")
        io.stdout(`${JSON.stringify(toSarif(findings, VERSION), null, 2)}\n`);
      else
        io.stdout(
          io.terminal ? lintView(findings, io.terminal, accepted) : lintText(findings, accepted),
        );
      const failing = LEVELS.slice(
        0,
        LEVELS.indexOf(options.failOn as (typeof LEVELS)[number]) + 1,
      );
      onExit(
        findings.some((f) => (failing as readonly string[]).includes(f.level))
          ? EXIT.findings
          : EXIT.ok,
      );
    });

  withCommon(
    root
      .command("budget")
      .description("context composition at session start and budget thresholds"),
    ["text", "json"],
  )
    .option(
      "--vendor <id>",
      "only this adapter (claude-code, codex, copilot-cli, cursor, opencode)",
    )
    .option("--agent <name>", "only this agent; default: the main agent and every agent")
    .addOption(
      new Option("--tokens <method>", "token counting").choices(["local", "api"]).default("local"),
    )
    .option("--model <id>", "model whose tokenizer --tokens api uses")
    .option("--no-cache", "do not use the token cache")
    .option("--base <ref>", "show the change against a git ref, e.g. main")
    .option(
      "--measure-mcp",
      "start the MCP servers of the repository and ask for the size of their tools; shows what will run and asks",
    )
    .option("--yes", "with --measure-mcp: do not ask before the servers are started")
    .action(
      async (
        path: string,
        options: CommonOptions & {
          measureMcp?: boolean;
          yes?: boolean;
          vendor?: string;
          agent?: string;
          tokens: string;
          model?: string;
          cache: boolean;
          base?: string;
        },
      ) => {
        const harness = await loadHarness(harnessOptions(path, options));
        const counter = counterFor(options);
        let measured: Measured[] | undefined;
        if (options.measureMcp) {
          if (options.format === "json" && !options.yes)
            throw new UsageError(
              "--measure-mcp with --format json needs --yes: it starts the MCP servers without asking",
            );
          const yes = options.yes === true;
          measured = await measureServers(harness, options, counter, io, yes, hooks.measure);
        } else if (options.yes) throw new UsageError("--yes goes with --measure-mcp");
        const reports = await budgetReports(harness, options, counter);
        if (options.agent && reports.length === 0) {
          throw new UsageError(`agent ${options.agent} is not found`);
        }
        let delta: BudgetDelta | undefined;
        if (options.base) {
          const base = await baseTree(harness.repo.root, options.base);
          try {
            // Same options on both sides; the user layer is not part of the ref.
            const baseHarness = await loadHarness(harnessOptions(base.dir, options));
            const { vendor, agent } = options;
            const selection = { vendor, agent, measuredIn: harness.repo.root };
            const baseReports = await budgetReports(baseHarness, selection, counter, true);
            delta = { ref: base.ref, commit: base.commit, ...budgetDelta(baseReports, reports) };
          } finally {
            base.cleanup();
          }
        }
        await saveCounter(counter);
        if (options.format === "json")
          io.stdout(
            json({ reports, ...(delta ? { delta } : {}), ...(measured ? { measured } : {}) }),
          );
        else if (io.terminal)
          io.stdout(
            delta
              ? budgetDeltaView(delta, io.terminal)
              : budgetView(reports, io.terminal, noBudgetReason(harness)),
          );
        else
          io.stdout(delta ? budgetDeltaText(delta) : budgetText(reports, noBudgetReason(harness)));
        const failed = reports.some((r) => r.report.findings.some((f) => f.level === "error"));
        onExit(failed ? EXIT.findings : EXIT.ok);
      },
    );

  withCommon(root.command("graph").description("export the component graph"), [
    "json",
    "dot",
    "mermaid",
  ])
    .option("--rules", "include rule nodes")
    .action(async (path: string, options: CommonOptions & { rules?: boolean }) => {
      const harness = await loadHarness(harnessOptions(path, options));
      const graphOptions = { rules: options.rules === true };
      if (options.format === "dot") io.stdout(toDot(harness.ir, graphOptions));
      else if (options.format === "mermaid") io.stdout(toMermaid(harness.ir, graphOptions));
      else io.stdout(json(graphView(harness.ir, graphOptions)));
      onExit(EXIT.ok);
    });

  registerDoctorCommand(root, io, onExit, hooks.sandbox);
  registerSnapshotCommand(root, io, onExit);
  registerTraceCommands(root, io, onExit);
  registerTrendsCommand(root, io, onExit);
  registerUsageCommands(root, io, onExit);
  registerPolicyCommands(root, io, onExit);
  registerServeCommand(root, io, onExit, { counter: counterFor, saveCounter, ...serve });
  registerLiveCommand(root, io, onExit, { stopped: serve.stopped ?? signals });
  registerLaunchCommand(
    root,
    io,
    onExit,
    { counter: () => counterFor({ tokens: "local", cache: true }), save: saveCounter },
    hooks.launch,
  );
  registerDriftCommand(root, io, onExit);
  registerOverviewCommand(
    root,
    io,
    onExit,
    () => counterFor({ tokens: "local", cache: true }),
    saveCounter,
  );
  registerInitCommand(root, io, onExit);
  registerDescribeCommand(root, io, onExit);
  registerNewCommand(root, io, onExit);
  registerEditCommand(root, io, onExit);
  registerTransferCommand(root, io, onExit);
  registerHandOffCommand(root, io, onExit);
  registerOptimizeCommand(root, io, onExit, hooks);
  registerDatasetCommands(root, io, onExit, hooks);
  registerRunCommand(root, io, onExit, hooks);
  registerProveCommand(root, io, onExit, hooks);
  registerRulesCommands(root, io, onExit, hooks.model);
  registerRunsCommands(root, io, onExit);
  registerReportCommand(
    root,
    io,
    onExit,
    () => counterFor({ tokens: "local", cache: true }),
    saveCounter,
    VERSION,
  );
  return root;
}

/** Runs `daedalyze` with arguments (without the node and script paths) and returns the exit code. */
export async function run(
  argv: readonly string[],
  io: IO = processIO,
  hooks: ProgramHooks = {},
): Promise<number> {
  let code: number = EXIT.ok;
  try {
    const { terminal } = io;
    // Into a file or a pipe `dz` alone still prints the help.
    if (argv.length === 0 && terminal) {
      await printSummary(io, terminal, { path: "." });
      return EXIT.ok;
    }
    await program(
      io,
      (c) => {
        code = c;
      },
      {},
      hooks,
    ).parseAsync([...argv], { from: "user" });
    return code;
  } catch (error) {
    if (error instanceof CommanderError) {
      // --help and --version exit with 0; usage errors are configuration errors.
      return error.exitCode === 0 ? EXIT.ok : EXIT.config;
    }
    if (error instanceof ConfigError || error instanceof UsageError) {
      io.stderr(`daedalyze: ${error.message}\n`);
      return EXIT.config;
    }
    if (error instanceof Anthropic.AuthenticationError || isMissingCredentials(error)) {
      io.stderr(
        "daedalyze: --tokens api needs Anthropic credentials: run `ant auth login`, or set ANTHROPIC_API_KEY\n",
      );
      return EXIT.config;
    }
    if (error instanceof Anthropic.APIError) {
      io.stderr(`daedalyze: token counting failed: ${error.message}\n`);
      return EXIT.config;
    }
    throw error;
  }
}

function isMissingCredentials(error: unknown): boolean {
  return error instanceof Anthropic.AnthropicError && /api ?key|auth/i.test(error.message);
}
