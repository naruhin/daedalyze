import { basename } from "node:path";
import { localCounter, REMOVAL_SESSIONS } from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import { type ArmVerdict, compareArms } from "@daedalyze/runner";
import {
  type OptimizePlan,
  optimizePlan,
  type Proposal,
  type RunHooks,
  repositorySessions,
  runVendors,
  type Saving,
  selectProposals,
  type Undecided,
  type UndecidedReason,
  visible,
  withPatch,
} from "@daedalyze/server";
import { defaultStoreFile, TraceStore } from "@daedalyze/store";
import type { Command } from "commander";
import {
  EXIT,
  harnessOptions,
  hookLabel,
  type IO,
  json,
  type Terminal,
  withCommon,
} from "./common.ts";
import {
  outcomeJson,
  type RunOptions,
  type RunOutcome,
  runScenarios,
  type Variant,
} from "./dataset-run.ts";
import { previewAndWrite } from "./edit.ts";
import { type Harness, type HarnessOptions, loadHarness, UsageError } from "./harness.ts";
import { spentText } from "./model.ts";
import { type Cell, count, kindName, Page, plural, program, vendorName } from "./page.ts";
import { basisText, fewText, usageOption } from "./usage.ts";
import { chanceText, missingText } from "./verdict-text.ts";

interface OptimizeOptions extends RunOptions {
  only: string[];
  skip: string[];
  apply?: boolean;
  confirm?: string;
  verify?: boolean;
  tolerance?: string;
  all?: boolean;
  store?: string;
  usage?: string;
  describe: string[];
}

const REASONS: Record<UndecidedReason, string> = {
  "few-sessions": "fewer than 20 sessions",
  "log-gaps": "the logs leave out some of its runs",
  "not-logged": "its use leaves no trace in the logs",
  kind: "it did not run, but may guard a rare case",
  "relied-on": "never used, but another component refers to it",
  shared: "never used, but something else is read from the same file",
  "not-editable": "never used, but not in the files of the repository",
  refused: "never used, but it cannot be removed here",
  "no-saving": "never used, but removing it saves nothing at session start",
};
/** Undecided components shown in a terminal without `--all`. */
const SHOWN = 12;

type Nodes = ReadonlyMap<string, IRNode>;

const fewer = (tokens: number | null): string => (tokens === null ? "?" : count(-tokens));
/** `123 fewer tokens`, and what could not be counted. */
function savingText({ tokens, uncounted }: Saving): string {
  const parts = [
    ...(tokens === null ? [] : [`${plural(tokens, "token")} less at session start`]),
    ...(uncounted.length > 0 ? [`${plural(uncounted.length, "component")} of unknown size`] : []),
  ];
  return parts.join(", and ");
}
/** Removals are known by the component; a duplicate and what moves need their place too. */
const whyText = (p: Proposal): string =>
  p.action === "remove-duplicate" ? p.title : p.evidence.text;
const isRewrite = (p: Proposal): boolean =>
  p.action === "limit-to-paths" || p.action === "move-to-skill";
/** The description a new skill would get. */
const described = (p: Proposal): string | undefined =>
  p.patch.ops.flatMap((op) =>
    op.op === "create" && op.kind === "skill" && typeof op.fields?.description === "string"
      ? [op.fields.description]
      : [],
  )[0];
const nameOf = (u: Undecided, nodes: Nodes): string =>
  u.component.kind === "hook"
    ? hookLabel(nodes.get(u.component.id), u.component.name)
    : u.component.name;
const contextName = (c: { vendor: string; agent: string | null }) =>
  `${c.vendor}, ${c.agent === null ? "main agent" : `agent ${c.agent}`}`;

/**
 * With too few sessions nothing is proposed for removal, which must not read as "all is used".
 * Says how many are missing for each vendor that has some, and where the use can be seen.
 */
function tooFewText(plan: OptimizePlan, name: (vendor: string) => string): string | undefined {
  if (plan.usage) return undefined;
  const waiting = new Set(
    plan.undecided.flatMap((u) => (u.reason === "few-sessions" ? [u.component.vendor] : [])),
  );
  const has = Object.entries(plan.sessions).flatMap(([vendor, n]) =>
    waiting.has(vendor) && n > 0 && n < REMOVAL_SESSIONS
      ? [`${name(vendor)} has ${n} of the ${REMOVAL_SESSIONS} sessions it takes`]
      : [],
  );
  if (has.length === 0) return undefined;
  return `${has.join(", ")} to propose what to remove. ${program()} coverage shows what those used`;
}

