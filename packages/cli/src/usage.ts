import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  exportUsage,
  FEW_EXPORTS,
  mergeUsage,
  parseUsage,
  type UsageBasis,
  type UsageExport,
  type UsageFile,
  UsageFileError,
  usageBasis,
  usageText,
} from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import { coverageReport, exportsText, repositorySessions, visible } from "@daedalyze/server";
import { defaultStoreFile, TraceStore } from "@daedalyze/store";
import type { Command } from "commander";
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
import { confirm } from "./model.ts";
import { repoNotes } from "./repo-notes.ts";

/** Counts of use of a whole team: `usage export`, `usage merge`, and `--usage` of other commands. */

/** Where the merged file is meant to be, so that it can be committed. */
const MERGED_FILE = ".daedalyze/usage.json";

function readUsage(file: string): UsageFile {
  try {
    return parseUsage(readFileSync(file, "utf8"));
  } catch (error) {
    throw new UsageError(`${file}: ${(error as Error).message}`);
  }
}

/** The file of `--usage <file>`. */
export function usageOption(file: string): UsageFile {
  const usage = readUsage(file);
  if (Object.keys(usage.vendors).length === 0)
    throw new UsageError(`${file}: it has no sessions, so it says nothing of use`);
  return usage;
}

const sessionsText = (n: number): string => `${n} session${n === 1 ? "" : "s"}`;

/** What the numbers rest on, in one line. */
export const basisText = ({ exports, sessions, from, to }: UsageBasis): string =>
  `${sessionsText(sessions)} of ${exportsText(exports)}${from && to ? `, ${from} .. ${to}` : ""}`;

/** Undefined with enough exports. */
export const fewText = ({ exports }: UsageBasis): string | undefined =>
  exports < FEW_EXPORTS
    ? `only ${exportsText(exports)}: this says little about a team, and it is easy to guess whose work it shows`
    : undefined;

/** Ids of components, for a list of those that a usage file and the harness do not share. */
export function idsText(ids: readonly string[], shown = 10): string {
  const rest = ids.length - shown;
  return `${ids.slice(0, shown).map(visible).join(", ")}${rest > 0 ? `, ${rest} more` : ""}`;
}

function countsText(file: UsageFile, nodes: ReadonlyMap<string, IRNode>): string {
  const out = Object.entries(file.vendors).map(
    ([vendor, { sessions, from, to }]) => `${vendor}: ${sessionsText(sessions)}, ${from} .. ${to}`,
  );
  const name = (id: string): string => {
    const node = nodes.get(id);
    return node ? `${node.vendor} ${node.kind} ${hookLabel(node, node.name)}` : id;
  };
  const names = file.components.map(({ id }) => name(id));
  const width = Math.min(80, Math.max("component".length, ...names.map((n) => n.length)));
  out.push("", `${pad("component", width)} ${padStart("sessions", 8)} ${padStart("uses", 6)}`);
  file.components.forEach((c, i) => {
    const text = names[i] ?? "";
    const short = text.length > width ? `${text.slice(0, width - 1)}…` : text;
    const least = c.partial ? "≥" : "";
    const known = c.observable !== false || c.uses > 0;
    const cell = (n: number, room: number) => padStart(known ? `${least}${n}` : "n/a", room);
    out.push(`${pad(short, width)} ${cell(c.sessions, 8)} ${cell(c.uses, 6)}`);
  });
  return visible(out.join("\n"));
}

/** Nothing but a file of the same kind is written over. */
function checkTarget(out: string, kind: UsageFile["kind"]): void {
  if (!existsSync(out)) return;
  let known: UsageFile["kind"] | undefined;
  try {
    known = parseUsage(readFileSync(out, "utf8")).kind;
  } catch (error) {
    if (!(error instanceof UsageFileError)) throw new UsageError((error as Error).message);
  }
  if (known === kind) return;
  const what = known === "merged" ? "a merged file" : known ? "an export" : "another file";
  throw new UsageError(`${out} is ${what} already; choose another name`);
}

function write(out: string, file: UsageFile): void {
  mkdirSync(dirname(resolve(out)), { recursive: true });
  writeFileSync(out, usageText(file));
}

/** The exports in files and directories; in a directory other files are passed over. */
function exportsIn(paths: readonly string[], io: IO): { name: string; file: UsageExport }[] {
  const found: { name: string; file: UsageExport }[] = [];
  const merged = `is a merged file: it no longer tells whose sessions it has, so they could count twice. Merge the exports of everyone`;
  for (const path of paths) {
    if (!existsSync(path)) throw new UsageError(`${path}: no such file or directory`);
    if (!statSync(path).isDirectory()) {
      const file = readUsage(path);
      if (file.kind === "merged") throw new UsageError(`${path} ${merged}`);
      found.push({ name: path, file });
      continue;
    }
    for (const entry of readdirSync(path).sort()) {
      if (!entry.endsWith(".json")) continue;
      const name = join(path, entry);
      let file: UsageFile;
      try {
        file = parseUsage(readFileSync(name, "utf8"));
      } catch (error) {
        io.stderr(`passed over ${name}: ${(error as Error).message}\n`);
        continue;
      }
      if (file.kind === "merged") io.stderr(`passed over ${name}: it is a merged file\n`);
      else found.push({ name, file });
    }
  }
  return found;
}

