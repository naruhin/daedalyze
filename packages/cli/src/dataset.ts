import { bindEvents } from "@daedalyze/engine";
import {
  type Dataset,
  gradeRun,
  graderLabel,
  loadDataset,
  type ModelFn,
  promptTurns,
  RULES_DIR,
  type RunScore,
  ruleCheckLookup,
  SCENARIOS_DIR,
  turnEvents,
  validateDataset,
} from "@daedalyze/runner";
import { builtinsByVendor, findSessions } from "@daedalyze/server";
import { defaultStoreFile, TraceStore } from "@daedalyze/store";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  pad,
  withCommon,
} from "./common.ts";
import { registerDatasetFileCommands } from "./dataset-files.ts";
import { registerDatasetGenerateCommand } from "./dataset-generate.ts";
import { loadHarness, UsageError } from "./harness.ts";

function validateText(dataset: Dataset): string {
  const out: string[] = [];
  for (const d of dataset.diagnostics) {
    const where = `${d.file}${d.line !== undefined ? `:${d.line}` : ""}`;
    out.push(`${d.level.padEnd(5)} ${where}  ${d.path ? `${d.path}: ` : ""}${d.message}`);
  }
  if (out.length > 0) out.push("");
  const byDataset = new Map<string, Dataset["scenarios"]>();
  for (const s of dataset.scenarios) {
    byDataset.set(s.dataset, [...(byDataset.get(s.dataset) ?? []), s]);
  }
  for (const [name, scenarios] of [...byDataset].sort(([a], [b]) => a.localeCompare(b, "en"))) {
    out.push(`${name}: ${scenarios.length} scenario${scenarios.length === 1 ? "" : "s"}`);
    for (const { scenario } of scenarios) {
      const graders = scenario.graders.map(graderLabel);
      const shown =
        graders.slice(0, 3).join("; ") + (graders.length > 3 ? `; +${graders.length - 3}` : "");
      out.push(`  ${scenario.name}  ×${scenario.runs}  ${shown}`);
    }
  }
  const errors = dataset.diagnostics.filter((d) => d.level === "error").length;
  const warnings = dataset.diagnostics.length - errors;
  const isScenario = (file: string) => file.startsWith(`${SCENARIOS_DIR}/`);
  const files = new Set([
    ...dataset.scenarios.map((s) => s.file),
    ...dataset.diagnostics.map((d) => d.file).filter(isScenario),
  ]).size;
  if (files === 0) out.push(`no scenarios in ${SCENARIOS_DIR}`);
  else
    out.push(
      `${files} scenario file${files === 1 ? "" : "s"}, ${dataset.scenarios.length} valid: ${errors} errors, ${warnings} warnings`,
    );
  if (dataset.mocks.size > 0) {
    const names = [...dataset.mocks.keys()].sort();
    out.push(`MCP mocks: ${names.join(", ")}`);
  }
  if (dataset.rules.size > 0) {
    const names = [...dataset.rules.keys()].sort();
    out.push(`rule checks in ${RULES_DIR}: ${names.join(", ")}`);
  }
  return `${out.join("\n")}\n`;
}