function planText(plan: OptimizePlan, nodes: Nodes): string {
  const out: string[] = [];
  const n = plan.proposals.filter((p) => !p.optional).length;
  if (plan.usage) {
    const few = fewText(plan.usage);
    out.push(`judged by ${basisText(plan.usage)}`, ...(few ? [few] : []));
  }
  out.push(n === 0 ? "nothing to propose" : `${plural(n, "proposal")}: ${savingText(plan.total)}`);
  const tooFew = tooFewText(plan, (vendor) => vendor);
  if (tooFew) out.push(tooFew);
  for (const c of plan.total.contexts)
    out.push(`  ${contextName(c)}: ${c.base} -> ${c.head} tokens (${c.delta})`);
  plan.proposals.forEach((p, i) => {
    const { kind, name } = p.component;
    const what = isRewrite(p) ? p.title : `${kind} ${name}`;
    if (p.optional && !plan.proposals[i - 1]?.optional)
      out.push("changes when the model sees a text; only with --only:");
    out.push(`${i + 1}. ${fewer(p.saving.tokens)} tokens  ${what}`);
    out.push(`   ${whyText(p)}  [${p.evidence.origin}]`);
    const description = described(p);
    if (description) out.push(`   description: ${description}`);
    out.push(`   risk ${p.risk.level}: ${p.risk.text}`);
  });
  if (plan.undecided.length > 0) out.push("not proposed:");
  for (const u of plan.undecided)
    out.push(`  ${u.component.kind} ${nameOf(u, nodes)}: ${REASONS[u.reason]}  [${u.reason}]`);
  return `${visible(out.join("\n"))}\n`;
}

const dim = (text: string, more: Partial<Cell> = {}): Cell => ({ text, tone: "dim", ...more });

