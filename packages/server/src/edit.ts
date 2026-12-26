import { realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  changesDigest,
  type FileChange,
  type FileEdit,
  type IRPatch,
  type IRPatchOp,
  isOutsideRepo,
  readOnce,
  resolveEdits,
  WriteError,
  type WriteRefusal,
  withChanges,
  writeChanges,
} from "@daedalyze/adapter-kit";
import {
  type FindingFix,
  type FixableFinding,
  fixer,
  fixPatch,
  type TokenCounter,
} from "@daedalyze/engine";
import { unifiedDiff } from "@daedalyze/runner";
import { compareFindings, type FindingChange } from "./compare.ts";
import { budgetDelta } from "./delta.ts";
import { gitStates } from "./git.ts";
import {
  ADAPTERS,
  budgetReports,
  driftReport,
  type Harness,
  type HarnessOptions,
  lintHarness,
  loadHarness,
} from "./host.ts";
import type { EditFile, EditFinding, EditPreview, EditResult } from "./protocol.ts";
import { addsRuns, newRuns, refusedRun, stoppedBy } from "./runs.ts";

/**
 * The one way a change reaches the harness: a patch becomes a preview, and a
 * preview is written by its id. The id is a digest of the files before and
 * after, so what is written is exactly what was shown.
 */

/** A patch, and with it new scenarios: files of the tool, which no adapter writes. */
export interface Change extends IRPatch {
  scenarios?: readonly { file: string; text: string }[];
}

/** A security rule found something in what the change would run, and nobody insisted. */
export class StoppedError extends Error {}

/** The files are not what they were when the preview was made. */
export class StalePreviewError extends Error {}

type Plan =
  { harness: Harness; changes: FileChange[]; edits: FileEdit[] } | { refused: WriteRefusal[] };

/** The patch as file changes, from the files as they are now. */
async function plan(options: HarnessOptions, patch: Change): Promise<Plan> {
  // Read anew: line numbers of an earlier load may not hold any more.
  return planIn(await loadHarness(options), patch);
}

/** The patch as edits of files, computed by the adapters. Writes nothing. */
async function editsIn(
  harness: Harness,
  patch: IRPatch,
): Promise<{ edits: FileEdit[] } | { refused: WriteRefusal[] }> {
  const refused: WriteRefusal[] = [];
  const byVendor = new Map<string, { op: IRPatchOp; index: number }[]>();
  for (const [index, op] of patch.ops.entries()) {
    const reason = refusedRun(op);
    if (reason !== undefined) {
      refused.push({ op: index, reason });
      continue;
    }
    const vendor =
      op.op === "create" ? op.vendor : harness.ir.nodes.find((n) => n.id === op.id)?.vendor;
    if (vendor === undefined) {
      const reason = `no component ${"id" in op ? op.id : ""} in the harness`;
      refused.push({ op: index, reason });
    } else byVendor.set(vendor, [...(byVendor.get(vendor) ?? []), { op, index }]);
  }

  const edits: FileEdit[] = [];
  const editedBy = new Map<string, string>();
  for (const [vendor, ops] of byVendor) {
    // A custom source is a vendor of its own, read by the one adapter.
    const adapter =
      harness.parts.find((part) => part.ir.vendors.includes(vendor))?.adapter ??
      ADAPTERS.find((a) => a.id === vendor);
    const refuse = (reason: string) => {
      for (const { index } of ops) refused.push({ op: index, reason });
    };
    if (!adapter?.write) {
      refuse(`components of ${vendor} cannot be edited`);
      continue;
    }
    const patchOfVendor = { ops: ops.map(({ op }) => op) };
    const result = await adapter.write(harness.ir, patchOfVendor, harness.repo);
    if ("refused" in result) {
      for (const r of result.refused) refused.push({ ...r, op: ops[r.op]?.index ?? r.op });
      continue;
    }
    // Line numbers of the one would not hold after the other.
    const shared = result.edits.find((e) => (editedBy.get(e.file) ?? vendor) !== vendor);
    if (shared) {
      refuse(`${shared.file} is edited for ${editedBy.get(shared.file)} in the same patch`);
      continue;
    }
    for (const edit of result.edits) editedBy.set(edit.file, vendor);
    edits.push(...result.edits);
  }
  if (refused.length > 0) return { refused: refused.sort((a, b) => a.op - b.op) };
  return { edits };
}

