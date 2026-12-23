import { dirname } from "node:path";
import type { HarnessIR, HookNode, IRNode } from "@daedalyze/ir";
import { applyEdits, type JSONPath, modify } from "jsonc-parser";
import type {
  FileEdit,
  IRPatch,
  IRPatchOp,
  RepoRef,
  WriteRefusal,
  WriteResult,
} from "./adapter.ts";
import { linkTarget, readText, walk } from "./fs.ts";

/**
 * Mechanics of `HarnessAdapter.write` shared by the adapters: what to remove
 * for a node is the adapter's decision, turning it into file edits is not.
 * `apply.ts` brings the edits to the disk.
 */

/**
 * How a component leaves the files: its source file deleted, the directory
 * of its source file deleted with every file in it, its source lines cut, or
 * the value at a path of its JSON (JSONC) source file deleted with the
 * formatting of the rest kept.
 */
export type Removal = "file" | "dir" | "lines" | { json: JSONPath };

/**
 * Where a hook built by `hooksFromEventMap` sits in its event map:
 * `[event, group, "hooks", index]`. Its name ends in `:<group>.<index>`.
 */
export function eventMapPath(hook: HookNode): JSONPath | null {
  const m = /:(\d+)\.(\d+)$/.exec(hook.name);
  if (!m) return null;
  return [hook.rawEvent, Number(m[1]), "hooks", Number(m[2])];
}

const UNSUPPORTED: Record<Exclude<IRPatchOp["op"], "remove">, string> = {
  setText: "changing the text of a component is not supported yet",
  setField: "changing the metadata of a component is not supported yet",
  create: "creating a component is not supported yet",
};

/** Lines for people: the reasons a patch was refused. */
export const refusalText = (refused: readonly WriteRefusal[]): string =>
  refused.map((r) => r.reason).join("\n");

/**
 * File edits for a patch of `remove` operations; other operations are
 * refused. `how` answers for each node, or gives the reason it cannot be
 * removed. Only components of the project and local layers can be removed:
 * the others live outside the repository.
 */
export async function removalEdits(
  ir: HarnessIR,
  patch: IRPatch,
  repo: RepoRef,
  how: (node: IRNode) => Removal | { cannot: string } | Promise<Removal | { cannot: string }>,
): Promise<WriteResult> {
  const refused: WriteRefusal[] = [];
  const deleted = new Set<string>();
  const cuts: { file: string; range: [number, number] }[] = [];
  const json = new Map<string, JSONPath[]>();
  for (const [index, op] of patch.ops.entries()) {
    const refuse = (reason: string) => refused.push({ op: index, reason });
    if (op.op !== "remove") {
      refuse(UNSUPPORTED[op.op]);
      continue;
    }
    const node = ir.nodes.find((n) => n.id === op.id);
    if (!node) {
      refuse(`no component ${op.id} in the harness`);
      continue;
    }
    if (node.layer !== "project" && node.layer !== "local") {
      refuse(
        `${node.id} is in the ${node.layer} layer: only project and local components can be removed`,
      );
      continue;
    }
    const removal = await how(node);
    if (typeof removal === "object" && "cannot" in removal) {
      refuse(`cannot remove ${node.id}: ${removal.cannot}`);
      continue;
    }
    if (removal === "file") deleted.add(node.source.file);
    else if (removal === "dir") {
      const dir = dirname(node.source.file).replace(/\\/g, "/");
      if (dir === "." || dir === "") {
        refuse(`cannot remove ${node.id}: it is not in a directory of its own`);
        continue;
      }
      // A linked directory goes by its link: what it leads to may serve others.
      if (await linkTarget(repo.root, dir)) deleted.add(dir);
      else {
        for (const file of await walk(repo.root, dir, () => true)) deleted.add(file);
        deleted.add(node.source.file);
      }
    } else if (removal === "lines") cuts.push({ file: node.source.file, range: node.source.range });
    else json.set(node.source.file, [...(json.get(node.source.file) ?? []), removal.json]);
  }
  if (refused.length > 0) return { refused };
  const edits: FileEdit[] = [...deleted].sort().map((file) => ({ file, delete: true as const }));
  // Bottom-up, so the line numbers of the earlier cuts still hold.
  const kept = cuts
    .filter((c) => !deleted.has(c.file))
    .sort((a, b) => a.file.localeCompare(b.file) || b.range[0] - a.range[0]);
  for (const c of kept) edits.push({ file: c.file, range: c.range, newText: "" });
  for (const [file, paths] of json) {
    if (deleted.has(file)) continue;
    const before = await readText(repo.root, file);
    if (before === null) throw new Error(`${file} does not exist`);
    // Later array items first, so the indices of the earlier ones still hold.
    const ordered = [...paths].sort((a, b) => compareJsonPaths(b, a));
    let text = before;
    for (const path of ordered) {
      text = applyEdits(text, modify(text, path, undefined, { formattingOptions: FORMAT }));
    }
    const edit = changedLines(file, before, text);
    if (edit) edits.push(edit);
  }
  return { edits };
}

