import { homedir } from "node:os";
import { relative } from "node:path";
import { toPosix } from "@daedalyze/adapter-kit";
import { nodeText, SourceReader } from "@daedalyze/engine";
import {
  componentText,
  GENERATE_KINDS,
  type GenerateKind,
  type GenerateTarget,
  generateCases,
  generatedProposals,
  generationTargets,
  listFiles,
  type ModelFn,
  pickPaths,
  targetSlug,
} from "@daedalyze/runner";
import { type Command, Option } from "commander";
import { EXIT, type IO, json } from "./common.ts";
import { checkDataset, datasetState, writeProposalsFile } from "./dataset-files.ts";
import { type Harness, loadHarness, UsageError } from "./harness.ts";
import { confirm, resolveModel, usd } from "./model.ts";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

function countText(targets: readonly GenerateTarget[]): string {
  const by = (kind: GenerateKind) => targets.filter((t) => t.kind === kind).length;
  return GENERATE_KINDS.map((k) => [k, by(k)] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => plural(n, k))
    .join(", ");
}

/** What leaves the machine, by kind of the components asked for. */
export function sentText(targets: readonly GenerateTarget[], paths: number, total: number): string {
  const parts = ["names and descriptions of the project's skills and agents"];
  const kinds = GENERATE_KINDS.filter((kind) => targets.some((t) => t.kind === kind));
  if (kinds.length > 0) {
    const cut = kinds.some((kind) => kind !== "rule") ? " (known kinds of secrets cut out)" : "";
    parts.push(`the text of each ${new Intl.ListFormat("en").format(kinds)} asked for${cut}`);
  }
  if (paths > 0) {
    parts.push(
      `${paths}${total > paths ? ` of ${total}` : ""} file paths of the repository (no contents; --no-paths leaves them out)`,
    );
  }
  return parts.join(", ");
}

/** The targets with the text of their skill or agent, as it is sent to the model. */
export async function withText(
  harness: Harness,
  targets: readonly GenerateTarget[],
): Promise<GenerateTarget[]> {
  const reader = new SourceReader(harness.repo);
  const nodes = new Map(harness.ir.nodes.map((n) => [n.id, n]));
  return Promise.all(
    targets.map(async (t): Promise<GenerateTarget> => {
      const node = nodes.get(t.id);
      if (t.kind === "rule" || !node) return t;
      const text = componentText((await nodeText(node, "full", reader)) ?? "", {
        root: harness.repo.root,
        home: homedir(),
      });
      return text ? { ...t, text } : t;
    }),
  );
}

