import { readFile, rm, writeFile } from "node:fs/promises";
import { relative, resolve } from "node:path";
import { toPosix } from "@daedalyze/adapter-kit";
import {
  acceptRuleProposals,
  loadDataset,
  type ModelFn,
  RULES_DIR,
  type RuleRunResult,
  type RuleStatus,
  type RuleStatusRow,
  ruleCheckYaml,
  ruleFragment,
  ruleMatches,
  ruleProposalsYaml,
  ruleStatuses,
  suggestChecks,
  uncheckedRules,
  writeNew,
} from "@daedalyze/runner";
import { ADAPTERS } from "@daedalyze/server";
import { defaultRunStoreFile, RunStore } from "@daedalyze/store";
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
import { PROPOSALS_DIR, proposalsRepo } from "./dataset-files.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { confirm, resolveModel, usd } from "./model.ts";

const STATUSES: readonly RuleStatus[] = [
  "violated",
  "not-loaded",
  "not-applied",
  "unchecked",
  "untested",
  "redundant",
  "holds",
];

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const oneLine = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

function statusText(rows: RuleStatusRow[], batches: number): string {
  if (rows.length === 0) return "no rules in the project's harness\n";
  const out: string[] = [];
  const where = rows.map((r) => `${r.file}:${r.line}`);
  const wWhere = Math.min(36, Math.max(...where.map((w) => w.length)));
  const sorted = rows
    .map((r, i) => ({ r, where: where[i] as string }))
    .sort(
      (a, b) =>
        STATUSES.indexOf(a.r.status) - STATUSES.indexOf(b.r.status) ||
        a.r.vendor.localeCompare(b.r.vendor, "en") ||
        a.where.localeCompare(b.where, "en"),
    );
  for (const { r, where } of sorted) {
    const counts =
      r.runs === 0
        ? "no runs"
        : `${r.loaded}/${r.runs} runs loaded${r.pass + r.fail > 0 ? `, ${r.pass}/${r.pass + r.fail} passed` : ""}${
            r.without
              ? `; without it ${r.without.pass + r.without.fail > 0 ? `${r.without.pass}/${r.without.pass + r.without.fail} passed` : `${r.without.runs} runs, checks never applied`}`
              : ""
          }`;
    out.push(
      `${pad(r.status, 12)} ${pad(r.vendor, 12)} ${pad(where.length > wWhere ? `…${where.slice(-(wWhere - 1))}` : where, wWhere)}  ${oneLine(r.text, 60)}`,
    );
    const checks = r.checks.length > 0 ? `checks: ${r.checks.join(", ")}; ` : "";
    out.push(`${" ".repeat(13)}${checks}${counts}${r.advice ? `; ${r.advice}` : ""}`);
  }
  const by = (s: RuleStatus) => rows.filter((r) => r.status === s).length;
  const summary = STATUSES.filter((s) => by(s) > 0).map((s) => `${by(s)} ${s}`);
  out.push("", `${rows.length} rules: ${summary.join(", ")} (runs of the last ${batches} batches)`);
  if (!rows.some((r) => r.without))
    out.push("whether a rule is redundant needs ablation: daedalyze run --ablate <rule>");
  return `${out.join("\n")}\n`;
}

