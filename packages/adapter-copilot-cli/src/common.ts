import { countLines, lineAt, parseFrontmatter } from "@daedalyze/adapter-kit";
import type { IRNode, Layer } from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";

export const VENDOR = "copilot-cli";

/** A file to turn into nodes. */
export interface Source {
  file: string;
  text: string;
  layer: Layer;
}

export type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const join = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

/** The root and every directory down to the launch directory, root first. */
export const launchPathOf = (launch: string): string[] => [
  "",
  ...launch
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
];

/** A JSON file with comments and trailing commas; null when it is not an object. */
export function jsonOf(text: string): Json | null {
  const errors: unknown[] = [];
  const value: unknown = parseJsonc(text, errors as [], { allowTrailingComma: true });
  return errors.length === 0 && isRecord(value) ? value : null;
}

export function rangeOfJson(text: string, path: (string | number)[]): [number, number] {
  const tree = parseTree(text);
  const node = tree && findNodeAtLocation(tree, path);
  if (!node) return [1, countLines(text)];
  return [lineAt(text, node.offset), lineAt(text, node.offset + node.length)];
}

/** A JSON value and where it stands. */
export interface JsonAt {
  source: Source;
  data: Json;
  path: (string | number)[];
}

/** What is under a key, or the value itself when it has no such key. */
export function opened(at: JsonAt, key: string): JsonAt {
  const value = at.data[key];
  return isRecord(value) ? { ...at, data: value, path: [...at.path, key] } : at;
}

/** Makes ids that several files give the same differ, in place. */
export function makeUnique(nodes: readonly IRNode[]): void {
  const taken = new Set<string>();
  for (const node of nodes) {
    if (taken.has(node.id)) node.id = `${node.id}@${node.source.file}`;
    taken.add(node.id);
  }
}

export interface Header {
  data: Json;
  body: string;
  bodyStartLine: number;
  /** The file starts with a header, whether or not it can be read. */
  present: boolean;
  /** There is a header, but YAML does not accept it. */
  broken: boolean;
}

export function headerOf(text: string): Header {
  const { data, yaml, body, bodyStartLine } = parseFrontmatter(text);
  const broken = Object.keys(data).length === 0 && /^\s*[^#\s]/m.test(yaml);
  return { data, body, bodyStartLine, present: bodyStartLine > 1, broken };
}
