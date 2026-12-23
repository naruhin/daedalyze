import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { HarnessIR, HookNode, IRNode } from "@daedalyze/ir";
import { applyEdits, type JSONPath, modify } from "jsonc-parser";
import type {
  EditField,
  EditValue,
  FileEdit,
  IRPatch,
  RepoRef,
  WriteRefusal,
  WriteResult,
} from "./adapter.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { countLines, linkTarget, readText, walk } from "./fs.ts";
import { editBody, editRule, type MetadataChange, type TextEdit } from "./metadata.ts";

/**
 * Mechanics of `HarnessAdapter.write` shared by the adapters: where a
 * thing is kept is the adapter's decision, turning it into file edits is not.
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

/** Lines for people: the reasons a patch was refused. */
export const refusalText = (refused: readonly WriteRefusal[]): string =>
  refused.map((r) => r.reason).join("\n");

/** Where the text of a component is: its list item, the Markdown body of its file, or a key of its metadata. */
export type TextPlace = "lines" | "body" | FieldPlace;

/** A key of the metadata of a component's file, and what writes such keys in that format. */
export interface FieldPlace extends Omit<MetadataChange, "value"> {
  edit: (text: string, change: MetadataChange) => TextEdit;
  /** The value as the vendor stores it. Default: as given. */
  value?: string | readonly string[] | null;
}

type Cannot = { cannot: string };

/** What the operations of a patch mean in the files of one vendor. */
export interface PatchRules {
  vendor: string;
  remove(node: IRNode): Removal | Cannot | Promise<Removal | Cannot>;
  text?(node: IRNode): TextPlace | Cannot;
  field?(node: IRNode, field: EditField, value: EditValue | null): FieldPlace | Cannot;
}

/** Why a value cannot be written into a field, whatever the vendor; null when it can. */
function wrongValue(field: EditField, value: EditValue | null): string | null {
  if (value === null) return null;
  const isList = field === "tools" || field === "paths";
  if (isList !== Array.isArray(value)) return isList ? "it takes a list" : "it takes a text";
  const items = typeof value === "string" ? [value] : value;
  if (items.length === 0 || items.some((item) => typeof item !== "string" || item.trim() === ""))
    return "the value is empty; delete the field instead";
  if (field !== "description" && items.some((item) => /[\r\n]/.test(item)))
    return "the value has a line break";
  return null;
}

const toLf = (text: string) => text.replace(/\r\n/g, "\n");
const trimmed = (value: EditValue): EditValue =>
  typeof value === "string" ? toLf(value).trim() : value.map((item) => item.trim());

/** Lines of a file one operation is about, and the edit it makes there. */
interface Claim {
  op: number;
  file: string;
  lines: [number, number];
  edit: FileEdit | null;
}

const overlap = (a: [number, number], b: [number, number]): boolean => {
  const empty = (r: [number, number]) => r[1] < r[0];
  if (empty(a) && empty(b)) return false;
  // An insertion before line n is inside a range that has both n - 1 and n.
  if (empty(a)) return b[0] < a[0] && a[0] <= b[1];
  if (empty(b)) return a[0] < b[0] && b[0] <= a[1];
  return a[0] <= b[1] && b[0] <= a[1];
};

/**
 * File edits for a patch. `rules` says where each thing is in the vendor's
 * files, or gives the reason it cannot be changed. Only components of the
 * project and local layers can be changed: the others live outside the
 * repository.
 */
