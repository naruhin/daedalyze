import { cp, mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, posix, relative, resolve, sep } from "node:path";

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

const toPosix = (path: string) => (sep === "/" ? path : path.split(sep).join("/"));

function skipped(rel: string): boolean {
  if (rel === "") return false;
  const parts = rel.split("/");
  return parts.some((p) => SKIP_DIRS.has(p)) || SKIP_PATHS.has(rel);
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
  /** Removes the copy. */
  dispose(): Promise<void>;
}

export interface WorkspaceOptions {
  /** Repo-relative directory laid over the copy. */
  fixture?: string;
  /** Parent directory for copies; default the system temp directory. */
  base?: string;
}

/** Copies the repository (and the fixture over it) into a fresh temporary directory. */
export async function prepareWorkspace(
  root: string,
  options: WorkspaceOptions = {},
): Promise<Workspace> {
  const parent = await mkdtemp(join(options.base ?? tmpdir(), "dz-run-"));
  const dir = join(parent, "repo");
  const filter = (source: string) => !skipped(toPosix(relative(root, source)));
  await cp(root, dir, { recursive: true, filter, verbatimSymlinks: true });
  if (options.fixture) {
    await cp(join(root, options.fixture), dir, { recursive: true, force: true });
  }
  const before = new Set(await listFiles(dir));
  const fingerprint = async (path: string) => {
    const s = await stat(join(dir, path)).catch(() => null);
    return s ? `${s.size}:${s.mtimeMs}` : null;
  };
  const fingerprints = new Map<string, string | null>();
  for (const path of before) fingerprints.set(path, await fingerprint(path));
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
    dispose: () => rm(parent, { recursive: true, force: true, maxRetries: 3 }),
  };
}