export function registerRulesCommands(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  modelCall?: ModelFn,
): void {
  const rules = root
    .command("rules")
    .description(`rules of the harness, their checks in ${RULES_DIR} and their status in runs`);

  withCommon(
    rules
      .command("status", { isDefault: true })
      .description("status of each rule over stored runs: holds, violated, not loaded, unchecked"),
    ["text", "json"],
  )
    .option("--vendor <id>", "only rules of this vendor")
    .addOption(
      new Option("--status <statuses...>", "only rules with these statuses").choices([...STATUSES]),
    )
    .option("--batches <n>", "use runs of the last n batches", "20")
    .option("--threshold <share>", "a rule holds when its checks pass in this share of cases", "1")
    .addOption(
      new Option(
        "--run-store <file>",
        "run results database (default: in the user data directory)",
      ),
    )
    .action(
      async (
        path: string,
        options: CommonOptions & {
          vendor?: string;
          status?: RuleStatus[];
          batches: string;
          threshold: string;
          runStore?: string;
        },
      ) => {
        const batches = Number(options.batches);
        if (!Number.isInteger(batches) || batches < 1) {
          throw new UsageError("--batches must be a whole number from 1");
        }
        const threshold = Number(options.threshold);
        if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) {
          throw new UsageError("--threshold must be a number from 0 to 1");
        }
        const harness = await loadHarness(harnessOptions(path, options));
        const root = harness.repo.root;
        const dataset = await loadDataset(root);
        const broken = dataset.diagnostics.filter(
          (d) => d.level === "error" && d.file.startsWith(`${RULES_DIR}/`),
        );
        for (const d of broken) {
          io.stderr(`daedalyze: ${d.file}${d.line ? `:${d.line}` : ""}: ${d.message}\n`);
        }
        const store = await RunStore.open(options.runStore ?? defaultRunStoreFile());
        let runs: { vendor: string; ablated?: string; rules: RuleRunResult[] }[];
        try {
          runs = store.ruleRuns(root, batches).map((r) => ({
            vendor: r.vendor,
            ...(r.ablated ? { ablated: r.ablated } : {}),
            rules: r.rules as RuleRunResult[],
          }));
        } finally {
          store.close();
        }
        let rows = ruleStatuses(harness.ir, dataset.rules, runs, threshold);
        if (options.vendor) rows = rows.filter((r) => r.vendor === options.vendor);
        if (options.status) {
          const wanted = new Set(options.status);
          rows = rows.filter((r) => wanted.has(r.status));
        }
        if (options.format === "json") {
          io.stdout(json({ threshold, batches, runs: runs.length, rules: rows }));
        } else {
          io.stdout(statusText(rows, batches));
        }
        const violated = rows.some((r) => r.status === "violated");
        onExit(violated || broken.length > 0 ? EXIT.findings : EXIT.ok);
      },
    );

  rules
    .command("suggest")
    .description(
      "have a model propose a check for each rule without one; writes a proposals file to review",
    )
    .argument("[path]", "repository", ".")
    .option("--vendor <id>", "only rules of this vendor")
    .option("--rule <texts...>", "only rules whose text contains one of these, or with these ids")
    .option("--all", "also rules that already have a check")
    .option("--limit <n>", "at most n rules, one model call each", "20")
    .option("--model <id>", "model that writes the checks (default: the pinned one)")
    .option("--via <vendor>", "vendor CLI on this machine that answers", "claude-code")
    .option("--max-cost <usd>", "stop starting calls once they have cost this much", "1")
    .option("--out <file>", `proposals file (default: ${PROPOSALS_DIR}/rules-<time>.yaml)`)
    .option("--dry-run", "show what would be asked, call nothing")
    .option("--yes", "start without asking for confirmation")
    .addOption(
      new Option("--format <format>", "output format").choices(["text", "json"]).default("text"),
    )
    .action(
      async (
        path: string,
        options: {
          vendor?: string;
          rule?: string[];
          all?: boolean;
          limit: string;
          model?: string;
          via: string;
          maxCost: string;
          out?: string;
          dryRun?: boolean;
          yes?: boolean;
          format: string;
        },
      ) => {
        const limit = Number(options.limit);
        const maxCost = Number(options.maxCost);
        if (!Number.isInteger(limit) || limit < 1)
          throw new UsageError("--limit must be a whole number from 1");
        if (!Number.isFinite(maxCost) || maxCost < 0)
          throw new UsageError("--max-cost must be a number from 0");
        const harness = await loadHarness({ path });
        const root = harness.repo.root;
        const dataset = await loadDataset(root);
        let candidates = uncheckedRules(harness.ir, dataset.rules, {
          ...(options.vendor ? { vendor: options.vendor } : {}),
          ...(options.all ? { all: true } : {}),
        });
        if (options.rule) {
          const wanted = options.rule;
          candidates = candidates.filter((n) => wanted.some((w) => ruleMatches(n, w)));
        }
        if (candidates.length === 0) {
          throw new UsageError(
            options.all || options.rule
              ? "no rule matches"
              : `every rule already has a check in ${RULES_DIR}/ (--all asks for them too)`,
          );
        }
        const asked = candidates.slice(0, limit);
        const model = resolveModel(options.via, options.model, modelCall);
        const byVendor = [...new Set(asked.map((n) => n.vendor))]
          .map((v) => `${v} ${asked.filter((n) => n.vendor === v).length}`)
          .join(", ");
        const plan = [
          `${asked.length} rules${options.all ? "" : " without a check"}: ${byVendor}`,
          ...(candidates.length > asked.length
            ? [`  ${candidates.length - asked.length} more left out by --limit ${limit}`]
            : []),
          `sends to ${model.pinned.model} through the ${model.command} CLI with your login: the text of each rule and the vendor's built-in tool names`,
          `${asked.length} calls; stops starting calls at ${usd(maxCost)} (--max-cost)`,
        ];
        if (options.format === "text" || options.dryRun) io.stderr(`${plan.join("\n")}\n`);
        if (options.dryRun) {
          if (options.format === "json") {
            io.stdout(json({ model: model.pinned.model, rules: asked.map((n) => n.id) }));
          }
          onExit(EXIT.ok);
          return;
        }
        if (!options.yes && !(await confirm("suggest checks? [y/N] "))) {
          throw new UsageError("not started: confirm with --yes, or answer y");
        }
        const controller = new AbortController();
        const stop = () => controller.abort();
        process.once("SIGINT", stop);
        let result: Awaited<ReturnType<typeof suggestChecks>>;
        try {
          result = await suggestChecks(
            asked,
            (vendor) => ADAPTERS.find((a) => a.id === vendor)?.builtins?.tools ?? [],
            model.pinned,
            {
              taken: new Set(dataset.rules.keys()),
              maxCostUsd: maxCost,
              signal: controller.signal,
              onRule: (r, done, total) => {
                const what = r.proposal
                  ? `check ${r.proposal.name}`
                  : r.skipped
                    ? `skipped: ${r.skipped}`
                    : `failed: ${r.error}`;
                io.stderr(
                  `[${done}/${total}] ${r.rule.vendor} ${oneLine(ruleFragment(r.rule.text, 50), 50)}: ${oneLine(what, 100)} ${usd(r.costUsd)}\n`,
                );
              },
            },
          );
        } finally {
          process.removeListener("SIGINT", stop);
        }
        const proposals = result.results.flatMap((r) => (r.proposal ? [r.proposal] : []));
        let shownFile: string | null = null;
        if (proposals.length > 0) {
          const created = new Date().toISOString();
          const stamp = created.replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
          const target = options.out
            ? resolve(options.out)
            : resolve(root, PROPOSALS_DIR, `rules-${stamp}.yaml`);
          const text = ruleProposalsYaml({ created, proposals });
          const rel = toPosix(relative(root, target));
          if (rel.startsWith("..")) await writeFile(target, text);
          else if ((await writeNew(root, rel, text)) === "exists") {
            throw new UsageError(`${rel} exists; pass another --out`);
          }
          if (rel.startsWith(`${PROPOSALS_DIR}/`)) {
            await writeNew(root, `${PROPOSALS_DIR}/.gitignore`, "*\n");
          }
          shownFile = toPosix(relative(process.cwd(), target));
        }
        const failed = result.results.filter((r) => r.error);
        const skipped = result.results.filter((r) => r.skipped);
        if (options.format === "json") {
          io.stdout(
            json({
              model: model.pinned.model,
              file: shownFile,
              costUsd: result.costUsd,
              proposals: proposals.map((p) => ({ name: p.name, rule: p.generated.rule })),
              skipped: skipped.map((r) => ({ rule: r.rule.id, why: r.skipped })),
              failed: failed.map((r) => ({ rule: r.rule.id, error: r.error })),
              notAsked: result.notAsked.map((n) => n.id),
            }),
          );
        } else {
          const out = [
            "",
            `${plural(proposals.length, "check")} proposed for ${plural(result.results.length, "rule")}; ${skipped.length} not checkable from a run; cost ${usd(result.costUsd)}`,
          ];
          if (failed.length > 0) out.push(`${failed.length} calls failed`);
          if (result.notAsked.length > 0)
            out.push(`partial: ${result.notAsked.length} rules not asked (cost limit or stopped)`);
          if (shownFile) {
            out.push(
              "",
              `written to ${shownFile}`,
              "review it, set accept: true on the ones to keep, then run:",
              `  daedalyze rules accept ${shownFile}`,
            );
          }
          io.stdout(`${out.join("\n")}\n`);
        }
        onExit(failed.length > 0 || result.notAsked.length > 0 ? EXIT.partial : EXIT.ok);
      },
    );

  rules
    .command("accept")
    .description(`move accepted check proposals into ${RULES_DIR}`)
    .argument("<file>", "proposals file written by rules suggest")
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
        let parsed: ReturnType<typeof acceptRuleProposals>;
        try {
          parsed = acceptRuleProposals(text, options.all === true);
        } catch (error) {
          throw new UsageError(`${file}: ${(error as Error).message}`);
        }
        const written: string[] = [];
        const errors = [...parsed.errors];
        const rest = { ...parsed.rest, proposals: [...parsed.rest.proposals] };
        for (const a of parsed.accepted) {
          const rel = `${RULES_DIR}/${a.name}.yaml`;
          if ((await writeNew(root, rel, ruleCheckYaml(a.data, a.comment))) === "exists") {
            errors.push({ name: a.name, message: `${rel} already exists; rename the proposal` });
            rest.proposals.push(a.proposal);
            continue;
          }
          written.push(rel);
        }
        if (rest.proposals.length === 0) await rm(source);
        else await writeFile(source, ruleProposalsYaml(rest));
        if (options.format === "json") {
          io.stdout(json({ written, errors, remaining: rest.proposals.length }));
        } else {
          const out = written.map((w) => `  ${w}`);
          for (const e of errors) out.push(`error ${e.name}: ${e.message}`);
          out.push(
            `accepted ${plural(written.length, "check")}; ${plural(rest.proposals.length, "proposal")} left${rest.proposals.length === 0 ? ", file removed" : ` in ${file}`}`,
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
