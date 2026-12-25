import { isDeepStrictEqual } from "node:util";
import {
  asStringList,
  changedLines,
  countLines,
  type FileEdit,
  type HarnessAdapter,
  type IRPatchOp,
  isOutsideRepo,
  parseFrontmatter,
  readText,
  type WriteRefusal,
} from "@daedalyze/adapter-kit";
import type { HarnessIR, IRNode } from "@daedalyze/ir";
import { isMap, isNode, isScalar, isSeq, parseDocument, type Scalar, stringify } from "yaml";
import { fieldAt } from "./data.ts";
import { MENTION_FIELDS, normalizeKey } from "./mentions.ts";

type Relink = Extract<IRPatchOp, { op: "relink" }>;

/** The frontmatter as the parser takes it, `\n` between lines. */
const FENCED = /^(---\n)([\s\S]*?)\n---[ \t]*(?:\n|$)/;

/** Parsed strictly: what the parser had to repair must not be written back. */
function dataOf(yaml: string): unknown {
  const doc = parseDocument(yaml);
  return doc.errors.length > 0 ? undefined : doc.toJS();
}

/** `value` with every entry `from` of a list of references named `to`. */
function renamed(value: unknown, from: string, to: string): unknown {
  if (typeof value === "string") {
    return value.trim() === from ? to : value;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
  const record = value as Record<string, unknown>;
  const fields = MENTION_FIELDS.filter((field) => typeof record[field] === "string");
  const [only] = fields;
  // With several ways to name a component, which one is wrong is anyone's guess.
  return only && fields.length === 1
    ? { ...record, [only]: renamed(record[only], from, to) }
    : value;
}

/** The scalars of a reference list that name `from`. */
function namesIn(node: unknown, from: string): Scalar[] {
  if (isSeq(node)) return node.items.flatMap((item) => namesIn(item, from));
  if (isMap(node)) {
    const named = node.items.filter(
      ({ key, value }) =>
        isScalar(key) &&
        (MENTION_FIELDS as readonly string[]).includes(String(key.value)) &&
        isScalar(value) &&
        typeof value.value === "string",
    );
    return named.length === 1 ? namesIn(named[0]?.value, from) : [];
  }
  return isScalar(node) && typeof node.value === "string" && node.value.trim() === from
    ? [node]
    : [];
}

const quoted = (name: string, like: Scalar["type"]): string =>
  like === "QUOTE_DOUBLE"
    ? JSON.stringify(name)
    : like === "QUOTE_SINGLE"
      ? `'${name.replace(/'/g, "''")}'`
      : stringify(name, { lineWidth: 0 }).trimEnd();

/** Renames one entry of a reference list in the frontmatter; the rest of the file stays as it is. */
export function relinkFrontmatter(
  text: string,
  { field, from, to }: Pick<Relink, "field" | "from" | "to">,
): string | { cannot: string } {
  const fenced = FENCED.exec(text);
  const yaml = fenced?.[2] ?? "";
  const doc = parseDocument(yaml);
  if (!fenced || doc.errors.length > 0) return { cannot: "its metadata cannot be read" };
  const data: unknown = doc.toJS();
  const at = fieldAt(data, field);
  if (!at) return { cannot: `it has no field ${field}` };

  const list = doc.getIn(at.path, true);
  const edits: { range: [number, number]; text: string }[] = [];
  let expected: unknown;
  if (isScalar(list) && typeof at.value === "string") {
    // `a, b, c` in one text.
    const names = asStringList(at.value) ?? [];
    const next = names.map((name) => (name === from ? to : name)).join(", ");
    if (names.includes(from) && list.range)
      edits.push({ range: [list.range[0], list.range[1]], text: quoted(next, list.type) });
    expected = next;
  } else {
    for (const scalar of isNode(list) ? namesIn(list, from) : [])
      if (scalar.range)
        edits.push({ range: [scalar.range[0], scalar.range[1]], text: quoted(to, scalar.type) });
    expected = Array.isArray(at.value)
      ? at.value.map((item) => renamed(item, from, to))
      : renamed(at.value, from, to);
  }
  if (edits.length === 0)
    return { cannot: `${field} does not name ${from} in a way that can be edited` };

  let after = yaml;
  for (const { range, text: name } of edits.sort((a, b) => b.range[0] - a.range[0]))
    after = after.slice(0, range[0]) + name + after.slice(range[1]);

  // Nothing but these names may read differently.
  const want = structuredClone(data) as Record<string, unknown>;
  let parent = want;
  for (const key of at.path.slice(0, -1)) parent = parent[key] as Record<string, unknown>;
  parent[at.path.at(-1) ?? ""] = expected;
  if (!isDeepStrictEqual(dataOf(after), want))
    return { cannot: `${field} cannot be changed without touching the rest of the metadata` };
  const start = fenced[1]?.length ?? 0;
  return text.slice(0, start) + after + text.slice(start + yaml.length);
}

/** Why a reference cannot be changed, from the harness alone. */
function refusal(ir: HarnessIR, node: IRNode, op: Relink): string | null {
  if (isOutsideRepo(node.source.file)) return `${node.source.file} is outside the repository`;
  if (!/\.(?:md|markdown)$/i.test(node.source.file))
    return "only the metadata of Markdown files can be edited";
  const kinds = (node.ext?.unresolvedKinds as Record<string, string[]> | undefined)?.[op.field];
  const names = (node.ext?.unresolved as Record<string, string[]> | undefined)?.[op.field];
  if (!kinds || !names?.includes(op.from)) return `${op.field} has no unresolved name ${op.from}`;
  const targets = ir.nodes.filter(
    (n) =>
      n.vendor === node.vendor &&
      n.id !== node.id &&
      kinds.includes(n.kind) &&
      normalizeKey(n.name) === normalizeKey(op.to),
  );
  if (targets.length === 1) return null;
  return targets.length === 0
    ? `there is no component ${op.to} it could name`
    : `${op.to} is the name of several components`;
}

/**
 * The one change of a custom source that is written: a name in a list of
 * references that leads nowhere, in the frontmatter of a Markdown file. What
 * else the files mean is known only to those who made the layout.
 */
export const write: NonNullable<HarnessAdapter["write"]> = async (ir, patch, repo) => {
  const refused: WriteRefusal[] = [];
  const texts = new Map<string, { before: string; after: string }>();
  for (const [index, op] of patch.ops.entries()) {
    const refuse = (reason: string) => refused.push({ op: index, reason });
    if (op.op !== "relink") {
      refuse(
        `components of a custom source cannot be edited, only the names in their references${"id" in op ? ` (${op.id})` : ""}`,
      );
      continue;
    }
    const cannot = (reason: string) => refuse(`cannot change ${op.field} of ${op.id}: ${reason}`);
    const node = ir.nodes.find((n) => n.id === op.id);
    if (!node) {
      cannot("there is no such component");
      continue;
    }
    const reason = refusal(ir, node, op);
    if (reason) {
      cannot(reason);
      continue;
    }
    const { file, range } = node.source;
    let state = texts.get(file);
    if (!state) {
      const raw = await readText(repo.root, file);
      if (raw === null) {
        cannot(`${file} does not exist`);
        continue;
      }
      const before = raw.replace(/\r\n/g, "\n");
      state = { before, after: before };
      texts.set(file, state);
    }
    // An entry of a list in the metadata: a field of that name may be another one's.
    if (range[0] !== 1 || range[1] < countLines(state.before)) {
      cannot("it is one of several components in its file");
      continue;
    }
    const after = relinkFrontmatter(state.after, op);
    if (typeof after !== "string") cannot(after.cannot);
    else state.after = after;
  }
  if (refused.length > 0) return { refused };
  const edits: FileEdit[] = [];
  for (const [file, { before, after }] of texts) {
    if (parseFrontmatter(before).body !== parseFrontmatter(after).body)
      return { refused: [{ op: 0, reason: `the text of ${file} would change` }] };
    const edit = changedLines(file, before, after);
    if (edit) edits.push(edit);
  }
  return { edits };
};
