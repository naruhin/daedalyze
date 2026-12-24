/**
 * Names, paths and numbers as every part of the tool shows them. Pure and
 * without Node imports: the UI uses them too.
 */
const numbers = new Intl.NumberFormat("en-US");

export const formatNumber = (n: number): string => numbers.format(n);

/** `4,120`, `12.3k`, `123k` for tight places (rail, chips); `?` when unknown. */
export function shortTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return "?";
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return formatNumber(n);
}

/** What the vendor of a session tells nobody, in one sentence; `name` is the vendor's. */
export function untoldText(
  name: string,
  untold: readonly ("waits" | "hooks")[] | undefined,
): string | undefined {
  const waits = untold?.includes("waits")
    ? `${name} does not say when it waits for your permission or answer: an open call may be a question to you.`
    : undefined;
  const hooks = untold?.includes("hooks") ? `${name} does not log hook runs.` : undefined;
  return [waits, hooks].filter(Boolean).join(" ") || undefined;
}

/** The fields of a node a display name needs; any IR node has them. */
export interface NamedNode {
  kind: string;
  name: string;
  rawEvent?: string;
  matcher?: string;
}

/**
 * A readable name: hooks as `PreToolUse · ^Bash$` (`any tool` without a
 * matcher) instead of their id-like name `PreToolUse:^Bash$:0.0`. Keep the raw
 * name in a `title` or the details. Other kinds keep their name.
 */
export function nodeDisplayName(node: NamedNode): string {
  if (node.kind !== "hook" || !node.rawEvent) return node.name;
  return `${node.rawEvent} · ${node.matcher || "any tool"}`;
}

/** A tool's short name for a lane: `tracker · create_issue` for `mcp__tracker__create_issue`. */
export function toolShort(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : tool;
}

/** A logged path as the repository names it: relative to its root, with forward slashes. */
export function repoPath(path: string, root: string | undefined): string {
  const file = path.replaceAll("\\", "/");
  const base = root?.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!base) return file;
  // Windows logs differ in the case of the drive letter.
  return file.toLowerCase().startsWith(`${base.toLowerCase()}/`)
    ? file.slice(base.length + 1)
    : file;
}

/** The end of a long path, which names the file: `…/screens/live/index.tsx`. */
export function shortPath(path: string, max = 30): string {
  if (path.length <= max) return path;
  const parts = path.split("/");
  let out = parts.pop() as string;
  while (parts.length > 0 && out.length + (parts.at(-1) as string).length + 3 <= max) {
    out = `${parts.pop()}/${out}`;
  }
  return `…/${out}`;
}
