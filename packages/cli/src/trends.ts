import type { TrendShare, TrendValue } from "@daedalyze/engine";
import {
  compareCommit,
  DEFAULT_WEEKS,
  MAX_WEEKS,
  TREND_ORDER,
  TREND_TEXT,
  type TrendsCompareResult,
  type TrendsResult,
  trendChange,
  trendNumber,
  trendsOf,
  type VendorTrends,
} from "@daedalyze/server";
import { defaultStoreFile, TraceStore } from "@daedalyze/store";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  type Terminal,
  withCommon,
} from "./common.ts";
import { git } from "./git.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { count, Page, plural, program, vendorName } from "./page.ts";

/** `dz trends`: weeks of past sessions, and the sessions around a commit that changed the harness. */

const PLAIN: Terminal = { columns: 100, color: false };
/** The local date: weeks are counted in local time too. */
function dayText(iso: string): string {
  const at = new Date(iso);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

const short = (sha: string): string => sha.slice(0, 7);

const HISTORY: Partial<Record<TrendsResult["history"], string>> = {
  none: "No git history here, so no commits to compare around.",
  failed: "Git could not read the history, so the commits that changed the harness are missing.",
  cut: "This is a shallow clone: older commits are not here and are missing below.",
};

function vendorWeeks(page: Page, trends: TrendsResult, vendor: VendorTrends): void {
  page.heading(vendorName(vendor.vendor));
  if (vendor.sessions === 0) {
    page.beside("", 0, `No imported sessions in these ${plural(trends.weeks.length, "week")}.`);
    return;
  }
  const first = vendor.weeks.findIndex((week) => week.sessions > 0);
  page.table([
    [
      { text: "week from", tone: "dim" as const },
      { text: "sessions", tone: "dim" as const, right: true },
      ...TREND_ORDER.map((metric) => ({
        text: TREND_TEXT[metric].short,
        tone: "dim" as const,
        right: true,
      })),
    ],
    ...vendor.weeks.slice(first).map((week, i) => {
      const tone = week.few ? ("dim" as const) : ("plain" as const);
      return [
        { text: dayText(trends.weeks[first + i]?.from ?? "") },
        { text: `${week.few ? "few " : ""}${week.sessions}`, tone, right: true },
        ...TREND_ORDER.map((metric) => ({
          text: trendNumber(metric, week.values[metric].value),
          tone,
          right: true,
        })),
      ];
    }),
  ]);
  if (vendor.commits.length === 0) return;
  page.line();
  page.line("Commits that changed its harness, with the sessions before and after to compare:");
  page.line();
  page.table(
    vendor.commits.map((commit) => [
      { text: dayText(commit.at) },
      { text: short(commit.sha), tone: "bold" as const },
      { text: commit.title, flex: true },
      { text: plural(commit.fileCount, "file"), tone: "dim" as const, right: true },
      { text: `${commit.before} | ${commit.after}`, tone: "dim" as const, right: true },
    ]),
  );
}

export function trendsText(trends: TrendsResult, terminal: Terminal = PLAIN): string {
  const page = new Page(terminal);
  if (trends.vendors.length === 0) {
    page.beside("", 0, `No imported sessions of this repository: run ${program()} trace import`);
  }
  for (const vendor of trends.vendors) vendorWeeks(page, trends, vendor);
  page.line();
  const notes = [
    trends.vendors.some((v) => v.sessions > 0)
      ? "At start: context of the first model call, median of the sessions. Failed and denied: of all tool calls. The others: per session."
      : undefined,
    trends.vendors.some((v) => v.weeks.some((week) => week.few))
      ? `few: under ${trends.fewSessions} sessions, one of them can move the values.`
      : undefined,
    trends.vendors.length > 0 ? HISTORY[trends.history] : undefined,
    trends.withoutLogs.length > 0
      ? `Sessions of ${trends.withoutLogs.map(vendorName).join(", ")} are not read.`
      : undefined,
    trends.vendors.some((v) => v.commits.length > 0)
      ? `Compare around a commit: ${program()} trends --commit <commit>`
      : undefined,
  ];
  for (const note of notes) if (note) page.beside("", 0, note, "dim");
  return page.text();
}

const sharesText = (shares: readonly TrendShare[]): string =>
  shares.length > 0 ? shares.map((s) => `${s.name} (${s.sessions})`).join(", ") : "not known";

function comparison(page: Page, result: TrendsCompareResult): void {
  const { before, after } = result;
  page.heading(vendorName(result.vendor));
  if (before.sessions === 0 || after.sessions === 0) {
    const missing = before.sessions === 0 ? "before" : "after";
    page.beside("", 0, `Nothing to compare: no imported sessions ${missing} this commit.`);
    return;
  }
  const head = (text: string, right = true) => ({ text, tone: "dim" as const, right });
  page.table([
    [head("", false), head("before"), head("after"), head("change")],
    [
      { text: "Sessions" },
      ...[before, after].map((side) => ({
        text: `${side.few ? "few " : ""}${side.sessions}`,
        right: true,
      })),
      { text: "" },
    ],
    ...TREND_ORDER.map((metric) => {
      const [b, a] = [before.values[metric], after.values[metric]];
      return [
        { text: TREND_TEXT[metric].name },
        { text: trendNumber(metric, b.value), right: true },
        { text: trendNumber(metric, a.value), right: true },
        { text: trendChange(metric, b, a), tone: "bold" as const, right: true },
      ];
    }),
  ]);
  page.line();
  const range = ({ low, high }: TrendValue) =>
    low === undefined || high === undefined ? "not known" : `${count(low)} to ${count(high)}`;
  page.beside(
    "",
    0,
    `Half of the sessions started with ${range(before.values.context)} tokens before, ${range(after.values.context)} after.`,
  );
  page.line();
  page.line("This shows what differs after the commit, not why. Also different or worth a look:");
  const notes = [
    ...(result.alsoChanged.includes("model")
      ? [`the model: ${sharesText(before.models)} before, ${sharesText(after.models)} after`]
      : []),
    ...(result.alsoChanged.includes("version")
      ? [
          `the version of ${vendorName(result.vendor)}: ${sharesText(before.versions)} before, ${sharesText(after.versions)} after`,
        ]
      : []),
    ...(result.others.length > 0
      ? [
          `${plural(result.others.length, "other commit")} to the harness between these sessions: ${result.others.map((c) => short(c.sha)).join(", ")}`,
        ]
      : []),
    ...(result.across > 0
      ? [`${plural(result.across, "session")} ran while the commit was made, left out`]
      : []),
    ...(before.few || after.few ? ["few sessions: one of them can move the values"] : []),
    "the tasks: other work gives other numbers",
  ];
  for (const note of notes) page.beside("- ", 2, note);
}

export function compareText(
  results: readonly TrendsCompareResult[],
  terminal: Terminal = PLAIN,
): string {
  const page = new Page(terminal);
  const commit = results[0]?.commit;
  if (commit) {
    page.line();
    page.beside(
      `${page.paint("bold", short(commit.sha))} `,
      8,
      `${commit.title} (${dayText(commit.at)})`,
    );
  }
  for (const result of results) {
    comparison(page, result);
    const { files, fileCount } = result.commit;
    page.line();
    page.beside(
      "",
      0,
      fileCount > 0
        ? `Harness files it changed: ${files
            .slice(0, 10)
            .map((f) => f.file)
            .join(", ")}${fileCount > 10 ? ` and ${fileCount - 10} more` : ""}`
        : "It changed no harness files of this vendor.",
      "dim",
    );
  }
  return page.text();
}

export function registerTrendsCommand(root: Command, io: IO, onExit: (code: number) => void): void {
  withCommon(
    root
      .command("trends")
      .description(
        "past sessions week by week, and before and after a commit that changed the harness (imported logs)",
      ),
    ["text", "json"],
  )
    .option("--vendor <id>", "only this vendor")
    .option("--weeks <n>", `weeks up to now, at most ${MAX_WEEKS}`, String(DEFAULT_WEEKS))
    .option("--commit <ref>", "compare the sessions before and after this commit instead")
    .addOption(new Option("--store <file>", "trace store database (default: in the user cache)"))
    .action(
      async (
        path: string,
        options: CommonOptions & {
          vendor?: string;
          weeks: string;
          commit?: string;
          store?: string;
        },
      ) => {
        const weeks = Number(options.weeks);
        if (!Number.isInteger(weeks) || weeks < 1 || weeks > MAX_WEEKS)
          throw new UsageError(`--weeks must be a whole number from 1 to ${MAX_WEEKS}`);
        const harness = await loadHarness(harnessOptions(path, options));
        const store = await TraceStore.open(options.store ?? defaultStoreFile());
        try {
          if (options.commit === undefined) {
            const trends = await trendsOf(harness, store, {
              weeks,
              ...(options.vendor ? { vendor: options.vendor } : {}),
            });
            io.stdout(options.format === "json" ? json(trends) : trendsText(trends, io.terminal));
          } else {
            const { root: dir } = harness.repo;
            const ref = `${options.commit}^{commit}`;
            const commit = (
              await git(dir, ["rev-parse", "--verify", "--quiet", "--end-of-options", ref]).catch(
                () => "",
              )
            ).trim();
            if (!commit) throw new UsageError(`unknown git commit: ${options.commit}`);
            const vendors = new Set(
              store
                .sessions({ under: dir })
                .map((s) => s.vendor)
                .filter((v) => !options.vendor || v === options.vendor),
            );
            if (vendors.size === 0)
              throw new UsageError(
                `no imported sessions${options.vendor ? ` of ${options.vendor}` : ""} for this repository: run ${program()} trace import`,
              );
            const cache = new Map();
            const results: TrendsCompareResult[] = [];
            for (const vendor of [...vendors].sort())
              results.push(await compareCommit(harness, store, { vendor, commit }, { cache }));
            io.stdout(
              options.format === "json"
                ? json({ comparisons: results })
                : compareText(results, io.terminal),
            );
          }
        } finally {
          store.close();
        }
        onExit(EXIT.ok);
      },
    );
}
