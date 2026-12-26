import { dirname, posix } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { HarnessIR, HookNode, IRNode } from "@daedalyze/ir";
import {
  applyEdits,
  type JSONPath,
  modify,
  type ParseError,
  parse as parseJsonc,
} from "jsonc-parser";
import type {
  EditField,
  EditValue,
  FileEdit,
  IRPatch,
  IRPatchOp,
  NewServerSpec,
  RepoRef,
  WriteRefusal,
  WriteResult,
} from "./adapter.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { countLines, isExecutable, linkTarget, readText, walk } from "./fs.ts";
import { normalizeHookEvent } from "./hooks.ts";
import { changedLines } from "./lines.ts";
import {
  addRule,
  editBody,
  editRule,
  isPlainName,
  type MetadataChange,
  type TextEdit,
} from "./metadata.ts";

/**
 * Mechanics of `HarnessAdapter.write` shared by the adapters: where a
 * thing is kept is the adapter's decision, turning it into file edits is not.
 * `apply.ts` brings the edits to the disk.
 */

/**
 * How a component leaves the files: its source file deleted, the directory
 * of its source file deleted with every file in it, its source lines cut, or
 * the value at a path of its source file deleted with the formatting of the
 * rest kept: of JSON (JSONC), or of a format `edit` knows, which takes all
 * the paths a patch deletes in the file.
 */
export type Removal =
  | "file"
  | "dir"
  | "lines"
  | { json: JSONPath }
  | { path: JSONPath; edit: (text: string, paths: readonly JSONPath[]) => TextEdit };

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

/** A `create` operation other than that of a rule, which goes into an existing file. */
export type CreateFile = Extract<IRPatchOp, { op: "create"; text: string; name: string }>;

/** A `create` operation of what runs code and stands in a file of settings. */
export type CreateRun = Extract<IRPatchOp, { op: "create"; kind: "hook" | "mcpServer" }>;

/** An addition to a file of settings; `edit` gets `""` when there is no such file. */
export interface Addition {
  file: string;
  edit: (text: string) => TextEdit;
}

/** Metadata of a component that the IR has a field for, by the usual names. */
const IN_THE_IR: Partial<Record<IRNode["kind"], readonly string[]>> = {
  instruction: ["paths"],
  skill: ["name", "description"],
  command: ["name", "description"],
  agent: ["name", "description", "tools", "model"],
};

/** Names of the metadata of a component the IR has no field for; `known` are names of this vendor it has. */
export function fieldsOutsideIR(node: IRNode, known: readonly string[] = []): string[] {
  const { raw } = node;
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return [];
  const inIR = [...(IN_THE_IR[node.kind] ?? []), ...known];
  return Object.keys(raw).filter((key) => !inIR.includes(key));
}

/** Every different match of the patterns in a text, code included. */
export const matchesIn = (text: string, patterns: readonly RegExp[]): string[] => [
  ...new Set(patterns.flatMap((p) => [...text.matchAll(p)].map((m) => m[0].trim()))),
];

/** Text that cannot be copied as text: it is no UTF-8, or has a zero byte. */
export const isBinary = (text: string): boolean => /[\0\uFFFD]/.test(text);

/** What the operations of a patch mean in the files of one vendor. */
export interface PatchRules {
  vendor: string;
  remove(node: IRNode): Removal | Cannot | Promise<Removal | Cannot>;
  text?(node: IRNode): TextPlace | Cannot;
  field?(node: IRNode, field: EditField, value: EditValue | null): FieldPlace | Cannot;
  /** The file of a new component; the kit refuses it when it exists already. */
  create?(op: CreateFile): { file: string; text: TextEdit } | Cannot;
  /** Where a new hook or MCP server goes, and how it is written there. */
  add?(op: CreateRun): Addition | Cannot | Promise<Addition | Cannot>;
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

type ValueRemover = (text: string, paths: readonly JSONPath[]) => TextEdit;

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
  const created = new Map<string, string>();
  const executable = new Set<string>();
  /** Values deleted at a path, by file. */
  const values = new Map<string, { ops: number[]; paths: JSONPath[]; edit: ValueRemover }>();
  /** Hooks and MCP servers added, by file. */
  const added = new Map<string, { op: number; edit: Addition["edit"] }[]>();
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