async function planIn(harness: Harness, patch: Change): Promise<Plan> {
  const result = await editsIn(harness, patch);
  if ("refused" in result) return result;
  try {
    const scenarios = (patch.scenarios ?? []).map(({ file, text }) => ({ file, create: text }));
    const edits = [...result.edits, ...scenarios];
    return { harness, changes: await resolveEdits(harness.repo.root, edits), edits };
  } catch (error) {
    if (!(error instanceof WriteError)) throw error;
    return { refused: [{ op: 0, reason: error.message }] };
  }
}

/** Which operations of a patch cannot be written, and why. Reads files, writes none. */
export async function refusalsOf(harness: Harness, patch: IRPatch): Promise<WriteRefusal[]> {
  const planned = await planIn(harness, patch);
  return "refused" in planned ? planned.refused : [];
}

export type FixesOf = (finding: FixableFinding) => Promise<FindingFix[]>;

/** The file behind each path of a harness, where links are followed. */
export async function realFilesOf(harness: Harness): Promise<(file: string) => string> {
  const { root } = harness.repo;
  const real = new Map<string, string>();
  const files = new Set(
    harness.ir.nodes.map((n) => n.source.file).filter((f) => !isOutsideRepo(f)),
  );
  await Promise.all(
    [...files].map(async (file) => {
      const path = await realpath(join(root, file)).catch(() => undefined);
      if (path) real.set(file, path);
    }),
  );
  return (file) => real.get(file) ?? file;
}

/** Runs `work` on the harness as it would be after the patch. Nothing is written. */
export async function withPatch<T>(
  harness: Harness,
  options: HarnessOptions,
  patch: IRPatch,
  work: (after: Harness, edits: FileEdit[]) => Promise<T>,
): Promise<{ result: T } | { refused: WriteRefusal[] }> {
  const planned = await planIn(harness, patch);
  if ("refused" in planned) return planned;
  const run = async () => work(await loadHarness(options), planned.edits);
  return { result: await withChanges(harness.repo.root, planned.changes, run) };
}

/**
 * The fixes to offer for findings of a harness: those whose patch the adapter
 * accepts. Reads files, writes none; the preview still decides what is written.
 */
export async function fixesFor(harness: Harness): Promise<FixesOf> {
  const fixes = fixer(harness.ir, { realFile: await realFilesOf(harness) });
  const asked = new Map<string, Promise<boolean>>();
  const accepted = (fix: FindingFix): Promise<boolean> => {
    // Any value will do to ask whether there is a place for one.
    const patch = fixPatch(fix, "text");
    const key = JSON.stringify(patch);
    let answer = asked.get(key);
    if (!answer) {
      answer = planIn(harness, patch).then(
        (planned) => !("refused" in planned) && planned.changes.length > 0,
        // A file that cannot be read now cannot be repaired either; the finding stays.
        () => false,
      );
      asked.set(key, answer);
    }
    return answer;
  };
  return async (finding) => {
    const found = fixes(finding);
    const ok = await Promise.all(found.map(accepted));
    return found.filter((_, i) => ok[i]);
  };
}

async function findingsOf(harness: Harness): Promise<EditFinding[]> {
  const fromLint = (await lintHarness(harness)).findings;
  const fromDrift = (await driftReport(harness)).findings;
  const shaped =
    (source: "lint" | "drift") =>
    (f: (typeof fromLint)[number] | (typeof fromDrift)[number]): EditFinding => ({
      source,
      code: f.code,
      level: f.level,
      message: f.message,
      recommendation: f.recommendation,
      ...(f.nodeId ? { nodeId: f.nodeId } : {}),
      ...(f.source ? { location: f.source } : {}),
      ...(f.related?.length ? { related: f.related } : {}),
    });
  return [...fromLint.map(shaped("lint")), ...fromDrift.map(shaped("drift"))];
}

/** What a patch would do. Nothing is written. */
export const previewEdit = (
  options: HarnessOptions,
  patch: Change,
  counter: TokenCounter,
): Promise<EditResult> => readOnce(() => preview(options, patch, counter));

