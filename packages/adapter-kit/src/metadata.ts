import { isDeepStrictEqual } from "node:util";
import { Document, isMap, isScalar, isSeq, type Pair, parseDocument, type Scalar } from "yaml";
import { parseFrontmatter } from "./frontmatter.ts";
import { replaceLines } from "./lines.ts";
import { extractRules, normalizeRuleText } from "./rules.ts";

/**
 * Edits of the text of one component file: a key of its metadata, its body, or
 * one rule. Every function takes and returns a text with `\n` line endings,
 * parses its own result again and refuses when anything but the requested
 * part would read differently.
 */

export type TextEdit = string | { cannot: string };

export interface MetadataChange {
  key: string;
  /** null deletes the key. */
  value: string | readonly string[] | null;
  /** The vendor writes this list as `a, b` too: preferred for a new key. */
  commas?: boolean;
}

const FENCED = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;
const EMPTY_FENCED = /^---\n(?=---[ \t]*(?:\n|$))/;
const FORMAT = { lineWidth: 0, flowCollectionPadding: false } as const;

/** Offset just after the last character of a value, without trailing blank space and comments. */
function contentEnd(yaml: string, node: unknown): number {
  if (isSeq(node) && !node.flow && node.items.length > 0)
    return contentEnd(yaml, node.items.at(-1));
  if (isMap(node) && !node.flow && node.items.length > 0) {
    const last = node.items.at(-1) as Pair;
    return contentEnd(yaml, last.value ?? last.key);
  }
  const range = (node as { range?: [number, number, number] } | null)?.range;
  if (!range) return 0;
  // A block scalar ends after its newline.
  return range[0] + yaml.slice(range[0], range[1]).trimEnd().length;
}

const lineStart = (text: string, at: number) => text.lastIndexOf("\n", at - 1) + 1;
/** Offset of the newline that ends the line, or the end of the text. */
const lineEnd = (text: string, at: number) => {
  const end = text.indexOf("\n", at);
  return end < 0 ? text.length : end;
};

/** `value` as it stands after `key:`, in the quoting of `like` where that is possible. */
function render(
  value: string | readonly string[],
  like?: { type?: Scalar["type"]; flow?: boolean; padded?: boolean },
): string {
  const doc = new Document({ k: value });
  const node = doc.get("k", true) as unknown;
  if (isScalar(node) && like?.type) node.type = like.type;
  if (isSeq(node)) {
    if (like?.flow) node.flow = true;
    for (const item of node.items) if (isScalar(item) && like?.type) item.type = like.type;
  }
  const text = doc.toString({ ...FORMAT, flowCollectionPadding: like?.padded ?? false });
  return text.slice("k:".length).replace(/\n$/, "");
}

/** Value text of an existing block list: the lines of the items that stay are kept. */
function renderItems(
  yaml: string,
  list: { items: unknown[] },
  from: number,
  value: readonly string[],
): string | null {
  const kept: { value: unknown; lines: string }[] = [];
  let at = lineEnd(yaml, from);
  let indent = "";
  for (const item of list.items) {
    if (!isScalar(item) || !item.range) return null;
    const end = lineEnd(yaml, contentEnd(yaml, item));
    kept.push({ value: item.value, lines: yaml.slice(at, end) });
    indent = /^\s*/.exec(yaml.slice(lineStart(yaml, item.range[0])))?.[0] ?? "";
    at = end;
  }
  const first = list.items[0] as Scalar;
  const lines = value.map((v) => {
    const i = kept.findIndex((k) => k.value === v);
    if (i >= 0) return kept.splice(i, 1)[0]?.lines ?? "";
    const item = render([v], { type: first.type });
    return `\n${indent}${item.trimStart()}`;
  });
  return yaml.slice(from, lineEnd(yaml, from)) + lines.join("");
}

