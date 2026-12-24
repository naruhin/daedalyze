import { type FSWatcher, watch as fsWatch } from "node:fs";
import { lstat, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { DirRead, ReadLog } from "@daedalyze/adapter-kit";

/**
 * Watches what the adapters read, as noted in a `ReadLog`: the files, and the
 * directories in which a file they would read may appear. It knows no vendor
 * and no file name. It only says that something may have changed; whether the
 * harness is another one is for the caller to find out by reading it again.
 */

export interface WatchOptions {
  /** Called after a burst of changes. */
  onDue: () => void;
  /** Watching is not possible any more; the watcher is closed. */
  onFail: (error: Error) => void;
  /** Silence that ends a burst, in ms. */
  quiet?: number;
  /** Longest wait when the changes do not stop, in ms. */
  maxWait?: number;
  /**
   * One recursive watch per tree instead of one per directory. Default: on Windows and
   * macOS, where the system offers it. On Windows it is needed: a watch on a directory
   * keeps its parents from being renamed. On Linux Node would watch `node_modules` as well.
   */
  recursive?: boolean;
  watch?: typeof fsWatch;
}

interface Watch {
  watcher: FSWatcher;
  /** The directory the watch was set on: another one may come to the same path. */
  identity: string;
}

/** What to look at: paths are keys (see `keyOf`). */
interface Interest {
  files: Set<string>;
  dirs: Map<string, DirRead>;
  /** Directories on the way to all of it, with their identity; undefined for a missing one. */
  places: Map<string, string | undefined>;
}

/** Changes kept while the harness is being read; with more, everything is read again. */
const MAX_HELD = 10_000;
const FOLD_CASE = process.platform === "win32" || process.platform === "darwin";
const keyOf = (path: string): string => (FOLD_CASE ? path.toLowerCase() : path);

const under = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
};

/** What tells a directory from another one at the same path; undefined when there is none. */
async function identityOf(path: string): Promise<string | undefined> {
  const info = await stat(path, { bigint: true }).catch(() => undefined);
  return info?.isDirectory() ? `${info.dev}:${info.ino}` : undefined;
}

export class HarnessWatcher {
  private readonly watches = new Map<string, Watch>();
  private interest: Interest = { files: new Set(), dirs: new Map(), places: new Map() };
  /** Changed paths of the current burst; `true`: something changed, unknown what. */
  private touched = new Map<string, string>();
  private unknown = false;
  /** Readings under way: what changes meanwhile is judged by what they find. */
  private reading = 0;
  private started = 0;
  private applied = 0;
  private updating: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private firstAt: number | undefined;
  private closed = false;
  private readonly quiet: number;
  private readonly maxWait: number;
  private readonly recursive: boolean;

  constructor(
    /** The repository: the one tree that is watched as a whole where `recursive` is on. */
    private readonly root: string,
    private readonly options: WatchOptions,
  ) {
    this.quiet = options.quiet ?? 300;
    this.maxWait = options.maxWait ?? 2000;
    this.recursive =
      options.recursive ?? (process.platform === "win32" || process.platform === "darwin");
  }

  /**
   * Call before the harness is read; call the result with what was read, once.
   * `failed`: the reading broke off, so what was read before counts as well.
   */
  begin(): (log: ReadLog, failed?: boolean) => Promise<void> {
    const turn = ++this.started;
    this.reading++;
    return (log, failed = false) => {
      const work = this.updating.then(async () => {
        try {
          // A reading that began later has been applied already: it knows better.
          if (this.closed || turn < this.applied) return;
          this.applied = turn;
          await this.apply(log, failed);
        } catch (error) {
          this.fail(error as Error);
        } finally {
          this.reading--;
          if (this.touched.size > 0 || this.unknown) this.schedule();
        }
      });
      this.updating = work;
      return work;
    };
  }

  /** Resolves when the watches for everything read so far are set, or refused. */
  async settled(): Promise<void> {
    await this.updating;
  }

