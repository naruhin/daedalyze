import { writeFileSync } from "node:fs";
import {
  type AcceptedFinding,
  type DriftFinding,
  type DriftReport,
  type LintFinding,
  type LintLevel,
  lintConfig,
  policyChanges,
  type TokenCounter,
  toSarif,
  type UsageBasis,
  type UsageFile,
  usageBasis,
} from "@daedalyze/engine";
import {
  type BudgetDelta,
  budgetDelta,
  budgetReports,
  type ComponentChange,
  compareFindings,
  componentChanges,
  driftReport,
  type FindingChange,
  lintHarness,
  type VendorReport,
} from "@daedalyze/server";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  LEVELS,
  withCommon,
} from "./common.ts";
import { readScenarioReport, type ScenarioReport } from "./compare-base.ts";
import { baseTree } from "./git.ts";
import { type Harness, loadHarness } from "./harness.ts";
import { reportMarkdown } from "./report-markdown.ts";
import { usageOption } from "./usage.ts";

/** How often a component the change touches was used, by a usage file. */
export interface ChangeUsage {
  nodeId: string;
  sessions: number;
  uses: number;
  /** Sessions whose logs would have shown a use. */
  searched: number;
  /** The counts are lower bounds. */
  partial: boolean;
  /** False: the logs never show a use of it. */
  observable: boolean;
}

/** A threshold of `budgets` that an agent's context at session start is over. */
export interface CrossedLimit {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  level: "warn" | "error";
  tokens: number;
  threshold: number;
  /** It was over a threshold of this level in the base already; `null` without a base. */
  before: boolean | null;
}

export interface Report {
  base: { ref: string; commit: string } | null;
  budget: { reports: VendorReport[]; delta: BudgetDelta | null; crossed: CrossedLimit[] };
  /** Components added, removed and edited, also those no session loads at start; `null` without a base. */
  changes: ComponentChange[] | null;
  /** With a base the rules, exceptions and policy of the base count, not those of the head. */
  lint: FindingChange<LintFinding>;
  /** Findings of the head that an exception accepts. */
  accepted: AcceptedFinding[];
  /** What the change does to rules, exceptions and policy; it counts once it is merged. */
  policyChanges: string[];
  drift: {
    vendors: string[];
    counts: Record<string, number>;
    findings: FindingChange<DriftFinding>;
  };
  /** Scores of the scenarios before and after the change, from `run --base`; `null` without them. */
  scenarios: ScenarioReport | null;
  /** Of the removed and edited components that the usage file counts; `null` without a file. */
  usage: { basis: UsageBasis; components: ChangeUsage[] } | null;
  /** Why the exit code is 1, empty when it is 0. */
  failures: string[];
}

function driftCounts(report: DriftReport): Record<string, number> {
  const counts: Record<string, number> = { same: 0, diverged: 0, only: 0, "no-counterpart": 0 };
  for (const item of report.items) counts[item.status] = (counts[item.status] ?? 0) + 1;
  return counts;
}

interface Side {
  lint: LintFinding[];
  accepted: AcceptedFinding[];
  drift: DriftReport;
  budget: VendorReport[];
}

/** Thresholds are read from each side's own config, so a lowered one is not "before". */
function crossedLimits(head: readonly VendorReport[], base: readonly VendorReport[] | null) {
  const of = (reports: readonly VendorReport[]) =>
    reports.flatMap(({ vendor, report }) =>
      report.findings.map((f) => ({
        vendor,
        agent: f.agent ?? null,
        level: f.level,
        tokens: f.tokens,
        threshold: f.threshold,
      })),
    );
  const old = base === null ? null : of(base);
  return of(head).map(
    (c): CrossedLimit => ({
      ...c,
      before:
        old === null
          ? null
          : old.some((o) => o.vendor === c.vendor && o.agent === c.agent && o.level === c.level),
    }),
  );
}

async function analyse(
  harness: Harness,
  counter: TokenCounter,
  lenient: boolean,
  judgedBy?: Harness,
): Promise<Side> {
  const { findings, accepted } = await lintHarness(harness, judgedBy?.config);
  return {
    lint: findings,
    accepted,
    drift: await driftReport(harness),
    budget: await budgetReports(harness, {}, counter, lenient),
  };
}

export interface ReportOptions {
  base?: string;
  failOn: LintLevel | "never";
  /** `new`: only findings the change adds fail; `all`: every finding does. */
  failScope: "new" | "all";
  /** A result of `run --base` to show; it was asked for, so one that failed is a failure. */
  scenarios?: ScenarioReport;
  /** Counts of use of a team, to say who misses what the change takes away. */
  usage?: UsageFile;
}

function changeUsage(file: UsageFile, changes: readonly ComponentChange[]): Report["usage"] {
  const counts = new Map(file.components.map((c) => [c.id, c]));
  return {
    basis: usageBasis(file),
    components: changes.flatMap(({ nodeId, change }) => {
      const c = change === "added" ? undefined : counts.get(nodeId);
      if (!c) return [];
      const { sessions, uses, searched } = c;
      return [
        {
          nodeId,
          sessions,
          uses,
          searched,
          partial: c.partial === true,
          observable: c.observable !== false,
        },
      ];
    }),
  };
}