function editYaml(yaml: string, change: MetadataChange): TextEdit {
  const { key, value } = change;
  const doc = parseDocument(yaml);
  if (doc.errors.length > 0) return { cannot: "its metadata is not valid YAML" };
  const map = doc.contents;
  if (map !== null && (!isMap(map) || map.flow))
    return { cannot: "its metadata is not a plain list of keys" };
  const pairs = map?.items ?? [];
  const start = (pair: Pair) => (pair.key as Scalar).range?.[0] ?? 0;
  const pair = pairs.find((p) => isScalar(p.key) && p.key.value === key);

  if (!pair) {
    if (value === null) return yaml;
    const first = pairs[0];
    const indent = first ? yaml.slice(lineStart(yaml, start(first)), start(first)) : "";
    const text = change.commas && typeof value !== "string" ? joined(value) : value;
    const entry = `${key}:${render(text)}`.replace(/^(?=.)/gm, indent);
    return yaml === "" ? entry : `${yaml}\n${entry}`;
  }

  const old = pair.value as unknown;
  const colon = yaml.indexOf(":", (pair.key as Scalar).range?.[1] ?? 0) + 1;
  const end = Math.max(colon, contentEnd(yaml, old));
  if (value === null) {
    const next = lineEnd(yaml, end);
    const from = lineStart(yaml, start(pair));
    return next < yaml.length
      ? yaml.slice(0, from) + yaml.slice(next + 1)
      : yaml.slice(0, Math.max(0, from - 1));
  }

  let text: string | null = null;
  if (isSeq(old) && typeof value !== "string") {
    const like = isScalar(old.items[0]) ? old.items[0].type : undefined;
    if (!old.flow) text = renderItems(yaml, old, colon, value);
    else {
      const commented = old.items.some((i) => isScalar(i) && (i.comment || i.commentBefore));
      if (commented) return { cannot: `the list ${key} has comments inside` };
      text = render(value, { type: like, flow: true, padded: /^\s*\[\s/.test(yaml.slice(colon)) });
    }
  }
  if (text === null) {
    const inside = isScalar(old) && old.range ? yaml.slice(colon, old.range[0]) : "";
    const header = /^BLOCK/.test((isScalar(old) && old.type) || "")
      ? yaml.slice(colon, lineEnd(yaml, colon))
      : "";
    if (/(?:^|\s)#/.test(inside + header)) return { cannot: `${key} has a comment inside` };
    const plain = typeof value === "string" ? value : isScalar(old) ? joined(value) : value;
    text = render(plain, isScalar(old) && old.type && old.value !== null ? { type: old.type } : {});
  }
  return yaml.slice(0, colon) + text + yaml.slice(end);
}

/** `a, b`, or the list itself when an item has a comma of its own. */
const joined = (items: readonly string[]): string | readonly string[] =>
  items.some((item) => item.includes(",")) ? items : items.join(", ");

const asWritten = (value: unknown): string =>
  JSON.stringify(Array.isArray(value) ? value : String(value).trim());

/** Sets or deletes a key of the YAML frontmatter; the rest of it, comments included, stays. */
export function editFrontmatter(text: string, change: MetadataChange): TextEdit {
  const { key, value } = change;
  if (text.startsWith("\uFEFF")) return { cannot: "its file starts with a byte order mark" };
  const before = parseFrontmatter(text);
  const isWanted = (now: unknown) =>
    value === null
      ? now === undefined
      : [value, typeof value === "string" ? value : value.join(", ")].some(
          (v) => asWritten(v) === asWritten(now),
        );
  if (isWanted(before.data[key])) return text;
  let after: string;
  const fenced = FENCED.exec(text);
  if (fenced) {
    const yaml = editYaml(fenced[1] ?? "", change);
    if (typeof yaml !== "string") return yaml;
    const rest = text.slice("---\n".length + (fenced[1] ?? "").length);
    // Without a key left the fences would be read as two rulers.
    after = yaml.trim() === "" ? before.body : `---\n${yaml}${rest}`;
  } else {
    if (value === null) return text;
    const entry = editYaml("", change);
    if (typeof entry !== "string") return entry;
    after = EMPTY_FENCED.test(text)
      ? text.replace(EMPTY_FENCED, () => `---\n${entry}\n`)
      : `---\n${entry}\n---\n${text}`;
  }

  const read = parseFrontmatter(after);
  const { [key]: _old, ...others } = before.data;
  const { [key]: now, ...rest } = read.data;
  const body = EMPTY_FENCED.test(text) ? read.body : before.body;
  if (!isWanted(now) || read.body !== body || !isDeepStrictEqual(others, rest))
    return { cannot: `${key} cannot be changed without touching the rest of the metadata` };
  return after;
}

/** A text without the blank lines around it. */
export const withoutOuterBlankLines = (text: string): string =>
  text.replace(/^(?:[ \t]*\n)+/, "").replace(/\s+$/, "");

/** Replaces the Markdown below the frontmatter; blank lines around it stay as they were. */
export function editBody(text: string, body: string): TextEdit {
  const before = parseFrontmatter(text);
  const old = before.body;
  const header = text.slice(0, text.length - old.length);
  const content = withoutOuterBlankLines(body);
  const blank = old.trim() === "";
  const lead = blank ? (header === "" ? "" : "\n") : (/^(?:[ \t]*\n)*/.exec(old)?.[0] ?? "");
  const trail = blank ? "\n" : (/\s*$/.exec(old)?.[0] ?? "");
  const open = header !== "" && !header.endsWith("\n") ? "\n" : "";
  const after = `${header}${open}${lead}${content}${trail}`;
  const read = parseFrontmatter(after);
  if (read.body !== `${lead}${content}${trail}` || !isDeepStrictEqual(read.data, before.data))
    return { cannot: "the new text would be read as metadata" };
  return after;
}

/** The text of a new Markdown component: metadata in the given order, then the body. */
export function markdownComponent(metadata: readonly MetadataChange[], body: string): TextEdit {
  let text: TextEdit = "";
  for (const change of metadata) {
    if (typeof text !== "string") return text;
    text = editFrontmatter(text, change);
  }
  return typeof text === "string" ? editBody(text, body) : text;
}

/** Names that are safe as a file and as a word a user types; not those Windows reserves. */
export const isPlainName = (name: string): boolean =>
  /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(name) && !/^(?:con|prn|aux|nul|com\d|lpt\d)$/i.test(name);

/** The Agent Skills format: lower-case words joined by hyphens, up to 64 characters. */
export const isSkillName = (name: string): boolean =>
  isPlainName(name) && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** Every list item that could be a rule, in order. */
function textsOf(source: string): { text: string; at: number }[] {
  const { body, bodyStartLine } = parseFrontmatter(source);
  return extractRules(body, bodyStartLine).map((r) => ({
    text: oneSpaced(r.text),
    at: r.range[0],
  }));
}

/** The lines of a list item. */
function listItem(bullet: string, text: string): string[] {
  const [first = "", ...more] = text.split("\n");
  const pad = " ".repeat(bullet.length);
  return [bullet + first, ...more.map((line) => (line.trim() === "" ? "" : pad + line.trim()))];
}

/**
 * Lines that add a rule to an instruction, and the line they go before: after
 * line `after`, the end of its last rule, in the same kind of list; at the
 * end of the text when `after` is 0.
 */
export function addRule(
  text: string,
  rule: string,
  after: number,
): { line: number; text: string } | { cannot: string } {
  const content = withoutOuterBlankLines(rule).trim();
  const known = textsOf(text);
  if (known.some((r) => normalizeRuleText(r.text) === normalizeRuleText(content)))
    return { cannot: "the instruction has this rule already" };
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  let line = lines.length + 1;
  let bullet = "- ";
  let gap = lines.length > 0 && (lines.at(-1) ?? "").trim() !== "" ? "\n" : "";
  if (after > 0) {
    const last = known.findLast((r) => r.at <= after);
    const old = BULLET.exec(lines[(last?.at ?? after) - 1] ?? "")?.[0] ?? bullet;
    bullet = old.replace(/^\d+/, (n) => String(Number(n) + 1));
    line = after + 1;
    gap = "";
  }
  const added = `${gap}${listItem(bullet, content).join("\n")}\n`;
  const now = textsOf(replaceLines(text, [line, line - 1], added));
  const one = now.filter((r) => r.text === oneSpaced(content));
  if (one.length !== 1 || now.length !== known.length + 1)
    return { cannot: "the text is not one list item" };
  return { line, text: added };
}

const BULLET = /^(?:[-*+]|\d+[.)])\s+/;

/** Replaces the text of the list item in lines `range`, which holds one rule. */
export function editRule(text: string, range: readonly [number, number], rule: string): TextEdit {
  const lines = text.split("\n");
  const [start, end] = range;
  const bullet = BULLET.exec(lines[start - 1] ?? "")?.[0];
  if (!bullet) return { cannot: "it is not a list item" };
  const content = withoutOuterBlankLines(rule).trim();
  lines.splice(start - 1, end - start + 1, ...listItem(bullet, content));
  const after = lines.join("\n");

  const expected = textsOf(text).map((r) => (r.at === start ? oneSpaced(content) : r.text));
  if (
    !isDeepStrictEqual(
      textsOf(after).map((r) => r.text),
      expected,
    )
  )
    return { cannot: "the new text is not one list item" };
  return after;
}
