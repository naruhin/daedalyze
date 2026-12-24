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
  /** For `references/unresolved`: the field with the names. */
  field?: string | undefined;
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

/** Edits (a letter more, less, other, or two swapped) that turn one name into another. */
function distance(a: string, b: string): number {
  let older: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min((last[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (last[j - 1] ?? 0) + same);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        best = Math.min(best, (older[j - 2] ?? 0) + 1);
      row.push(best);
    }
    older = last;
    last = row;
  }
  return last[b.length] ?? 0;
}

const numbers = (name: string): string => (name.match(/\d+/g) ?? []).join(".");

/**
 * One name is most likely a typo of the other: one edit apart, two in a long
 * name. `deploy-v1` and `deploy-v2` are two things, not a typo.
 */
function similar(a: string, b: string): boolean {
  const [x, y] = [a, b].map((name) => name.toLowerCase().replace(/[_\s]+/g, "-")) as [
    string,
    string,
  ];
  const length = Math.min(x.length, y.length);
  if (length < 4 || numbers(x) !== numbers(y)) return false;
  return Math.abs(x.length - y.length) <= 2 && distance(x, y) <= (length >= 10 ? 2 : 1);
}

const editable = (node: IRNode): boolean =>
  (node.layer === "project" || node.layer === "local") && !isOutsideRepo(node.source.file);

const sameLines = (a: IRNode, b: IRNode): boolean =>
  a.source.range[0] <= b.source.range[1] && b.source.range[0] <= a.source.range[1];

/** Why a component without a use is not offered for removal. */
export type RemovalObstacle =
  /** Written outside the repository, or in a layer that is not edited. */
  | "not-editable"
  /** A kind whose silence proves nothing, e.g. a hook that guards a rare case. */
  | "kind"
  /** Another component refers to it. */
  | "relied-on"
  /** Something else is read from the same place, e.g. by another vendor. */
  | "shared";

/** What speaks against removing a component, apart from how long it was not used. */
export function removalObstacle(
  ir: HarnessIR,
  { realFile = (file) => file }: FixerOptions = {},
): (node: IRNode) => RemovalObstacle | undefined {
  const reliedOn = new Set(ir.edges.filter((e) => RELIES.has(e.type)).map((e) => e.to));
  const parts = new Set(
    ir.edges.filter((e) => e.type === "contains").map((e) => `${e.from}\u0000${e.to}`),
  );
  return (node) => {
    if (!REMOVABLE.has(node.kind)) return "kind";
    if (!editable(node)) return "not-editable";
    if (reliedOn.has(node.id)) return "relied-on";
    // What else is read from there would go too, e.g. a skill that two vendors share.
    const wholeFile = node.kind !== "mcpServer";
    const file = realFile(node.source.file);
    const shared = ir.nodes.some(
      (other) =>
        other !== node &&
        !parts.has(`${node.id}\u0000${other.id}`) &&
        realFile(other.source.file) === file &&
        (wholeFile || sameLines(other, node)),
    );
    return shared ? "shared" : undefined;
  };
}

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
  const obstacle = removalObstacle(ir, { realFile });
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
    if (!node || (finding.searched ?? 0) < REMOVAL_SESSIONS || obstacle(node)) return [];
    return [
      {
        title: `Remove ${node.kind === "mcpServer" ? "MCP server" : node.kind} ${node.name}`,
        kind: "choice",
        patch: { ops: [{ op: "remove", id: node.id }] },
      },
    ];
  };

  const linked = new Set(
    ir.edges.filter((e) => RELIES.has(e.type)).map((e) => `${e.from}\u0000${e.to}`),
  );
  const unresolvedNames = (finding: FixableFinding): FindingFix[] => {
    const node = finding.nodeId ? byId.get(finding.nodeId) : undefined;
    if (!node || !editable(node) || !finding.field) return [];
    const { field } = finding;
    const listOf = (key: string): string[] => {
      const list = (node.ext?.[key] as Record<string, unknown> | undefined)?.[field];
      return Array.isArray(list) ? list.filter((v) => typeof v === "string") : [];
    };
    const kinds = listOf("unresolvedKinds");
    const targets = ir.nodes.filter(
      (n) => n.vendor === node.vendor && n !== node && kinds.includes(n.kind),
    );
    const ops = [...new Set(listOf("unresolved"))].flatMap((from) => {
      const [to, ...others] = targets.filter((target) => similar(from, target.name));
      // Listed already: the unresolved name means something else then.
      if (!to || others.length > 0 || linked.has(`${node.id}\u0000${to.id}`)) return [];
      return [{ op: "relink" as const, id: node.id, field, from, to: to.name }];
    });
    // Two misspellings of one name would list it twice.
    if (ops.length === 0 || new Set(ops.map((op) => op.to)).size < ops.length) return [];
    return [
      {
        title: `In ${field}, replace ${ops.map(({ from, to }) => `${from} with ${to}`).join(", ")}`,
        kind: "mechanical",
        patch: { ops },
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
      case "references/unresolved":
        return unresolvedNames(finding);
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
