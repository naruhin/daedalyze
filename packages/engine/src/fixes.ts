import { type IRPatch, isOutsideRepo } from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode, RuleNode } from "@daedalyze/ir";
import { normalize } from "./lint.ts";

/**
 * How much of a fix is decided:
 *
 * - `mechanical`: nothing is left to decide; `dz lint --fix` collects these.
 * - `choice`: the patch is complete, but whether it is right is up to the user.
 * - `input`: the user has to type a value first, see `FindingFix.input`.
 */
export type FixKind = "mechanical" | "choice" | "input";

/** One way to repair a finding: a patch for the preview, never written without it. */
export interface FindingFix {
  title: string;
  kind: FixKind;
  patch: IRPatch;
  /** With `kind: "input"`: the `setField` operation whose `value` the user types, and its label. */
  input?: { op: number; label: string };
}

/** What a fix is worked out from; findings of every source have it. */
export interface FixableFinding {
  code: string;
  nodeId?: string | undefined;
  related?: readonly string[] | undefined;
  /** For `trace/never-used`: the sessions it was looked for in. */
  searched?: number | undefined;
}

export interface FixerOptions {
  /** The file behind a path, where links are followed. Without it every path is a file of its own. */
  realFile?: (file: string) => string;
}

/** Sessions without a use before a removal is offered; the finding itself appears earlier. */
export const REMOVAL_SESSIONS = 20;

/** Kinds whose absence from the logs says they are not needed; a silent hook may guard a rare case. */
const REMOVABLE = new Set<IRNode["kind"]>(["skill", "agent", "command", "mcpServer"]);
/** Edges by which a component counts on another one. */
const RELIES = new Set(["references", "canInvoke", "canDelegate", "canUse"]);

/**
 * Directory a file speaks for: its own, or for a file in a dot directory
 * (`src/.tool/rules/x.md`) the one that holds the dot directory.
 */
function areaOf(file: string): string[] {
  const dirs = file.split("/").slice(0, -1);
  const dot = dirs.findIndex((dir) => dir.startsWith("."));
  return dot < 0 ? dirs : dirs.slice(0, dot);
}

/** `outer` holds the directory `inner` or is the same. */
const holds = (outer: readonly string[], inner: readonly string[]): boolean =>
  outer.every((dir, i) => inner[i] === dir);

const editable = (node: IRNode): boolean =>
  (node.layer === "project" || node.layer === "local") && !isOutsideRepo(node.source.file);

const sameLines = (a: IRNode, b: IRNode): boolean =>
  a.source.range[0] <= b.source.range[1] && b.source.range[0] <= a.source.range[1];

/**
 * Works out the fixes of findings from the harness alone. A finding without a
 * safe fix gets none, and its recommendation is all there is. Whether the
 * vendor's files can take the patch is up to the adapter: ask it before
 * offering a fix.
 */
