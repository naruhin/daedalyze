import type { IRPatch } from "@daedalyze/adapter-kit";
import {
  type FindingFix,
  type FixableFinding,
  fixer,
  lint,
  lintConfig,
  normalize,
  REMOVAL_SESSIONS,
  type RemovalObstacle,
  removalObstacle,
  type TokenCounter,
  type TraceSession,
  type UsageBasis,
  type UsageFile,
  usageCoverage,
} from "@daedalyze/engine";
import type { HarnessIR, IRNode, NodeKind, Origin, SourceRef } from "@daedalyze/ir";
import { budgetDelta } from "./delta.ts";
import { fixesFor, realFilesOf, refusalsOf, withPatch } from "./edit.ts";
import {
  budgetReports,
  coverageReport,
  type Harness,
  type HarnessOptions,
  loadHarness,
  UsageError,
  type VendorReport,
} from "./host.ts";

import { bodyOf, rewritesOf, withoutLines } from "./rewrites.ts";

/**
 * What to change so that sessions start with fewer tokens. Every saving is the
 * difference between two budgets, now and with the patch applied in memory, so
 * it is what `dz budget` reports after writing. No model, no network.
 */

/** Tokens at the start of one kind of session, now and after the change. */
export interface SavingContext {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
  base: number;
  head: number;
  delta: number;
}

export interface Saving {
  origin: Extract<Origin, "computed">;
  /**
   * Fewer tokens at the start of a session with the main agent; of several
   * vendors the one that saves most. `null` when nothing of it can be counted.
   */
  tokens: number | null;
  /** Ids of loaded components that go and whose size is not known, e.g. MCP servers. */
  uncounted: string[];
  contexts: SavingContext[];
}

export type ProposalAction =
  | "remove-unused"
  | "remove-duplicate"
  /** Load an instruction only for work on some paths, where the vendor can. */
  | "limit-to-paths"
  /** Move a section of an instruction into a skill. */
  | "move-to-skill";

export interface Proposal {
  /** Stable as long as the component is the same: `<action>:<node id>`, for a section with its heading. */
  id: string;
  action: ProposalAction;
  title: string;
  /**
   * It changes when the model sees a text, not only what nobody used: it is no
   * part of `total` and `patch` until it is chosen.
   */
  optional?: true;
  component: OptimizeComponent;
  /** The section of the component that moves: its heading and its lines in the body. */
  section?: { heading: string; lines: [number, number] };
  /** Of this proposal alone. Savings overlap; `OptimizePlan.total` is for all of them together. */
  saving: Saving;
  /** `observed`: from imported sessions. `computed`: from the files. */
  evidence: { origin: Extract<Origin, "observed" | "computed">; text: string; sessions?: number };
  risk: { level: "low" | "medium" | "high"; text: string };
  patch: IRPatch;
}

export interface OptimizeComponent {
  id: string;
  kind: NodeKind;
  name: string;
  vendor: string;
  source: SourceRef;
}

export type UndecidedReason =
  /** Fewer sessions than a removal needs. */
  | "few-sessions"
  /** The logs of some sessions leave out runs of the hook. */
  | "log-gaps"
  /** The logs never show whether it was of use, e.g. an instruction loaded at every start. */
  | "not-logged"
  /** The adapter cannot write the change, or not together with the rest of the plan. */
  | "refused"
  /** It would go, but the session start would not get smaller. */
  | "no-saving"
  | RemovalObstacle;

/** A component without a logged use that is not proposed for removal. */
export interface Undecided {
  component: OptimizeComponent;
  reason: UndecidedReason;
  /** Its tokens at session start; `null` when not known, 0 for hooks. */
  tokens: number | null;
  /** Sessions it was looked for in. */
  sessions: number;
}

export interface OptimizePlan {
  counter: VendorReport["report"]["counter"] | null;
  /** Sessions by vendor: the imported ones, or those behind the usage file. */
  sessions: Record<string, number>;
  /** Set when it judges by a usage file instead of the sessions of this machine. */
  usage?: UsageBasis;
  /** Largest saving first, those that cannot be counted last; then the optional ones, likewise. */
  proposals: Proposal[];
  /** All proposals applied together, except the optional ones. */
  total: Saving;
  patch: IRPatch;
  undecided: Undecided[];
}

const OBSERVED_KINDS = new Set<NodeKind>([
  "skill",
  "command",
  "agent",
  "mcpServer",
  "hook",
  "instruction",
  "document",
]);

/** Previews computed at the same time: each one reads the harness again. */
const PARALLEL = 8;