export function registerDatasetCommands(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  modelCall?: ModelFn,
): void {
  const dataset = root.command("dataset").description(`scenario datasets in ${SCENARIOS_DIR}`);
  registerDatasetFileCommands(dataset, io, onExit);
  registerDatasetGenerateCommand(dataset, io, onExit, modelCall);

  withCommon(
    dataset
      .command("validate")
      .description("check scenario files against the format and the harness of the repository"),
    ["text", "json"],
  )
    .option("--strict", "warnings also make the exit code 1")
    .action(async (path: string, options: CommonOptions & { strict?: boolean }) => {
      const harness = await loadHarness(harnessOptions(path, options));
      const result = await validateDataset({ root: harness.repo.root, ir: harness.ir });
      if (options.format === "json") {
        io.stdout(
          json({
            scenarios: result.scenarios.map(({ file, dataset, scenario }) => ({
              file,
              dataset,
              scenario,
            })),
            diagnostics: result.diagnostics,
          }),
        );
      } else {
        io.stdout(validateText(result));
      }
      const failing = result.diagnostics.some(
        (d) => d.level === "error" || (options.strict && d.level === "warn"),
      );
      onExit(failing ? EXIT.findings : EXIT.ok);
    });

  withCommon(
    dataset
      .command("grade")
      .description(
        "grade an imported session against the graders of a scenario, without running an agent",
      )
      .argument("<scenario>", "scenario name, or dataset/name"),
    ["text", "json"],
  )
    .requiredOption("--session <id>", "imported session id or its prefix")
    .option("--turn <n>", "only this prompt of the session (default: the whole session)")
    .addOption(new Option("--store <file>", "trace store database (default: in the user cache)"))
    .action(
      async (
        name: string,
        path: string,
        options: CommonOptions & { session: string; turn?: string; store?: string },
      ) => {
        const harness = await loadHarness(harnessOptions(path, options));
        const root = harness.repo.root;
        const { scenarios, rules } = await loadDataset(root);
        const matches = scenarios.filter(
          (s) => s.scenario.name === name || `${s.dataset}/${s.scenario.name}` === name,
        );
        if (matches.length === 0) {
          throw new UsageError(`no valid scenario ${name}; see daedalyze dataset validate`);
        }
        if (matches.length > 1) {
          throw new UsageError(
            `scenario ${name} is in several datasets: ${matches.map((s) => `${s.dataset}/${name}`).join(", ")}`,
          );
        }
        const { scenario } = matches[0] as (typeof matches)[number];

        const store = await TraceStore.open(options.store ?? defaultStoreFile());
        let session: ReturnType<typeof findSessions>[number] | undefined;
        let events: ReturnType<TraceStore["events"]> = [];
        try {
          session = findSessions(store, root, options.session)[0];
          if (session) events = store.events(session.vendor, session.sessionId);
        } finally {
          store.close();
        }
        if (!session) throw new UsageError(`no session ${options.session}`);
        const turns = promptTurns(events);
        let turn: number | undefined;
        if (options.turn !== undefined) {
          turn = Number(options.turn);
          if (!Number.isInteger(turn) || !turns.includes(turn)) {
            throw new UsageError(
              `session has no turn ${options.turn}; its turns: ${turns.join(", ") || "none"}`,
            );
          }
          events = turnEvents(events, turn);
        }
        const bound = bindEvents(harness.ir, events, { root, builtins: builtinsByVendor() });
        const score = gradeRun(scenario.graders, {
          events: bound.events,
          ir: harness.ir,
          root,
          ruleCheck: ruleCheckLookup(harness.ir, rules),
        });
        const notFor =
          scenario.vendors && !scenario.vendors.includes(session.vendor)
            ? `scenario is for ${scenario.vendors.join(", ")}, the session is ${session.vendor}`
            : undefined;

        if (options.format === "json") {
          io.stdout(
            json({
              scenario: scenario.name,
              session: { vendor: session.vendor, sessionId: session.sessionId },
              turn: turn ?? null,
              turns,
              ...(notFor ? { warning: notFor } : {}),
              ...score,
            }),
          );
        } else {
          io.stdout(gradeText(scenario.name, session, turn, turns, score, notFor));
        }
        onExit(score.failed > 0 ? EXIT.findings : EXIT.ok);
      },
    );
}

function gradeText(
  name: string,
  session: { vendor: string; sessionId: string },
  turn: number | undefined,
  turns: number[],
  score: RunScore,
  warning: string | undefined,
): string {
  const scope =
    turn === undefined
      ? `whole session, ${turns.length} prompt${turns.length === 1 ? "" : "s"}`
      : `turn ${turn}`;
  const out = [`${name} against ${session.vendor} session ${session.sessionId} (${scope})`];
  if (warning) out.push(`warning: ${warning}`);
  out.push("");
  const width = Math.min(48, Math.max(...score.results.map((r) => r.label.length)));
  for (const r of score.results) {
    const label = r.label.length > width ? `${r.label.slice(0, width - 1)}…` : r.label;
    const weight = r.weight === 1 ? "" : ` ×${r.weight}`;
    const computed = r.computed ? " (by load rules)" : "";
    out.push(`  ${pad(r.verdict, 8)} ${pad(label, width)}  ${r.detail}${computed}${weight}`);
  }
  out.push("");
  const decided = score.passed + score.failed;
  out.push(
    score.score === null
      ? "score: none of the graders could be decided"
      : `score ${score.score.toFixed(2)}: ${fmt(score.passed)} of ${fmt(decided)} passed${score.unknown > 0 ? `, ${fmt(score.unknown)} unknown` : ""}`,
  );
  if (score.unknown > 0) {
    out.push(
      "unknown: an imported log has no tool inputs, reply text or workspace; a run of the scenario has them",
    );
  }
  return `${out.join("\n")}\n`;
}

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));
