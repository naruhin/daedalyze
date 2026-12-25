import { writeFile } from "node:fs/promises";
import { relative } from "node:path";
import { toPosix } from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";
import {
  acceptProposals,
  compareArms,
  componentLabel,
  GENERATE_KINDS,
  type GenerateTarget,
  generateCases,
  generatedProposals,
  generationTargets,
  graderLabel,
  type LoadedScenario,
  listFiles,
  PROVE,
  type ProofCase,
  parseScenario,
  pickCases,
  pickPaths,
  positiveShare,
  prepareAblation,
  proofCase,
  proposalsYaml,
  resolveComponents,
  scenarioPath,
  scenarioYaml,
  targetFor,
  VERDICT,
  validateDataset,
} from "@daedalyze/runner";
import { ADAPTERS } from "@daedalyze/server";
import { defaultRunStoreFile, RunStore } from "@daedalyze/store";
import { type Command, Option } from "commander";
import { type CommonOptions, EXIT, harnessOptions, type IO, json, withCommon } from "./common.ts";
import { datasetState, writeProposalsFile } from "./dataset-files.ts";
import { sentText, withText } from "./dataset-generate.ts";
import {
  assertCanRun,
  numberOption,
  outcomeJson,
  type RunHooks,
  runScenarios,
  runVendors,
} from "./dataset-run.ts";
import { type Harness, loadHarness, UsageError } from "./harness.ts";
import { confirm, type ResolvedModel, resolveModel, usd } from "./model.ts";
import { plural, program } from "./page.ts";
import { cardSvg, checkCardFile } from "./prove-card.ts";
import { resultMarkdown } from "./prove-markdown.ts";
import { cliText, proofResult, repeatCommand, resultText } from "./prove-result.ts";

/** Dataset that generated cases go to once they are accepted. */
const DATASET = "generated";

interface ProveOptions extends CommonOptions {
  vendor?: string;
  scenario?: string[];
  cases: string;
  runs: string;
  maxCost?: string;
  parallel: string;
  model?: string;
  judgeModel?: string;
  via: string;
  paths: boolean;
  dryRun?: boolean;
  yes?: boolean;
  runStore?: string;
  card?: string;
}

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const nameOf = (s: LoadedScenario) => `${s.dataset}/${s.scenario.name}`;
const listed = (names: readonly string[]) => new Intl.ListFormat("en").format(names);

/** One component of one vendor: a second vendor would double the runs, so it is asked for. */
async function findComponent(
  harness: Harness,
  query: string,
  vendor: string | undefined,
): Promise<{ node: IRNode; others: string[] }> {
  const vendors = vendor ? [vendor] : runVendors(harness);
  const found = resolveComponents(harness.ir, query, vendors);
  if ("error" in found) throw new UsageError(found.error);
  const { nodes } = found;
  const runnable = nodes.filter((n) => {
    const adapter = ADAPTERS.find((a) => a.id === n.vendor);
    return adapter?.run || adapter?.headless;
  });
  const node = runnable[0] ?? nodes[0];
  const part = harness.parts.find((p) => p.adapter.id === node?.vendor);
  if (!node || !part) throw new UsageError(`no adapter for ${vendor ?? query}`);
  try {
    // Known now, not after the cases are paid for.
    await prepareAblation(harness.ir, node, part.adapter, harness.repo);
  } catch (error) {
    throw new UsageError(`cannot run without ${componentLabel(node)}: ${(error as Error).message}`);
  }
  return { node, others: nodes.filter((n) => n !== node).map((n) => n.vendor) };
}

interface Chosen {
  cases: ProofCase[];
  /** Cases that fit but are over the limit. */
  over: number;
  /** Cases that only ask whether the component was used. */
  useOnly: string[];
}

