import { readFile } from "node:fs/promises";
import {
  HOME_PREFIX,
  jsonOf,
  type LoadedItem,
  managedDiskPath,
  parseFrontmatter,
  type RepoRef,
  readHomeText,
  readText,
} from "@daedalyze/adapter-kit";
import type { IRNode } from "@daedalyze/ir";

/** Reads files of nodes once per instance: repo-relative, `~/`- or `managed:`-prefixed. */
export class SourceReader {
  private readonly cache = new Map<string, Promise<string | null>>();

  constructor(private readonly repo: RepoRef) {}

  read(file: string): Promise<string | null> {
    let text = this.cache.get(file);
    if (!text) {
      const managed = managedDiskPath(this.repo, file);
      text = managed
        ? readFile(managed, "utf8").catch(() => null)
        : file.startsWith(HOME_PREFIX)
          ? readHomeText(this.repo, file.slice(HOME_PREFIX.length))
          : readText(this.repo.root, file);
      this.cache.set(file, text);
    }
    return text;
  }
}

/** Kinds whose name and description are listed for selection. */
const LISTED = new Set<IRNode["kind"]>(["skill", "agent", "command", "instruction"]);

/**
 * The text a node puts into the model context, or `null` when it is not known
 * statically or is not context at all.
 *
 * - `name`: the name and the file path.
 * - `metadata` of skills, agents, commands and instructions: `name: description`.
 * - `full` of Markdown nodes: the body without frontmatter (frontmatter is
 *   configuration, not prompt), cut to the node's line range when the node
 *   covers only part of its file.
 * - The text of an agent may be in a file its definition names (`ext.textFile`),
 *   and in a string of a JSON or TOML file (`ext.textAt`).
 * - MCP servers: `null`; tool schemas are only known from `tools/list` (`BudgetOptions.measured`).
 * - Hooks, permissions, plugins, tools: `null`; never context by themselves.
 */
export async function nodeText(
  node: IRNode,
  part: LoadedItem["part"],
  reader: SourceReader,
): Promise<string | null> {
  // Deferred MCP tools: their names come from `tools/list`, unknown statically.
  if (part === "name")
    return node.kind === "mcpServer" ? null : `${node.name} (${node.source.file})`;
  if (part === "metadata" && LISTED.has(node.kind)) {
    const description = String(
      ("description" in node ? node.description : node.ext?.description) ?? "",
    );
    return description === "" ? node.name : `${node.name}: ${description}`;
  }
  switch (node.kind) {
    case "hook":
    case "permission":
    case "plugin":
    case "tool":
    case "mcpServer":
      return null;
    default:
      break;
  }
  const other = node.ext?.textFile;
  const file = typeof other === "string" ? other : node.source.file;
  const text = await reader.read(file);
  if (text === null) return null;
  // Prose held in a JSON or TOML string: the adapter says where, line ranges cannot.
  if (node.kind === "rule" && /\.(?:json|toml)$/.test(node.source.file)) return node.text;
  if (Array.isArray(node.ext?.textAt))
    return file.endsWith(".toml")
      ? valueAt(node.raw, node.ext.textAt)
      : textAt(text, node.ext.textAt);
  if (file !== node.source.file) return file.endsWith(".md") ? parseFrontmatter(text).body : text;
  const lines = text.split("\n");
  const [start, end] = node.source.range;
  const whole = start <= 1 && end >= lines.length - (text.endsWith("\n") ? 1 : 0);
  const slice = whole ? text : lines.slice(start - 1, end).join("\n");
  if (node.kind === "rule" || !/\.(?:mdc?|markdown)$/.test(node.source.file)) return slice;
  return whole ? parseFrontmatter(slice).body : slice;
}

function valueAt(data: unknown, path: unknown[]): string | null {
  let value = data;
  for (const key of path) value = (value as Record<string, unknown> | undefined)?.[String(key)];
  return typeof value === "string" ? value : null;
}

const textAt = (json: string, path: unknown[]): string | null => valueAt(jsonOf(json), path);

/** Applies a vendor limit from `LoadedItem.truncate` to a text. */
export function truncateText(text: string, limit: LoadedItem["truncate"]): string {
  if (!limit) return text;
  if (limit.unit === "chars") return text.length <= limit.max ? text : text.slice(0, limit.max);
  const bytes = Buffer.from(text, "utf8");
  if (bytes.length <= limit.max) return text;
  // Cut on a byte boundary, dropping a split multi-byte character.
  return bytes
    .subarray(0, limit.max)
    .toString("utf8")
    .replace(/\uFFFD$/, "");
}

/** Scripts that are written without spaces between words. */
const UNSPACED =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });

/** The words in a piece of text without spaces: several in Chinese or Japanese, the piece itself elsewhere. */
export const wordsIn = (piece: string): string[] =>
  UNSPACED.test(piece)
    ? [...segmenter.segment(piece)].filter((s) => s.isWordLike).map((s) => s.segment)
    : [piece];
