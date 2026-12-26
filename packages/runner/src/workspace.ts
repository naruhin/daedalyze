import {
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { removeTemp } from "./temp.ts";

/**
 * Working copies of the repository for runs. The working tree is copied as
 * it is on disk, uncommitted harness edits included: that is the harness
 * under test. A scenario fixture is laid over the copy. The original is never
 * written to.
 */

/**
 * Never copied: version control, dependencies, and `.daedalyze/` (scenarios,
 * graders and mock answers must not be readable by the agent under test;
 * fixtures are read from the original).
 */
const SKIP_DIRS = new Set([".git", ".hg", ".svn", "node_modules", ".venv", "__pycache__"]);
const SKIP_PATHS = new Set([".daedalyze"]);

/** The clock of the file system may run a little ahead of ours. */
const CLOCK_MS = 50;

const toPosix = (path: string) => (sep === "/" ? path : path.split(sep).join("/"));

function skipped(rel: string): boolean {
  if (rel === "") return false;
  const parts = rel.split("/");
  return parts.some((p) => SKIP_DIRS.has(p)) || SKIP_PATHS.has(rel);
}

/** Whether a repo-relative POSIX path is one that no working copy has. */
export function neverCopied(path: string): boolean {
  const parts = path.split("/");
  return parts.some((_, i) => skipped(parts.slice(0, i + 1).join("/")));
}

/** Repo-relative POSIX paths of every file under `dir`, skipped directories left out. */
export async function listFiles(dir: string): Promise<string[]> {
  const out: string[] = [];
  const visit = async (rel: string) => {
    const entries = await readdir(join(dir, rel), { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = rel === "" ? entry.name : posix.join(rel, entry.name);
      if (skipped(path)) continue;
      if (entry.isDirectory()) await visit(path);
      else out.push(path);
    }
  };
  await visit("");
  return out.sort();
}

export interface Workspace {
  /** The working copy; the vendor CLI starts here. */
  dir: string;
  /** Repo-relative files present before the run. */
  before: ReadonlySet<string>;
  /** Files created during the run, repo-relative, sorted. */
  createdFiles(): Promise<string[]>;
  /** Files created or changed during the run (size or modification time), repo-relative, sorted. */
  changedFiles(): Promise<string[]>;
  /** Contents of a repo-relative file after the run, or null. */
  readFile(path: string): Promise<string | null>;
  /** Contents of a file at the start of the run; null when it was not there or is not known. */
  startText(path: string): Promise<string | null>;
  /** What is there now is the start: only later changes count as created or changed. */
  settle(): Promise<void>;
  /** Removes the copy. */
  dispose(): Promise<void>;
}

export interface WorkspaceOptions {
  /** Repo-relative directory laid over the copy. */
  fixture?: string;
  /** Where the fixture is read when `root` is not the repository itself; default `root`. */
  fixtureRoot?: string;
  /** Parent directory for copies; default the system temp directory. */
  base?: string;
}

const within = (base: string, path: string): string | null => {
  const rel = relative(base, path);
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? null : rel;
};

/**
 * Copies a directory. A link that leads into one of the `moved` directories
 * leads to the same place of its copy afterwards: an absolute one would
 * otherwise take the run back to the original files. Other links are copied
 * as they are.
 */
async function copyTree(
  from: string,
  to: string,
  moved: readonly (readonly [from: string, to: string])[],
  skip: (source: string) => boolean = () => false,
): Promise<void> {
  const links: [source: string, copy: string][] = [];
  await cp(from, to, {
    recursive: true,
    force: true,
    filter: async (source, copy) => {
      if (skip(source)) return false;
      if (source === from || !(await lstat(source)).isSymbolicLink()) return true;
      links.push([source, copy]);
      return false;
    },
  });
  for (const [source, copy] of links) {
    const text = await readlink(source);
    const target = resolve(dirname(source), text);
    let inCopy: string | null = null;
    for (const [base, copied] of moved) {
      const rel = within(base, target) ?? within(await realpath(base), target);
      if (rel === null) continue;
      inCopy = join(copied, rel);
      break;
    }
    const info = await stat(source).catch(() => null);
    const isDirectory = info?.isDirectory() ?? false;
    await mkdir(dirname(copy), { recursive: true });
    await rm(copy, { recursive: true, force: true });
    // Relative, so that it also holds where the copy is mounted into a container.
    const link = inCopy === null ? text : relative(dirname(copy), inCopy) || ".";
    try {
      await symlink(link, copy, isDirectory ? "dir" : "file");
    } catch (error) {
      // Windows without the right to create symlinks still allows junctions.
      if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
      if (isDirectory) await symlink(inCopy ?? target, copy, "junction");
      // A link to nothing has nothing to copy.
      else if (info) await copyFile(source, copy);
    }
  }
}

/** Copies the repository (and the fixture over it) into a fresh temporary directory. */
export async function prepareWorkspace(
  root: string,
  options: WorkspaceOptions = {},
): Promise<Workspace> {
  const parent = await mkdtemp(join(options.base ?? tmpdir(), "dz-run-"));
  const dir = join(parent, "repo");
  const copiedAt = Date.now();
  await copyTree(root, dir, [[root, dir]], (source) => skipped(toPosix(relative(root, source))));
  const fixture = options.fixture ? join(options.fixtureRoot ?? root, options.fixture) : undefined;
  if (fixture) {
    await copyTree(fixture, dir, [
      [fixture, dir],
      [root, dir],
      ...(options.fixtureRoot ? [[options.fixtureRoot, dir] as const] : []),
    ]);
  }
  const before = new Set<string>();
  const fingerprint = async (path: string) => {
    const s = await stat(join(dir, path)).catch(() => null);
    return s ? `${s.size}:${s.mtimeMs}` : null;
  };
  const fingerprints = new Map<string, string | null>();
  /** Texts of files that were edited after the copy was made and before the run: a few at most. */
  const edited = new Map<string, string | null>();
  const settle = async () => {
    const copied = new Map(fingerprints);
    before.clear();
    fingerprints.clear();
    for (const path of await listFiles(dir)) {
      before.add(path);
      const now = await fingerprint(path);
      fingerprints.set(path, now);
      if (copied.size > 0 && copied.get(path) !== now)
        edited.set(path, await readFile(join(dir, path), "utf8").catch(() => null));
    }
  };
  await settle();
  /** The file a copy was made of, unless it was edited since. */
  const sourceText = async (path: string): Promise<string | null> => {
    const bases = fixture ? [fixture, root] : [root];
    for (const base of bases) {
      const info = await lstat(join(base, path)).catch(() => null);
      if (!info) continue;
      const same =
        info.isFile() &&
        info.mtimeMs <= copiedAt + CLOCK_MS &&
        fingerprints.get(path)?.startsWith(`${info.size}:`);
      return same ? readFile(join(base, path), "utf8").catch(() => null) : null;
    }
    return null;
  };
  const inside = (path: string) => {
    const full = resolve(dir, path);
    return full === dir || full.startsWith(`${dir}${sep}`) ? full : null;
  };
  return {
    dir,
    before,
    createdFiles: async () => (await listFiles(dir)).filter((f) => !before.has(f)),
    changedFiles: async () => {
      const out: string[] = [];
      for (const f of await listFiles(dir)) {
        if (!before.has(f) || (await fingerprint(f)) !== fingerprints.get(f)) out.push(f);
      }
      return out;
    },
    readFile: async (path) => {
      const full = inside(path);
      if (!full) return null;
      return readFile(full, "utf8").catch(() => null);
    },
    startText: async (path) => {
      if (!before.has(path) || !inside(path)) return null;
      return edited.has(path) ? (edited.get(path) ?? null) : sourceText(path);
    },
    settle,
    dispose: () => removeTemp(parent),
  };
}