export async function patchEdits(
  ir: HarnessIR,
  patch: IRPatch,
  repo: RepoRef,
  rules: PatchRules,
): Promise<WriteResult> {
  const refused: WriteRefusal[] = [];
  const deleted = new Set<string>();
  const json = new Map<string, JSONPath[]>();
  const claims: Claim[] = [];
  /** Files whose metadata changes: the text before, and with the changes so far. */
  const metadata = new Map<string, { op: number; before: string; after: string }>();
  const texts = new Map<string, string | null>();
  const textOf = async (file: string): Promise<string | null> => {
    if (!texts.has(file)) {
      const text = await readText(repo.root, file);
      texts.set(file, text === null ? null : toLf(text));
    }
    return texts.get(file) ?? null;
  };

  for (const [index, op] of patch.ops.entries()) {
    const refuse = (reason: string) => refused.push({ op: index, reason });
    if (op.op === "create") {
      refuse("creating a component is not supported yet");
      continue;
    }
    const node = ir.nodes.find((n) => n.id === op.id);
    if (!node) {
      refuse(`no component ${op.id} in the harness`);
      continue;
    }
    if (node.vendor !== rules.vendor) {
      refuse(`${node.id} belongs to ${node.vendor}, not to ${rules.vendor}`);
      continue;
    }
    if (node.layer !== "project" && node.layer !== "local") {
      refuse(
        `${node.id} is in the ${node.layer} layer: only project and local components can be ${op.op === "remove" ? "removed" : "changed"}`,
      );
      continue;
    }
    const { file } = node.source;

    if (op.op === "remove") {
      const removal = await rules.remove(node);
      if (typeof removal === "object" && "cannot" in removal) {
        refuse(`cannot remove ${node.id}: ${removal.cannot}`);
      } else if (removal === "file") deleted.add(file);
      else if (removal === "dir") {
        const dir = dirname(file).replace(/\\/g, "/");
        if (dir === "." || dir === "") {
          refuse(`cannot remove ${node.id}: it is not in a directory of its own`);
          continue;
        }
        // A linked directory goes by its link: what it leads to may serve others.
        if (await linkTarget(repo.root, dir)) deleted.add(dir);
        else {
          for (const path of await walk(repo.root, dir, () => true)) deleted.add(path);
          deleted.add(file);
        }
      } else if (removal === "lines") {
        const lines = node.source.range;
        claims.push({ op: index, file, lines, edit: { file, range: lines, newText: "" } });
      } else json.set(file, [...(json.get(file) ?? []), removal.json]);
      continue;
    }

    const what = op.op === "setText" ? "the text" : op.field;
    const cannot = (reason: string) => refuse(`cannot change ${what} of ${node.id}: ${reason}`);
    const wrong =
      op.op === "setField"
        ? wrongValue(op.field, op.value)
        : op.text.trim() === ""
          ? "the new text is empty; remove the component instead"
          : null;
    if (wrong) {
      cannot(wrong);
      continue;
    }
    const value =
      op.op === "setText" ? toLf(op.text) : op.value === null ? null : trimmed(op.value);
    const place =
      op.op === "setText"
        ? rules.text?.(node)
        : rules.field?.(node, op.field, value as EditValue | null);
    if (!place) {
      cannot("it is not supported yet");
      continue;
    }
    if (typeof place === "object" && "cannot" in place) {
      cannot(place.cannot);
      continue;
    }
    const before = await textOf(file);
    if (before === null) {
      cannot(`${file} does not exist`);
      continue;
    }

    if (typeof place === "object") {
      const state = metadata.get(file) ?? { op: index, before, after: before };
      const { edit, value: stored = value, ...rest } = place;
      const after = edit(state.after, { ...rest, value: stored });
      if (typeof after !== "string") cannot(after.cannot);
      else metadata.set(file, { ...state, after });
      continue;
    }
    if (place === "lines") {
      const lines = node.source.range;
      const same = (text: string) => text.replace(/\s+/g, " ").trim();
      if (node.kind === "rule" && same(node.text) === same(value as string)) continue;
      const after = editRule(before, lines, value as string);
      if (typeof after !== "string") cannot(after.cannot);
      else claims.push({ op: index, file, lines, edit: changedLines(file, before, after) });
      continue;
    }
    const after = editBody(before, value as string);
    if (typeof after !== "string") cannot(after.cannot);
    else {
      const from = parseFrontmatter(before).bodyStartLine;
      const lines: [number, number] = [from, Math.max(from, countLines(before))];
      claims.push({ op: index, file, lines, edit: changedLines(file, before, after) });
    }
  }

  for (const [file, { op, before, after }] of metadata) {
    const edit = changedLines(file, before, after);
    if (edit && "range" in edit) claims.push({ op, file, lines: edit.range, edit });
  }
  const accepted: Claim[] = [];
  for (const claim of claims.sort((a, b) => a.op - b.op)) {
    const cut = claim.edit && "range" in claim.edit && claim.edit.newText === "";
    const gone = [...deleted].some((path) => isAt(claim.file, path));
    if (gone && patch.ops[claim.op]?.op === "remove") continue;
    if (gone) {
      refused.push({ op: claim.op, reason: `${claim.file} is deleted by the same patch` });
      continue;
    }
    const other = accepted.find((c) => c.file === claim.file && overlap(c.lines, claim.lines));
    if (!other) accepted.push(claim);
    // The same component named twice goes once.
    else if (!(cut && isDeepStrictEqual(other.edit, claim.edit)))
      refused.push({
        op: claim.op,
        reason: `operations ${other.op + 1} and ${claim.op + 1} change the same lines of ${claim.file}`,
      });
  }
  if (refused.length > 0) return { refused: refused.sort((a, b) => a.op - b.op) };

  const edits: FileEdit[] = [...deleted].sort().map((file) => ({ file, delete: true as const }));
  // Bottom-up, so the line numbers of the earlier edits still hold.
  const at = (c: Claim) => (c.edit && "range" in c.edit ? c.edit.range : c.lines);
  accepted.sort(
    (a, b) => a.file.localeCompare(b.file) || at(b)[0] - at(a)[0] || at(b)[1] - at(a)[1],
  );
  for (const { edit } of accepted) if (edit) edits.push(edit);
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

/** Whether `file` is `path`, or lies in it. */
const isAt = (file: string, path: string) => file === path || file.startsWith(`${path}/`);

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
