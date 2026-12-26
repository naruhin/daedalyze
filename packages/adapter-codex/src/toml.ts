import { isDeepStrictEqual } from "node:util";
import {
  lineEnding,
  type MetadataChange,
  type TextEdit,
  withoutOuterBlankLines,
} from "@daedalyze/adapter-kit";
import { parse } from "smol-toml";

/**
 * Text edits of TOML. `smol-toml` reads values but gives no positions, so a
 * small scanner finds the statements; every edit is parsed again and refused
 * when anything but the requested key would read differently.
 */

/** A `key = value` line or a table header, with offsets into the text. */
export interface TomlStatement {
  kind: "key" | "table" | "array-table";
  path: string[];
  start: number;
  /** End of its last line, without the newline. */
  end: number;
  /** Of a key: the value without the space and the comment around it. */
  value?: [start: number, end: number];
}

const BARE = /[A-Za-z0-9_-]+/y;

/** The offset after a string that starts at `at`, or -1 when it does not end. */
function afterString(text: string, at: number): number {
  const quote = text[at] as string;
  const triple = text.startsWith(quote.repeat(3), at);
  for (let i = at + (triple ? 3 : 1); i < text.length; i++) {
    if (text[i] === "\\" && quote === '"') i++;
    else if (triple && text.startsWith(quote.repeat(3), i)) {
      // Up to two quotes may stand right before the closing ones.
      let end = i + 3;
      while (end < i + 5 && text[end] === quote) end++;
      return end;
    } else if (!triple && text[i] === quote) return i + 1;
    else if (!triple && text[i] === "\n") return -1;
  }
  return -1;
}

const skipSpace = (text: string, at: number): number => {
  let i = at;
  while (text[i] === " " || text[i] === "\t") i++;
  return i;
};

/** A dotted key at `at` and the offset after it. */
function keyPath(text: string, at: number): { path: string[]; end: number } | null {
  const path: string[] = [];
  let i = at;
  for (;;) {
    i = skipSpace(text, i);
    const quote = text[i];
    if (quote === '"' || quote === "'") {
      const end = afterString(text, i);
      if (end < 0) return null;
      const raw = text.slice(i, end);
      try {
        path.push(Object.keys(parse(`${raw} = 0`))[0] ?? "");
      } catch {
        return null;
      }
      i = end;
    } else {
      BARE.lastIndex = i;
      const bare = BARE.exec(text)?.[0];
      if (!bare) return null;
      path.push(bare);
      i += bare.length;
    }
    i = skipSpace(text, i);
    if (text[i] !== ".") return { path, end: i };
    i++;
  }
}

/** The statements of a document in order, or null when it cannot be followed. */
export function tomlStatements(text: string): TomlStatement[] | null {
  const found: TomlStatement[] = [];
  const lineEnd = (at: number) => {
    const end = text.indexOf("\n", at);
    return end < 0 ? text.length : end;
  };
  let i = text.startsWith("\uFEFF") ? 1 : 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) i++;
    else if (c === "#") i = lineEnd(i);
    else if (c === "[") {
      const array = text[i + 1] === "[";
      const key = keyPath(text, i + (array ? 2 : 1));
      if (!key || !text.startsWith(array ? "]]" : "]", key.end)) return null;
      const end = lineEnd(key.end);
      found.push({ kind: array ? "array-table" : "table", path: key.path, start: i, end });
      i = end;
    } else {
      const key = keyPath(text, i);
      if (!key || text[key.end] !== "=") return null;
      const from = skipSpace(text, key.end + 1);
      let depth = 0;
      let last = from;
      let at = from;
      for (; at < text.length; at++) {
        const v = text[at] as string;
        if (v === '"' || v === "'") {
          const end = afterString(text, at);
          if (end < 0) return null;
          at = end - 1;
        } else if (v === "#") {
          at = lineEnd(at) - 1;
          continue;
        } else if (v === "[" || v === "{") depth++;
        else if (v === "]" || v === "}") depth--;
        else if (v === "\n" && depth <= 0) break;
        if (!/\s/.test(text[at] as string)) last = at + 1;
      }
      found.push({ kind: "key", path: key.path, start: i, end: at, value: [from, last] });
      i = at;
    }
  }
  return found;
}

