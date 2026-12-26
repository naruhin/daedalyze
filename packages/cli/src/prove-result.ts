import type { HeadlessCli } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import {
  type ArmComparison,
  componentLabel,
  type ProofCase,
  type RunRecord,
  resolveComponents,
  resultScore,
  type UseCount,
  VERDICT,
} from "@daedalyze/runner";
import { alwaysText, type RunOutcome } from "./dataset-run.ts";
import { usd } from "./model.ts";
import { plural } from "./page.ts";
import { chanceText, missingText } from "./verdict-text.ts";

/** What `dz prove` found out, and its form in a terminal and in Markdown. The card is in `prove-card.ts`. */

type Range = [number, number] | null;

export interface ProofResult {
  arm: ArmComparison;
  kind: IRNode["kind"];
  /** `skill deploy`; comes from the repository. */
  label: string;
  /** The lowest and the highest score of a single run on each side. */
  range: { with: Range; without: Range };
  /** Runs that used the component, apart for the cases that want it and those that do not. */
  use: { wanted: UseCount | null; unwanted: UseCount | null };
  /** Runs that were started, on both sides. */
  runs: number;
  /** Runs that ended in an error, and the first one. */
  broken: { runs: number; error: string } | null;
  stopped?: string;
  costUsd: number;
  /** Cases a model wrote for this proof, and what that cost. */
  written: { cases: number; costUsd: number } | null;
  /** Models the runs called, as the vendor names them. */
  models: string[];
  /** `package@version` of the vendor CLI in the sandbox. */
  cli?: string;
  /** Day of the runs, `YYYY-MM-DD` in UTC. */
  date: string;
  /** Runs the same test again. */
  command: string;
}

const VERDICT_WORD: Record<ArmComparison["verdict"]["kind"], string> = {
  helps: "helps",
  harms: "harms",
  "no-difference": "no difference",
  "not-used": "not used",
  "not-enough-data": "not enough data",
};

export const verdictWord = ({ kind, onlyIn }: ArmComparison["verdict"]): string =>
  `${VERDICT_WORD[kind]}${onlyIn ? " in one case" : ""}`;

export const scoreText = (n: number | null): string => (n === null ? "-" : n.toFixed(2));
export const spanText = (r: Range): string =>
  r ? `${scoreText(r[0])} to ${scoreText(r[1])}` : "-";

export function rangeOf(records: readonly RunRecord[], component: string): ProofResult["range"] {
  const side = (runs: readonly RunRecord[]): Range => {
    const scores = runs
      .filter((r) => r.status !== "skipped")
      .map((r) => resultScore(r, component))
      .filter((s) => s !== null);
    return scores.length > 0 ? [Math.min(...scores), Math.max(...scores)] : null;
  };
  return {
    with: side(records.filter((r) => r.ablated === undefined)),
    without: side(records.filter((r) => r.ablated === component)),
  };
}

export function useOfCases(arm: ArmComparison, cases: readonly ProofCase[]): ProofResult["use"] {
  const polarity = new Map(
    cases.map((c) => [`${c.scenario.dataset}/${c.scenario.scenario.name}`, c.polarity]),
  );
  const sum = (wanted: "positive" | "negative"): UseCount | null => {
    const uses = arm.scenarios.flatMap((s) =>
      s.use && polarity.get(`${s.dataset}/${s.scenario}`) === wanted ? [s.use] : [],
    );
    return uses.length === 0
      ? null
      : {
          used: uses.reduce((n, u) => n + u.used, 0),
          runs: uses.reduce((n, u) => n + u.runs, 0),
        };
  };
  return { wanted: sum("positive"), unwanted: sum("negative") };
}

/** Models of the main agent; a subagent may run on another one. */
export function modelsOf(records: readonly RunRecord[]): string[] {
  const models = records.flatMap((r) =>
    r.events.flatMap((e) => (e.type === "model.call" && e.agentPath.length <= 1 ? [e.model] : [])),
  );
  return [...new Set(models)].sort();
}

export const cliText = (cli: HeadlessCli): string => `${cli.install.npm}@${cli.install.version}`;

