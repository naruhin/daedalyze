import type { FileEdit } from "./adapter.ts";

/** Changes of a text by whole lines. */

const LINES = /[^\n]*\n|[^\n]+$/g;
const endingOf = (line: string | undefined): string | undefined =>
  line === undefined ? undefined : /\r?\n$/.exec(line)?.[0];

/** Line ending of a text: that of its first line, `\n` when it has none. */
export const lineEnding = (text: string): string => /\r?\n/.exec(text)?.[0] ?? "\n";

/**
 * Replaces lines `range` (1-based, inclusive) of a text; an empty range
 * `[n, n - 1]` inserts before line `n`. Other lines keep their endings; the
 * new ones get the ending used at their place. A text that did not end with a
 * newline still does not.
 */
export function replaceLines(text: string, range: [number, number], newText: string): string {
  if (text === "") return newText;
  const lines = text.match(LINES) ?? [];
  const [start, end] = range;
  const ending = endingOf(lines[start - 1]) ?? endingOf(lines[start - 2]) ?? lineEnding(text);
  const added =
    newText === ""
      ? []
      : newText
          .replace(/\r?\n$/, "")
          .split(/\r?\n/)
          .map((line) => line + ending);
  const last = lines.length - 1;
  const open = !text.endsWith("\n");
  if (open) lines[last] += ending;
  lines.splice(start - 1, end - start + 1, ...added);
  const result = lines.join("");
  return open ? result.replace(/\r?\n$/, "") : result;
}

/**
 * The edit that turns `before` into `after`, down to the lines that differ;
 * null when none do. A final newline, or the lack of one, stays as it was.
 */
export function changedLines(file: string, before: string, after: string): FileEdit | null {
  if (before === after) return null;
  const old = before.match(LINES) ?? [];
  const now = after.match(LINES) ?? [];
  let head = 0;
  while (head < old.length && head < now.length && old[head] === now[head]) head++;
  let tail = 0;
  while (
    tail < old.length - head &&
    tail < now.length - head &&
    old[old.length - 1 - tail] === now[now.length - 1 - tail]
  )
    tail++;
  return {
    file,
    range: [head + 1, old.length - tail],
    newText: now.slice(head, now.length - tail).join(""),
  };
}