async function chooseCases(
  harness: Harness,
  node: IRNode,
  options: ProveOptions,
  limit: number,
): Promise<Chosen> {
  const dataset = await validateDataset({ root: harness.repo.root, ir: harness.ir });
  const errors = dataset.diagnostics.filter((d) => d.level === "error").length;
  if (errors > 0) {
    throw new UsageError(
      `${plural(errors, "error")} in the scenarios; see ${program()} dataset validate`,
    );
  }
  const runnable = dataset.scenarios.filter(
    (s) => !s.scenario.vendors || s.scenario.vendors.includes(node.vendor),
  );
  const all = runnable.map((s) => proofCase(s, node, harness.ir, dataset.rules));
  const wanted = options.scenario;
  if (wanted) {
    const named = (c: ProofCase, name: string) =>
      c.scenario.scenario.name === name || nameOf(c.scenario) === name;
    const unknown = wanted.filter((w) => !all.some((c) => named(c, w)));
    if (unknown.length > 0) {
      throw new UsageError(`no scenario ${unknown.join(", ")} for ${node.vendor}`);
    }
    const cases = all.filter((c) => wanted.some((w) => named(c, w)));
    const comparable = cases.filter((c) => c.comparable);
    if (comparable.length === 0) {
      throw new UsageError(
        "these scenarios only ask whether the component was used; add a grader for the result",
      );
    }
    return {
      cases: comparable,
      over: 0,
      useOnly: cases.filter((c) => !c.comparable).map((c) => nameOf(c.scenario)),
    };
  }
  const fit = all.filter((c) => c.polarity !== null);
  const comparable = fit.filter((c) => c.comparable);
  const cases = pickCases(comparable, limit);
  return {
    cases,
    over: comparable.length - cases.length,
    useOnly: fit.filter((c) => !c.comparable).map((c) => nameOf(c.scenario)),
  };
}

function casesText(label: string, vendor: string, chosen: Chosen, written: number): string {
  const { cases, over, useOnly } = chosen;
  const from = [
    ...(cases.length > written ? [`${cases.length - written} of the dataset`] : []),
    ...(written > 0 ? [`${written} just written by a model`] : []),
  ];
  const out = [
    `${plural(cases.length, "case")} for ${label} on ${vendor}${from.length > 0 ? `: ${from.join(", ")}` : ""}`,
  ];
  const wants = { positive: "should use it", negative: "should not use it" };
  for (const c of cases) {
    const { scenario } = c.scenario;
    out.push(
      `  ${nameOf(c.scenario)}${c.polarity ? ` (${wants[c.polarity]})` : ""}`,
      `      ${oneLine(scenario.prompt, 300)}`,
    );
    for (const g of scenario.graders)
      out.push(`      - ${g.type === "llm" ? oneLine(g.criteria, 300) : graderLabel(g)}`);
  }
  if (over > 0) out.push(`  ${over} more would fit; --cases takes more`);
  if (useOnly.length > 0) {
    out.push(
      `  left out, because they only ask whether it was used: ${useOnly.join(", ")}`,
      "  a grader for the result (judge, regex, file_exists) makes them count",
    );
  }
  return `${out.join("\n")}\n`;
}

interface Missing {
  positive: number;
  negative: number;
}

/** Cases to have written: none when the dataset has enough for a verdict. */
function missingCases(chosen: Chosen, limit: number): Missing | undefined {
  const negative = chosen.cases.filter((c) => c.polarity === "negative").length;
  const positive = chosen.cases.length - negative;
  if (chosen.cases.length >= VERDICT.cases && positive > 0) return undefined;
  const wanted = positiveShare(limit);
  return {
    positive: Math.max(positive > 0 ? 0 : 1, wanted - positive),
    negative: Math.max(0, limit - wanted - negative),
  };
}

interface Generation {
  target: GenerateTarget;
  model: ResolvedModel;
  counts: Missing;
  files: string[];
  text: string;
}