async function inParallel<T, R>(items: readonly T[], work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await work(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
  return results;
}

const componentOf = ({ id, kind, name, vendor, source }: IRNode): OptimizeComponent => ({
  id,
  kind,
  name,
  vendor,
  source,
});

function savingOf(before: VendorReport[], after: VendorReport[]): Saving {
  const contexts: SavingContext[] = [];
  const uncounted = new Set<string>();
  for (const { vendor, agent, base, head, delta, lines } of budgetDelta(before, after).entries) {
    // An agent that goes has no session start left to compare.
    if (base === null || head === null) continue;
    for (const line of lines)
      if (line.change === "removed" && line.base === null) uncounted.add(line.nodeId);
    if (delta !== 0) contexts.push({ vendor, agent, base, head, delta });
  }
  const main = contexts.filter((c) => c.agent === null).map((c) => -c.delta);
  return {
    origin: "computed",
    tokens: main.length > 0 ? Math.max(...main) : uncounted.size > 0 ? null : 0,
    uncounted: [...uncounted].sort(),
    contexts,
  };
}

const saves = (saving: Saving): boolean =>
  saving.uncounted.length > 0 || saving.contexts.some((c) => c.delta < 0);

/** Tokens of each component at session start: of the main agent, or of an agent that has it. */
function startCosts(reports: readonly VendorReport[]): Map<string, number | null> {
  const costs = new Map<string, number | null>();
  const mainFirst = [...reports].sort(
    (a, b) => Number("agent" in a.report.at) - Number("agent" in b.report.at),
  );
  for (const { report } of mainFirst) {
    const here = new Map<string, number | null>();
    for (const { nodeId, tokens } of report.lines) {
      const known = here.get(nodeId);
      here.set(nodeId, known == null ? tokens : known + (tokens ?? 0));
    }
    for (const [id, tokens] of here) if (!costs.has(id)) costs.set(id, tokens);
  }
  return costs;
}

export const exportsText = (n: number): string => `${n} export${n === 1 ? "" : "s"}`;

interface Candidate {
  proposal: Omit<Proposal, "saving">;
  finding: FixableFinding;
}

const bySaving = (a: Proposal, b: Proposal): number =>
  (b.saving.tokens ?? -1) - (a.saving.tokens ?? -1) || a.id.localeCompare(b.id, "en");

interface Measured {
  proposal: Proposal;
  finding: FixableFinding;
  /** Ids that are not in the harness any more. */
  gone: ReadonlySet<string>;
}

/** The harness without some nodes, to ask whether a fix still holds after others. */
const without = (ir: HarnessIR, gone: ReadonlySet<string>): HarnessIR => ({
  ...ir,
  nodes: ir.nodes.filter((n) => !gone.has(n.id)),
  edges: ir.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)),
});