  /** The files that go next to a new skill. Only what belongs to a skill can be copied. */
  const copiesOf = async (
    op: CreateFile,
    file: string,
  ): Promise<{ files: [string, string][] } | Cannot> => {
    const files: [string, string][] = [];
    if (op.copies?.length && op.kind !== "skill")
      return { cannot: "only a skill has files next to it" };
    for (const { path, from } of op.copies ?? []) {
      const to = `${posix.dirname(file)}/${path}`;
      const owner = ir.nodes.find(
        (n) =>
          n.kind === "skill" &&
          !outsideReason(n) &&
          n.source.file.endsWith("/SKILL.md") &&
          from.startsWith(`${posix.dirname(n.source.file)}/`),
      );
      if (!isPlainPath(from) || !owner) return { cannot: `${from} is no file of a skill` };
      if (!isPlainPath(path) || created.has(to) || to === file)
        return { cannot: `${path} cannot be put next to it` };
      if ((await textOf(to)) !== null) return { cannot: `${to} exists already` };
      const text = await readText(repo.root, from);
      if (text === null) return { cannot: `${from} does not exist` };
      if (isBinary(text)) return { cannot: `${from} is no text` };
      files.push([to, text]);
      if (await isExecutable(repo.root, from)) executable.add(to);
    }
    return { files };
  };

