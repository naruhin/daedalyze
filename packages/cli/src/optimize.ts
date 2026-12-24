import { basename } from "node:path";
import { localCounter } from "@daedalyze/engine";
import type { IRNode } from "@daedalyze/ir";
import {
  type OptimizePlan,
  optimizePlan,
  type Proposal,
  repositorySessions,
  type Saving,
  selectProposals,
  type Undecided,
  type UndecidedReason,
  visible,
} from "@daedalyze/server";
import { defaultStoreFile, TraceStore } from "@daedalyze/store";
import type { Command } from "commander";
import {
  type CommonOptions,
  EXIT,
  harnessOptions,
  hookLabel,
  type IO,
  json,
  type Terminal,
  withCommon,
} from "./common.ts";
import { previewAndWrite } from "./edit.ts";
import { loadHarness, UsageError } from "./harness.ts";
import { type Cell, count, kindName, Page, plural, program, vendorName } from "./page.ts";

interface OptimizeOptions extends CommonOptions {
  only: string[];
  skip: string[];
  apply?: boolean;
  confirm?: string;
  all?: boolean;
  store?: string;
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
/** A duplicate is known by its place, anything else by its name. */
const whyText = (p: Proposal): string =>
  p.action === "remove-duplicate" ? p.title : p.evidence.text;
const nameOf = (u: Undecided, nodes: Nodes): string =>
  u.component.kind === "hook"
    ? hookLabel(nodes.get(u.component.id), u.component.name)
    : u.component.name;
const contextName = (c: { vendor: string; agent: string | null }) =>
  `${c.vendor}, ${c.agent === null ? "main agent" : `agent ${c.agent}`}`;

function planText(plan: OptimizePlan, nodes: Nodes): string {
  const out: string[] = [];
  const n = plan.proposals.length;
  out.push(n === 0 ? "nothing to propose" : `${plural(n, "proposal")}: ${savingText(plan.total)}`);
  for (const c of plan.total.contexts)
    out.push(`  ${contextName(c)}: ${c.base} -> ${c.head} tokens (${c.delta})`);
  plan.proposals.forEach((p, i) => {
    const { kind, name } = p.component;
    out.push(`${i + 1}. ${fewer(p.saving.tokens)} tokens  ${kind} ${name}`);
    out.push(`   ${whyText(p)}  [${p.evidence.origin}]`);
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
  const { proposals, undecided, total } = plan;
  const sessions = Object.values(plan.sessions).reduce((sum, n) => sum + n, 0);
  page.heading(`Optimize ${basename(about.root) || about.root} · ${plural(sessions, "session")}`);
  if (proposals.length === 0) page.level("ok", "Nothing to propose.");
  else {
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
    page.table([
      [
        dim("#", { right: true }),
        dim("tokens", { right: true }),
        dim("kind"),
        dim("component", { flex: true }),
        dim("risk"),
        dim("why"),
      ],
      ...proposals.map((p, i): Cell[] => [
        dim(String(i + 1), { right: true }),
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
    const twice = proposals.filter((p) => p.action === "remove-duplicate");
    if (twice.length > 0) page.line();
    for (const p of twice)
      page.beside(
        page.paint("dim", `#${proposals.indexOf(p) + 1}`.padEnd(5)),
        5,
        `${p.title}.`,
        "dim",
      );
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
  const risks = new Map(proposals.map((p) => [p.risk.level, p.risk.text]));
  for (const [level, text] of risks) notes.push(`Risk ${level}: ${text}.`);
  if (proposals.some((p) => p.saving.tokens === null))
    notes.push("?: the size of MCP tool schemas is known only to the running server.");
  notes.push("Token counts are a local estimate.");
  if (sessions === 0)
    notes.push(`No session is imported, so nothing is known of use: ${program()} trace import`);
  if (proposals.length > 0)
    notes.push(
      `Nothing was changed. ${program()} optimize --apply shows the change and asks; --only 1 or --skip 1 picks, by number or name.`,
    );
  page.note(...notes);
  return page.text();
}

/** Proposals by number in the plan, component name, `kind:name` or id. */
function pick(plan: OptimizePlan, texts: readonly string[], option: string): Set<string> {
  const found = new Set<string>();
  for (const text of texts) {
    const names = ({ id, component: c }: Proposal) =>
      [id, c.id, c.name, `${c.kind}:${c.name}`].includes(text);
    const byName = plan.proposals.filter(names);
    const byNumber = /^\d+$/.test(text) ? plan.proposals[Number(text) - 1] : undefined;
    const matches = byName.length > 0 ? byName : byNumber ? [byNumber] : [];
    const [match, ...others] = matches;
    if (!match) throw new UsageError(`${option} ${text}: no such proposal in the plan`);
    if (others.length > 0)
      throw new UsageError(
        `${option} ${text} fits several proposals; give a number or an id:\n${matches
          .map((p) => `  ${plan.proposals.indexOf(p) + 1}  ${p.component.id}`)
          .join("\n")}`,
      );
    found.add(match.id);
  }
  return found;
}

const collect = (value: string, all: string[]): string[] => [...all, value];

export function registerOptimizeCommand(
  root: Command,
  io: IO,
  onExit: (code: number) => void,
): void {
  withCommon(
    root
      .command("optimize")
      .description("what to change so that sessions start with fewer tokens; no model calls"),
    ["text", "json"],
  )
    .option("--only <proposal>", "only this proposal: number, name or id; repeatable", collect, [])
    .option("--skip <proposal>", "without this proposal; repeatable", collect, [])
    .option("--apply", "show the change of the files, and write it once you confirm")
    .option("--confirm <id>", "with --apply: write the change with this preview id, without asking")
    .option("--all", "list everything that is not proposed")
    .option("--store <file>", "session store (default: the user cache directory)")
    .action(async (path: string, options: OptimizeOptions) => {
      if (options.confirm !== undefined && !options.apply)
        throw new UsageError("--confirm goes with --apply");
      const target = harnessOptions(path, options);
      const harness = await loadHarness(target);
      const counter = localCounter();
      const store = await TraceStore.open(options.store ?? defaultStoreFile());
      let plan: OptimizePlan;
      try {
        const sessions = repositorySessions(store, harness.repo.root);
        plan = await optimizePlan(target, sessions, counter, harness);
      } finally {
        store.close();
      }
      if (options.only.length + options.skip.length > 0) {
        const only = pick(plan, options.only, "--only");
        const skip = pick(plan, options.skip, "--skip");
        const ids = plan.proposals.map((p) => p.id);
        const chosen = ids.filter((id) => (only.size === 0 || only.has(id)) && !skip.has(id));
        plan = await selectProposals(target, plan, new Set(chosen), counter, harness);
      }
      if (options.apply) {
        await previewAndWrite(plan.patch, path, options, io, onExit);
        return;
      }
      const nodes = new Map(harness.ir.nodes.map((n) => [n.id, n]));
      if (options.format === "json") io.stdout(json(plan));
      else if (io.terminal)
        io.stdout(
          planView(
            plan,
            { nodes, all: options.all === true, root: harness.repo.root },
            io.terminal,
          ),
        );
      else io.stdout(planText(plan, nodes));
      onExit(EXIT.ok);
    });
}