async function preview(
  options: HarnessOptions,
  patch: Change,
  counter: TokenCounter,
): Promise<EditResult> {
  const planned = await plan(options, patch);
  if ("refused" in planned) return { refused: planned.refused };
  const { harness, changes } = planned;
  const { root } = harness.repo;

  const analyse = async (h: Harness) => ({
    harness: h,
    nodes: h.ir.nodes,
    findings: await findingsOf(h),
    budget: await budgetReports(h, {}, counter, true),
  });
  const before = await analyse(harness);
  const after = await withChanges(root, changes, async () => analyse(await loadHarness(options)));

  const present = new Map(
    changes.flatMap((c) => (c.before === null ? [] : [[c.target, c.before]])),
  );
  const states = await gitStates(root, present);
  const files = changes.map((c): EditFile => {
    const git = states.get(c.target);
    return {
      file: c.file,
      ...(c.target !== c.file ? { target: c.target } : {}),
      change:
        c.link !== undefined || c.after === null
          ? "deleted"
          : c.before === null
            ? "created"
            : "changed",
      ...(c.link !== undefined ? { link: c.link } : {}),
      diff: c.link !== undefined ? "" : unifiedDiff(c.target, c.before, c.after),
      ...(git ? { git } : {}),
    };
  });

  const ids = (nodes: Harness["ir"]["nodes"]) => new Set(nodes.map((n) => n.id));
  const [had, has] = [ids(before.nodes), ids(after.nodes)];
  const brief = (n: Harness["ir"]["nodes"][number]) => ({ id: n.id, kind: n.kind, name: n.name });
  const findings: FindingChange<EditFinding> = compareFindings(before.findings, after.findings);
  const runs = addsRuns(patch.ops) ? newRuns(before.harness, after.harness, patch.ops) : [];
  // Not only those that are new: a hook may take the place, and with it the id, of another.
  const stopped = stoppedBy(runs, after.findings);
  const { entries } = budgetDelta(before.budget, after.budget);
  const shown: EditPreview = {
    id: changesDigest(changes),
    ...(runs.length > 0 ? { runs } : {}),
    ...(stopped.length > 0 ? { stopped } : {}),
    files,
    components: {
      added: after.nodes.filter((n) => !had.has(n.id)).map(brief),
      removed: before.nodes.filter((n) => !has.has(n.id)).map(brief),
    },
    findings: { added: findings.added, fixed: findings.fixed },
    budget: {
      counter: (after.budget[0] ?? before.budget[0])?.report.counter ?? null,
      contexts: entries
        .filter(
          (e) => e.lines.length > 0 || e.delta !== 0 || (e.base === null) !== (e.head === null),
        )
        .map(({ vendor, agent, base, head, delta }) => ({ vendor, agent, base, head, delta })),
    },
  };
  return { preview: shown };
}

/**
 * Writes the patch if it still makes the change with this id; returns the
 * files written. Throws `StalePreviewError` when it does not, and
 * `StoppedError` when the preview has `stopped` and the user did not `insist`.
 */
export async function applyEdit(
  options: HarnessOptions,
  patch: Change,
  id: string,
  { insist = false }: { insist?: boolean } = {},
): Promise<string[]> {
  const stale = () =>
    new StalePreviewError("the files changed since the preview was made; look at a new preview");
  const planned = await plan(options, patch);
  if ("refused" in planned || changesDigest(planned.changes) !== id) throw stale();
  if (!insist && addsRuns(patch.ops)) {
    const { harness, changes } = planned;
    const stopped = await withChanges(harness.repo.root, changes, async () => {
      const after = await loadHarness(options);
      return stoppedBy(newRuns(harness, after, patch.ops), await findingsOf(after));
    });
    if (stopped.length > 0) throw new StoppedError(stopped.map((f) => f.message).join("; "));
  }
  try {
    await writeChanges(planned.harness.repo.root, planned.changes);
  } catch (error) {
    if (error instanceof WriteError && error.code === "stale") throw stale();
    throw error;
  }
  return planned.changes.map((c) => c.target);
}
