import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  type BudgetFinding,
  type ComponentCopy,
  type CopyAspect,
  type CopyComparison,
  compareCopies,
  componentCopies,
  type TokenCounter,
} from "@daedalyze/engine";
import { budgetReports, lintHarness } from "@daedalyze/server";
import { type Command, Option } from "commander";
import { EXIT, type IO, json, LEVELS, type Terminal } from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { count, kindName, Page, plural, program, vendorName } from "./page.ts";

/** `dz overview`: several repositories in one table, and the components whose copies differ. */

export interface OverviewVendor {
  id: string;
  /** Context of the main agent at session start; `null` for a custom source, which has no sessions. */
  tokens: number | null;
  /** Loaded components whose size is not known, such as tool schemas of MCP servers. */
  unknown: number;
}

interface Place {
  /** The directory, with its parent when two have the same name. */
  name: string;
  path: string;
}
export interface OverviewRepository extends Place {
  /** Empty when no harness is found. */
  vendors: OverviewVendor[];
  /** Of `lint` with the config of this repository. */
  findings: Record<(typeof LEVELS)[number], number>;
  /** Findings that an exception of its config accepts. */
  accepted: number;
  /** Budgets of its config that are crossed. */
  budgets: (BudgetFinding & { vendor: string })[];
}
export interface UnreadRepository extends Place {
  error: string;
}

export interface Overview {
  repositories: (OverviewRepository | UnreadRepository)[];
  /** `repository` of a place is an index of `repositories`. */
  components: CopyComparison;
}

type Row = Overview["repositories"][number];
const isUnread = (r: Row): r is UnreadRepository => "error" in r;
const isRead = (r: Row): r is OverviewRepository => !isUnread(r);

/** A shell of Windows leaves `C:\work\*` as it is: the directories in there, without hidden ones. */
function expand(path: string): string[] {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parent = dirname(trimmed);
  if (basename(trimmed) !== "*" || existsSync(trimmed) || !existsSync(parent)) return [path];
  const dirs = readdirSync(parent)
    .filter((name) => !name.startsWith("."))
    .map((name) => join(parent, name))
    .filter((dir) => statSync(dir, { throwIfNoEntry: false })?.isDirectory());
  if (dirs.length === 0) throw new UsageError(`no directories in ${resolve(parent)}`);
  return dirs;
}

function placesOf(paths: readonly string[]): Place[] {
  const found = new Map<string, string>();
  for (const path of paths.flatMap(expand)) {
    const dir = resolve(path);
    // The same repository twice would only be the same as itself.
    const real = existsSync(dir) ? realpathSync.native(dir) : dir;
    if (!found.has(real)) found.set(real, dir);
  }
  const dirs = [...found.values()];
  const nameOf = (dir: string) => basename(dir) || dir;
  return dirs.map((dir) => {
    const twice = dirs.filter((d) => nameOf(d) === nameOf(dir)).length > 1;
    return { path: dir, name: twice ? `${nameOf(dirname(dir))}/${nameOf(dir)}` : nameOf(dir) };
  });
}

async function readRepository(
  place: Place,
  counter: TokenCounter,
): Promise<{ row: OverviewRepository; copies: ComponentCopy[] }> {
  const harness = await loadHarness({ path: place.path });
  const { findings, accepted } = await lintHarness(harness);
  const reports = await budgetReports(harness, {}, counter);
  // Every tool that reads AGENTS.md is found where there is one; the repository is set up for fewer.
  const own = harness.parts.filter((part) => !part.borrowed);
  const vendors = (own.length > 0 ? own : harness.parts).flatMap((part) => part.ir.vendors);
  return {
    row: {
      ...place,
      vendors: vendors.map((id) => {
        const main = reports.find(
          ({ vendor, report: { at } }) =>
            vendor === id && !(at.phase === "session-start" && at.agent),
        );
        return {
          id,
          tokens: main?.report.total ?? null,
          unknown: main?.report.unknown.length ?? 0,
        };
      }),
      findings: Object.fromEntries(
        LEVELS.map((level) => [level, findings.filter((f) => f.level === level).length]),
      ) as OverviewRepository["findings"],
      accepted: accepted.length,
      budgets: reports.flatMap(({ vendor, report }) =>
        report.findings.map((finding) => ({ vendor, ...finding })),
      ),
    },
    copies: await componentCopies(harness.ir, harness.repo),
  };
}

export async function overviewOf(
  paths: readonly string[],
  counter: TokenCounter,
): Promise<Overview> {
  const repositories: Overview["repositories"] = [];
  const copies: ComponentCopy[][] = [];
  for (const place of placesOf(paths)) {
    try {
      const read = await readRepository(place, counter);
      repositories.push(read.row);
      copies.push(read.copies);
    } catch (error) {
      // A broken config or a file nobody may read: the others are still worth a look.
      repositories.push({ ...place, error: error instanceof Error ? error.message : `${error}` });
      copies.push([]);
    }
  }
  return { repositories, components: compareCopies(copies) };
}