export function planView(
  plan: OptimizePlan,
  about: { nodes: Nodes; all: boolean; root: string },
  terminal: Terminal,
): string {
  const page = new Page(terminal, 108);
  const { undecided, total } = plan;
  const proposals = plan.proposals.filter((p) => !p.optional);
  const optional = plan.proposals.filter((p) => p.optional);
  const number = (p: Proposal) => String(plan.proposals.indexOf(p) + 1);
  const rewrite = (p: Proposal) => {
    const label = `${number(p).padStart(2)}  ${fewer(p.saving.tokens).padStart(6)}  `;
    page.beside(page.paint("ok", label), label.length, p.title);
    const indent = " ".repeat(label.length);
    page.beside(indent, label.length, p.evidence.text, "dim");
    const description = described(p);
    if (description) page.beside(indent, label.length, `Description: ${description}`, "dim");
  };
  const sessions = Object.values(plan.sessions).reduce((sum, n) => sum + n, 0);
  const { usage } = plan;
  page.heading(
    `Optimize ${basename(about.root) || about.root} · ${usage ? basisText(usage) : plural(sessions, "session")}`,
  );
  const few = usage && fewText(usage);
  if (few) page.level("warn", few);
  const tooFew = tooFewText(plan, vendorName);
  if (tooFew) page.level("info", `${tooFew}.`);
  if (proposals.length === 0) {
    if (!tooFew) page.level("ok", "Nothing to propose.");
  } else {
    page.beside("", 0, `${plural(proposals.length, "proposal")}: ${savingText(total)}`, "bold");
    page.line();
    // The agents share most of what goes; their lines would only repeat the main one.
    const main = total.contexts.filter((c) => c.agent === null);
    const agents = total.contexts.length - main.length;
    page.table(
      (main.length > 0 ? main : total.contexts).map((c) => [
        {
          text: `${vendorName(c.vendor)}, ${c.agent === null ? "main agent" : `agent ${c.agent}`}`,
        },
        { text: count(c.base), right: true },
        dim("→"),
        { text: count(c.head), right: true },
        { text: count(c.delta), right: true, tone: c.delta < 0 ? "ok" : "error" },
      ]),
    );
    if (main.length > 0 && agents > 0)
      page.beside("", 0, `${plural(agents, "subagent")} too; --format json has each.`, "dim");
    page.line();
    const removals = proposals.filter((p) => !isRewrite(p));
    const table = (rows: readonly Proposal[]) =>
      page.table([
        [
          dim("#", { right: true }),
          dim("tokens", { right: true }),
          dim("kind"),
          dim("component", { flex: true }),
          dim("risk"),
          dim("why"),
        ],
        ...rows.map((p): Cell[] => [
          dim(number(p), { right: true }),
          {
            text: fewer(p.saving.tokens),
            right: true,
            tone: p.saving.tokens === null ? "dim" : "ok",
          },
          { text: kindName(p.component.kind), tone: p.component.kind },
          { text: p.component.name, flex: true },
          { text: p.risk.level, tone: p.risk.level === "low" ? "dim" : "warn" },
          dim(p.action === "remove-duplicate" ? "written twice" : p.evidence.text),
        ]),
      ]);
    if (removals.length > 0) table(removals);
    proposals.filter(isRewrite).forEach((p, i) => {
      if (i > 0 || removals.length > 0) page.line();
      rewrite(p);
    });
    const twice = proposals.filter((p) => p.action === "remove-duplicate");
    if (twice.length > 0) page.line();
    for (const p of twice)
      page.beside(page.paint("dim", `#${number(p)}`.padEnd(5)), 5, `${p.title}.`, "dim");
  }
  if (optional.length > 0) {
    page.heading("Only if you choose it");
    page.beside(
      "",
      0,
      "These change when the model sees a text, so --apply leaves them out unless --only names them.",
      "dim",
    );
    for (const p of optional) {
      page.line();
      rewrite(p);
    }
  }
  if (undecided.length > 0) {
    page.heading("Not proposed");
    const shown = about.all ? undecided : undecided.slice(0, SHOWN);
    page.table(
      shown.map((u) => [
        {
          text: u.component.kind === "hook" ? "" : u.tokens === null ? "?" : count(u.tokens),
          right: true,
        },
        { text: kindName(u.component.kind), tone: u.component.kind },
        { text: nameOf(u, about.nodes), flex: true },
        dim(REASONS[u.reason]),
      ]),
    );
    if (shown.length < undecided.length)
      page.beside("", 0, `${undecided.length - shown.length} more; --all lists them.`, "dim");
  }
  const notes: string[] = [];
  const risks = new Map(plan.proposals.map((p) => [p.risk.text, p.risk.level]));
  for (const [text, level] of risks) notes.push(`Risk ${level}: ${text}.`);
  if (proposals.some((p) => p.saving.tokens === null))
    notes.push(
      `?: the size of MCP tool schemas is known only to the running server. ${program()} budget --measure-mcp asks it.`,
    );
  notes.push("Token counts are a local estimate.");
  if (sessions === 0)
    notes.push(`No session is imported, so nothing is known of use: ${program()} trace import`);
  if (plan.proposals.length > 0)
    notes.push(
      `Nothing was changed. ${program()} optimize --apply shows the change and asks; --only 1 or --skip 1 picks, by number or name.`,
      "--verify first runs your scenarios with and without the plan; it shows the cost and asks.",
    );
  if (plan.proposals.some(described))
    notes.push('--describe "<number>=<text>" gives a new skill your own description.');
  page.note(...notes);
  return page.text();
}

/** Proposals by number in the plan, component name, `kind:name` or id. */
function pick(plan: OptimizePlan, texts: readonly string[], option: string): Set<string> {
  const found = new Set<string>();
  for (const text of texts) {
    const names = ({ id, component: c, section }: Proposal) =>
      [id, ...(section ? [section.heading] : [c.id, c.name, `${c.kind}:${c.name}`])].includes(text);
    const byName = plan.proposals.filter(names);
    const byNumber = /^\d+$/.test(text) ? plan.proposals[Number(text) - 1] : undefined;
    const matches = byName.length > 0 ? byName : byNumber ? [byNumber] : [];
    const [match, ...others] = matches;
    if (!match) throw new UsageError(`${option} ${text}: no such proposal in the plan`);
    if (others.length > 0)
      throw new UsageError(
        `${option} ${text} fits several proposals; give a number or an id:\n${matches
          .map((p) => `  ${plan.proposals.indexOf(p) + 1}  ${p.id}`)
          .join("\n")}`,
      );
    found.add(match.id);
  }
  return found;
}