export function registerDatasetGenerateCommand(
  dataset: Command,
  io: IO,
  onExit: (code: number) => void,
  modelCall?: ModelFn,
): void {
  dataset
    .command("generate")
    .description(
      "have a model write positive and negative cases for skills, agents and rules; writes a proposals file to review",
    )
    .argument("[path]", "repository", ".")
    .addOption(
      new Option("--kind <kinds...>", "only these kinds of component").choices([...GENERATE_KINDS]),
    )
    .option("--component <names...>", "only these components (name or id)")
    .option("--vendor <id>", "only components of this vendor")
    .option("--positive <n>", "positive cases per component", "2")
    .option("--negative <n>", "negative cases per component", "1")
    .option("--limit <n>", "at most n components, one model call each", "20")
    .option("--dataset <name>", "dataset accepted proposals go to", "generated")
    .option("--model <id>", "model that writes the cases (default: the pinned one)")
    .option("--via <vendor>", "vendor CLI on this machine that answers", "claude-code")
    .option("--max-cost <usd>", "stop starting calls once they have cost this much", "2")
    .option("--parallel <n>", "calls at once", "2")
    .option("--no-paths", "do not send the paths of the repository's files")
    .option("--out <file>", "proposals file (default: .daedalyze/proposals/generated-<time>.yaml)")
    .option("--dry-run", "show what would be asked, call nothing")
    .option("--yes", "start without asking for confirmation")
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        path: string,
        options: {
          kind?: GenerateKind[];
          component?: string[];
          vendor?: string;
          positive: string;
          negative: string;
          limit: string;
          dataset: string;
          model?: string;
          via: string;
          maxCost: string;
          parallel: string;
          paths: boolean;
          out?: string;
          dryRun?: boolean;
          yes?: boolean;
          format: string;
        },
      ) => {
        const number = (value: string, name: string, min: number, max: number) => {
          const n = Number(value);
          if (!Number.isFinite(n) || n < min || n > max) {
            throw new UsageError(`--${name} must be a number from ${min} to ${max}`);
          }
          return n;
        };
        const positive = Math.floor(number(options.positive, "positive", 0, 5));
        const negative = Math.floor(number(options.negative, "negative", 0, 5));
        if (positive + negative === 0) throw new UsageError("ask for at least one case");
        const limit = Math.floor(number(options.limit, "limit", 1, 500));
        const maxCost = number(options.maxCost, "max-cost", 0, 1000);
        const parallel = Math.floor(number(options.parallel, "parallel", 1, 8));

        const harness = await loadHarness({ path });
        const root = harness.repo.root;
        const name = checkDataset(options.dataset);
        const all = generationTargets(harness.ir, {
          ...(options.kind ? { kinds: options.kind } : {}),
          ...(options.vendor ? { vendor: options.vendor } : {}),
          ...(options.component ? { names: options.component } : {}),
        });
        if (options.component) {
          const missing = options.component.filter(
            (c) => !all.some((t) => t.name === c || t.id === c),
          );
          if (missing.length > 0) {
            throw new UsageError(
              `no skill, agent or rule ${missing.join(", ")} in the project's harness`,
            );
          }
        }
        if (all.length === 0) {
          throw new UsageError(
            "no skills, agents or rules in the project's harness to write cases for",
          );
        }
        const targets = await withText(harness, all.slice(0, limit));
        const siblings = generationTargets(harness.ir, { kinds: ["skill", "agent"] });
        const model = resolveModel(options.via, options.model, modelCall);
        // The files the agent sees in its copy of the repository.
        const allFiles = options.paths ? await listFiles(root) : [];
        const files = pickPaths(allFiles);

        const plan = [
          `${plural(targets.length, "component")}: ${countText(targets)}`,
          ...(all.length > targets.length
            ? [`  ${all.length - targets.length} more left out by --limit ${limit}`]
            : []),
          `sends to ${model.pinned.model} through the ${model.command} CLI with your login: ${sentText(targets, files.length, allFiles.length)}`,
          `${plural(targets.length, "call")}, ${positive} positive and ${negative} negative cases each; stops starting calls at ${usd(maxCost)} (--max-cost)`,
        ];
        if (options.format === "text" || options.dryRun) io.stderr(`${plan.join("\n")}\n`);
        if (options.dryRun) {
          if (options.format === "json") {
            io.stdout(
              json({
                model: model.pinned.model,
                via: model.via,
                components: targets.map((t) => ({ id: t.id, kind: t.kind, vendors: t.vendors })),
                paths: files.length,
                leftOut: all.length - targets.length,
              }),
            );
          }
          onExit(EXIT.ok);
          return;
        }
        if (!options.yes && !(await confirm("generate? [y/N] "))) {
          throw new UsageError("not started: confirm with --yes, or answer y");
        }

        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        let result: Awaited<ReturnType<typeof generateCases>>;
        try {
          result = await generateCases(targets, siblings, model.pinned, {
            positive,
            negative,
            parallel,
            files,
            maxCostUsd: maxCost,
            signal: controller.signal,
            onTarget: (r, done, total) => {
              const what = r.error ? `failed: ${r.error}` : plural(r.cases.length, "case");
              const shown = r.target.kind === "rule" ? targetSlug(r.target) : r.target.name;
              io.stderr(
                `[${done}/${total}] ${r.target.kind} ${shown} (${r.target.vendors.join(", ")}): ${what} ${usd(r.costUsd)}\n`,
              );
            },
          });
        } finally {
          process.removeListener("SIGINT", stop);
        }
        const { taken } = await datasetState(root, name);
        const { proposals, dropped } = generatedProposals(result.results, {
          model: model.pinned.model,
          taken,
        });
        let file: string | undefined;
        if (proposals.length > 0) {
          file = await writeProposalsFile(root, "generated", options.out, {
            dataset: name,
            created: new Date().toISOString(),
            proposals,
          });
        }
        const shownFile = file ? toPosix(relative(process.cwd(), file)) : null;
        const failed = result.results.filter((r) => r.error);
        if (options.format === "json") {
          io.stdout(
            json({
              model: model.pinned.model,
              file: shownFile,
              costUsd: result.costUsd,
              proposals: proposals.map((p) => ({
                name: p.name,
                component: p.generated.component,
                polarity: p.generated.polarity,
              })),
              failed: failed.map((r) => ({ component: r.target.id, error: r.error })),
              skipped: result.skipped.map((t) => t.id),
              dropped,
              ...(result.stopped ? { stopped: result.stopped } : {}),
            }),
          );
        } else {
          const out = [
            "",
            `${plural(proposals.length, "proposal")} from ${plural(result.results.length - failed.length, "component")}; cost ${usd(result.costUsd)}`,
          ];
          if (failed.length > 0) out.push(`${failed.length} calls failed`);
          if (dropped > 0) out.push(`${plural(dropped, "case")} without a criterion dropped`);
          if (result.stopped) {
            out.push(`partial: ${result.stopped}; ${result.skipped.length} components not asked`);
          }
          if (shownFile) {
            out.push(
              "",
              `written to ${shownFile}`,
              "review it, set accept: true on the ones to keep, then run:",
              `  daedalyze dataset accept ${shownFile}`,
            );
          }
          io.stdout(`${out.join("\n")}\n`);
        }
        onExit(failed.length > 0 || result.stopped ? EXIT.partial : EXIT.ok);
      },
    );
}
