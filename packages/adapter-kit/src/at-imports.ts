import { parseFrontmatter } from "./frontmatter.ts";

/**
 * `@path` imports in the text of an instruction file, with their lines. Code
 * spans and fenced blocks do not import. A space in a path is written `\ `; a
 * path with any other backslash, or in quotes, is not imported. Which paths
 * count, and how deep, is up to the vendor.
 */
export function atImports(text: string): { path: string; line: number }[] {
  const { body, bodyStartLine } = parseFrontmatter(text);
  const found: { path: string; line: number }[] = [];
  let fence: string | null = null;
  for (const [i, line] of body.split(/\r?\n/).entries()) {
    const mark = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (mark && (fence === null || (mark[0] === fence[0] && mark.length >= fence.length))) {
      fence = fence === null ? mark : null;
      continue;
    }
    if (fence !== null) continue;
    const prose = line.replace(/(`+)(?!`).*?[^`]\1(?!`)/g, " ");
    for (const match of prose.matchAll(/(?:^|\s)@((?:\\.|[^\s\\])+)/g)) {
      const path = (match[1] ?? "").replace(/\\ /g, " ");
      if (!/["'\\]/.test(path)) found.push({ path, line: bodyStartLine + i });
    }
  }
  return found;
}