  /** Looks again soon, e.g. at a file that could not be read. */
  poke(): void {
    this.unknown = true;
    this.schedule();
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    for (const { watcher } of this.watches.values()) watcher.close();
    this.watches.clear();
  }

  // ---------- events ----------

  private touch(path: string): void {
    if (this.closed) return;
    if (this.reading === 0 && !this.matters(path)) return;
    if (this.touched.size < MAX_HELD) this.touched.set(keyOf(path), path);
    else this.unknown = true;
    this.schedule();
  }

  /** The cheap test, for every event of the tree: installs and builds make thousands. */
  private matters(path: string): boolean {
    const { files, dirs, places } = this.interest;
    const key = keyOf(path);
    return files.has(key) || places.has(key) || dirs.has(dirname(key));
  }

  private schedule(): void {
    if (this.closed || this.reading > 0) return;
    const now = Date.now();
    this.firstAt ??= now;
    clearTimeout(this.timer);
    const wait = Math.max(0, Math.min(this.quiet, this.firstAt + this.maxWait - now));
    this.timer = setTimeout(() => void this.settle(), wait);
  }

  private async settle(): Promise<void> {
    this.timer = undefined;
    this.firstAt = undefined;
    // A reading began meanwhile: its end schedules this again, with what it found.
    if (this.reading > 0) return;
    const paths = [...this.touched.values()];
    const unknown = this.unknown;
    this.touched = new Map();
    this.unknown = false;
    let due = unknown;
    for (const path of paths) {
      if (due) break;
      due = await this.changed(path);
    }
    if (due && !this.closed) this.options.onDue();
  }

  /** Whether another reading may give another result because of this path. */
  private async changed(path: string): Promise<boolean> {
    const { files, dirs, places } = this.interest;
    const key = keyOf(path);
    if (files.has(key)) return true;
    if (places.has(key) && (await identityOf(path)) !== places.get(key)) return true;
    const dir = dirs.get(dirname(key));
    if (!dir) return false;
    const name = basename(path);
    const before = dir.entries.get(name);
    const now = (await lstat(path).catch(() => undefined))?.isDirectory();
    if (before === now) return false;
    return [before, now].some((is) => is !== undefined && dir.wants.some((w) => w(name, is)));
  }

  // ---------- what to watch ----------

  private async apply(log: ReadLog, failed: boolean): Promise<void> {
    const old = this.interest;
    const interest: Interest = failed
      ? { files: new Set(old.files), dirs: new Map(old.dirs), places: new Map() }
      : { files: new Set(), dirs: new Map(), places: new Map() };
    /** Directory → the root it was read under. */
    const wanted = new Map<string, string>();
    for (const [path, { root }] of log.files) {
      interest.files.add(keyOf(path));
      wanted.set(dirname(path), root);
    }
    for (const [path, read] of log.dirs) {
      interest.dirs.set(keyOf(path), read);
      wanted.set(path, read.root);
    }

    // Every directory up to its root, and further up while there is none.
    const present = new Map<string, { root: string; identity: string }>();
    const known = new Map<string, Promise<string | undefined>>();
    const identity = (path: string) => {
      let found = known.get(path);
      if (!found) {
        found = identityOf(path);
        known.set(path, found);
      }
      return found;
    };
    const climb = async (start: string, root: string): Promise<void> => {
      for (let dir = start; ; dir = dirname(dir)) {
        const seen = interest.places.has(keyOf(dir));
        const is = await identity(dir);
        interest.places.set(keyOf(dir), is);
        if (is !== undefined) present.set(dir, { root, identity: is });
        if (seen || dirname(dir) === dir) return;
        if (is !== undefined && (dir === root || !under(root, dir))) return;
      }
    };
    for (const [dir, root] of wanted) await climb(dir, root);
    if (failed)
      for (const [key, is] of old.places)
        if (!interest.places.has(key)) interest.places.set(key, is);

    const targets = new Map<string, { identity: string; recursive: boolean }>();
    const realTrees = new Map<string, string>();
    for (const [dir, { root, identity }] of present) {
      const tree = this.treeOf(dir, root);
      if (!tree) {
        targets.set(dir, { identity, recursive: false });
        continue;
      }
      if (!targets.has(tree)) {
        const is = await identityOf(tree);
        if (is !== undefined) targets.set(tree, { identity: is, recursive: true });
      }
      // Behind a link the events come under another path.
      const realTree = realTrees.get(tree) ?? (await realOf(tree));
      realTrees.set(tree, realTree);
      if (keyOf(await realOf(dir)) !== keyOf(join(realTree, relative(tree, dir))))
        targets.set(dir, { identity, recursive: false });
    }
    // A linked file changes where it is.
    for (const path of log.files.keys()) {
      if (!(await lstat(path).catch(() => undefined))?.isSymbolicLink()) continue;
      const real = await realOf(path);
      if (real === path) continue;
      interest.files.add(keyOf(real));
      const is = await identityOf(dirname(real));
      if (is !== undefined && !targets.has(dirname(real)))
        targets.set(dirname(real), { identity: is, recursive: false });
    }

    this.interest = interest;
    this.retarget(targets, failed);
  }

