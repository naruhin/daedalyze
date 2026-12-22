import { parse as parseYaml } from "yaml";

export interface Frontmatter {
  /** Parsed YAML frontmatter, or an empty object when there is none. */
  data: Record<string, unknown>;
  /** The YAML text between the fences, or "" when there is none. It starts on line 2. */
  yaml: string;
  body: string;
  /** 1-based line of the file at which `body` starts. */
  bodyStartLine: number;
}

const FENCE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;

/** Splits a Markdown file into YAML frontmatter and body. Invalid YAML yields empty data. */
export function parseFrontmatter(text: string): Frontmatter {
  const match = FENCE.exec(text);
  if (!match) return { data: {}, yaml: "", body: text, bodyStartLine: 1 };

  let data: Record<string, unknown> = {};
  try {
    const parsed: unknown = parseYaml(match[1] ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }

  const consumed = match[0];
  const bodyStartLine = consumed.endsWith("\n")
    ? consumed.split("\n").length
    : consumed.split("\n").length + 1;
  return { data, yaml: match[1] ?? "", body: text.slice(consumed.length), bodyStartLine };
}

export function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

/** Accepts `a, b, c`, `["a", "b"]` or a single string. */
export function asStringList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.filter((item): item is string => typeof item === "string");
    return items.length > 0 ? items.map((item) => item.trim()) : undefined;
  }
  if (typeof value === "string") {
    const items = value
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item !== "");
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}
