import { lstat, readdir } from "node:fs/promises";
import { join, posix } from "node:path";
import type { RepoRef, SourceDiagnostic } from "./adapter.ts";
import { leavesRepo, readText } from "./fs.ts";
import { HARNESS_MARKS } from "./workspace.ts";

/**
 * Symlinks that are text files on this disk. Where git may not make symlinks,
 * as on Windows without the right to, it writes the path of the target into a
 * small file instead. The tools read that path as the component itself, and a
 * directory behind such a link is not there for them at all.
 */
export interface TextLink {
  /** Repo-relative path of the file. */
  file: string;
  /** The path it holds. */
  target: string;
}

/** Directories of a vendor that hold components; others, such as worktrees, are not looked into. */
const PARTS = new Set([
  "skills",
  "agents",
  "commands",
  "rules",
  "prompts",
  "hooks",
  "instructions",
  "plugin",
  "plugins",
]);
/** `.claude/skills/<name>/SKILL.md` and no deeper: what is next to a skill is not a component. */
const DEPTH = 3;
const LONGEST = 512;

/** What the harness directories of `roots` hold, as far as components go. */
async function candidates(repo: RepoRef, roots: readonly string[]): Promise<string[]> {
  const found: string[] = [];
  const entries = (dir: string) =>
    readdir(join(repo.root, dir), { withFileTypes: true }).catch(() => []);
  const visit = async (dir: string, depth: number): Promise<void> => {
    await Promise.all(
      (await entries(dir)).map(async (entry) => {
        const path = posix.join(dir, entry.name);
        if (entry.isFile()) found.push(path);
        else if (entry.isDirectory() && depth < DEPTH && (depth > 1 || PARTS.has(entry.name)))
          await visit(path, depth + 1);
      }),
    );
  };
  for (const root of new Set([".", ...roots]))
    for (const entry of await entries(root)) {
      if (!HARNESS_MARKS.has(entry.name)) continue;
      const path = posix.join(root, entry.name);
      if (entry.isFile()) found.push(path);
      else if (entry.isDirectory()) await visit(path, 1);
    }
  return found;
}

/** The path a file holds and nothing else; git writes it without a line end. */
async function targetIn(repo: RepoRef, file: string): Promise<string | null> {
  const info = await lstat(join(repo.root, file)).catch(() => null);
  if (!info?.isFile() || info.size === 0 || info.size > LONGEST) return null;
  const text = await readText(repo.root, file);
  if (!text || /[\r\n\0<>:"|?*\\]/.test(text) || text !== text.trim() || text.startsWith("/"))
    return null;
  const path = posix.join(posix.dirname(file), text);
  if (path === file || path === posix.dirname(file)) return null;
  const isThere =
    !(await leavesRepo(repo.root, path)) &&
    (await lstat(join(repo.root, path)).catch(() => null)) !== null;
  // The target may be missing too, as in `node_modules`; then only a path that climbs is sure to be one.
  return isThere || /^\.\.\/\S+$/.test(text) ? text : null;
}

/** Of the harness directories in `roots` and of `files`, those that are links kept as text. */
export async function textLinks(
  repo: RepoRef,
  roots: readonly string[],
  files: readonly string[] = [],
): Promise<TextLink[]> {
  const all = [...new Set([...(await candidates(repo, roots)), ...files])].sort();
  const found = await Promise.all(
    all.map(async (file) => ({ file, target: await targetIn(repo, file) })),
  );
  return found.filter((link): link is TextLink => link.target !== null);
}

/** One report for all of them: the cause is one, and so is the remedy. */
export function textLinkDiagnostics(links: readonly TextLink[]): SourceDiagnostic[] {
  const [first] = links;
  if (!first) return [];
  const one = links.length === 1;
  const named = `${first.file} (to ${first.target})`;
  return [
    {
      code: "links-as-text",
      message: one
        ? `the link ${named} was checked out as a text file: a tool on this machine reads the path in it, not its target, and it is not analysed`
        : `${links.length} links, such as ${named}, were checked out as text files: a tool on this machine reads the paths in them, not their targets, and they are not analysed`,
      recommendation:
        "Let git make symlinks: on Windows turn on Developer Mode, run `git config core.symlinks true`, delete these files and bring them back with `git restore`.",
      source: { file: first.file, range: [1, 1] },
    },
  ];
}