  for (const [index, op] of patch.ops.entries()) {
    const refuse = (reason: string) => refused.push({ op: index, reason });
    if (op.op === "create") {
      const cannot = (reason: string) =>
        refuse(
          `cannot create ${op.kind === "rule" ? "a rule" : `${op.kind} ${op.kind === "hook" ? op.event : op.name}`}: ${reason}`,
        );
      if (op.vendor !== rules.vendor) {
        cannot(`it is for ${op.vendor}, not for ${rules.vendor}`);
        continue;
      }
      if (op.kind === "hook" || op.kind === "mcpServer") {
        const place = notRunnable(op) ??
          (await rules.add?.(op)) ?? { cannot: "it is not supported yet" };
        if ("cannot" in place) cannot(place.cannot);
        else if (!isPlainPath(place.file))
          cannot(`${place.file} is not a plain path in the repository`);
        else if (ir.nodes.some((n) => isThere(op, n)))
          cannot(op.kind === "hook" ? "it is there already" : "there is one of this name already");
        else
          added.set(place.file, [
            ...(added.get(place.file) ?? []),
            { op: index, edit: place.edit },
          ]);
        continue;
      }
      if (op.text.trim() === "") {
        cannot("its text is empty");
        continue;
      }
      if (op.kind === "rule") {
        const parent = ir.nodes.find((n) => n.id === op.in);
        if (parent?.kind !== "instruction" || parent.vendor !== rules.vendor) {
          cannot(`there is no instruction ${op.in}`);
          continue;
        }
        const outside = outsideReason(parent);
        if (outside || rules.text?.(parent) !== "body") {
          cannot(outside ?? "rules cannot be written there");
          continue;
        }
        const { file } = parent.source;
        const text = await textOf(file);
        if (text === null) {
          cannot(`${file} does not exist`);
          continue;
        }
        const others = ir.nodes.filter((n) => n.kind === "rule" && n.source.file === file);
        const rule = addRule(
          text,
          toLf(op.text),
          Math.max(0, ...others.map((n) => n.source.range[1])),
        );
        if ("cannot" in rule) {
          cannot(rule.cannot);
          continue;
        }
        const lines: [number, number] = [rule.line, rule.line - 1];
        claims.push({ op: index, file, lines, edit: { file, range: lines, newText: rule.text } });
        continue;
      }
      const fields = Object.entries(op.fields ?? {}) as [EditField, EditValue][];
      const wrong = fields.flatMap(([field, value]) => {
        const reason = wrongValue(field, value);
        return reason ? [`${field}: ${reason}`] : [];
      })[0];
      const made = wrong
        ? { cannot: wrong }
        : (rules.create?.({
            ...op,
            text: toLf(op.text),
            fields: Object.fromEntries(fields.map(([field, value]) => [field, trimmed(value)])),
          }) ?? { cannot: "it is not supported yet" });
      if ("cannot" in made) cannot(made.cannot);
      else if (typeof made.text !== "string") cannot(made.text.cannot);
      else if (!isPlainPath(made.file))
        cannot(`${made.file} is not a plain path in the repository`);
      else if (created.has(made.file)) cannot(`the patch creates ${made.file} twice`);
      else if ((await textOf(made.file)) !== null) cannot(`${made.file} exists already`);
      else if (
        ir.nodes.some(
          (n) =>
            n.vendor === op.vendor &&
            n.kind === op.kind &&
            n.layer === op.layer &&
            n.name === op.name,
        )
      )
        cannot("there is one of this name already");
      else {
        const copies = await copiesOf(op, made.file);
        if ("cannot" in copies) cannot(copies.cannot);
        else {
          created.set(made.file, made.text);
          for (const [file, text] of copies.files) created.set(file, text);
        }
      }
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
    const outside = outsideReason(node);
    if (outside) {
      refuse(`${node.id} cannot be ${op.op === "remove" ? "removed" : "changed"}: ${outside}`);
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
      } else {
        const path = "json" in removal ? removal.json : removal.path;
        const edit = "json" in removal ? withoutJson : removal.edit;
        const state = values.get(file) ?? { ops: [], paths: [], edit };
        values.set(file, state);
        state.ops.push(index);
        if (!state.paths.some((p) => isDeepStrictEqual(p, path))) state.paths.push(path);
      }
      continue;
    }

    if (op.op === "relink") {
      refuse(
        `cannot change ${op.field} of ${node.id}: it is not a list of references that can be edited`,
      );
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
  const editedValues: FileEdit[] = [];
  for (const file of new Set([...values.keys(), ...added.keys()])) {
    const additions = added.get(file) ?? [];
    if (deleted.has(file)) {
      for (const { op } of additions)
        refused.push({ op, reason: `${file} is deleted by the same patch` });
      continue;
    }
    const before = await readText(repo.root, file);
    const removed = values.get(file);
    let after: TextEdit = before ?? "";
    if (removed) {
      const { ops, paths, edit } = removed;
      after = before === null ? { cannot: "it does not exist" } : edit(before, paths);
      if (typeof after !== "string") {
        for (const op of ops) refused.push({ op, reason: `cannot edit ${file}: ${after.cannot}` });
        continue;
      }
    }
    for (const { op, edit } of additions) {
      const next = edit(after);
      if (typeof next === "string") after = next;
      else refused.push({ op, reason: `cannot edit ${file}: ${next.cannot}` });
    }
    if (before === null) {
      if (created.has(file))
        for (const { op } of additions)
          refused.push({ op, reason: `${file} is created by the same patch` });
      else created.set(file, after);
      continue;
    }
    const change = changedLines(file, before, after);
    if (change) editedValues.push(change);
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
    (a, b) =>
      a.file.localeCompare(b.file) ||
      at(b)[0] - at(a)[0] ||
      at(b)[1] - at(a)[1] ||
      // Insertions at one place: the later one first, so it ends up below.
      b.op - a.op,
  );
  for (const { edit } of accepted) if (edit) edits.push(edit);
  edits.push(...editedValues);
  for (const [file, text] of [...created].sort(([a], [b]) => (a < b ? -1 : 1)))
    edits.push({
      file,
      create: text,
      ...(executable.has(file) ? { executable: true as const } : {}),
    });
  return { edits };
}

/** Deletes the values at `paths` from JSON or JSONC. */
function withoutJson(before: string, paths: readonly JSONPath[]): string {
  // Later array items first, so the indices of the earlier ones still hold.
  const ordered = [...paths].sort((a, b) => compareJsonPaths(b, a));
  let text = before;
  for (const path of ordered)
    text = applyEdits(text, modify(text, path, undefined, { formattingOptions: FORMAT }));
  return text;
}

/**
 * Adds a value to JSON or JSONC: at the key `path` ends in, or at the end of
 * the list `path` leads to with `append`. Everything else stays, comments too.
 * `start` is what a new file begins with; `strict` is for a file whose reader
 * takes no comments.
 */
export function addToJson(
  text: string,
  path: readonly string[],
  value: unknown,
  options: { append?: true; strict?: true; start?: object } = {},
): TextEdit {
  const { append, strict, start = {} } = options;
  const mark = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const plain = text.slice(mark.length);
  const before = plain.trim() === "" ? `${JSON.stringify(start, null, 2)}\n` : plain;
  const data = readJson(before, strict);
  if (data === undefined)
    return { cannot: strict ? "it is not plain JSON" : "it is not valid JSON" };

  // The same change in the data, to compare the result with.
  const expected = structuredClone(data) as Record<string, unknown>;
  let parent = expected;
  for (const key of path.slice(0, -1)) {
    parent[key] ??= {};
    if (!isObject(parent[key])) return { cannot: `${key} is not an object there` };
    parent = parent[key];
  }
  const last = path.at(-1) as string;
  const old = parent[last];
  if (append) {
    if (old !== undefined && !Array.isArray(old)) return { cannot: `${last} is not a list there` };
    parent[last] = [...(old ?? []), value];
  } else {
    if (old !== undefined) return { cannot: `${last} is there already` };
    parent[last] = value;
  }

  const indent = /^(?:\t| +)(?=")/m.exec(before)?.[0] ?? "  ";
  const formattingOptions = { insertSpaces: indent !== "\t", tabSize: indent.length };
  const after = applyEdits(
    before,
    append && Array.isArray(old)
      ? modify(before, [...path, old.length], value, { formattingOptions, isArrayInsertion: true })
      : modify(before, [...path], append ? [value] : value, { formattingOptions }),
  );
  return isDeepStrictEqual(readJson(after, strict), expected)
    ? mark + after
    : { cannot: "it cannot be added without touching the rest of the file" };
}

/**
 * A new server as an entry of `mcpServers` in JSON, the shape several vendors
 * share. They fill in `${NAME}` from the environment.
 */
export function mcpServersEntry(server: NewServerSpec): object {
  const variable = (name: string) => `\${${name}}`;
  if ("url" in server) {
    const { url, bearerVar } = server;
    const headers = bearerVar && { Authorization: `Bearer ${variable(bearerVar)}` };
    return { type: "http", url, ...(headers ? { headers } : {}) };
  }
  const { command, args = [], envVars = [] } = server;
  const env = {
    ...Object.fromEntries(envVars.map((name) => [name, variable(name)])),
    ...server.env,
  };
  return {
    command,
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The object a file holds; undefined when it holds none or cannot be read. */
function readJson(text: string, strict?: true): Record<string, unknown> | undefined {
  const errors: ParseError[] = [];
  const data = parseJsonc(text, errors, {
    disallowComments: strict === true,
    allowTrailingComma: !strict,
  });
  return errors.length === 0 && isObject(data) ? data : undefined;
}

/** Whether a component of the repository is what an operation would add. */
function isThere(op: CreateRun, node: IRNode): boolean {
  if (node.vendor !== op.vendor || (node.layer !== "project" && node.layer !== "local"))
    return false;
  if (op.kind === "mcpServer") return node.kind === op.kind && node.name === op.name;
  const common = normalizeHookEvent(op.event);
  return (
    node.kind === "hook" &&
    (node.rawEvent === op.event ||
      node.event === op.event ||
      (common !== "other" && node.event === common)) &&
    (node.matcher ?? "") === (op.matcher ?? "") &&
    node.handler.type === "command" &&
    node.handler.command === op.command
  );
}

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** What a terminal or a diff would not show as it is. */
const UNSEEN = /\p{Cc}|\p{Cf}|\p{Zl}|\p{Zp}/u;

/** What no vendor can take, or a person could not check before it runs. */
function notRunnable(op: CreateRun): Cannot | null {
  const cannot = (reason: string): Cannot => ({ cannot: reason });
  const plain = (what: string, text: string): Cannot | null =>
    text.trim() === ""
      ? cannot(`${what} is empty`)
      : UNSEEN.test(text)
        ? cannot(
            `${what} has a line break or an invisible character; put longer code into a script`,
          )
        : null;
  if (op.kind === "hook")
    return (
      plain("the event", op.event) ??
      plain("the command", op.command) ??
      (op.matcher === undefined ? null : plain("the matcher", op.matcher))
    );
  if (!isPlainName(op.name))
    return cannot("the name must be a word of letters, digits, hyphens and underscores");
  const { server } = op;
  if ("url" in server) {
    if (!/^https?:\/\/[^\s/]/i.test(server.url) || UNSEEN.test(server.url))
      return cannot("the address must start with https:// or http://");
    return server.bearerVar === undefined || VARIABLE_NAME.test(server.bearerVar)
      ? null
      : cannot(`${server.bearerVar} is no name of a variable`);
  }
  const { command, args = [], env = {}, envVars = [] } = server;
  const name = [...Object.keys(env), ...envVars].find((n) => !VARIABLE_NAME.test(n));
  if (name !== undefined) return cannot(`${name} is no name of a variable`);
  const twice = envVars.find((n) => Object.hasOwn(env, n));
  if (twice !== undefined) return cannot(`${twice} is given with a value and without one`);
  if ([...args, ...Object.values(env)].some((text) => UNSEEN.test(text)))
    return cannot("an argument or a value has a line break or an invisible character");
  return plain("the command", command);
}

/** Why a component is not in the files of the repository; null when it is. */
function outsideReason(node: IRNode): string | null {
  if (node.layer !== "project" && node.layer !== "local")
    return `it is in the ${node.layer} layer, and only project and local components are written`;
  // Local settings may be kept in the home directory, e.g. servers in `~/.claude.json`.
  if (node.source.file.startsWith("~/")) return `${node.source.file} is outside the repository`;
  return null;
}

/** Whether every part of a path is a name that means the same on every system. */
const isPlainPath = (file: string): boolean =>
  file
    .split("/")
    .every((part) => /^[^\\:*?"<>|\p{Cc}]+$/u.test(part) && !/^\.\.?$|[. ]$/.test(part));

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

/** One line per edit, for plans and diffs. */
export function describeEdit(edit: FileEdit): string {
  if ("delete" in edit) return `delete ${edit.file}`;
  if ("create" in edit) return `create ${edit.file}`;
  const [start, end] = edit.range;
  if (end < start) return `insert before line ${start} of ${edit.file}`;
  const lines = start === end ? `line ${start}` : `lines ${start}-${end}`;
  return edit.newText === "" ? `cut ${lines} of ${edit.file}` : `rewrite ${lines} of ${edit.file}`;
}