/** `--describe 4=text`: the description of the skill that proposal 4 creates. */
function describe(plan: OptimizePlan, texts: readonly string[]): OptimizePlan {
  const given = new Map<string, string>();
  for (const text of texts) {
    const at = text.indexOf("=");
    const description = text.slice(at + 1).trim();
    if (at < 1 || !description)
      throw new UsageError(`--describe takes <proposal>=<text>, not "${text}"`);
    const [id = ""] = pick(plan, [text.slice(0, at).trim()], "--describe");
    if (!plan.proposals.some((p) => p.id === id && described(p) !== undefined))
      throw new UsageError(`--describe ${text}: this proposal creates no skill`);
    given.set(id, description);
  }
  const proposals = plan.proposals.map((p): Proposal => {
    const description = given.get(p.id);
    if (description === undefined) return p;
    const ops = p.patch.ops.map((op) =>
      op.op === "create" && op.kind === "skill"
        ? { ...op, fields: { ...op.fields, description } }
        : op,
    );
    return { ...p, patch: { ops } };
  });
  return { ...plan, proposals };
}

// ---------- --verify ----------

/** The harness with the plan applied, as one arm for each vendor whose sessions it changes. */
async function variantOf(
  harness: Harness,
  target: HarnessOptions,
  plan: OptimizePlan,
): Promise<Variant> {
  const byId = new Map(harness.ir.nodes.map((n) => [n.id, n]));
  const vendors = new Set([
    ...plan.total.contexts.map((c) => c.vendor),
    ...plan.total.uncounted.flatMap((id) => byId.get(id)?.vendor ?? []),
  ]);
  const changed = await withPatch(harness, target, plan.patch, async (after, edits) => ({
    ir: after.ir,
    edits,
  }));
  if ("refused" in changed)
    throw new UsageError(visible(changed.refused.map((r) => r.reason).join("\n")));
  const { ir, edits } = changed.result;
  const left = new Set(ir.nodes.map((n) => n.id));
  const gone = harness.ir.nodes.filter((n) => !left.has(n.id));
  const arms = runVendors(harness)
    .filter((vendor) => vendors.has(vendor))
    .map((vendor) => {
      const own = gone.filter((n) => n.vendor === vendor);
      return {
        id: `optimize:${vendor}`,
        vendor,
        label: "the plan",
        edits,
        removed: new Set(own.map((n) => n.id)),
        mcpOff: own.filter((n) => n.kind === "mcpServer").map((n) => n.name),
        ir,
      };
    });
  if (arms.length === 0) throw new UsageError("the plan changes no vendor that scenarios can run");
  return {
    arms,
    share: "with the plan applied",
    arm: "with the plan",
    stored: { optimize: plan.proposals.filter((p) => !p.optional).map((p) => p.id) },
  };
}

interface ScenarioCheck {
  vendor: string;
  dataset: string;
  scenario: string;
  /** Mean scores; `null` when it has none. */
  before: number | null;
  after: number | null;
  verdict: "worse" | "not worse" | "unknown";
}

interface Verification {
  /** `unknown`: at least one scenario has no score on one side, and none got worse. */
  verdict: ScenarioCheck["verdict"];
  tolerance: number;
  scenarios: ScenarioCheck[];
  /** By vendor, over all scenarios: whether the difference is more than chance. */
  chance: { vendor: string; delta: number | null; verdict: ArmVerdict }[];
}

function verification({ batch }: RunOutcome, tolerance: number): Verification {
  const arms = compareArms(batch.records);
  const scenarios = arms.flatMap((arm) =>
    arm.scenarios.map((s): ScenarioCheck => {
      const { with: before, without: after, dataset, scenario } = s;
      const verdict =
        before === null || after === null
          ? "unknown"
          : // 1e-9: means of thirds are not exact.
            before - after > tolerance + 1e-9
            ? "worse"
            : "not worse";
      return { vendor: arm.vendor, dataset, scenario, before, after, verdict };
    }),
  );
  const has = (verdict: ScenarioCheck["verdict"]) => scenarios.some((s) => s.verdict === verdict);
  return {
    verdict: has("worse")
      ? "worse"
      : has("unknown") || scenarios.length === 0
        ? "unknown"
        : "not worse",
    tolerance,
    scenarios,
    chance: arms.map(({ vendor, delta, verdict }) => ({ vendor, delta, verdict })),
  };
}

