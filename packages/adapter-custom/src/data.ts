import { lineAt } from "@daedalyze/adapter-kit";
import {
  findNodeAtLocation,
  type ParseError,
  parse as parseJsonc,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";
import { parse as parseToml } from "smol-toml";
import { isMap, isNode, isScalar, parseDocument } from "yaml";

export type DataPath = (string | number)[];
export type LineRange = [number, number];

/** Structured text of any supported format, with the lines its values are written on. */
export interface Data {
  value: unknown;
  /** Why nothing could be read, with the line of the file. */
  problem: { reason: string; line: number } | null;
  /** Lines of a value with its key; null when the format gives no positions (TOML). */
  rangeOf(path: DataPath): LineRange | null;
}

const failed = (reason: string, line: number): Data => ({
  value: undefined,
  problem: { reason, line },
  rangeOf: () => null,
});

/** `firstLine`: the line of the file the text starts on, for frontmatter. */
export function yamlData(text: string, firstLine = 1): Data {
  const doc = parseDocument(text);
  const error = doc.errors[0];
  if (error) {
    // The message goes on with an excerpt of the file; its first line is the reason.
    const reason = (error.message.split("\n")[0] ?? "").replace(/ at line \d+, column \d+:?$/, "");
    return failed(reason, (error.linePos?.[0].line ?? 1) + firstLine - 1);
  }
  let value: unknown;
  try {
    value = doc.toJS();
  } catch (cause) {
    // An alias without an anchor, or too many of them.
    return failed((cause as Error).message, firstLine);
  }
  return {
    value,
    problem: null,
    rangeOf(path) {
      const node = path.length === 0 ? doc.contents : doc.getIn(path, true);
      if (!isNode(node) || !node.range) return null;
      let start = node.range[0];
      const parent = path.length > 1 ? doc.getIn(path.slice(0, -1), true) : doc.contents;
      if (path.length > 0 && isMap(parent)) {
        const pair = parent.items.find(
          ({ key }) => isScalar(key) && String(key.value) === String(path.at(-1)),
        );
        if (pair && isNode(pair.key) && pair.key.range) start = pair.key.range[0];
      }
      let end = node.range[1];
      while (end > start + 1 && /\s/.test(text[end - 1] ?? "")) end--;
      return [
        lineAt(text, start) + firstLine - 1,
        lineAt(text, Math.max(start, end - 1)) + firstLine - 1,
      ];
    },
  };
}

function jsonData(text: string): Data {
  const errors: ParseError[] = [];
  const options = { allowTrailingComma: true };
  const value: unknown = parseJsonc(text, errors, options);
  const error = errors[0];
  if (error && text.trim() !== "") {
    return failed(printParseErrorCode(error.error), lineAt(text, error.offset));
  }
  const tree = parseTree(text, [], options);
  return {
    value,
    problem: null,
    rangeOf(path) {
      const found = tree && findNodeAtLocation(tree, path);
      if (!found) return null;
      const node = found.parent?.type === "property" ? found.parent : found;
      return [lineAt(text, node.offset), lineAt(text, node.offset + node.length - 1)];
    },
  };
}

function tomlData(text: string): Data {
  try {
    return { value: parseToml(text), problem: null, rangeOf: () => null };
  } catch (error) {
    const { message, line } = error as Error & { line?: number };
    return failed(message.split("\n")[0] ?? "", line ?? 1);
  }
}

const FORMATS: [RegExp, (text: string) => Data][] = [
  [/\.ya?ml$/i, (text) => yamlData(text)],
  [/\.jsonc?$/i, jsonData],
  [/\.toml$/i, tomlData],
];

/** Reads a YAML, JSON or TOML file; null for every other extension. */
export function dataOf(file: string, text: string): Data | null {
  const format = FORMATS.find(([extension]) => extension.test(file));
  return format ? format[1](text) : null;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Finds a field by name. `meta.role` is the field with that very name or, when
 * there is none, `role` inside `meta`.
 */
export function fieldAt(
  value: unknown,
  field: string,
): { path: string[]; value: unknown } | undefined {
  if (isRecord(value) && Object.hasOwn(value, field)) {
    return { path: [field], value: value[field] };
  }
  const path = field.split(".");
  let current = value;
  for (const key of path) {
    if (!isRecord(current) || !Object.hasOwn(current, key)) return undefined;
    current = current[key];
  }
  return { path, value: current };
}