/** What writing the missing cases sends and to whom; calls nothing. */
async function planGeneration(
  harness: Harness,
  found: GenerateTarget,
  counts: Missing,
  options: ProveOptions,
  hooks: RunHooks,
): Promise<Generation> {
  const [target = found] = await withText(harness, [found]);
  const model = resolveModel(options.via, options.model, hooks.model);
  const all = options.paths ? await listFiles(harness.repo.root) : [];
  const files = pickPaths(all);
  const total = counts.positive + counts.negative;
  const text = [
    `a model can write ${plural(total, "case")}: ${counts.positive} that should use it, ${counts.negative} that should not, each with a criterion for the result`,
    `sends to ${model.pinned.model} through the ${model.command} CLI with your login: ${sentText([target], files.length, all.length)}`,
    "one call; it costs apart from the runs, which are asked about next",
  ].join("\n");
  return { target, model, counts, files, text: `${text}\n` };
}

/** Has the cases written, and leaves them in a proposals file: they are paid for. */
async function writeCases(
  harness: Harness,
  plan: Generation,
): Promise<{ cases: LoadedScenario[]; costUsd: number; file: string }> {
  const { root } = harness.repo;
  const { target, model, counts, files } = plan;
  const siblings = generationTargets(harness.ir, { kinds: ["skill", "agent"] });
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  let result: Awaited<ReturnType<typeof generateCases>>;
  try {
    result = await generateCases([target], siblings, model.pinned, {
      ...counts,
      files,
      signal: controller.signal,
    });
  } finally {
    process.removeListener("SIGINT", stop);
  }
  const failed = result.results.find((r) => r.error)?.error ?? result.stopped;
  if (failed) throw new UsageError(`no cases written: ${failed}; cost ${usd(result.costUsd)}`);
  // The model may write more than it was asked for; each one would be paid for ten times.
  const left = { ...counts };
  const results = result.results.map((r) => ({
    ...r,
    cases: r.cases.filter((c) => c.criterion && left[c.polarity]-- > 0),
  }));
  const { taken } = await datasetState(root, DATASET);
  const { proposals } = generatedProposals(results, { model: model.pinned.model, taken });
  if (proposals.length === 0) {
    throw new UsageError(
      `the model wrote no case with a criterion for the result; cost ${usd(result.costUsd)}`,
    );
  }
  const proposed = { dataset: DATASET, created: new Date().toISOString(), proposals };
  const file = await writeProposalsFile(root, "prove", undefined, proposed);
  // The same way they would take into the dataset, but in memory only.
  const { accepted, errors } = acceptProposals(proposalsYaml(proposed), true);
  const cases = accepted.flatMap((a) => {
    const text = scenarioYaml(a.data, a.comment);
    return parseScenario(scenarioPath(DATASET, a.name), text).scenario ?? [];
  });
  if (errors.length > 0 || cases.length < accepted.length) {
    throw new UsageError(
      `the model wrote cases that are no valid scenarios: ${errors.map((e) => `${e.name}: ${e.message}`).join("; ")}`,
    );
  }
  return { cases, costUsd: result.costUsd, file: toPosix(relative(process.cwd(), file)) };
}

/** Runs of the cases that are not known yet, by the average cost of past runs of the vendor. */
async function laterRunsText(
  vendor: string,
  cases: number,
  runs: number,
  options: ProveOptions,
): Promise<string> {
  const store = await RunStore.open(options.runStore ?? defaultRunStoreFile());
  try {
    const total = cases * runs * 2;
    const average = store.averageCost(vendor);
    const cost =
      average === undefined
        ? "their cost is unknown: no run of this vendor is stored yet"
        : `about ${usd(average * total)} by the average of past runs`;
    return `then ${total} runs: ${cases} cases, ${runs} times each with it and without it; ${cost}\n`;
  } finally {
    store.close();
  }
}

const caseJson = (c: ProofCase, written: ReadonlySet<LoadedScenario>) => ({
  dataset: c.scenario.dataset,
  scenario: c.scenario.scenario.name,
  polarity: c.polarity,
  generated: written.has(c.scenario),
  prompt: c.scenario.scenario.prompt,
  graders: c.scenario.scenario.graders.map(graderLabel),
});

