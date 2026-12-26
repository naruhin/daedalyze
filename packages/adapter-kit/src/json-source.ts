import type { Layer } from "@daedalyze/ir";
import { findNodeAtLocation, parse as parseJsonc, parseTree } from "jsonc-parser";
import { countLines, lineAt } from "./fs.ts";

/** A file to turn into nodes. */
export interface Source {
  file: string;
  text: string;
  layer: Layer;
}

export type Json = Record<string, unknown>;

export const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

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