const oneScenario = ({ onlyIn }: ArmVerdict) =>
  onlyIn ? `, but only in one scenario: ${onlyIn}` : "";

/** The arm has the plan applied: what "helps" is what the plan takes away. */
function planChance(v: ArmVerdict): string {
  switch (v.kind) {
    case "helps":
      return `the plan lowers the score by more than chance, ${chanceText(v)}${oneScenario(v)}`;
    case "harms":
      return `the plan raises the score by more than chance, ${chanceText(v)}${oneScenario(v)}`;
    case "no-difference":
      return `no difference shown over all scenarios, ${chanceText(v)}`;
    default:
      return `too little to tell a difference from chance: ${missingText(v)}`;
  }
}

function verificationText(check: Verification, ran: RunOutcome): string {
  const score = (n: number | null) => (n === null ? "-" : n.toFixed(2));
  const out = ["", "check: mean score as it is and with the plan"];
  for (const s of check.scenarios)
    out.push(
      `  ${s.verdict === "worse" ? "WORSE" : s.verdict === "unknown" ? "?    " : "ok   "}  ${s.dataset}/${s.scenario} (${s.vendor}): ${score(s.before)} -> ${score(s.after)}`,
    );
  const worse = check.scenarios.filter((s) => s.verdict === "worse").length;
  out.push(
    check.verdict === "worse"
      ? `regression: ${worse} of ${plural(check.scenarios.length, "scenario")} worse with the plan`
      : check.verdict === "unknown"
        ? "not decided: some scenarios have no score to compare"
        : `no scenario is worse with the plan (${plural(check.scenarios.length, "scenario")})`,
  );
  for (const c of check.chance) out.push(`  ${c.vendor}: ${planChance(c.verdict)}`);
  out.push(`cost ${spentText(ran.batch)}`);
  if (ran.batch.stopped) out.push(`partial: ${ran.batch.stopped}`);
  return `${visible(out.join("\n"))}\n`;
}

/** Options that only mean something for the runs of `--verify`. */
const RUN_OPTIONS = [
  ["yes", "--yes"],
  ["dryRun", "--dry-run"],
  ["runs", "--runs"],
  ["tolerance", "--tolerance"],
  ["maxCost", "--max-cost"],
  ["scenario", "--scenario"],
  ["dataset", "--dataset"],
  ["judgeModel", "--judge-model"],
  ["runStore", "--run-store"],
] as const;

const collect = (value: string, all: string[]): string[] => [...all, value];

