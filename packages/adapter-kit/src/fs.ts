import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { lstat, readdir, readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, posix, relative, resolve, sep } from "node:path";

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage"]);

/** Whether two absolute paths are the same as text; Windows ignores case. */
export const samePath = (a: string, b: string) => {
  const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32"
    ? norm(a).toLowerCase() === norm(b).toLowerCase()
    : norm(a) === norm(b);
};

export function toPosix(path: string): string {
  return sep === "/" ? path : path.split(sep).join("/");
}

// ---------- reading as if a change were written ----------

/** The part of a `FileChange` that reading needs. */
interface PlannedFile {
  /** Repo-relative, links resolved. */
  target: string;
  /** null: the file, or the link, is deleted. */
  after: string | null;
}

class Overlay {
  readonly files: ReadonlyMap<string, string | null>;
  private readonly places = new Map<string, Promise<string | null | undefined>>();
  readonly root: string;
  constructor(root: string, changes: readonly PlannedFile[]) {
    this.root = resolve(root);
    this.files = new Map(changes.map((c) => [c.target, c.after]));
  }

  /**
   * The path behind every link on the way to `rel`; null when a deletion is on
   * it, undefined when it leads out of the repository, where nothing changes.
   */
  place(rel: string): Promise<string | null | undefined> {
    const path = toPosix(relative(this.root, join(this.root, rel)));
    if (path === "") return Promise.resolve("");
    if (path === ".." || path.startsWith("../") || isAbsolute(path))
      return Promise.resolve(undefined);
    let place = this.places.get(path);
    if (!place) {
      place = this.find(path);
      this.places.set(path, place);
    }
    return place;
  }

  private async find(path: string): Promise<string | null | undefined> {
    const parent = await this.place(posix.dirname(path));
    if (typeof parent !== "string") return parent;
    const at = posix.join(parent, posix.basename(path));
    if (await this.isGone(at)) return null;
    const target = await linkOnDisk(this.root, at);
    if (target === null || target === "missing") return at;
    if (target === "outside") return undefined;
    return (await this.isGone(target.file)) ? null : target.file;
  }

  /** Whether a path, its links resolved, is deleted, or a directory left without files. */
  async isGone(path: string): Promise<boolean> {
    return this.files.get(path) === null || (await this.emptied(path));
  }

  private async emptied(dir: string): Promise<boolean> {
    const has = (deleted: boolean) =>
      [...this.files].some(([f, after]) => f.startsWith(`${dir}/`) && (after === null) === deleted);
    if (!has(true) || has(false)) return false;
    for (const entry of await readdir(join(this.root, dir), { withFileTypes: true })) {
      const path = posix.join(dir, entry.name);
      if (this.files.get(path) === null) continue;
      if (!entry.isDirectory() || !(await this.emptied(path))) return false;
    }
    return true;
  }

  /** The entries of a directory (`dir` has its links resolved) after the change. */
  async entries(dir: string, onDisk: readonly Entry[]): Promise<Entry[]> {
    const found = new Map<string, Entry>();
    for (const entry of onDisk) {
      const path = posix.join(dir, entry.name);
      if (await this.isGone(path)) continue;
      found.set(entry.name, entry);
    }
    const prefix = dir === "" ? "" : `${dir}/`;
    for (const [file, after] of this.files) {
      if (after === null || !file.startsWith(prefix)) continue;
      const [name = "", ...below] = file.slice(prefix.length).split("/");
      if (!found.has(name)) found.set(name, { name, isDirectory: below.length > 0, isLink: false });
    }
    return [...found.values()];
  }

  has(dir: string): boolean {
    return [...this.files].some(([f, after]) => after !== null && f.startsWith(`${dir}/`));
  }
}

const planned = new AsyncLocalStorage<Overlay>();

/**
 * Runs `work` with the files under `root` read as if `changes` were written.
 * Only what is read through this module sees it, which is everything adapters
 * read of a repository. The disk stays as it is.
 */
export function withChanges<T>(
  root: string,
  changes: readonly PlannedFile[],
  work: () => Promise<T>,
): Promise<T> {
  return planned.run(new Overlay(root, changes), work);
}

function overlayOf(root: string): Overlay | undefined {
  const overlay = planned.getStore();
  return overlay && overlay.root === resolve(root) ? overlay : undefined;
}

// ---------- what was read ----------

/** A directory as it was listed. */
export interface DirRead {
  /** The directory the caller reads under: the repository, the home or a managed directory. */
  root: string;
  /** Its entries by name, and whether each is a directory. Empty when there was no such directory. */
  entries: ReadonlyMap<string, boolean>;
  /** Whether a new or a missing entry would matter to one of the readers. */
  wants: ((name: string, isDirectory: boolean) => boolean)[];
}

export interface FileRead {
  root: string;
  /** Hash of the text; null when there is no file, undefined when only a part of it counts. */
  digest: string | null | undefined;
}