function sinceDay(text: string | undefined): string | undefined {
  if (text === undefined) return undefined;
  const time = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
  // "2026-02-31" would be read as a day in March.
  if (Number.isNaN(time) || new Date(time).toISOString().slice(0, 10) !== text)
    throw new UsageError("--since takes a day such as 2026-11-01");
  return text;
}

export function registerUsageCommands(root: Command, io: IO, onExit: (code: number) => void): void {
  const usage = root
    .command("usage")
    .description("counts of use of a whole team: each one exports theirs, one merges them");

  withCommon(
    usage
      .command("export")
      .description(
        "show how often the imported sessions used each component of the repository, and write the counts to a file",
      ),
    ["text", "json"],
  )
    .option("--since <day>", "only sessions that started on this day or later, e.g. 2026-11-01")
    .option("--out <file>", "write the counts to this file, once you confirm")
    .option("--yes", "write without asking")
    .option("--store <file>", "session store (default: the user cache directory)")
    .action(
      async (
        path: string,
        options: CommonOptions & { since?: string; out?: string; yes?: boolean; store?: string },
      ) => {
        const since = sinceDay(options.since);
        if (options.out) checkTarget(options.out, "export");
        const harness = await loadHarness(harnessOptions(path, options));
        const { root: repo } = harness.repo;
        const store = await TraceStore.open(options.store ?? defaultStoreFile());
        const sessions = (() => {
          try {
            return repositorySessions(store, repo).filter(({ events }) => {
              const start = events.reduce((min, e) => (e.ts < min ? e.ts : min), "9999");
              return events.length > 0 && (since === undefined || start >= since);
            });
          } finally {
            store.close();
          }
        })();
        const ids = repoNotes("usage-ids.json");
        const id = ids.get(repo) ?? randomUUID();
        const report = coverageReport(harness, sessions);
        const { file, leftOut } = exportUsage(report, sessions, {
          id,
          createdAt: new Date().toISOString(),
        });
        const unknown = report.unbound.length;
        const asJson = options.format === "json";
        if (Object.keys(file.vendors).length === 0)
          throw new UsageError(
            `no imported session${since ? ` since ${since}` : ""} used a tool that this repository is set up for: run \`daedalyze trace import\` first`,
          );
        if (asJson) io.stdout(json({ usage: file, leftOut, notInConfig: unknown }));
        else {
          const lines = [countsText(file, new Map(harness.ir.nodes.map((n) => [n.id, n]))), ""];
          if (leftOut > 0)
            lines.push(
              `left out: ${leftOut} component${leftOut === 1 ? "" : "s"} that ${leftOut === 1 ? "is" : "are"} not in the repository for everyone (your own, local or from a plugin)`,
            );
          if (unknown > 0)
            lines.push(
              `left out: ${unknown} name${unknown === 1 ? "" : "s"} that the sessions used and the config does not have`,
            );
          lines.push(
            "The file has these counts, the ids of the components, a random id for this repository on this machine, and the time of the export.",
            "It has no prompts, commands or session ids, and no name of you or the machine.",
            `It describes the work of one person: pass it on to be merged, and commit only the merged file.`,
          );
          io.stdout(`${lines.join("\n")}\n`);
        }
        if (!options.out) {
          io.stderr("nothing was written: --out <file> writes it\n");
          onExit(EXIT.ok);
          return;
        }
        if (!options.yes && (asJson || !(await confirm(`write ${options.out}? [y/N] `))))
          throw new UsageError("nothing was written: answer y, or confirm with --yes");
        // Without the same id the next export of these sessions would count a second time.
        if (ids.get(repo) !== id) ids.set(repo, id);
        write(options.out, file);
        io.stderr(`written: ${options.out}\n`);
        onExit(EXIT.ok);
      },
    );

  usage
    .command("merge")
    .description("add up the exports of several people, of each one only the newest")
    .argument("<files...>", "exports, or directories with exports")
    .requiredOption("--out <file>", `the merged file, e.g. ${MERGED_FILE}`)
    .action((paths: string[], options: { out: string }) => {
      checkTarget(options.out, "merged");
      const found = exportsIn(paths, io);
      if (found.length === 0) throw new UsageError("there is no export in these places");
      const { file, replaced } = mergeUsage(found.map((f) => f.file));
      for (const i of replaced)
        io.stderr(
          `not counted: ${found[i]?.name} has the same id as another export here, which is as new or newer\n`,
        );
      write(options.out, file);
      const basis = usageBasis(file);
      const few = fewText(basis);
      io.stdout(
        [
          `${options.out}: ${basisText(basis)}, ${file.components.length} components`,
          ...Object.entries(file.vendors).map(
            ([vendor, v]) =>
              `  ${visible(vendor)}: ${sessionsText(v.sessions)}, ${v.from} .. ${v.to}`,
          ),
          ...(few ? [few] : []),
          `use it with --usage ${options.out} in coverage, optimize and report`,
          "",
        ].join("\n"),
      );
      onExit(EXIT.ok);
    });
}