/** Lint, drift and budget of the harness, against `options.base` when given. */
export async function buildReport(
  harness: Harness,
  counter: TokenCounter,
  options: ReportOptions,
  load: (dir: string) => Promise<Harness>,
): Promise<Report> {
  let head: Side;
  let policyChange: string[] = [];
  let base: Side | null = null;
  let ref: Report["base"] = null;
  let changes: ComponentChange[] | null = null;
  if (options.base) {
    const tree = await baseTree(harness.repo.root, options.base);
    try {
      const before = await load(tree.dir);
      base = await analyse(before, counter, true);
      head = await analyse(harness, counter, false, before);
      policyChange = policyChanges(lintConfig(before.config), lintConfig(harness.config));
      changes = await componentChanges(before, harness, counter);
      ref = { ref: tree.ref, commit: tree.commit };
    } finally {
      tree.cleanup();
    }
  } else head = await analyse(harness, counter, false);
  const lintChange = compareFindings(base?.lint ?? null, head.lint);
  const driftChange = compareFindings(base?.drift.findings ?? null, head.drift.findings);

  const failures: string[] = [];
  if (options.failOn !== "never") {
    const failing = LEVELS.slice(0, LEVELS.indexOf(options.failOn) + 1) as readonly string[];
    const pool =
      options.failScope === "new" && base
        ? [...lintChange.added, ...driftChange.added]
        : [...head.lint, ...head.drift.findings];
    const bad = pool.filter((f) => failing.includes(f.level));
    if (bad.length > 0) {
      const scope = options.failScope === "new" && base ? "new " : "";
      failures.push(
        `${bad.length} ${scope}finding${bad.length === 1 ? "" : "s"} at level ${options.failOn}${options.failOn === "error" ? "" : " or above"}`,
      );
    }
  }
  const crossed = crossedLimits(head.budget, base?.budget ?? null);
  const over = crossed.filter((c) => c.level === "error").length;
  if (options.scenarios && "error" in options.scenarios && options.failOn !== "never")
    failures.push("the scenarios did not run");
  if (over > 0) failures.push(`${over} context budget${over === 1 ? "" : "s"} exceeded`);

  return {
    base: ref,
    budget: {
      reports: head.budget,
      delta: base && ref ? { ...ref, ...budgetDelta(base.budget, head.budget) } : null,
      crossed,
    },
    changes,
    lint: lintChange,
    accepted: head.accepted,
    policyChanges: policyChange,
    drift: {
      vendors: head.drift.vendors,
      counts: driftCounts(head.drift),
      findings: driftChange,
    },
    scenarios: options.scenarios ?? null,
    usage: options.usage ? changeUsage(options.usage, changes ?? []) : null,
    failures,
  };
}

// ---------- command ----------

export function registerReportCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  counterFor: () => TokenCounter,
  saveCounter: (counter: TokenCounter) => Promise<void>,
  version: string,
): void {
  withCommon(
    root
      .command("report")
      .description(
        "lint, drift and context budget in one report, against a git ref for a pull request",
      ),
    ["markdown", "json"],
  )
    .option("--base <ref>", "compare with a git ref, e.g. origin/main or a commit")
    .option("--sarif <file>", "also write the lint findings of the head as SARIF")
    .option("--json <file>", "also write the report as JSON, with --format markdown")
    .option(
      "--scenarios <file>",
      "show the scores in this result of `run --base <ref> --format json`; runs nothing",
    )
    .option(
      "--usage <file>",
      "say of removed and edited components how often they were used, by the counts of a team (`usage merge`)",
    )
    .option(
      "--link-base <url>",
      "prefix of links to files, e.g. https://github.com/o/r/blob/<sha>/",
    )
    .addOption(
      new Option("--fail-on <level>", "lowest finding level that makes the exit code 1")
        .choices([...LEVELS, "never"])
        .default("error"),
    )
    .addOption(
      new Option("--fail-scope <scope>", "with --base: fail on new findings only, or on all")
        .choices(["new", "all"])
        .default("new"),
    )
    .action(
      async (
        path: string,
        options: CommonOptions & {
          base?: string;
          sarif?: string;
          json?: string;
          linkBase?: string;
          scenarios?: string;
          usage?: string;
          failOn: LintLevel | "never";
          failScope: "new" | "all";
        },
      ) => {
        const harness = await loadHarness(harnessOptions(path, options));
        const counter = counterFor();
        const report = await buildReport(
          harness,
          counter,
          {
            ...(options.base ? { base: options.base } : {}),
            ...(options.scenarios ? { scenarios: readScenarioReport(options.scenarios) } : {}),
            ...(options.usage ? { usage: usageOption(options.usage) } : {}),
            failOn: options.failOn,
            failScope: options.failScope,
          },
          // Same options on both sides; the user layer is not part of the ref.
          (dir) => loadHarness(harnessOptions(dir, options)),
        );
        await saveCounter(counter);
        if (options.sarif) {
          const head = [...report.lint.added, ...report.lint.kept];
          writeFileSync(options.sarif, `${JSON.stringify(toSarif(head, version), null, 2)}\n`);
        }
        if (options.json) writeFileSync(options.json, json(report));
        io.stdout(
          options.format === "json"
            ? json(report)
            : reportMarkdown(report, options.linkBase ? { linkBase: options.linkBase } : {}),
        );
        onExit(report.failures.length > 0 ? EXIT.findings : EXIT.ok);
      },
    );
}