export async function optimizePlan(
  options: HarnessOptions,
  sessions: readonly TraceSession[],
  counter: TokenCounter,
  loaded?: Harness,
  /** Judges by these counts; `sessions` are then those of nobody and should be empty. */
  usage?: UsageFile,
): Promise<OptimizePlan> {
  const harness = loaded ?? (await loadHarness(options));
  const { ir } = harness;
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const perVendor: Record<string, number> = {};
  for (const { vendor } of sessions) perVendor[vendor] = (perVendor[vendor] ?? 0) + 1;
  for (const [vendor, of] of Object.entries(usage?.vendors ?? {})) perVendor[vendor] = of.sessions;

  const [before, realFile, fixesOf] = await Promise.all([
    budgetReports(harness, {}, counter, true),
    realFilesOf(harness),
    fixesFor(harness),
  ]);
  const cost = startCosts(before);
  const merged = usage && usageCoverage(ir, usage, { minSessions: REMOVAL_SESSIONS });
  const coverage = merged ?? coverageReport(harness, sessions, { minSessions: REMOVAL_SESSIONS });
  const counted = merged ? `, counted over ${exportsText(merged.basis.exports)}` : "";
  const undecided = new Map<string, Undecided>();
  const undecide = (node: IRNode, reason: UndecidedReason, searched: number) => {
    const tokens = node.kind === "hook" ? 0 : (cost.get(node.id) ?? null);
    undecided.set(node.id, { component: componentOf(node), reason, tokens, sessions: searched });
  };

  // ---------- what could go ----------
  const candidates: Candidate[] = [];
  const add = (
    action: ProposalAction,
    node: IRNode,
    fix: FindingFix,
    finding: FixableFinding,
    rest: Pick<Proposal, "evidence" | "risk">,
  ) =>
    candidates.push({
      finding,
      proposal: {
        id: `${action}:${node.id}`,
        action,
        title: fix.title,
        component: componentOf(node),
        ...rest,
        patch: fix.patch,
      },
    });

  const neverUsed = new Map(
    coverage.findings.flatMap((f) =>
      f.code === "trace/never-used" && f.nodeId ? [[f.nodeId, f] as const] : [],
    ),
  );
  const rows = new Map(coverage.rows.map((row) => [row.nodeId, row]));
  const obstacle = removalObstacle(ir, { realFile });
  for (const node of ir.nodes) {
    // Switched off: it costs nothing and cannot be used. For hooks `never` is the normal mode.
    const off =
      node.load === "never" && (node.kind !== "hook" || node.ext?.notLoaded !== undefined);
    if (!OBSERVED_KINDS.has(node.kind) || off) continue;
    // Only what a session starts with matters here; hooks are named since they look removable.
    if (node.kind !== "hook" && !cost.has(node.id)) continue;
    const row = rows.get(node.id);
    if ((row?.uses ?? 0) > 0) continue;
    // A component that no export knows was looked for by nobody.
    const searched = merged ? (row?.searched ?? 0) : (perVendor[node.vendor] ?? 0);
    const finding = neverUsed.get(node.id);
    if (finding) {
      const [fix] = await fixesOf(finding);
      if (fix)
        add("remove-unused", node, fix, finding, {
          evidence: {
            origin: "observed",
            text: `not used in any of ${finding.searched} sessions${counted}`,
            sessions: finding.searched ?? 0,
          },
          risk: { level: "medium", text: "work that these sessions did not include may need it" },
        });
      else undecide(node, obstacle(node) ?? "refused", finding.searched ?? 0);
    } else if (row ? !row.observable : node.kind === "instruction" || node.kind === "document")
      undecide(node, "not-logged", searched);
    else if (row?.partial && searched >= REMOVAL_SESSIONS) undecide(node, "log-gaps", searched);
    else undecide(node, "few-sessions", searched);
  }

  for (const finding of lint(ir, lintConfig(harness.config), harness.diagnostics)) {
    const node = finding.nodeId ? byId.get(finding.nodeId) : undefined;
    if (finding.code !== "context/duplicate-rule" || !node) continue;
    const [fix] = await fixesOf(finding);
    if (!fix) continue;
    add("remove-duplicate", node, fix, finding, {
      evidence: { origin: "computed", text: "the same rule is in context from another file" },
      risk: { level: "low", text: "the other copy stays in context wherever this one is" },
    });
  }

  // ---------- what each one saves ----------
  const ids = (h: Harness) => new Set(h.ir.nodes.map((n) => n.id));
  const measure = async (change: IRPatch) => {
    const measured = await withPatch(harness, options, change, async (after) => {
      const left = ids(after);
      return {
        saving: savingOf(before, await budgetReports(after, {}, counter, true)),
        gone: new Set([...byId.keys()].filter((id) => !left.has(id))),
      };
    });
    return "refused" in measured ? undefined : measured.result;
  };
  const drop = ({ proposal }: Pick<Candidate, "proposal">, reason: UndecidedReason) => {
    const node = byId.get(proposal.component.id);
    // A copy of a rule that stays is a matter for `dz lint`.
    if (node && proposal.action === "remove-unused")
      undecide(node, reason, proposal.evidence.sessions ?? 0);
  };
  const measured = (
    await inParallel(candidates, async (candidate): Promise<Measured[]> => {
      const result = await measure(candidate.proposal.patch);
      if (!result || !saves(result.saving)) {
        drop(candidate, result ? "no-saving" : "refused");
        return [];
      }
      const { finding, proposal } = candidate;
      return [{ finding, proposal: { ...proposal, saving: result.saving }, gone: result.gone }];
    })
  ).flat();
  measured.sort((a, b) => bySaving(a.proposal, b.proposal));

  // ---------- what goes together ----------
  const combine = async (oneByOne: boolean) => {
    const chosen: Measured[] = [];
    const refused: Measured[] = [];
    const gone = new Set<string>();
    let ops: IRPatch["ops"] = [];
    for (const next of measured) {
      if (gone.has(next.proposal.component.id)) continue;
      // Of two copies of a rule each may go, but not both: ask again without what goes already.
      if (
        next.proposal.action === "remove-duplicate" &&
        fixer(without(ir, gone), { realFile })(next.finding).length === 0
      )
        continue;
      const more = [...ops, ...next.proposal.patch.ops];
      if (oneByOne && (await refusalsOf(harness, { ops: more })).length > 0) {
        refused.push(next);
        continue;
      }
      chosen.push(next);
      ops = more;
      for (const id of next.gone) gone.add(id);
    }
    return { chosen, refused, patch: { ops } };
  };
  // Nearly always all of it goes together; only otherwise each one is tried on top of the others.
  let plan = await combine(false);
  if ((await refusalsOf(harness, plan.patch)).length > 0) plan = await combine(true);
  for (const next of plan.refused) drop(next, "refused");
  const { chosen, patch } = plan;
  // Which copies are kept is known only now: one of them may go by another proposal.
  for (const c of chosen) {
    if (c.proposal.action !== "remove-duplicate") continue;
    const others = new Set(chosen.flatMap((o) => (o === c ? [] : [...o.gone])));
    for (const id of c.gone) others.delete(id);
    const [fix] = fixer(without(ir, others), { realFile })(c.finding);
    if (fix) c.proposal.title = fix.title;
  }
  // ---------- what the user may choose besides ----------
  const rewrites = await rewritesOf(harness, sessions, counter, realFile);
  const optional = (
    await inParallel(rewrites, async (rewrite): Promise<Proposal[]> => {
      const { action, node, part, title, evidence, risk, cut } = rewrite;
      const result = await measure(rewrite.patch);
      if (!result?.saving.contexts.some((c) => c.delta < 0)) return [];
      return [
        {
          id: `${action}:${node.id}${part ? `#${part}` : ""}`,
          action,
          title,
          optional: true,
          component: componentOf(node),
          ...(cut && part ? { section: { heading: part, lines: cut } } : {}),
          saving: result.saving,
          evidence,
          risk: { level: "high", text: risk },
          patch: rewrite.patch,
        },
      ];
    })
  )
    .flat()
    .sort(bySaving);

  const together = chosen.length > 0 ? await measure(patch) : undefined;

  return {
    counter: before[0]?.report.counter ?? null,
    sessions: perVendor,
    ...(merged ? { usage: merged.basis } : {}),
    proposals: [...chosen.map((c) => c.proposal), ...optional],
    total: together?.saving ?? savingOf([], []),
    patch,
    undecided: [...undecided.values()].sort(
      (a, b) =>
        (b.tokens ?? -1) - (a.tokens ?? -1) || a.component.id.localeCompare(b.component.id, "en"),
    ),
  };
}

