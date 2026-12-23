import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative, sep } from "node:path";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage"]);

export function toPosix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

/** Reads a repo-relative file as text, or returns null when it does not exist. */
export async function readText(root: string, rel: string): Promise<string | null> {
  try {
    return await readFile(join(root, rel), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "EISDIR") return null;
    throw error;
  }
}

/** Sorted names of the entries directly under a repo-relative directory. */
export async function listDir(
  root: string,
  rel: string,
): Promise<{ name: string; isDirectory: boolean }[]> {
  try {
    const entries = await readdir(join(root, rel), { withFileTypes: true });
    return entries
      .map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory() }))
      .sort((a, b) => a.name.localeCompare(b.name, "en"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw error;
  }
}

/**
 * Sorted repo-relative POSIX paths of all files under `rel` that `match`
 * accepts. Dependency and VCS directories are skipped, and so is every
 * directory `enter` rejects.
 */
export async function walk(
  root: string,
  rel: string,
  match: (path: string, name: string) => boolean,
  enter: (path: string) => boolean = () => true,
): Promise<string[]> {
  const found: string[] = [];
  const visit = async (dir: string): Promise<void> => {
    for (const entry of await listDir(root, dir)) {
      const path = dir === "" ? entry.name : posix.join(dir, entry.name);
      if (entry.isDirectory) {
        if (!IGNORED_DIRS.has(entry.name) && enter(path)) await visit(path);
      } else if (match(path, entry.name)) {
        found.push(path);
      }
    }
  };
  await visit(rel);
  return found.sort((a, b) => a.localeCompare(b, "en"));
}

const contains = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The real path behind symlinks and junctions, or null when there is none to read. */
async function realOf(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes(code)) return null;
    throw error;
  }
}

/** Whether a repo-relative path leads out of the repository, by `..` or through a link. */
export async function leavesRepo(root: string, rel: string): Promise<boolean> {
  const path = join(root, rel);
  if (!contains(root, path)) return true;
  const [realRoot, real] = [await realOf(root), await realOf(path)];
  return realRoot !== null && real !== null && !contains(realRoot, real);
}

/** Where a link leads: a path of the repository, out of it, or to nothing. */
export type LinkTarget = { file: string; isDirectory: boolean } | "outside" | "missing";

/** The target of a symlink or junction; null when the path is not a link. */
export async function linkTarget(root: string, rel: string): Promise<LinkTarget | null> {
  const path = join(root, rel);
  const entry = await lstat(path).catch(() => null);
  if (!entry?.isSymbolicLink()) return null;
  const [realRoot, real] = [await realOf(root), await realOf(path)];
  if (realRoot === null || real === null) return "missing";
  if (!contains(realRoot, real)) return "outside";
  return {
    file: toPosix(relative(realRoot, real)),
    isDirectory: (await stat(real)).isDirectory(),
  };
}

/** The repo-relative path of a file behind every link on the way to it. */
export async function realFile(root: string, rel: string): Promise<string> {
  const [realRoot, real] = [await realOf(root), await realOf(join(root, rel))];
  return realRoot !== null && real !== null && contains(realRoot, real)
    ? toPosix(relative(realRoot, real))
    : rel;
}

/**
 * Like `walk`, but follows symlinks and junctions that stay inside the
 * repository. Files keep the path they are reached by. Links that lead outside,
 * to nothing, or back to a directory being visited are skipped; `onUnread`
 * hears of the first two.
 */
export async function walkLinked(
  root: string,
  rel: string,
  onUnread: (path: string, reason: "outside" | "missing") => void = () => {},
): Promise<string[]> {
  const realRoot = await realOf(root);
  const start = await realOf(join(root, rel));
  if (realRoot === null || start === null || !contains(realRoot, start)) return [];

  const found: string[] = [];
  /** `open` holds the real paths of the directories from the start down to this one. */
  const visit = async (dir: string, real: string, open: readonly string[]): Promise<void> => {
    for (const entry of await readdir(real, { withFileTypes: true })) {
      const path = dir === "" ? entry.name : posix.join(dir, entry.name);
      let target: string | null = join(real, entry.name);
      let isDirectory = entry.isDirectory();
      if (entry.isSymbolicLink()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        target = await realOf(target);
        if (target === null || !contains(realRoot, target)) {
          onUnread(path, target === null ? "missing" : "outside");
          continue;
        }
        isDirectory = (await stat(target)).isDirectory();
        const linked = target;
        if (isDirectory && open.some((visited) => contains(linked, visited))) continue;
      }
      if (!isDirectory) found.push(path);
      else if (!IGNORED_DIRS.has(entry.name)) await visit(path, target, [...open, target]);
    }
  };
  if ((await stat(start)).isDirectory()) await visit(rel, start, [start]);
  return found.sort((a, b) => a.localeCompare(b, "en"));
}

/** Number of lines in a text, counting a trailing newline as part of the last line. */
export function countLines(text: string): number {
  if (text === "") return 1;
  const lines = text.split("\n").length;
  return Math.max(1, text.endsWith("\n") ? lines - 1 : lines);
}

/** 1-based line number of a character offset. */
export function lineAt(text: string, offset: number): number {
  let line = 1;
  const end = Math.min(offset, text.length);
  for (let i = 0; i < end; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}
