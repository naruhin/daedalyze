import { existsSync } from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { toPosix } from "@daedalyze/adapter-kit";
import { bindEvents } from "@daedalyze/engine";
import {
  acceptProposals,
  type Diagnostic,
  importScenarios,
  loadDataset,
  type PromptCandidate,
  type ProposalsFile,
  proposalsYaml,
  propose,
  scenarioPath,
  scenarioYaml,
  slugOf,
  validDatasetName,
  writeNew,
} from "@daedalyze/runner";
import { builtinsByVendor, minePrompts } from "@daedalyze/server";
import { type Command, Option } from "commander";
import { EXIT, type IO, json } from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";

/** Directory of proposal files, relative to the repository. */
export const PROPOSALS_DIR = ".daedalyze/proposals";

/**
 * The repository a proposals file belongs to: the directory that holds its
 * `.daedalyze/proposals/`; the current directory for a file elsewhere.
 */
export function proposalsRepo(file: string): string {
  const dir = dirname(resolve(file));
  const parent = dirname(dir);
  return basename(dir) === "proposals" && basename(parent) === ".daedalyze" ? dirname(parent) : ".";
}

const diagnosticLine = (d: Diagnostic) =>
  `${d.level.padEnd(5)} ${d.file}${d.line !== undefined ? `:${d.line}` : ""}  ${d.path ? `${d.path}: ` : ""}${d.message}`;

export function checkDataset(name: string): string {
  if (!validDatasetName(name)) {
    throw new UsageError(`dataset name ${name} is not a plain directory name`);
  }
  return name;
}

/** Names of the scenarios already in a dataset, and their prompts. */
export async function datasetState(root: string, dataset: string) {
  const { scenarios } = await loadDataset(root);
  return {
    taken: new Set(scenarios.filter((s) => s.dataset === dataset).map((s) => s.scenario.name)),
    prompts: scenarios.map((s) => s.scenario.prompt),
  };
}

/**
 * Writes a proposals file: `--out`, else `.daedalyze/proposals/<prefix>-<time>.yaml`.
 * The proposals directory keeps itself out of git. Returns the absolute path.
 */
export async function writeProposalsFile(
  root: string,
  prefix: string,
  out: string | undefined,
  file: ProposalsFile,
): Promise<string> {
  const stamp = file.created.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const named = (n: number) =>
    out
      ? resolve(out)
      : join(root, PROPOSALS_DIR, `${prefix}-${stamp}${n > 1 ? `-${n}` : ""}.yaml`);
  let target = named(1);
  // Two in one second: what a model wrote is paid for and must not get lost.
  for (let n = 2; !out && existsSync(target); n++) target = named(n);
  const text = proposalsYaml(file);
  const rel = toPosix(relative(root, target));
  if (rel.startsWith("..")) {
    await writeFile(target, text);
  } else if ((await writeNew(root, rel, text)) === "exists") {
    throw new UsageError(`${rel} exists; pass another --out`);
  }
  if (rel.startsWith(`${PROPOSALS_DIR}/`)) {
    // Drafts, and mined ones hold prompt text of past sessions: out of git unless someone decides otherwise.
    await writeNew(root, `${PROPOSALS_DIR}/.gitignore`, "*\n");
  }
  return target;
}