export function fixer(
  ir: HarnessIR,
  { realFile = (file) => file }: FixerOptions = {},
): (finding: FixableFinding) => FindingFix[] {
  const byId = new Map(ir.nodes.map((node) => [node.id, node]));
  const parentOf = new Map<string, IRNode>();
  const rulesIn = new Map<string, RuleNode[]>();
  for (const edge of ir.edges) {
    const parent = edge.type === "contains" ? byId.get(edge.from) : undefined;
    if (parent) parentOf.set(edge.to, parent);
  }
  for (const node of ir.nodes) {
    if (node.kind !== "rule") continue;
    const file = realFile(node.source.file);
    rulesIn.set(file, [...(rulesIn.get(file) ?? []), node]);
  }
  const reliedOn = new Set(ir.edges.filter((e) => RELIES.has(e.type)).map((e) => e.to));
  const sameFile = (a: IRNode, b: IRNode): boolean =>
    realFile(a.source.file) === realFile(b.source.file);

  /** Wherever `gone` is in context, `kept` is too, for everyone who has the repository. */
  const covers = (kept: IRNode, gone: IRNode): boolean => {
    if (kept.vendor !== gone.vendor || sameFile(kept, gone)) return false;
    if (!editable(kept) || (kept.layer === "local" && gone.layer !== "local")) return false;
    // From another launch directory a file further down may not be loaded.
    if (!holds(areaOf(kept.source.file), areaOf(gone.source.file))) return false;
    if (kept.load === "always") return true;
    const paths = (node: IRNode) =>
      JSON.stringify([...((parentOf.get(node.id) ?? node).scope?.paths ?? [])].sort());
    return (
      kept.load === "conditional" && gone.load === "conditional" && paths(kept) === paths(gone)
    );
  };

  const duplicateRule = (finding: FixableFinding): FindingFix[] => {
    const gone = finding.nodeId ? byId.get(finding.nodeId) : undefined;
    if (gone?.kind !== "rule" || !editable(gone)) return [];
    const copies = (finding.related ?? []).flatMap((id) => byId.get(id) ?? []);
    const kept = copies.filter((copy) => covers(copy, gone));
    if (kept.length === 0) return [];
    // Other vendors may read the same lines; each has to keep a copy of its own.
    const others = (rulesIn.get(realFile(gone.source.file)) ?? []).filter(
      (node) => node.vendor !== gone.vendor && sameLines(node, gone),
    );
    const allCovered = others.every((other) =>
      ir.nodes.some(
        (node) =>
          node.kind === "rule" &&
          normalize(node.text) === normalize(other.text) &&
          covers(node, other),
      ),
    );
    if (!allCovered) return [];
    // Which copy goes is decided when only this one is not loaded at every start.
    const decided = gone.load !== "always" && kept.some((copy) => copy.load === "always");
    const files = [...new Set(kept.map((copy) => copy.source.file))].join(", ");
    return [
      {
        title: `Remove it from ${gone.source.file}, keep it in ${files}`,
        kind: decided ? "mechanical" : "choice",
        patch: { ops: [{ op: "remove", id: gone.id }] },
      },
    ];
  };

  const missingDescription = (finding: FixableFinding): FindingFix[] => {
    const node = finding.nodeId ? byId.get(finding.nodeId) : undefined;
    if (!node || !editable(node)) return [];
    return [
      {
        title: "Write a description",
        kind: "input",
        patch: { ops: [{ op: "setField", id: node.id, field: "description", value: "" }] },
        input: { op: 0, label: `When to use this ${node.kind}` },
      },
    ];
  };

  const neverUsed = (finding: FixableFinding): FindingFix[] => {
    const node = finding.nodeId ? byId.get(finding.nodeId) : undefined;
    if (!node || !editable(node) || !REMOVABLE.has(node.kind)) return [];
    if ((finding.searched ?? 0) < REMOVAL_SESSIONS || reliedOn.has(node.id)) return [];
    // What else is read from there would go too, e.g. a skill that two vendors share.
    const wholeFile = node.kind !== "mcpServer";
    const shared = ir.nodes.some(
      (other) =>
        other !== node &&
        parentOf.get(other.id) !== node &&
        sameFile(other, node) &&
        (wholeFile || sameLines(other, node)),
    );
    if (shared) return [];
    return [
      {
        title: `Remove ${node.kind === "mcpServer" ? "MCP server" : node.kind} ${node.name}`,
        kind: "choice",
        patch: { ops: [{ op: "remove", id: node.id }] },
      },
    ];
  };

  return (finding) => {
    switch (finding.code) {
      case "context/duplicate-rule":
        return duplicateRule(finding);
      case "triggers/missing-description":
        return missingDescription(finding);
      case "trace/never-used":
        return neverUsed(finding);
      default:
        return [];
    }
  };
}

/** The patch of a fix with what the user typed; `value` is ignored by fixes that need none. */
export function fixPatch(fix: FindingFix, value = ""): IRPatch {
  const { input } = fix;
  if (!input) return fix.patch;
  if (value.trim() === "") throw new Error(`${fix.title}: a value is needed`);
  return {
    ops: fix.patch.ops.map((op, i) =>
      i === input.op && op.op === "setField" ? { ...op, value: value.trim() } : op,
    ),
  };
}