export function registerProveCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: RunHooks = {},
): void {
  withCommon(
    root
      .command("prove")
      .description(
        "does a skill, agent, rule or hook help? Runs cases with it and without it, and says whether the difference is more than chance",
      )
      .argument("<component>", "id, name, kind:name, or a fragment of a rule's text"),
    ["text", "json", "markdown"],
  )
    .option("--vendor <id>", "run on this vendor (default: the first one that has the component)")
    .option("--scenario <names...>", "these scenarios instead of the ones that name the component")
    .option("--cases <n>", "at most n cases", String(PROVE.cases))
    .option(
      "--runs <n>",
      "runs per case, with the component and again without it",
      String(PROVE.runs),
    )
    .option("--max-cost <usd>", "stop once cases, runs and judge have cost this much")
    .option("--parallel <n>", "runs at once", "1")
    .option("--model <id>", "model that writes missing cases (default: the pinned one)")
    .option("--judge-model <id>", "model of the judge (default: the pinned one)")
    .option("--via <vendor>", "vendor CLI on this machine that answers both", "claude-code")
    .option("--no-paths", "do not send the paths of the repository's files when cases are written")
    .option("--card <file.svg>", "also write the result as a picture, to share or put in a README")
    .option("--dry-run", "show the cases, the plan and the cost estimate; call and run nothing")
    .option("--yes", "write missing cases and start the runs without asking")
    .addOption(
      new Option(
        "--run-store <file>",
        "run results database (default: in the user data directory)",
      ),
    )
    .action(async (component: string, path: string, options: ProveOptions) => {
      const limit = Math.floor(
        numberOption(options.cases, "cases", VERDICT.cases, 20) ?? PROVE.cases,
      );
      const runs = Math.floor(numberOption(options.runs, "runs", 1, 50) ?? PROVE.runs);
      const maxCost = numberOption(options.maxCost, "max-cost", 0);
      const text = options.format !== "json";
      // Known now, not after the runs are paid for.
      if (options.card) await checkCardFile(options.card);
      const tell = (line: string) => {
        if (text || options.dryRun) io.stderr(line);
      };

      const harness = await loadHarness(harnessOptions(path, options));
      const { node, others } = await findComponent(harness, component, options.vendor);
      const label = componentLabel(node);
      if (others.length > 0) {
        tell(`${label} is also there for ${listed(others)}: --vendor tests it there\n`);
      }
      const chosen = await chooseCases(harness, node, options, limit);
      const written = new Set<LoadedScenario>();
      let generated: { costUsd: number; file: string } | undefined;

      const missing = options.scenario ? undefined : missingCases(chosen, limit);
      const target = missing && targetFor(harness.ir, node);
      if (missing && !target && chosen.cases.length === 0) {
        throw new UsageError(
          `no scenario with a grader for the result names ${label}, and a model writes cases for ${listed(
            GENERATE_KINDS.map((k) => `${k}s`),
          )} only; write one, or name others with --scenario`,
        );
      }
      if (missing && target) {
        if (chosen.cases.length > 0 || chosen.useOnly.length > 0) {
          tell(casesText(label, node.vendor, chosen, 0));
        }
        const count = chosen.cases.length + missing.positive + missing.negative;
        if (chosen.cases.length === 0) tell(`no scenario of the dataset can prove ${label}\n`);
        const plan = await planGeneration(harness, target, missing, options, hooks);
        tell(plan.text);
        tell(await laterRunsText(node.vendor, count, runs, options));
        if (options.dryRun) {
          if (!text) {
            io.stdout(
              json({
                component: node.id,
                vendor: node.vendor,
                cases: chosen.cases.map((c) => caseJson(c, written)),
                generate: {
                  ...missing,
                  model: plan.model.pinned.model,
                  via: plan.model.via,
                  paths: plan.files.length,
                },
                plannedRuns: count * runs * 2,
              }),
            );
          }
          onExit(EXIT.ok);
          return;
        }
        // Cases nobody can run would be paid for in vain.
        await assertCanRun(node.vendor, hooks);
        if (!options.yes && !(await confirm("have these cases written? [y/N] "))) {
          throw new UsageError("not started: confirm with --yes, or answer y");
        }
        const made = await writeCases(harness, plan);
        generated = { costUsd: made.costUsd, file: made.file };
        for (const scenario of made.cases) {
          written.add(scenario);
          chosen.cases.push(proofCase(scenario, node, harness.ir, new Map()));
        }
        tell(
          `written for ${usd(made.costUsd)}, not in the dataset. To keep them for the next time:\n  ${program()} dataset accept ${made.file} --all\n`,
        );
      }

      tell(casesText(label, node.vendor, chosen, written.size));
      if (chosen.cases.length < VERDICT.cases) {
        tell(`note: a verdict needs at least ${VERDICT.cases} cases\n`);
      }
      if (runs < VERDICT.runs) {
        tell(`note: "no difference" needs at least ${VERDICT.runs} runs of each case\n`);
      }
      const left =
        maxCost === undefined ? undefined : Math.max(0, maxCost - (generated?.costUsd ?? 0));
      if (left === 0 && generated) {
        throw new UsageError(
          `writing the cases took all of --max-cost; they are in ${generated.file}`,
        );
      }
      const { maxCost: _all, scenario: _named, model: _writer, ...common } = options;
      const ran = await runScenarios(
        harness,
        {
          ...common,
          // Markdown goes to stdout; what is asked and what it costs is still to be seen.
          format: text ? "text" : "json",
          vendor: node.vendor,
          runs: String(runs),
          ablate: [node.id],
          threshold: "1",
          judge: true,
          judgeVia: options.via,
          ...(left !== undefined ? { maxCost: String(left) } : {}),
        },
        io,
        hooks,
        undefined,
        chosen.cases.map((c) => c.scenario),
      );
      const cases = chosen.cases.map((c) => caseJson(c, written));
      if ("dryRun" in ran) {
        if (!text) {
          io.stdout(json({ component: node.id, vendor: node.vendor, cases, ...ran.dryRun }));
        }
        onExit(EXIT.ok);
        return;
      }
      const { records } = ran.batch;
      const arm = compareArms(records).find((a) => a.component === node.id);
      if (!arm) throw new UsageError("no run was started");
      const adapter = ADAPTERS.find((a) => a.id === node.vendor);
      const result = proofResult(node, arm, ran, chosen.cases, {
        written: generated ? { cases: written.size, costUsd: generated.costUsd } : null,
        cli: !adapter?.run && adapter?.headless ? cliText(adapter.headless) : undefined,
        command: repeatCommand(harness.ir, node, component, {
          scenario: options.scenario,
          launch: options.launch,
          judgeModel: options.judgeModel,
          cases: limit === PROVE.cases || options.scenario ? undefined : limit,
          runs: runs === PROVE.runs ? undefined : runs,
        }),
      });
      if (options.card) {
        await writeFile(options.card, cardSvg(result));
        tell(`card written to ${options.card}\n`);
      }
      if (generated && (options.card || options.format === "markdown")) {
        tell(
          "the command in it repeats the test with these cases only once they are in the dataset; until then it has new ones written\n",
        );
      }
      if (options.format === "markdown") io.stdout(resultMarkdown(result));
      else if (text) io.stdout(resultText(result));
      else {
        const { component: id, vendor, verdict, ...compared } = arm;
        const { threshold: _score, ...outcome } = outcomeJson(ran);
        io.stdout(
          json({
            component: id,
            vendor,
            verdict: { ...verdict, alpha: VERDICT.alpha, minDelta: VERDICT.minDelta },
            ...compared,
            range: result.range,
            usedWhere: result.use,
            cases,
            ...(generated ? { generated } : {}),
            ...outcome,
            models: result.models,
            ...(result.cli ? { cli: result.cli } : {}),
            date: result.date,
            command: result.command,
            ...(options.card ? { card: options.card } : {}),
          }),
        );
      }
      // Any verdict answers the question; only an unfinished batch does not.
      onExit(ran.batch.status === "partial" ? EXIT.partial : EXIT.ok);
    });
}