// ---------- text ----------

const PLAIN: Terminal = { columns: 100, color: false };
const ASPECT: Record<CopyAspect, string> = {
  text: "text",
  files: "files next to it",
  settings: "settings",
};
const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";

function table(page: Page, rows: readonly OverviewRepository[]): void {
  const head = (text: string, right = false) => ({ text, tone: "dim" as const, right });
  const number = (n: number, tone: "error" | "warn" | "plain") => ({
    text: count(n),
    tone: n > 0 ? tone : ("dim" as const),
    right: true,
  });
  page.table([
    [
      { ...head("repository"), flex: true },
      head("tool"),
      head("at start", true),
      head("errors", true),
      head("warnings", true),
      head("info", true),
    ],
    ...rows.flatMap((row) => {
      const { error, warn, info } = row.findings;
      const levels = [number(error, "error"), number(warn, "warn"), number(info, "plain")];
      if (row.vendors.length === 0)
        return [
          [
            { text: row.name, tone: "bold" as const },
            head("no harness"),
            { text: "" },
            ...levels.map((level) => (level.text === "0" ? { text: "" } : level)),
          ],
        ];
      return row.vendors.map((vendor, i) => [
        { text: i === 0 ? row.name : "", tone: "bold" as const },
        { text: vendorName(vendor.id) },
        {
          text: vendor.tokens === null ? "-" : count(vendor.tokens),
          right: true,
        },
        ...(i === 0 ? levels : []),
      ]);
    }),
  ]);
}

export function overviewText(overview: Overview, terminal: Terminal = PLAIN): string {
  const { repositories, components } = overview;
  const page = new Page(terminal);
  const rows = repositories.filter(isRead);
  const unread = repositories.filter(isUnread);
  page.heading(
    `${count(repositories.length)} ${repositories.length === 1 ? "repository" : "repositories"}`,
  );
  if (rows.length > 0) table(page, rows);

  const crossed = rows.flatMap((row) => row.budgets.map((budget) => ({ row, budget })));
  if (crossed.length > 0) {
    page.heading("Crossed budgets");
    for (const { row, budget } of crossed)
      page.level(
        budget.level,
        `${row.name}, ${vendorName(budget.vendor)}${budget.agent ? `, agent ${budget.agent}` : ""}: ${count(budget.tokens)} tokens at start, over ${count(budget.threshold)}`,
      );
  }
  if (unread.length > 0) {
    page.heading("Not read");
    for (const { name, error } of unread) page.level("error", `${name}: ${error}`);
  }
  if (components.different.length > 0) {
    page.heading("Same name, different content");
    components.different.forEach(({ kind, name, what, variants }, i) => {
      if (i > 0) page.line();
      const aspects = what.map((aspect) => ASPECT[aspect]).join(", ");
      page.beside("", 0, `${kindName(kind)} ${name}: ${aspects}`, "bold");
      variants.forEach(({ places }, at) => {
        // Copies in the same place of their repositories share a line.
        for (const file of new Set(places.map((place) => place.file))) {
          const names = places
            .filter((place) => place.file === file)
            .map((place) => repositories[place.repository]?.name)
            .join(", ");
          page.beside(`  ${LETTERS[at] ?? at + 1}  `, 5, `${names}  (${file})`);
        }
      });
    });
  }

  const { shared, different } = components;
  const compared =
    shared === 0
      ? "No component is in several of these repositories under the same name."
      : `${plural(shared, "component")} with the same name in several repositories, ${count(different.length)} of them with different content.`;
  page.note(
    ...(rows.length > 1 ? [compared] : []),
    ...(different.length > 0
      ? ["Copies with the same letter are the same. Which one is right, the files do not say."]
      : []),
    ...(rows.some((row) => row.vendors.length > 0)
      ? [
          `At start: tokens of the main agent, a local estimate${rows.some((row) => row.vendors.some((v) => v.unknown > 0)) ? " without the tool schemas of MCP servers" : ""}. Details: ${program()} lint <path>, ${program()} budget <path>`,
        ]
      : []),
  );
  return page.text();
}

export function registerOverviewCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  counterFor: () => TokenCounter,
  saveCounter: (counter: TokenCounter) => Promise<void>,
): void {
  root
    .command("overview")
    .description(
      "several repositories in one table, and components of the same name that differ between them",
    )
    .argument("<paths...>", "directories of the repositories")
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(async (paths: string[], options: { format: string }) => {
      const counter = counterFor();
      const overview = await overviewOf(paths, counter);
      await saveCounter(counter);
      io.stdout(options.format === "json" ? json(overview) : overviewText(overview, io.terminal));
      onExit(overview.repositories.some(isUnread) ? EXIT.partial : EXIT.ok);
    });
}