const escaped = (text: string, keep: RegExp) =>
  text.replace(/[\\"\p{Cc}]/gu, (c) =>
    keep.test(c)
      ? c
      : c === '"' || c === "\\"
        ? `\\${c}`
        : JSON.stringify(c).startsWith('"\\')
          ? JSON.stringify(c).slice(1, -1)
          : `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, "0")}`,
  );

/** A string in TOML, in the kind of quotes `old` has where that is possible. */
function tomlString(value: string, old: string): string {
  const control = /(?![\n\t])\p{Cc}/u.test(value);
  if (value.includes("\n")) {
    if (old.startsWith("'''") || (value.includes("\\") && !old.startsWith('"""')))
      if (!control && !value.includes("'''") && !value.endsWith("'")) return `'''\n${value}'''`;
    const text = escaped(value, /[\n\t"]/)
      .replace(/"""/g, '""\\"')
      .replace(/"$/, '\\"');
    return `"""\n${text}"""`;
  }
  const literal = !control && !value.includes("'");
  if (literal && old.startsWith("'")) return `'${value}'`;
  return `"${escaped(value, /\t/)}"`;
}

function readToml(text: string): Record<string, unknown> | null {
  try {
    return parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** Sets or deletes a top-level key; everything else, comments included, stays. */
export function editToml(text: string, change: MetadataChange): TextEdit {
  const { key, value } = change;
  const data = readToml(text);
  const statements = tomlStatements(text);
  if (!data || !statements) return { cannot: "its file is not valid TOML" };
  const firstTable = statements.findIndex((s) => s.kind !== "key");
  const top = firstTable < 0 ? statements : statements.slice(0, firstTable);
  const old = top.find((s) => s.path.length === 1 && s.path[0] === key);
  if (value !== null && typeof value !== "string") return { cannot: `${key} takes a text` };
  if (value !== null && data[key] === value) return text;

  let after: string;
  if (old?.value) {
    if (value === null) after = text.slice(0, old.start) + text.slice(old.end + 1);
    else {
      const [from, to] = old.value;
      after = text.slice(0, from) + tomlString(value, text.slice(from, to)) + text.slice(to);
    }
  } else {
    if (value === null)
      return key in data ? { cannot: `${key} is not a plain key of its file` } : text;
    const entry = `${key} = ${tomlString(value, "")}\n`;
    const last = top.at(-1);
    if (!last) after = entry + text;
    else {
      const head = text.slice(0, last.end);
      after = `${head}\n${entry}${text.slice(last.end + 1)}`;
    }
  }

  const { [key]: _old, ...others } = data;
  const { [key]: now, ...rest } = readToml(after) ?? {};
  if (now !== (value ?? undefined) || !isDeepStrictEqual(others, rest))
    return { cannot: `${key} cannot be changed without touching the rest of the file` };
  return after;
}

/** Like `editToml`, for a long text: blank lines around the old one stay. */
export function editTomlText(text: string, change: MetadataChange): TextEdit {
  const old = readToml(text)?.[change.key];
  if (typeof change.value !== "string") return editToml(text, change);
  const content = withoutOuterBlankLines(change.value);
  const [lead, trail] =
    typeof old === "string" && old.trim() !== ""
      ? [/^(?:[ \t]*\n)*/.exec(old)?.[0] ?? "", /\s*$/.exec(old)?.[0] ?? ""]
      : ["", "\n"];
  return editToml(text, { ...change, value: lead + content + trail });
}

/** A table to add: `[path]`, or an element of the list of tables `[[path]]`. */
export interface NewTable {
  path: readonly string[];
  list?: true;
  values: Readonly<Record<string, string | readonly string[]>>;
}

/** Adds tables at the end of a document; nothing that is there changes. */
export function addTable(text: string, tables: readonly NewTable[]): TextEdit {
  const data = readToml(text);
  if (!data) return { cannot: "it is not valid TOML" };
  const key = (name: string) => (/^[A-Za-z0-9_-]+$/.test(name) ? name : tomlString(name, ""));
  const value = (v: string | readonly string[]) =>
    typeof v === "string"
      ? tomlString(v, "")
      : `[${v.map((item) => tomlString(item, "")).join(", ")}]`;
  const blocks = tables.map(({ path, list, values }) => {
    const name = path.map(key).join(".");
    const lines = Object.entries(values).map(([k, v]) => `${key(k)} = ${value(v)}`);
    return [list ? `[[${name}]]` : `[${name}]`, ...lines, ""].join("\n");
  });
  const ending = lineEnding(text);
  const block = blocks.join("\n").replace(/\n/g, ending);
  const head = text.trim() === "" ? text : text.replace(/(?:[ \t]*\r?\n)*$/, ending + ending);
  const after = head + block;

  const expected = copyOf(data) as Record<string, unknown>;
  for (const { path, list, values } of tables) {
    let parent = expected;
    for (const name of path.slice(0, -1)) {
      parent[name] ??= {};
      const next = parent[name];
      const inner = Array.isArray(next) ? next.at(-1) : next;
      if (!isTable(inner)) return { cannot: `${name} is no table there` };
      parent = inner;
    }
    const last = path.at(-1) as string;
    const old = parent[last];
    if (list) parent[last] = [...(Array.isArray(old) ? old : []), copyOf(values)];
    else if (old !== undefined) return { cannot: `${path.join(".")} is there already` };
    else parent[last] = copyOf(values);
  }
  return isDeepStrictEqual(copyOf(readToml(after)), expected)
    ? after
    : { cannot: "it cannot be added there: the same settings are written inline" };
}

type Path = readonly (string | number)[];
type Data = Record<string, unknown> | unknown[];

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));

/** A copy of tables and arrays; dates and the like are shared. */
const copyOf = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(copyOf)
    : isTable(value)
      ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, copyOf(v)]))
      : value;

const at = (data: unknown, path: Path): unknown =>
  path.reduce<unknown>(
    (value, key) =>
      typeof value === "object" && value !== null
        ? (value as Record<string | number, unknown>)[key]
        : undefined,
    data,
  );

/** Drops what is left empty on the way to `path`: TOML has no line for a parent of nothing. */
function prune(data: unknown, path: Path): void {
  for (let n = path.length - 1; n > 0; n--) {
    const value = at(data, path.slice(0, n));
    const parent = at(data, path.slice(0, n - 1));
    const key = path[n - 1];
    if (typeof key !== "string" || !isTable(parent)) continue;
    const empty = Array.isArray(value)
      ? value.length === 0
      : isTable(value) && Object.keys(value).length === 0;
    if (empty) delete parent[key];
  }
}

/** Where each statement stands in the data, with the indices of the arrays of tables. */
function placesOf(statements: readonly TomlStatement[]): Path[] {
  const sizes = new Map<string, number>();
  const resolve = (keys: readonly string[]): (string | number)[] => {
    const path: (string | number)[] = [];
    for (const key of keys) {
      path.push(key);
      const size = sizes.get(JSON.stringify(path));
      if (size !== undefined) path.push(size - 1);
    }
    return path;
  };
  let table: Path = [];
  return statements.map((s) => {
    if (s.kind === "key") return [...table, ...s.path];
    if (s.kind === "table") table = resolve(s.path);
    else {
      const own = [...resolve(s.path.slice(0, -1)), s.path.at(-1) as string];
      const id = JSON.stringify(own);
      const size = sizes.get(id) ?? 0;
      sizes.set(id, size + 1);
      table = [...own, size];
    }
    return table;
  });
}

/**
 * Deletes tables, elements of arrays of tables and keys. Comments above a
 * deleted statement stay; those between deleted ones go. Values inside an
 * inline table or array are not taken apart.
 */
export function removeToml(text: string, paths: readonly Path[]): TextEdit {
  const data = readToml(text);
  const statements = tomlStatements(text);
  if (!data || !statements) return { cannot: "it is not valid TOML" };
  const starts = (path: Path, prefix: Path) => prefix.every((key, i) => path[i] === key);
  const gone = placesOf(statements).map((place) => paths.some((p) => starts(place, p)));

  const lines: [from: number, to: number][] = [];
  statements.forEach((s, i) => {
    if (!gone[i]) return;
    const last = lines.at(-1);
    if (i > 0 && gone[i - 1] && last) last[1] = s.end + 1;
    else lines.push([s.start, s.end + 1]);
  });
  let after = text;
  for (const [from, to] of lines.reverse()) {
    const start = after.lastIndexOf("\n", from - 1) + 1;
    const head = after.slice(0, start);
    let tail = after.slice(to);
    // One blank line between the neighbours, not two; none at the end.
    if (head === "" || /\n[ \t]*\r?\n$/.test(head)) tail = tail.replace(/^(?:[ \t]*\r?\n)+/, "");
    after = tail === "" ? head.replace(/(\r?\n)(?:[ \t]*\r?\n)+$/, "$1") : head + tail;
  }

  const expected = copyOf(data) as Data;
  const order = [...paths].sort((a, b) => {
    const n = a.findIndex((key, i) => key !== b[i]);
    return n < 0 ? 0 : typeof a[n] === "number" ? Number(b[n]) - Number(a[n]) : 0;
  });
  for (const path of order) {
    const parent = at(expected, path.slice(0, -1));
    const key = path.at(-1);
    if (Array.isArray(parent)) parent.splice(Number(key), 1);
    else if (isTable(parent)) delete parent[String(key)];
  }
  const now = copyOf(readToml(after)) as Data | null;
  for (const path of paths) {
    prune(expected, path);
    prune(now, path);
  }
  if (now === null || !isDeepStrictEqual(now, expected))
    return { cannot: "what to remove is written inline, together with other settings" };
  return after;
}

/**
 * Deletes components of `config.toml`. A group of hooks goes with its last
 * hook: without hooks it would be a matcher for nothing.
 */
export function removeFromConfig(text: string, paths: readonly Path[]): TextEdit {
  const data = readToml(text);
  const whole = paths.map((path) => {
    // ["hooks", event, group, "hooks", index]
    if (path[0] !== "hooks" || path.length !== 5) return path;
    const group = path.slice(0, 3);
    const hooks = at(data, path.slice(0, 4));
    const inGroup = paths.filter((p) => p.length === 5 && group.every((key, i) => p[i] === key));
    return Array.isArray(hooks) && inGroup.length === hooks.length ? group : path;
  });
  const unique = whole.filter((p, i) => whole.findIndex((q) => isDeepStrictEqual(p, q)) === i);
  return removeToml(text, unique);
}