/**
 * Everything read through this module during `recordReads`, by absolute path:
 * what has to stay the same for a second reading to give the same result.
 */
export class ReadLog {
  readonly files = new Map<string, FileRead>();
  readonly dirs = new Map<string, DirRead>();

  file(root: string, path: string, text: string | null | undefined): void {
    const digest =
      typeof text === "string" ? createHash("sha256").update(text).digest("base64") : text;
    this.files.set(resolve(path), { root: resolve(root), digest });
  }

  dir(root: string, path: string, entries: readonly Entry[], wants: DirRead["wants"][number]) {
    const key = resolve(path);
    this.dirs.set(key, {
      root: resolve(root),
      entries: new Map(entries.map((e) => [e.name, e.isDirectory])),
      wants: [...(this.dirs.get(key)?.wants ?? []), wants],
    });
  }
}

/** One reading: its log, and what the disk held when it was first asked, by absolute path. */
class Recording {
  readonly texts = new Map<string, Promise<string | null>>();
  readonly entries = new Map<string, Promise<Entry[]>>();
  readonly reals = new Map<string, Promise<string | null>>();
  readonly links = new Map<string, Promise<boolean>>();
  readonly log: ReadLog | undefined;
  constructor(log?: ReadLog) {
    this.log = log;
  }
}

const recording = new AsyncLocalStorage<Recording>();

/**
 * Runs `work` and notes in `log` what it reads through this module, also when it fails.
 * Every file and directory is taken from the disk once: several adapters read the same
 * ones, and a change halfway must not show each of them another state.
 */
export function recordReads<T>(log: ReadLog, work: () => Promise<T>): Promise<T> {
  return recording.run(new Recording(log), work);
}

/**
 * Runs `work`, which may read the same files many times over, as one reading: a
 * plan loads the harness anew for every change it tries. Not for work that writes
 * and then reads what it wrote. Within another reading it is a part of that one.
 */
export function readOnce<T>(work: () => Promise<T>): Promise<T> {
  return recording.getStore() ? work() : recording.run(new Recording(), work);
}

/** The value kept under `path`, made on the first call. */
function once<T>(kept: Map<string, Promise<T>> | undefined, path: string, make: () => Promise<T>) {
  const key = resolve(path);
  let value = kept?.get(key);
  if (!value) {
    value = make();
    kept?.set(key, value);
  }
  return value;
}

interface Entry {
  name: string;
  isDirectory: boolean;
  isLink: boolean;
}

/** Entries of a directory given by its absolute path; none when there is no such directory. */
function entriesOf(path: string): Promise<Entry[]> {
  return once(recording.getStore()?.entries, path, () => entriesOnDisk(path));
}

async function entriesOnDisk(path: string): Promise<Entry[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).map((entry) => ({
      name: entry.name,
      isDirectory: entry.isDirectory(),
      isLink: entry.isSymbolicLink(),
    }));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw error;
  }
}

// ---------- reading ----------

/**
 * Reads a repo-relative file as text, or returns null when it does not exist.
 * `part`: the caller uses only a part of the file, so a `ReadLog` must not take
 * every change of it for a change of the harness.
 */
export async function readText(
  root: string,
  rel: string,
  { part = false }: { part?: boolean } = {},
): Promise<string | null> {
  const log = recording.getStore()?.log;
  // Noted before the reading: a file that cannot be read now may be readable later.
  if (!log?.files.has(resolve(root, rel))) log?.file(root, join(root, rel), undefined);
  const text = await textOf(root, rel, part);
  if (!part) log?.file(root, join(root, rel), text);
  return text;
}

/** Whether a file is a script its owner may start. Windows has no such mark. */
export async function isExecutable(root: string, rel: string): Promise<boolean> {
  if (process.platform === "win32") return false;
  const entry = await stat(join(root, rel)).catch(() => null);
  return entry?.isFile() === true && (entry.mode & 0o100) !== 0;
}

async function textOf(root: string, rel: string, part: boolean): Promise<string | null> {
  const overlay = overlayOf(root);
  if (overlay) {
    const place = await overlay.place(rel);
    if (place === null) return null;
    const text = place === undefined ? undefined : overlay.files.get(place);
    if (text !== undefined) return text;
  }
  const path = join(root, rel);
  // A file of which only a part may be used is not kept as a whole.
  if (part) return textOnDisk(path);
  return once(recording.getStore()?.texts, path, () => textOnDisk(path));
}

async function textOnDisk(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    if ((error as NodeJS.ErrnoException).code === "EISDIR") return null;
    throw error;
  }
}

/**
 * Sorted names of the entries directly under a repo-relative directory.
 * `names`: the only names the caller looks for; others are left out.
 */
export async function listDir(
  root: string,
  rel: string,
  names?: readonly string[],
): Promise<{ name: string; isDirectory: boolean }[]> {
  const entries = await list(root, rel, (name) => !names || names.includes(name));
  return names ? entries.filter((entry) => names.includes(entry.name)) : entries;
}

