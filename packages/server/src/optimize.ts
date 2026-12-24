import type { IRPatch } from "@daedalyze/adapter-kit";
import {
  type FindingFix,
  type FixableFinding,
  fixer,
  lint,
  lintConfig,
  REMOVAL_SESSIONS,
  type RemovalObstacle,
  removalObstacle,
  type TokenCounter,
  type TraceSession,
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

export type ProposalAction = "remove-unused" | "remove-duplicate";

export interface Proposal {
  /** Stable as long as the component is the same: `<action>:<node id>`. */
  id: string;
  action: ProposalAction;
  title: string;
  component: OptimizeComponent;
  /** Of this proposal alone. Savings overlap; `OptimizePlan.total` is for all of them together. */
  saving: Saving;
  /** `observed`: from imported sessions. `computed`: from the files. */
  evidence: { origin: Extract<Origin, "observed" | "computed">; text: string; sessions?: number };
  risk: { level: "low" | "medium"; text: string };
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
  /** Imported sessions by vendor. */
  sessions: Record<string, number>;
  /** Largest saving first; those that cannot be counted last. */
  proposals: Proposal[];
  /** All proposals applied together. */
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

interface Candidate {
  proposal: Omit<Proposal, "saving">;
  finding: FixableFinding;
}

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
): Promise<OptimizePlan> {
  const harness = loaded ?? (await loadHarness(options));
  const { ir } = harness;
  const byId = new Map(ir.nodes.map((n) => [n.id, n]));
  const perVendor: Record<string, number> = {};
  for (const { vendor } of sessions) perVendor[vendor] = (perVendor[vendor] ?? 0) + 1;

  const [before, realFile, fixesOf] = await Promise.all([
    budgetReports(harness, {}, counter, true),
    realFilesOf(harness),
    fixesFor(harness),
  ]);
  const cost = startCosts(before);
  const coverage = coverageReport(harness, sessions, { minSessions: REMOVAL_SESSIONS });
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
    const searched = perVendor[node.vendor] ?? 0;
    const finding = neverUsed.get(node.id);
    if (finding) {
      const [fix] = await fixesOf(finding);
      if (fix)
        add("remove-unused", node, fix, finding, {
          evidence: {
            origin: "observed",
            text: `not used in any of ${finding.searched} sessions`,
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
  measured.sort(
    (a, b) =>
      (b.proposal.saving.tokens ?? -1) - (a.proposal.saving.tokens ?? -1) ||
      a.proposal.id.localeCompare(b.proposal.id, "en"),
  );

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
  const together = chosen.length > 0 ? await measure(patch) : undefined;

  return {
    counter: before[0]?.report.counter ?? null,
    sessions: perVendor,
    proposals: chosen.map((c) => c.proposal),
    total: together?.saving ?? savingOf([], []),
    patch,
    undecided: [...undecided.values()].sort(
      (a, b) =>
        (b.tokens ?? -1) - (a.tokens ?? -1) || a.component.id.localeCompare(b.component.id, "en"),
    ),
  };
}

/** The plan with only some of its proposals; the total is that of those together. */
export async function selectProposals(
  options: HarnessOptions,
  plan: OptimizePlan,
  ids: ReadonlySet<string>,
  counter: TokenCounter,
  loaded?: Harness,
): Promise<OptimizePlan> {
  const proposals = plan.proposals.filter((p) => ids.has(p.id));
  if (proposals.length === plan.proposals.length) return plan;
  const patch: IRPatch = { ops: proposals.flatMap((p) => p.patch.ops) };
  if (proposals.length === 0) return { ...plan, proposals, patch, total: savingOf([], []) };
  const harness = loaded ?? (await loadHarness(options));
  const before = await budgetReports(harness, {}, counter, true);
  const after = await withPatch(harness, options, patch, (h) =>
    budgetReports(h, {}, counter, true),
  );
  // Each part of a patch that can be written can be written without the others.
  if ("refused" in after) throw new UsageError(after.refused.map((r) => r.reason).join("\n"));
  return { ...plan, proposals, patch, total: savingOf(before, after.result) };
}