  /** The tree whose recursive watch covers `dir`; undefined when it needs its own watch. */
  private treeOf(dir: string, root: string): string | undefined {
    if (!this.recursive || !under(root, dir)) return undefined;
    if (root === this.root) return root;
    // The home directory as a whole is none of our business, what lies in it is.
    const [first] = relative(root, dir).split(sep);
    return first ? join(root, first) : undefined;
  }

  private retarget(
    targets: ReadonlyMap<string, { identity: string; recursive: boolean }>,
    keep: boolean,
  ): void {
    const keyFor = (path: string, recursive: boolean) => `${recursive ? "r" : "d"}:${keyOf(path)}`;
    const wanted = new Map([...targets].map(([path, t]) => [keyFor(path, t.recursive), t]));
    for (const [key, { watcher, identity }] of this.watches) {
      const target = wanted.get(key);
      if (target ? target.identity === identity : keep) continue;
      watcher.close();
      this.watches.delete(key);
      // On macOS all watches of a process share one stream of events. It starts anew when
      // one of them comes or goes, and what changes in between is never reported.
      this.unknown = true;
    }
    for (const [path, { identity, recursive }] of targets) {
      const key = keyFor(path, recursive);
      if (this.watches.has(key)) continue;
      if (!this.add(key, path, identity, recursive)) return;
      // It may have changed after it was read and before it was watched.
      if (this.watches.has(key)) this.unknown = true;
    }
  }

  private add(key: string, path: string, identity: string, recursive: boolean): boolean {
    const lost = (error: NodeJS.ErrnoException): boolean => {
      // The directory is gone, which Windows reports as EPERM: a change like any other.
      const gone = ["ENOENT", "ENOTDIR", "EPERM"].includes(error.code ?? "");
      if (!gone) {
        this.fail(error);
        return false;
      }
      this.watches.get(key)?.watcher.close();
      this.watches.delete(key);
      this.touch(path);
      return true;
    };
    try {
      const watcher = (this.options.watch ?? fsWatch)(path, { recursive }, (event, name) => {
        if (this.watches.get(key)?.watcher !== watcher) return;
        if (name === null) {
          // More changes than the system could keep.
          this.poke();
          return;
        }
        if (event === "rename" && !recursive && name === basename(path)) {
          // On Linux that is the directory itself, deleted or moved: the watch is dead.
          watcher.close();
          this.watches.delete(key);
          this.poke();
          return;
        }
        this.touch(join(path, name));
      });
      watcher.on("error", lost);
      this.watches.set(key, { watcher, identity });
      return true;
    } catch (error) {
      return lost(error as NodeJS.ErrnoException);
    }
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.close();
    this.options.onFail(error);
  }
}

const realOf = (path: string): Promise<string> => realpath(path).catch(() => resolve(path));