/** One patch of several proposals: sections that leave one file are cut from it together. */
async function patchOf(harness: Harness, proposals: readonly Proposal[]): Promise<IRPatch> {
  const cuts = new Map<string, [number, number][]>();
  for (const { component, section } of proposals)
    if (section) cuts.set(component.id, [...(cuts.get(component.id) ?? []), section.lines]);
  const ops: IRPatch["ops"] = [];
  const cut = new Set<string>();
  for (const op of proposals.flatMap((p) => p.patch.ops)) {
    const lines = op.op === "setText" ? cuts.get(op.id) : undefined;
    if (op.op !== "setText" || !lines || lines.length < 2) ops.push(op);
    else if (!cut.has(op.id)) {
      cut.add(op.id);
      const node = harness.ir.nodes.find((n) => n.id === op.id);
      if (node) ops.push({ ...op, text: withoutLines(await bodyOf(harness, node), lines) });
    }
  }
  return { ops };
}

/** Rules of removed duplicates that are in context at every start no more. */
function lostRules(before: HarnessIR, after: HarnessIR, proposals: readonly Proposal[]): string[] {
  return proposals.flatMap(({ action, component }) => {
    const gone = before.nodes.find((n) => n.id === component.id);
    if (action !== "remove-duplicate" || gone?.kind !== "rule") return [];
    const kept = after.nodes.some(
      (n) =>
        n.kind === "rule" &&
        n.vendor === gone.vendor &&
        (n.load === "always" || n.load === gone.load) &&
        normalize(n.text) === normalize(gone.text),
    );
    return kept ? [] : [gone.text];
  });
}

/**
 * The plan with only some of its proposals, optional ones included; the total
 * is that of those together. Throws a `UsageError` when they do not go together.
 */
export async function selectProposals(
  options: HarnessOptions,
  plan: OptimizePlan,
  ids: ReadonlySet<string>,
  counter: TokenCounter,
  loaded?: Harness,
): Promise<OptimizePlan> {
  // What is chosen is part of the plan like the rest.
  const proposals = plan.proposals.flatMap(({ optional: _, ...p }) => (ids.has(p.id) ? [p] : []));
  if (proposals.length === 0)
    return { ...plan, proposals, patch: { ops: [] }, total: savingOf([], []) };
  const harness = loaded ?? (await loadHarness(options));
  const patch = await patchOf(harness, proposals);
  const before = await budgetReports(harness, {}, counter, true);
  const after = await withPatch(harness, options, patch, async (h) => ({
    budget: await budgetReports(h, {}, counter, true),
    lost: lostRules(harness.ir, h.ir, proposals),
  }));
  const apart = "apply some of them first, then make a new plan";
  if ("refused" in after)
    throw new UsageError(
      `these proposals do not go together; ${apart}:\n${after.refused.map((r) => `  ${r.reason}`).join("\n")}`,
    );
  const [lost] = after.result.lost;
  if (lost !== undefined)
    throw new UsageError(
      `these proposals do not go together: the copy of "${lost}" that is to stay would not be loaded at every start; ${apart}`,
    );
  return { ...plan, proposals, patch, total: savingOf(before, after.result.budget) };
}
