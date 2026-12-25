/**
 * Ends the action: says in the log what the check found, marks the lines of
 * new findings in the files of the pull request, and sets the exit code.
 *
 *   node dist/result.mjs <report.json>
 *
 * Environment: CODE (exit code of `daedalyze report`), ANNOTATE (`true` when
 * code scanning did not take the findings), INPUT_PATH.
 */
import { readFileSync } from "node:fs";

interface Finding {
  code: string;
  level: string;
  message: string;
  recommendation?: string;
  source?: { file: string; range: [number, number] };
}

/** The part of `daedalyze report --json` that is read here. */
export interface ReportJson {
  base: { commit: string } | null;
  budget: {
    delta: { entries: { vendor: string; agent: string | null; delta: number }[] } | null;
  };
  lint: { added: Finding[]; fixed: Finding[]; kept: Finding[] };
  drift: { findings: { added: Finding[]; fixed: Finding[] } };
  failures: string[];
}

const COMMAND: Record<string, string> = { error: "error", warn: "warning", info: "notice" };
/** GitHub shows ten annotations of a kind per step. */
const MAX_PER_LEVEL = 10;

/** Text of a workflow command; a line break in it would start a new one. */
const data = (text: string) =>
  text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const property = (text: string) => data(text).replace(/:/g, "%3A").replace(/,/g, "%2C");
/** Text for a line of the log, which must not hold a command of its own. */
const plain = (text: string) => text.replace(/[\r\n]+/g, " ").replace(/::/g, ": :");

/** One workflow command per new finding with a place in the repository. */
export function annotations(report: ReportJson, path = "."): string[] {
  const prefix = path.replace(/^\.(?:\/|$)/, "").replace(/\/+$/, "");
  const used = new Map<string, number>();
  return [...report.lint.added, ...report.drift.findings.added].flatMap((f) => {
    const command = COMMAND[f.level];
    if (!command || !f.source || /^(?:~\/|managed:)/.test(f.source.file)) return [];
    const n = (used.get(command) ?? 0) + 1;
    used.set(command, n);
    if (n > MAX_PER_LEVEL) return [];
    const file = property(prefix ? `${prefix}/${f.source.file}` : f.source.file);
    const advice = f.recommendation ? `\n${f.recommendation}` : "";
    return [
      `::${command} file=${file},line=${f.source.range[0]},title=${property(`Daedalyze: ${f.code}`)}::${data(f.message + advice)}`,
    ];
  });
}

/** What the log says at the end, the most important line last. */
export function resultLines(report: ReportJson): string[] {
  const out: string[] = [];
  for (const e of report.budget.delta?.entries ?? [])
    if (e.agent === null && e.delta !== 0)
      out.push(
        `${plain(e.vendor)}: ${e.delta > 0 ? "+" : ""}${e.delta.toLocaleString("en-US")} tokens at session start`,
      );
  const added = report.lint.added.length + report.drift.findings.added.length;
  const fixed = report.lint.fixed.length + report.drift.findings.fixed.length;
  out.push(
    report.base
      ? `findings: ${added} new, ${fixed} fixed`
      : `findings: ${report.lint.kept.length}; nothing to compare with`,
  );
  return out;
}

export function finish(
  code: number,
  report: ReportJson | undefined,
  options: { annotate: boolean; path?: string | undefined },
): { lines: string[]; exit: number } {
  if (!report || (code !== 0 && code !== 1)) {
    return {
      lines: [
        `::error title=Daedalyze::could not analyse the repository (exit ${code}); the Report step has the message`,
      ],
      exit: code === 0 || Number.isNaN(code) ? 3 : code,
    };
  }
  const lines = [
    ...(options.annotate ? annotations(report, options.path) : []),
    ...resultLines(report),
  ];
  if (code === 0) return { lines: [...lines, "Daedalyze: passed"], exit: 0 };
  const why = report.failures.join("; ") || "the harness check failed";
  return {
    lines: [...lines, `::error title=Daedalyze::${data(why)}; the report is in the job summary`],
    exit: 1,
  };
}

function main(): number {
  let report: ReportJson | undefined;
  try {
    report = JSON.parse(readFileSync(process.argv[2] ?? "", "utf8")) as ReportJson;
  } catch {
    // Without a report the exit code says enough.
  }
  const { CODE, ANNOTATE, INPUT_PATH } = process.env;
  const { lines, exit } = finish(Number(CODE || Number.NaN), report, {
    annotate: ANNOTATE === "true",
    path: INPUT_PATH,
  });
  for (const line of lines) console.log(line);
  return exit;
}

// Run only as the bundled entry point, not when a test imports the module.
if (process.argv[1] && /result\.m?js$/.test(process.argv[1])) process.exitCode = main();
