import { writeFileSync } from "node:fs";
import { isOutsideRepo } from "@daedalyze/adapter-kit";
import {
  type DriftFinding,
  type DriftReport,
  type LintFinding,
  type LintLevel,
  lint,
  lintConfig,
  type TokenCounter,
  toSarif,
} from "@daedalyze/engine";
import { budgetReports, driftReport, type VendorReport } from "@daedalyze/server";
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
import { type BudgetDelta, budgetDelta } from "./delta.ts";
import { baseTree } from "./git.ts";
import { type Harness, loadHarness } from "./harness.ts";

/** First line of the Markdown report; a CI bot finds its earlier comment by it. */
export const REPORT_MARKER = "<!-- daedalyze-report -->";

/** At most this many findings are listed in the Markdown report. */
const MAX_LISTED = 25;

type Finding = LintFinding | DriftFinding;

export interface FindingChange<F extends Finding> {
  /** In the head, not in the base. */
  added: F[];
  /** In the base, not in the head. */
  fixed: F[];
  /** In the head, also in the base. */
  kept: F[];
}

export interface Report {
  base: { ref: string; commit: string } | null;
  budget: { reports: VendorReport[]; delta: BudgetDelta | null };
  lint: FindingChange<LintFinding>;
  drift: {
    vendors: string[];
    counts: Record<string, number>;
    findings: FindingChange<DriftFinding>;
  };
  /** Why the exit code is 1, empty when it is 0. */
  failures: string[];
}

const where = (f: Finding) => (f.source ? `${f.source.file}:${f.source.range[0]}` : "");
const nodeOf = (f: Finding) => f.nodeId ?? where(f);

/**
 * Splits findings into added, fixed and kept. A finding is the same on both
 * sides when its code, node and message match; failing that, when its code,
 * node and related nodes match (the message may carry a size that changed).
 */
export function compareFindings<F extends Finding>(
  base: readonly F[] | null,
  head: readonly F[],
): FindingChange<F> {
  if (base === null) return { added: [], fixed: [], kept: [...head] };
  const exact = (f: F) => `${f.code}\u0000${nodeOf(f)}\u0000${f.message}`;
  const loose = (f: F) => `${f.code}\u0000${nodeOf(f)}\u0000${[...(f.related ?? [])].sort()}`;
  const left = [...base];
  const kept: F[] = [];
  const unmatched: F[] = [];
  for (const f of head) {
    const i = left.findIndex((b) => exact(b) === exact(f));
    if (i >= 0) {
      kept.push(f);
      left.splice(i, 1);
    } else {
      unmatched.push(f);
    }
  }
  const added: F[] = [];
  for (const f of unmatched) {
    const i = left.findIndex((b) => loose(b) === loose(f));
    if (i >= 0) {
      kept.push(f);
      left.splice(i, 1);
    } else {
      added.push(f);
    }
  }
  return { added, fixed: left, kept };
}

function driftCounts(report: DriftReport): Record<string, number> {
  const counts: Record<string, number> = { same: 0, diverged: 0, only: 0, "no-counterpart": 0 };
  for (const item of report.items) counts[item.status] = (counts[item.status] ?? 0) + 1;
  return counts;
}

interface Side {
  lint: LintFinding[];
  drift: DriftReport;
  budget: VendorReport[];
}

async function analyse(harness: Harness, counter: TokenCounter, lenient: boolean): Promise<Side> {
  return {
    lint: lint(harness.ir, lintConfig(harness.config), harness.diagnostics),
    drift: await driftReport(harness),
    budget: await budgetReports(harness, {}, counter, lenient),
  };
}

export interface ReportOptions {
  base?: string;
  failOn: LintLevel | "never";
  /** `new`: only findings the change adds fail; `all`: every finding does. */
  failScope: "new" | "all";
}

/** Lint, drift and budget of the harness, against `options.base` when given. */
export async function buildReport(
  harness: Harness,
  counter: TokenCounter,
  options: ReportOptions,
  load: (dir: string) => Promise<Harness>,
): Promise<Report> {
  const head = await analyse(harness, counter, false);
  let base: Side | null = null;
  let ref: Report["base"] = null;
  if (options.base) {
    const tree = await baseTree(harness.repo.root, options.base);
    try {
      base = await analyse(await load(tree.dir), counter, true);
      ref = { ref: tree.ref, commit: tree.commit };
    } finally {
      tree.cleanup();
    }
  }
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
      failures.push(`${bad.length} ${scope}finding(s) at level ${options.failOn} or above`);
    }
  }
  const crossed = head.budget.flatMap((r) => r.report.findings.filter((f) => f.level === "error"));
  if (crossed.length > 0) failures.push(`${crossed.length} budget threshold(s) crossed`);

  return {
    base: ref,
    budget: {
      reports: head.budget,
      delta: base && ref ? { ...ref, ...budgetDelta(base.budget, head.budget) } : null,
    },
    lint: lintChange,
    drift: {
      vendors: head.drift.vendors,
      counts: driftCounts(head.drift),
      findings: driftChange,
    },
    failures,
  };
}

// ---------- Markdown ----------

const num = (n: number) => n.toLocaleString("en-US");
const signed = (n: number) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : "0");
/** Text for a table cell or a list item: no pipes, line breaks or HTML. */
const cell = (text: string) =>
  text
    .replace(/[\r\n]+/g, " ")
    .replace(/[<>]/g, (c) => (c === "<" ? "&lt;" : "&gt;"))
    .replace(/\|/g, "\\|");