/** One argument for a POSIX shell; plain words and the usual names need no quotes. */
const argument = (text: string): string => {
  const line = text.replace(/\s+/g, " ").trim();
  if (/^[\w@%+=:,./-]+$/.test(line)) return line;
  // Double quotes also work in cmd and PowerShell, single ones not in cmd.
  return /["$`\\!%]/.test(line) ? `'${line.replace(/'/g, `'\\''`)}'` : `"${line}"`;
};

/**
 * The command that repeats a test. The component goes by its name where that
 * is enough: an id has the path of its file in it.
 */
export function repeatCommand(
  ir: HarnessIR,
  node: IRNode,
  query: string,
  options: {
    scenario?: readonly string[] | undefined;
    launch?: string | undefined;
    judgeModel?: string | undefined;
    cases?: number | undefined;
    runs?: number | undefined;
  },
): string {
  const names = node.kind === "rule" ? [] : [node.name, `${node.kind}:${node.name}`];
  const name =
    names.find((n) => {
      const found = resolveComponents(ir, n, [node.vendor]);
      return "nodes" in found && found.nodes[0]?.id === node.id;
    }) ?? query;
  return [
    "npx @daedalyze/cli prove",
    argument(name),
    "--vendor",
    node.vendor,
    ...(options.cases !== undefined ? ["--cases", options.cases] : []),
    ...(options.runs !== undefined ? ["--runs", options.runs] : []),
    // The directory itself is a path of the repository: that there is one must be said.
    ...(options.launch ? ["--launch", "<dir>"] : []),
    ...(options.judgeModel ? ["--judge-model", argument(options.judgeModel)] : []),
    // Last: it takes all that follows.
    ...(options.scenario ? ["--scenario", ...options.scenario.map(argument)] : []),
  ].join(" ");
}

export function proofResult(
  node: IRNode,
  arm: ArmComparison,
  ran: RunOutcome,
  cases: readonly ProofCase[],
  about: Pick<ProofResult, "written" | "command"> & { cli?: string | undefined },
): ProofResult {
  const { records, stopped, costUsd } = ran.batch;
  const started = records.filter((r) => r.status !== "skipped");
  const broken = records.filter((r) => r.status === "error");
  const { cli, ...rest } = about;
  return {
    arm,
    kind: node.kind,
    label: componentLabel(node),
    range: rangeOf(records, arm.component),
    use: useOfCases(arm, cases),
    runs: started.length,
    broken:
      broken.length > 0
        ? { runs: broken.length, error: broken[0]?.error ?? "no reason given" }
        : null,
    ...(stopped ? { stopped } : {}),
    costUsd,
    models: modelsOf(started),
    ...(cli ? { cli } : {}),
    date: (started[0]?.startedAt ?? new Date().toISOString()).slice(0, 10),
    ...rest,
  };
}

/** What the verdict means and what it does not, in a few sentences. */
export function meaning(r: ProofResult): string[] {
  const rarely = rarelyUsedText(r);
  return [...verdictMeaning(r), ...(rarely ? [rarely] : [])];
}

/** A skill that is rarely picked is judged by runs it had no part in. */
function rarelyUsedText({ arm, kind, use }: ProofResult): string | undefined {
  if (arm.verdict.kind === "not-used" || !use.wanted) return undefined;
  const { used, runs } = use.wanted;
  if (used * 2 >= runs) return undefined;
  const seen = `It was used in only ${used} of ${runs} runs that should use it, so the scores say little about it`;
  return kind === "skill" || kind === "agent"
    ? `${seen}: its description may not say when to use it.`
    : `${seen}.`;
}

function verdictMeaning({ arm, kind }: ProofResult): string[] {
  const { verdict: v, delta } = arm;
  if (v.onlyIn) {
    return [
      `Only ${v.onlyIn} is ${v.kind === "helps" ? "worse" : "better"} without it by more than chance.`,
      "The other cases do not show it: more cases of that kind would tell whether it holds.",
    ];
  }
  switch (v.kind) {
    case "helps":
      return ["Without it the results of these cases are worse, by more than chance."];
    case "harms":
      return ["Without it the results of these cases are better, by more than chance."];
    case "no-difference":
      return [
        v.p !== null && v.p <= VERDICT.alpha && delta !== null
          ? `The difference is smaller than ${VERDICT.minDelta}, which counts as none.`
          : "The difference is no larger than chance gives.",
        `Only these ${v.cases} cases were tested: it may still help with other work.`,
      ];
    case "not-used":
      return kind === "skill" || kind === "agent"
        ? [
            "The agent used it in no run, so these scores say nothing about it.",
            "Its description may not say when to use it: work on that before you delete it.",
          ]
        : ["It took part in no run, so these scores say nothing about it."];
    case "not-enough-data":
      return [`There is no verdict yet: ${missingText(v) || "no case was scored on both sides"}.`];
  }
}

/**
 * How many of the cases carry the result. A mean over six cases hides that one
 * of them made all the difference, or that half of them could not show any.
 */
export function tellingText({ arm }: ProofResult): string | undefined {
  const scored = arm.scenarios.filter((s) => s.with !== null && s.without !== null);
  if (scored.length === 0 || arm.verdict.kind === "not-used") return undefined;
  const differ = scored.filter(
    (s) => Math.abs((s.with as number) - (s.without as number)) > 1e-9,
  ).length;
  const always = (how: "failed" | "passed") => scored.filter((s) => s.always === how).length;
  const parts = (["failed", "passed"] as const).flatMap((how) =>
    always(how) > 0 ? [`${always(how)} always ${how}`] : [],
  );
  return `The score differs in ${differ} of ${plural(scored.length, "case")}${
    parts.length > 0 ? `; ${parts.join(" and ")}, with it and without it` : ""
  }.`;
}

/** Cases that always fail are the ones to look at: they cost runs and show nothing. */
export const tooHardText = ({ arm }: ProofResult): string | undefined =>
  arm.verdict.kind !== "not-used" && arm.scenarios.some((s) => s.always === "failed")
    ? "A case that always fails shows nothing: its task or its criterion may be too hard."
    : undefined;

export const deltaText = ({ delta }: ArmComparison): string => {
  if (delta === null) return "";
  const n = Math.round(delta * 100) / 100;
  return `${n > 0 ? "+" : ""}${n.toFixed(2)}`;
};

export const useText = ({ use }: ProofResult): string => {
  const parts = [
    ...(use.wanted ? [`${use.wanted.used} of ${use.wanted.runs} runs that should use it`] : []),
    ...(use.unwanted ? [`${use.unwanted.used} of ${use.unwanted.runs} runs that should not`] : []),
  ];
  return parts.length > 0
    ? `in ${parts.join(", in ")}`
    : "not known: no case asks for it, or it leaves no trace";
};

export const casesText = ({ arm, written }: ProofResult): string =>
  `${plural(arm.verdict.cases, "case")} scored on both sides, at least ${arm.verdict.runs} runs of each per side${
    written ? `; ${written.cases} written by a model` : ""
  }`;

export const costText = ({ costUsd, written }: ProofResult): string =>
  `${usd(costUsd)}${written ? ` and ${usd(written.costUsd)} for writing the cases` : ""}`;

export const thresholdText = `a difference counts at ${VERDICT.alpha} or less and from ${VERDICT.minDelta} up`;

const clipped = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function resultText(r: ProofResult): string {
  const { arm, range } = r;
  const v = arm.verdict;
  const delta = deltaText(arm);
  const row = (name: string, text: string) => `  ${name.padEnd(8)}${text}`;
  const notes = [tellingText(r), tooHardText(r)].filter((line) => line !== undefined);
  const out = [
    "",
    `${r.label} on ${arm.vendor}: ${verdictWord(v)}`,
    ...meaning(r).map((line) => `  ${line}`),
    ...notes.map((line) => `  ${line}`),
    ...(v.kind === "no-difference" ? ["  A small effect needs more --runs or --cases."] : []),
    "",
    row(
      "score",
      `${scoreText(arm.with)} with it, ${scoreText(arm.without)} without it${delta ? ` (${delta})` : ""}`,
    ),
    row(
      "spread",
      `single runs: ${spanText(range.with)} with it, ${spanText(range.without)} without it`,
    ),
    ...(v.p === null ? [] : [row("chance", `${chanceText(v)}; ${thresholdText}`)]),
    row("used", useText(r)),
    row("runs", `${r.runs}: ${casesText(r)}`),
    row("model", [r.models.join(", ") || "not reported", ...(r.cli ? [r.cli] : [])].join("; ")),
    row("cost", costText(r)),
    "",
    "  with it -> without it",
    ...arm.scenarios.map(
      (s) =>
        `    ${s.dataset}/${s.scenario}: ${scoreText(s.with)} -> ${scoreText(s.without)}${alwaysText(s)}${
          s.use ? `, used in ${s.use.used} of ${s.use.runs}` : ""
        }`,
    ),
  ];
  if (r.broken) {
    out.push(
      "",
      `${plural(r.broken.runs, "run")} ended in an error and did not count: ${clipped(r.broken.error, 200)}`,
    );
  }
  if (r.stopped) out.push("", `partial: ${r.stopped}`);
  return `${out.join("\n")}\n`;
}