async function list(
  root: string,
  rel: string,
  wants: DirRead["wants"][number],
): Promise<{ name: string; isDirectory: boolean }[]> {
  let entries = await entriesOf(join(root, rel));
  recording.getStore()?.log?.dir(root, join(root, rel), entries, wants);
  const overlay = overlayOf(root);
  if (overlay) {
    const place = await overlay.place(rel);
    if (place === null) return [];
    if (place !== undefined) entries = await overlay.entries(place, entries);
  }
  return entries
    .map(({ name, isDirectory }) => ({ name, isDirectory }))
    .sort((a, b) => a.name.localeCompare(b.name, "en"));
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
    const at = (name: string) => (dir === "" ? name : posix.join(dir, name));
    const wants = (name: string, isDirectory: boolean) =>
      isDirectory ? !IGNORED_DIRS.has(name) && enter(at(name)) : match(at(name), name);
    for (const entry of await list(root, dir, wants)) {
      if (!wants(entry.name, entry.isDirectory)) continue;
      if (entry.isDirectory) await visit(at(entry.name));
      else found.push(at(entry.name));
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
function realOf(path: string): Promise<string | null> {
  return once(recording.getStore()?.reals, path, () => realOnDisk(path));
}

async function realOnDisk(path: string): Promise<string | null> {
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
  const target = await linkOnDisk(root, rel);
  const overlay = overlayOf(root);
  if (!overlay || target === null || typeof target === "string") return target;
  const parent = await overlay.place(posix.dirname(toPosix(rel)));
  if (parent === null) return null;
  if (parent !== undefined && (await overlay.isGone(posix.join(parent, posix.basename(rel)))))
    return null;
  return (await overlay.isGone(target.file)) ? "missing" : target;
}

async function linkOnDisk(root: string, rel: string): Promise<LinkTarget | null> {
  const path = join(root, rel);
  const isLink = await once(recording.getStore()?.links, path, async () => {
    const entry = await lstat(path).catch(() => null);
    return entry?.isSymbolicLink() === true;
  });
  if (!isLink) return null;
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
  const overlay = overlayOf(root);
  if (overlay) {
    const place = await overlay.place(rel);
    if (typeof place !== "string") return rel;
    const exists =
      overlay.files.has(place) || overlay.has(place) || (await realOf(join(root, place))) !== null;
    return exists ? place : rel;
  }
  const [realRoot, real] = [await realOf(root), await realOf(join(root, rel))];
  return realRoot !== null && real !== null && contains(realRoot, real)
    ? toPosix(relative(realRoot, real))
    : rel;
}

/**
 * Like `walk`, but follows symlinks and junctions that stay inside the
 * repository. Files keep the path they are reached by. Links that lead outside,
 * to nothing, or back to a directory being visited are skipped; `onUnread`
 * hears of the first two. `closed` gets the path with its links resolved: what
 * it accepts is neither entered nor returned.
 */
export async function walkLinked(
  root: string,
  rel: string,
  onUnread: (path: string, reason: "outside" | "missing") => void = () => {},
  closed: (path: string) => boolean = () => false,
): Promise<string[]> {
  const overlay = overlayOf(root);
  const log = recording.getStore()?.log;
  const wants = (name: string) => !IGNORED_DIRS.has(name);
  const realRoot = await realOf(root);
  let start = await realOf(join(root, rel));
  if (overlay && realRoot !== null) {
    const place = await overlay.place(rel);
    if (place === null) return [];
    if (start === null && place !== undefined && overlay.has(place)) start = join(realRoot, place);
  }
  // Nothing there yet: it may come.
  if (start === null) log?.dir(root, join(root, rel), [], wants);
  if (realRoot === null || start === null || !contains(realRoot, start)) return [];
  const isClosed = (real: string) => closed(toPosix(relative(realRoot, real)));
  if (isClosed(start)) return [];

  const found: string[] = [];
  /** `open` holds the real paths of the directories from the start down to this one. */
  const visit = async (dir: string, real: string, open: readonly string[]): Promise<void> => {
    const onDisk = await entriesOf(real);
    log?.dir(realRoot, real, onDisk, wants);
    const entries = overlay
      ? await overlay.entries(toPosix(relative(realRoot, real)), onDisk)
      : onDisk;
    for (const entry of entries) {
      const path = dir === "" ? entry.name : posix.join(dir, entry.name);
      let target: string | null = join(real, entry.name);
      let isDirectory = entry.isDirectory;
      if (entry.isLink) {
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
      if (isClosed(target)) continue;
      if (!isDirectory) found.push(path);
      else if (!IGNORED_DIRS.has(entry.name)) await visit(path, target, [...open, target]);
    }
  };
  const info = await stat(start).catch((error: unknown) => {
    // A directory the planned change creates.
    if (overlay) return null;
    throw error;
  });
  if (info?.isDirectory() ?? true) await visit(rel, start, [start]);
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