const code = (text: string) => `\`${text.replace(/`/g, "ˋ")}\``;
const LEVEL_MARK: Record<string, string> = { error: "❌ error", warn: "⚠️ warn", info: "ℹ️ info" };

function linkTo(f: Finding, linkBase: string | undefined): string {
  if (!f.source) return "";
  const text = code(where(f));
  if (!linkBase || isOutsideRepo(f.source.file)) return text;
  const path = f.source.file.split("/").map(encodeURIComponent).join("/");
  return `[${text}](${linkBase}${path}#L${f.source.range[0]})`;
}

function findingTable(findings: readonly Finding[], linkBase: string | undefined): string[] {
  const order = (f: Finding) => LEVELS.indexOf(f.level);
  const sorted = [...findings].sort((a, b) => order(a) - order(b) || a.code.localeCompare(b.code));
  const out = ["| Level | Rule | Where | Finding |", "| --- | --- | --- | --- |"];
  for (const f of sorted.slice(0, MAX_LISTED)) {
    out.push(
      `| ${LEVEL_MARK[f.level] ?? f.level} | ${code(f.code)} | ${linkTo(f, linkBase)} | ${cell(f.message)} |`,
    );
  }
  if (sorted.length > MAX_LISTED) {
    out.push("", `_…and ${sorted.length - MAX_LISTED} more; run \`daedalyze lint\` for all._`);
  }
  return out;
}

function levels(findings: readonly Finding[]): string {
  const n = (level: string) => findings.filter((f) => f.level === level).length;
  return `${n("error")} errors, ${n("warn")} warnings, ${n("info")} info`;
}

/** The report as GitHub-flavoured Markdown, for a pull request comment or a job summary. */
export function reportMarkdown(report: Report, options: { linkBase?: string } = {}): string {
  const out = [REPORT_MARKER, "### Daedalyze", ""];
  const delta = report.budget.delta;

  if (delta) {
    const against = /^[0-9a-f]{40}$/.test(delta.ref)
      ? code(delta.commit.slice(0, 10))
      : `${code(delta.ref)} (${code(delta.commit.slice(0, 10))})`;
    out.push(`**Context at session start** against ${against}`, "");
    const changed = delta.entries.filter((e) => e.delta !== 0 || e.lines.length > 0);
    if (changed.length === 0) {
      out.push(`No change in what any agent loads at start (${delta.entries.length} checked).`);
    } else {
      out.push("| Vendor | Agent | Base | Head | Change |", "| --- | --- | ---: | ---: | ---: |");
      for (const e of changed) {
        const base = e.base === null ? "new" : num(e.base);
        const head = e.head === null ? "gone" : num(e.head);
        const change = e.delta === 0 ? "0" : `**${signed(e.delta)}**`;
        out.push(`| ${e.vendor} | ${cell(e.agent ?? "main")} | ${base} | ${head} | ${change} |`);
      }
      out.push("", "<details><summary>What changed</summary>", "");
      for (const e of changed) {
        out.push(`**${e.vendor}, ${cell(e.agent ?? "main agent")}**`, "");
        for (const line of e.lines.slice(0, 15)) {
          const what = line.change === "changed" ? "" : ` (${line.change})`;
          out.push(`- ${code(signed(line.delta))} ${line.kind} ${code(line.name)}${what}`);
        }
        if (e.lines.length > 15) out.push(`- …and ${e.lines.length - 15} more`);
        out.push("");
      }
      out.push("</details>");
    }
  } else {
    out.push(
      "**Context at session start**",
      "",
      "| Vendor | Agent | Tokens |",
      "| --- | --- | ---: |",
    );
    for (const r of report.budget.reports) {
      const agent = r.report.at.phase === "session-start" ? r.report.at.agent : undefined;
      out.push(`| ${r.vendor} | ${cell(agent ?? "main")} | ${num(r.report.total)} |`);
    }
  }
  out.push("");

  const lintAll = [...report.lint.added, ...report.lint.kept];
  if (report.base) {
    out.push(
      `**Findings:** ${report.lint.added.length} new, ${report.lint.fixed.length} fixed, ${lintAll.length} in total (${levels(lintAll)})`,
    );
    if (report.lint.added.length > 0)
      out.push("", ...findingTable(report.lint.added, options.linkBase));
  } else {
    out.push(`**Findings:** ${lintAll.length} (${levels(lintAll)})`);
    if (lintAll.length > 0) out.push("", ...findingTable(lintAll, options.linkBase));
  }
  out.push("");

  if (report.drift.vendors.length >= 2) {
    const c = report.drift.counts;
    out.push(
      `**Vendor drift** (${report.drift.vendors.join(", ")}): ${c.diverged ?? 0} diverged, ${c.only ?? 0} in one vendor only, ${c.same ?? 0} same`,
    );
    const added = report.drift.findings.added;
    if (report.base && added.length > 0) {
      out.push("", `New drift: ${added.length}`, "", ...findingTable(added, options.linkBase));
    }
    out.push("");
  }

  if (report.failures.length > 0) out.push(`**Failed:** ${report.failures.join("; ")}.`, "");
  const method = report.budget.reports[0]?.report.counter;
  out.push(
    `<sub>Token counts are ${method?.method === "local" ? "a local estimate" : `from ${method?.id ?? "the counter"}`}. No model was called.</sub>`,
  );
  return `${out.join("\n")}\n`;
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
          linkBase?: string;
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
        io.stdout(
          options.format === "json"
            ? json(report)
            : reportMarkdown(report, options.linkBase ? { linkBase: options.linkBase } : {}),
        );
        onExit(report.failures.length > 0 ? EXIT.findings : EXIT.ok);
      },
    );
}
