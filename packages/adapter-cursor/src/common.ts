import { type Json, parseFrontmatter } from "@daedalyze/adapter-kit";

export const VENDOR = "cursor";

export interface Header {
  data: Json;
  body: string;
  bodyStartLine: number;
  /** The file starts with a header, whether or not it can be read. */
  present: boolean;
  /** There is a header, but YAML does not accept it. */
  broken: boolean;
}

/**
 * The header of a rule or a subagent. Cursor reads it line by line, not as
 * YAML: `globs: **\/*.ts` and a description with a colon are fine there, so
 * what YAML refuses is read the same way here.
 */
export function headerOf(text: string): Header {
  const { data, yaml, body, bodyStartLine } = parseFrontmatter(text);
  const broken = Object.keys(data).length === 0 && /^\s*[^#\s]/m.test(yaml);
  return {
    data: broken ? linesOf(yaml) : data,
    body,
    bodyStartLine,
    present: bodyStartLine > 1,
    broken,
  };
}

function linesOf(yaml: string): Json {
  const data: Json = {};
  let list: string[] | null = null;
  for (const line of yaml.split(/\r?\n/)) {
    if (/^\s*(?:#|$)/.test(line)) continue;
    const item = /^\s+-\s+(.*)$/.exec(line)?.[1];
    if (item !== undefined) {
      list?.push(unquoted(withoutComment(item)));
      continue;
    }
    const [, key, rest = ""] = /^([^\s:][^:]*):(.*)$/.exec(line) ?? [];
    if (key === undefined) continue;
    const value = key === "description" ? rest.trim() : withoutComment(rest);
    list = value === "" ? [] : null;
    data[key.trim()] =
      list ?? (value === "true" ? true : value === "false" ? false : unquoted(value));
  }
  return data;
}

const withoutComment = (text: string): string =>
  /^\s*["']/.test(text) ? text.trim() : text.replace(/\s#.*$/, "").trim();

const unquoted = (text: string): string => text.replace(/^(["'])(.*)\1$/, "$2");