export function registerDatasetFileCommands(
  dataset: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  dataset
    .command("import")
    .description("add scenarios from a JSONL or CSV file")
    .argument("<file>", "a .jsonl file (one scenario per line) or a .csv file with a header row")
    .argument("[path]", "repository", ".")
    .option("--dataset <name>", "dataset to add to (default: the file name)")
    .option("--dry-run", "only validate, write nothing")
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        file: string,
        path: string,
        options: { dataset?: string; dryRun?: boolean; format: string },
      ) => {
        const harness = await loadHarness({ path });
        const root = harness.repo.root;
        const name = checkDataset(
          options.dataset ?? slugOf(basename(file).replace(/\.[^.]+$/, ""), 8),
        );
        let text: string;
        try {
          text = await readFile(resolve(file), "utf8");
        } catch (error) {
          throw new UsageError(`cannot read ${file}: ${(error as Error).message}`);
        }
        const { taken } = await datasetState(root, name);
        const shown = toPosix(relative(process.cwd(), resolve(file))) || basename(file);
        const result = importScenarios(shown, text, taken);
        const written: string[] = [];
        // All or nothing: a dataset half imported is harder to fix than a file.
        if (result.diagnostics.length === 0 && !options.dryRun) {
          for (const record of result.records) {
            const rel = scenarioPath(name, String(record.data.name));
            const comment = `Imported from ${basename(file)}, line ${record.line}.`;
            if ((await writeNew(root, rel, scenarioYaml(record.data, comment))) === "written") {
              written.push(rel);
            }
          }
        }
        if (options.format === "json") {
          io.stdout(
            json({
              dataset: name,
              records: result.records.length,
              written,
              diagnostics: result.diagnostics,
            }),
          );
        } else {
          const out = result.diagnostics.map(diagnosticLine);
          if (result.diagnostics.length > 0) {
            out.push(
              `${result.diagnostics.length} errors in ${result.records.length + result.diagnostics.length} records: nothing imported`,
            );
          } else if (options.dryRun) {
            out.push(
              `${result.records.length} valid scenarios for dataset ${name}; nothing written (dry run)`,
            );
          } else {
            out.push(...written.map((w) => `  ${w}`));
            out.push(`imported ${written.length} scenarios into dataset ${name}`);
          }
          io.stdout(`${out.join("\n")}\n`);
        }
        onExit(result.diagnostics.length > 0 ? EXIT.findings : EXIT.ok);
      },
    );

  dataset
    .command("mine")
    .description(
      "propose scenarios from prompts of past sessions; writes a proposals file to review",
    )
    .argument("[path]", "repository", ".")
    .option("--dataset <name>", "dataset accepted proposals go to", "mined")
    .addOption(
      new Option("--turns <which>", "first prompt of each session, or every prompt")
        .choices(["first", "all"])
        .default("first"),
    )
    .option("--min-chars <n>", "skip shorter prompts", "20")
    .option("--limit <n>", "at most n proposals, newest first", "50")
    .option("--vendor <id>", "only this vendor")
    .option("--from <path>", "a session log file or directory instead of the vendor's location")
    .option("--home <dir>", "home directory with the vendor logs (default: your home)")
    .option("--out <file>", `proposals file (default: ${PROPOSALS_DIR}/mined-<time>.yaml)`)
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        path: string,
        options: {
          dataset: string;
          turns: "first" | "all";
          minChars: string;
          limit: string;
          vendor?: string;
          from?: string;
          home?: string;
          out?: string;
          format: string;
        },
      ) => {
        const harness = await loadHarness({ path });
        const root = harness.repo.root;
        const name = checkDataset(options.dataset);
        const mined = await minePrompts(root, {
          ...(options.from ? { from: options.from } : {}),
          ...(options.home ? { home: options.home } : {}),
          ...(options.vendor ? { vendor: options.vendor } : {}),
        });
        const builtins = builtinsByVendor();
        const candidates: PromptCandidate[] = mined.prompts.map((p) => ({
          vendor: p.vendor,
          sessionId: p.sessionId,
          turn: p.turn,
          ts: p.ts,
          text: p.text,
          events: bindEvents(harness.ir, p.events, { root, builtins }).events,
        }));
        const { taken, prompts } = await datasetState(root, name);
        const summary = propose(candidates, {
          turns: options.turns,
          minChars: Number(options.minChars) || 0,
          limit: Number(options.limit) || 50,
          root,
          home: options.home ? resolve(options.home) : homedir(),
          existing: prompts,
          taken,
        });
        const now = new Date();
        let file: string | undefined;
        if (summary.proposals.length > 0) {
          file = await writeProposalsFile(root, "mined", options.out, {
            dataset: name,
            created: now.toISOString(),
            proposals: summary.proposals,
          });
        }
        const shownFile = file ? toPosix(relative(process.cwd(), file)) : null;
        if (options.format === "json") {
          // Names and counts only: the prompt text stays in the proposals file.
          io.stdout(
            json({
              sessions: mined.sessions,
              prompts: mined.prompts.length,
              file: shownFile,
              proposals: summary.proposals.map((p) => ({
                name: p.name,
                vendors: p.vendors,
                seen: p.seen,
                expect: p.expect.length,
                redacted: p.redacted,
              })),
              skipped: summary.skipped,
              failed: mined.failed,
            }),
          );
        } else {
          const s = summary.skipped;
          const out = [
            `${mined.prompts.length} prompts in ${mined.sessions} sessions: ${summary.proposals.length} proposals`,
            `skipped: ${s.later} later turns, ${s.short} short, ${s.duplicate} repeats, ${s.existing} already in the dataset${s.limit ? `, ${s.limit} over the limit` : ""}`,
          ];
          const redacted = summary.proposals.filter((p) => p.redacted.length > 0).length;
          if (redacted > 0)
            out.push(`text cut out of ${redacted} proposals (secrets, e-mails, paths)`);
          if (shownFile) {
            out.push(
              "",
              `written to ${shownFile}`,
              "review it, set accept: true on the ones to keep, then run:",
              `  daedalyze dataset accept ${shownFile}`,
            );
          }
          io.stdout(`${out.join("\n")}\n`);
          for (const f of mined.failed) io.stderr(`daedalyze: ${f.session}: ${f.error}\n`);
        }
        onExit(mined.failed.length > 0 ? EXIT.partial : EXIT.ok);
      },
    );

  dataset
    .command("accept")
    .description("move accepted proposals into the dataset as scenario files")
    .argument("<file>", "proposals file written by dataset mine or dataset generate")
    .argument("[path]", "repository (default: the one the proposals file lies in, else .)")
    .option("--all", "accept every proposal in the file")
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        file: string,
        path: string | undefined,
        options: { all?: boolean; format: string },
      ) => {
        const harness = await loadHarness({ path: path ?? proposalsRepo(file) });
        const root = harness.repo.root;
        const source = resolve(file);
        let text: string;
        try {
          text = await readFile(source, "utf8");
        } catch (error) {
          throw new UsageError(`cannot read ${file}: ${(error as Error).message}`);
        }
        let parsed: ReturnType<typeof acceptProposals>;
        try {
          parsed = acceptProposals(text, options.all === true);
        } catch (error) {
          throw new UsageError(`${file}: ${(error as Error).message}`);
        }
        const name = checkDataset(parsed.dataset);
        const { taken } = await datasetState(root, name);
        const written: string[] = [];
        const errors = [...parsed.errors];
        // Proposals that did not become files stay in the file, accept flag and all.
        const rest = { ...parsed.rest, proposals: [...parsed.rest.proposals] };
        for (const scenario of parsed.accepted) {
          const rel = scenarioPath(name, scenario.name);
          const text = scenarioYaml(scenario.data, scenario.comment);
          if (taken.has(scenario.name) || (await writeNew(root, rel, text)) === "exists") {
            errors.push({
              name: scenario.name,
              message: `${rel} already exists; rename the proposal`,
            });
            rest.proposals.push(scenario.proposal);
            continue;
          }
          written.push(rel);
        }
        if (rest.proposals.length === 0) await rm(source);
        else await writeFile(source, proposalsYaml(rest));
        if (options.format === "json") {
          io.stdout(json({ dataset: name, written, errors, remaining: rest.proposals.length }));
        } else {
          const out = written.map((w) => `  ${w}`);
          for (const e of errors) out.push(`error ${e.name}: ${e.message}`);
          out.push(
            `accepted ${written.length} into dataset ${name}; ${rest.proposals.length} proposals left${rest.proposals.length === 0 ? ", file removed" : ` in ${file}`}`,
          );
          if (written.length === 0 && errors.length === 0) {
            out.push("no proposal has accept: true (or pass --all)");
          }
          io.stdout(`${out.join("\n")}\n`);
        }
        onExit(errors.length > 0 ? EXIT.findings : EXIT.ok);
      },
    );
}
