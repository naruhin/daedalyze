import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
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
import { countLines, readText, walk } from "./fs.ts";

/**
 * Mechanics of `HarnessAdapter.write` shared by the adapters: what to remove
 * for a node is the adapter's decision, turning it into file edits and
 * applying them is not.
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
      for (const file of await walk(repo.root, dir, () => true)) deleted.add(file);
      deleted.add(node.source.file);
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
    edits.push({ file, range: [1, countLines(before)], newText: text });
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

function inside(root: string, file: string): string {
  const base = resolve(root);
  const full = resolve(base, file);
  if (!full.startsWith(`${base}${sep}`)) throw new Error(`${file} is outside ${root}`);
  return full;
}

/**
 * Replaces lines `range` (1-based, inclusive) of a text; an empty range
 * `[n, n - 1]` inserts before line `n`. Other lines keep their endings.
 */
export function replaceLines(text: string, range: [number, number], newText: string): string {
  const lines = text.split("\n");
  const [start, end] = range;
  const added = newText === "" ? [] : newText.replace(/\n$/, "").split("\n");
  lines.splice(start - 1, end - start + 1, ...added);
  return lines.join("\n");
}

/**
 * Applies file edits under `root`, in order. For a copy of the repository:
 * the original is never written through this.
 */
export async function applyFileEdits(root: string, edits: readonly FileEdit[]): Promise<void> {
  for (const edit of edits) {
    const full = inside(root, edit.file);
    if ("delete" in edit) {
      await rm(full, { force: true });
      continue;
    }
    await mkdir(dirname(full), { recursive: true });
    if ("create" in edit) {
      await writeFile(full, edit.create, { flag: "wx" });
      continue;
    }
    const text = await readFile(full, "utf8").catch(() => "");
    await writeFile(full, replaceLines(text, edit.range, edit.newText));
  }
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
