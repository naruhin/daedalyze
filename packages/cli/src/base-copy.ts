import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, sep } from "node:path";
import { neverCopied, prepareWorkspace } from "@daedalyze/runner";
import { git, readBlobs, type TreeEntry, treeOf, withWorkingEol, writeBlobs } from "./git.ts";
import { UsageError } from "./harness.ts";

/** The repository as it was before a change, for runs. */
export interface BaseCopy {
  dir: string;
  ref: string;
  commit: string;
  /** Files that differ between the two versions, repo-relative, sorted. */
  changed: string[];
  /** Changed files that stay as they are now, since git does not hold their contents. */
  left: string[];
  cleanup(): Promise<void>;
}

const LINK = "120000";
const EXECUTABLE = "100755";
/** The scenarios, the config: never in the copy of a run, but the config is read from it. */
const OWN_DIR = ".daedalyze/";
const OWN_MAX = 512 * 1024;

/** The name git gives to contents; the length of `like` tells which hash the repository has. */
function blobSha(content: Buffer, like: string): string {
  const hash = createHash(like.length === 64 ? "sha256" : "sha1");
  return hash.update(`blob ${content.length}\0`).update(content).digest("hex");
}

/** Contents in the working tree, with the text of a link for a link; `null` without a file. */
function workingContent(file: string): { content: Buffer; executable: boolean } | null {
  try {
    const info = lstatSync(file);
    if (info.isSymbolicLink())
      return { content: Buffer.from(readlinkSync(file).split(sep).join("/")), executable: false };
    if (!info.isFile()) return null;
    return { content: readFileSync(file), executable: (info.mode & 0o100) !== 0 };
  } catch {
    return null;
  }
}

/** The file differs from the entry by more than line endings that a checkout writes. */
function differs(root: string, entry: TreeEntry): boolean {
  const now = workingContent(join(root, entry.path));
  if (now === null) return true;
  // Windows has no such bit.
  if (sep === "/" && entry.mode !== LINK && now.executable !== (entry.mode === EXECUTABLE))
    return true;
  if (blobSha(now.content, entry.sha) === entry.sha) return false;
  if (!now.content.includes("\r\n") || now.content.includes(0)) return true;
  const lf = Buffer.from(now.content.toString("latin1").replace(/\r\n/g, "\n"), "latin1");
  return blobSha(lf, entry.sha) !== entry.sha;
}

/** What git LFS stores instead of the contents: the hash of them. */
function lfsHash(blob: Buffer): string | undefined {
  if (blob.length > 1024) return undefined;
  const text = blob.toString("utf8");
  if (!text.startsWith("version https://git-lfs.github.com/spec/")) return undefined;
  return /^oid sha256:([0-9a-f]{64})$/m.exec(text)?.[1];
}

/**
 * A working copy of the repository at `root` with every change since `ref`
 * undone: files added since are gone, edited and deleted ones are as they
 * were. All else is the same as in a copy of the present version (links,
 * large files, files git ignores), so that a run on it differs by the change
 * alone. Git only lists and reads objects here: no checkout, no filters.
 */
export async function baseCopy(root: string, ref: string): Promise<BaseCopy> {
  const { commit, entries } = await treeOf(root, ref);
  const submodules = entries.filter((e) => e.mode === "160000").map((e) => `${e.path}/`);
  const files = entries.filter((e) => e.mode !== "160000" && !neverCopied(e.path));
  const then = new Set(files.map((e) => e.path));
  // A directory that is ignored as a whole ends with a slash.
  const ignored = (
    await git(root, ["ls-files", "-z", "-o", "-i", "--exclude-standard", "--directory"])
  )
    .split("\0")
    .filter(Boolean);
  const ignoredFiles = new Set(ignored);
  const kept = [...ignored.filter((path) => path.endsWith("/")), ...submodules];

  const copy = await prepareWorkspace(root);
  try {
    const added = [...copy.before].filter(
      (path) =>
        !then.has(path) && !ignoredFiles.has(path) && !kept.some((dir) => path.startsWith(dir)),
    );
    let edited = files.filter((entry) => differs(root, entry));
    const contents = new Map<string, Buffer>();
    (await readBlobs(root, edited)).forEach((content, i) => {
      contents.set((edited[i] as TreeEntry).path, content);
    });
    const left: string[] = [];
    edited = edited.filter(({ path }) => {
      const hash = lfsHash(contents.get(path) as Buffer);
      const now = hash === undefined ? null : workingContent(join(root, path));
      if (hash === undefined || now === null) return true;
      if (createHash("sha256").update(now.content).digest("hex") !== hash) left.push(path);
      return false;
    });

    const real = realpathSync(copy.dir);
    /** Nothing is removed or written through a link that leads out of the copy. */
    const inside = (path: string) => {
      let at = dirname(path);
      while (!existsSync(join(copy.dir, at))) at = dirname(at);
      const parent = realpathSync(join(copy.dir, at));
      if (parent !== real && !parent.startsWith(`${real}${sep}`))
        throw new UsageError(`${path} of ${ref} lies behind a link out of the repository`);
    };
    // First everything that goes: a file may have been a directory, or a link to one.
    for (const path of added) {
      rmSync(join(copy.dir, path), { recursive: true, force: true });
      removeEmpty(copy.dir, dirname(path));
    }
    for (const entry of edited) {
      const target = join(copy.dir, entry.path);
      inside(entry.path);
      mkdirSync(dirname(target), { recursive: true });
      rmSync(target, { recursive: true, force: true });
      const content = contents.get(entry.path) as Buffer;
      if (entry.mode === LINK && linked(content.toString("utf8"), target)) continue;
      writeFileSync(target, withWorkingEol(content, join(root, entry.path)));
      if (entry.mode === EXECUTABLE) chmodSync(target, 0o755);
    }
    await writeBlobs(
      root,
      entries.filter(
        (e) => e.path.startsWith(OWN_DIR) && e.mode.startsWith("100") && e.size <= OWN_MAX,
      ),
      copy.dir,
    );
    return {
      dir: copy.dir,
      ref,
      commit,
      changed: [...added, ...edited.map((e) => e.path)].sort(),
      left: left.sort(),
      cleanup: () => copy.dispose(),
    };
  } catch (error) {
    await copy.dispose();
    throw error;
  }
}

/** Creates a link; without the right to (Windows) its text becomes a file, as git does it. */
function linked(text: string, target: string): boolean {
  try {
    symlinkSync(text, target);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EPERM") throw error;
    return false;
  }
}

/** Git knows no empty directories: one that is left would look like a part of the version. */
function removeEmpty(dir: string, path: string): void {
  for (let at = path; at !== "." && at !== ""; at = dirname(at)) {
    try {
      rmdirSync(join(dir, at));
    } catch {
      return;
    }
  }
}
