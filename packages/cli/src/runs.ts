import { compareBatches, type RepeatSide, sharesScenarios } from "@daedalyze/runner";
import { type BatchSummary, defaultRunStoreFile, RunStore } from "@daedalyze/store";
import { type Command, Option } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  type IO,
  json,
  pad,
  padStart,
  withCommon,
} from "./common.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { spentShort } from "./model.ts";

const day = (ts: string) => ts.replace("T", " ").slice(0, 16);
const short = (id: string) => id.slice(0, 8);
const score = (n: number | null | undefined) => (n == null ? "-" : n.toFixed(2));
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "-" : "±"}${Math.abs(n).toFixed(2)}`;

function sideText(s: RepeatSide | null): string {
  if (!s) return "not run";
  if (s.score === null) return `- (${s.runs} run${s.runs === 1 ? "" : "s"})`;
  const range = s.scored > 1 && s.min !== s.max ? ` ${score(s.min)}–${score(s.max)}` : "";
  return `${score(s.score)}${range} ×${s.scored}`;
}

function ablated(b: BatchSummary): string {
  if (Array.isArray(b.options.optimize)) return `check of a plan of ${b.options.optimize.length}`;
  if (Array.isArray(b.options.models)) return `on ${b.options.models.join(", ")}`;
  const { base } = b.options as { base?: { ref?: unknown } };
  if (base) return `compared with ${base.ref}`;
  const list = b.options.ablate;
  return Array.isArray(list) && list.length > 0 ? `ablation of ${list.length}` : "";
}

async function openStore(options: { runStore?: string }): Promise<RunStore> {
  return RunStore.open(options.runStore ?? defaultRunStoreFile());
}

/** A batch by id or by a unique prefix of it (at least 4 characters). */
function pick(batches: BatchSummary[], id: string): BatchSummary {
  if (id.length < 4)
    throw new UsageError(`batch id ${id} is too short; give at least 4 characters`);
  const found = batches.filter((b) => b.batchId.startsWith(id));
  if (found.length === 0) throw new UsageError(`no batch ${id} for this repository`);
  if (found.length > 1) throw new UsageError(`batch id ${id} is ambiguous; give more characters`);
  return found[0] as BatchSummary;
}

export function registerRunsCommands(root: Command, io: IO, onExit: (code: number) => void): void {
  const runs = root.command("runs").description("stored batches of scenario runs");
  const store = () =>
    new Option("--run-store <file>", "run results database (default: in the user data directory)");

  withCommon(
    runs
      .command("list", { isDefault: true })
      .description("batches of the repository, newest first"),
    ["text", "json"],
  )
    .option("--limit <n>", "at most this many batches", "20")
    .addOption(store())
    .action(async (path: string, options: CommonOptions & { limit: string; runStore?: string }) => {
      const limit = Number(options.limit);
      if (!Number.isInteger(limit) || limit < 1) {
        throw new UsageError("--limit must be a whole number from 1");
      }
      const harness = await loadHarness(harnessOptions(path, options));
      const db = await openStore(options);
      let batches: BatchSummary[];
      try {
        batches = db.batches(harness.repo.root, limit);
      } finally {
        db.close();
      }
      if (options.format === "json") {
        io.stdout(json({ batches }));
      } else if (batches.length === 0) {
        io.stdout("no runs stored for this repository; see daedalyze run --dry-run\n");
      } else {
        for (const b of batches) {
          const note = [b.stopped ? `stopped: ${b.stopped}` : "", ablated(b)]
            .filter(Boolean)
            .join("; ");
          io.stdout(
            `${day(b.startedAt)}  ${short(b.batchId)}  ${pad(b.status, 9)} ${padStart(b.runs, 4)} runs  ${padStart(spentShort(b), 7)}  ${note}`.trimEnd() +
              "\n",
          );
        }
      }
      onExit(EXIT.ok);
    });

  withCommon(
    runs
      .command("compare")
      .description(
        "does a repeat run give the same scores? compares two batches per scenario, vendor and model",
      ),
    ["text", "json"],
  )
    .option(
      "--a <batch>",
      "the earlier batch (default: the newest one before --b with the same scenarios)",
    )
    .option("--b <batch>", "the later batch (default: the newest)")
    .option("--tolerance <score>", "largest allowed change of a scenario's mean score", "0.25")
    .addOption(store())
    .action(
      async (
        path: string,
        options: CommonOptions & { a?: string; b?: string; tolerance: string; runStore?: string },
      ) => {
        const tolerance = Number(options.tolerance);
        if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1) {
          throw new UsageError("--tolerance must be a number from 0 to 1");
        }
        const harness = await loadHarness(harnessOptions(path, options));
        const db = await openStore(options);
        try {
          const batches = db.batches(harness.repo.root, 1000);
          if (batches.length < 2) {
            throw new UsageError(
              `${batches.length} batch${batches.length === 1 ? "" : "es"} stored for this repository; a comparison needs two runs of the same scenarios`,
            );
          }
          const b = options.b ? pick(batches, options.b) : (batches[0] as BatchSummary);
          const runsB = db.runs(b.batchId);
          let a: BatchSummary | undefined;
          if (options.a) {
            a = pick(batches, options.a);
          } else {
            a = batches
              .filter((x) => x.startedAt < b.startedAt)
              .find((x) => sharesScenarios(db.runs(x.batchId), runsB));
            if (!a) {
              throw new UsageError(
                `no batch before ${short(b.batchId)} ran the same scenarios on the same model; give one with --a`,
              );
            }
          }
          if (a.batchId === b.batchId) throw new UsageError("--a and --b name the same batch");
          const report = compareBatches(db.runs(a.batchId), runsB, tolerance);
          const head = (x: BatchSummary) => ({
            batchId: x.batchId,
            startedAt: x.startedAt,
            runs: x.runs,
            costUsd: x.costUsd,
            ...(x.unpriced ? { unpriced: x.unpriced } : {}),
          });
          if (options.format === "json") {
            io.stdout(json({ a: head(a), b: head(b), ...report }));
          } else {
            io.stdout(
              `a: ${short(a.batchId)}  ${day(a.startedAt)}  ${a.runs} runs\nb: ${short(b.batchId)}  ${day(b.startedAt)}  ${b.runs} runs\n\n`,
            );
            const severalModels = new Set(report.rows.map((r) => r.model)).size > 1;
            const names = report.rows.map(
              (r) =>
                `${r.dataset}/${r.scenario}${r.ablated ? (r.ablated.startsWith("base:") ? " before the change" : ` without ${r.ablated}`) : ""}${severalModels ? ` on ${r.model ?? "the default model"}` : ""}`,
            );
            const w = Math.min(48, Math.max(8, ...names.map((n) => n.length)));
            io.stdout(
              `${pad("scenario", w)}  ${pad("vendor", 12)} ${pad("a", 18)} ${pad("b", 18)} change\n`,
            );
            report.rows.forEach((r, i) => {
              const name = names[i] as string;
              const verdict =
                r.within === null
                  ? "not compared"
                  : `${signed(r.delta as number)}  ${r.within ? "within" : "OUTSIDE"}`;
              io.stdout(
                `${pad(name.length > w ? `${name.slice(0, w - 1)}…` : name, w)}  ${pad(r.vendor, 12)} ${pad(sideText(r.a), 18)} ${pad(sideText(r.b), 18)} ${verdict}\n`,
              );
            });
            io.stdout(
              report.compared === 0
                ? `\nno scenario was scored in both batches${severalModels ? " on the same model; to compare models, name each with --model in one dz run" : ""}\n`
                : `\n${report.compared - report.outside} of ${report.compared} within ±${tolerance.toFixed(2)}; largest change ${score(report.maxDelta)}\n`,
            );
            if (report.compared > 0 && report.rows.some((r) => (r.a?.scored ?? 0) < 3)) {
              io.stdout(
                "with fewer than 3 runs per scenario the mean moves in large steps; raise --runs\n",
              );
            }
          }
          onExit(
            report.compared === 0 ? EXIT.config : report.outside > 0 ? EXIT.findings : EXIT.ok,
          );
        } finally {
          db.close();
        }
      },
    );
}