const FORMAT = { insertSpaces: true, tabSize: 2 };

function compareJsonPaths(a: JSONPath, b: JSONPath): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const x = a[i] as string | number;
    const y = b[i] as string | number;
    if (x === y) continue;
    if (typeof x === "number" && typeof y === "number") return x - y;
    return String(x).localeCompare(String(y));
  }
  return a.length - b.length;
}

const LINES = /[^\n]*\n|[^\n]+$/g;
const endingOf = (line: string | undefined): string | undefined =>
  line === undefined ? undefined : /\r?\n$/.exec(line)?.[0];

/** Line ending of a text: that of its first line, `\n` when it has none. */
export const lineEnding = (text: string): string => /\r?\n/.exec(text)?.[0] ?? "\n";

/**
 * Replaces lines `range` (1-based, inclusive) of a text; an empty range
 * `[n, n - 1]` inserts before line `n`. Other lines keep their endings; the
 * new ones get the ending used at their place. A text that did not end with a
 * newline still does not.
 */
export function replaceLines(text: string, range: [number, number], newText: string): string {
  if (text === "") return newText;
  const lines = text.match(LINES) ?? [];
  const [start, end] = range;
  const ending = endingOf(lines[start - 1]) ?? endingOf(lines[start - 2]) ?? lineEnding(text);
  const added =
    newText === ""
      ? []
      : newText
          .replace(/\r?\n$/, "")
          .split(/\r?\n/)
          .map((line) => line + ending);
  const last = lines.length - 1;
  const open = !text.endsWith("\n");
  if (open) lines[last] += ending;
  lines.splice(start - 1, end - start + 1, ...added);
  const result = lines.join("");
  return open ? result.replace(/\r?\n$/, "") : result;
}

/**
 * The edit that turns `before` into `after`, down to the lines that differ;
 * null when none do. A final newline, or the lack of one, stays as it was.
 */
export function changedLines(file: string, before: string, after: string): FileEdit | null {
  if (before === after) return null;
  const old = before.match(LINES) ?? [];
  const now = after.match(LINES) ?? [];
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < now.length - head &&
    old[old.length - 1 - tail] === now[now.length - 1 - tail]
  )
    tail++;
  return {
    file,
    range: [head + 1, old.length - tail],
    newText: now.slice(head, now.length - tail).join(""),
  };
}

/** One line per edit, for plans and diffs. */
export function describeEdit(edit: FileEdit): string {
  if ("delete" in edit) return `delete ${edit.file}`;
  if ("create" in edit) return `create ${edit.file}`;
  const [start, end] = edit.range;
  if (end < start) return `insert before line ${start} of ${edit.file}`;
  const lines = start === end ? `line ${start}` : `lines ${start}-${end}`;
  return edit.newText === "" ? `cut ${lines} of ${edit.file}` : `rewrite ${lines} of ${edit.file}`;
}