export function registerOptimizeCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
  hooks: RunHooks = {},
): void {
  withCommon(
    root
      .command("optimize")
      .description(
        "what to change so that sessions start with fewer tokens; no model calls without --verify",
      ),
    ["text", "json"],
  )
    .option("--only <proposal>", "only this proposal: number, name or id; repeatable", collect, [])
    .option("--skip <proposal>", "without this proposal; repeatable", collect, [])
    .option(
      "--describe <proposal=text>",
      "description of the skill that a proposal creates; repeatable",
      collect,
      [],
    )
    .option("--apply", "show the change of the files, and write it once you confirm")
    .option("--confirm <id>", "with --apply: write the change with this preview id, without asking")
    .option(
      "--verify",
      "run the scenarios as it is and with the plan, and compare the scores; asks first, costs money",
    )
    .option("--tolerance <score>", "with --verify: a score may be this much lower (default: 0)")
    .option("--runs <n>", "with --verify: runs per scenario and side")
    .option("--scenario <names...>", "with --verify: only these scenarios")
    .option("--dataset <name>", "with --verify: only this dataset")
    .option("--max-cost <usd>", "with --verify: stop starting runs once they cost this much")
    .option("--parallel <n>", "with --verify: runs at once", "1")
    .option("--judge-model <id>", "with --verify: model of the judge for llm graders")
    .option(
      "--judge-via <vendor>",
      "with --verify: vendor CLI that answers the judge",
      "claude-code",
    )
    .option("--no-judge", "with --verify: leave llm graders unknown")
    .option("--dry-run", "with --verify: show the runs and their cost, run nothing")
    .option("--yes", "with --verify: start the runs without asking")
    .option("--run-store <file>", "with --verify: run results database")
    .option(
      "--usage <file>",
      "judge by the counts of a team (`usage merge`) instead of the sessions of this machine",
    )
    .option("--all", "list everything that is not proposed")
    .option("--store <file>", "session store (default: the user cache directory)")
    .action(async (path: string, options: OptimizeOptions) => {
      if (options.confirm !== undefined && !options.apply)
        throw new UsageError("--confirm goes with --apply");
      const stray = RUN_OPTIONS.find(([key]) => options[key] !== undefined);
      if (!options.verify && stray) throw new UsageError(`${stray[1]} goes with --verify`);
      const tolerance = Number(options.tolerance ?? 0);
      if (!(tolerance >= 0 && tolerance <= 1))
        throw new UsageError("--tolerance must be a number from 0 to 1");
      const target = harnessOptions(path, options);
      const harness = await loadHarness(target);
      const counter = localCounter();
      let plan: OptimizePlan;
      if (options.usage)
        plan = await optimizePlan(target, [], counter, harness, usageOption(options.usage));
      else {
        const store = await TraceStore.open(options.store ?? defaultStoreFile());
        try {
          const sessions = repositorySessions(store, harness.repo.root);
          plan = await optimizePlan(target, sessions, counter, harness);
        } finally {
          store.close();
        }
      }
      plan = describe(plan, options.describe);
      if (options.only.length + options.skip.length > 0) {
        const only = pick(plan, options.only, "--only");
        const skip = pick(plan, options.skip, "--skip");
        const chosen = plan.proposals
          .filter((p) => (only.size === 0 ? !p.optional : only.has(p.id)) && !skip.has(p.id))
          .map((p) => p.id);
        const left = plan.proposals.filter((p) => !chosen.includes(p.id));
        const idle = pick(
          plan,
          options.describe.map((t) => t.slice(0, t.indexOf("=")).trim()),
          "--describe",
        );
        if (left.some((p) => idle.has(p.id)))
          throw new UsageError(
            "--describe names a proposal that is not chosen; add it with --only",
          );
        plan = await selectProposals(target, plan, new Set(chosen), counter, harness);
      } else if (options.apply && options.describe.length > 0)
        throw new UsageError("--describe names a proposal that is not chosen; add it with --only");
      const asJson = options.format === "json";
      const nodes = new Map(harness.ir.nodes.map((n) => [n.id, n]));
      const about = { nodes, all: options.all === true, root: harness.repo.root };
      const show = () =>
        io.stdout(io.terminal ? planView(plan, about, io.terminal) : planText(plan, nodes));
      if (!options.verify) {
        if (options.apply) await previewAndWrite(plan.patch, path, options, io, onExit);
        else {
          if (asJson) io.stdout(json(plan));
          else show();
          onExit(EXIT.ok);
        }
        return;
      }

      if (!asJson) show();
      if (plan.patch.ops.length === 0) {
        if (asJson) io.stdout(json({ ...plan, verify: null }));
        else io.stderr("nothing to check: the plan changes nothing, --only picks what it may\n");
        onExit(EXIT.ok);
        return;
      }
      const variant = await variantOf(harness, target, plan);
      const ran = await runScenarios(harness, { ...options, threshold: "1" }, io, hooks, variant);
      if ("dryRun" in ran) {
        if (asJson) io.stdout(json({ ...plan, verify: ran.dryRun }));
        onExit(EXIT.ok);
        return;
      }
      const check = verification(ran, tolerance);
      const { threshold: _, ...outcome } = outcomeJson(ran);
      const verify = { ...outcome, ...check };
      if (!asJson) io.stdout(verificationText(check, ran));
      if (check.verdict === "not worse" && options.apply) {
        await previewAndWrite(plan.patch, path, options, io, onExit, { verify });
        return;
      }
      if (asJson) io.stdout(json({ ...plan, verify }));
      if (options.apply)
        io.stderr("not applied: the check did not show that the plan does no harm\n");
      onExit(
        check.verdict === "worse"
          ? EXIT.findings
          : check.verdict === "unknown"
            ? EXIT.partial
            : EXIT.ok,
      );
    });
}
