import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { FileEdit } from "./adapter.ts";
import { countLines, toPosix } from "./fs.ts";
import { replaceLines } from "./lines.ts";

/**
 * Bringing file edits to the disk. `resolveEdits` works out what every file
 * holds before and after, without writing; `writeChanges` writes that, all of
 * it or nothing, and only while the files still hold what was read.
 */

export type WriteErrorCode =
  /** The path leaves the repository, or belongs to git. */
  | "outside"
  /** The edits do not fit the files: a file that is missing, exists already or is not text. */
  | "invalid"
  /** A file changed after the changes were worked out. */
  | "stale"
  /** The disk refused a step; what was written has been put back. */
  | "failed"
  /** The disk refused a step, and some files could not be put back. */
  | "partial";

export class WriteError extends Error {
  readonly code: WriteErrorCode;
  /** Repo-relative files the error is about. */
  readonly files: readonly string[];
  constructor(code: WriteErrorCode, files: readonly string[], message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "WriteError";
    this.code = code;
    this.files = files;
  }
}

/** What one file holds before and after a patch. */
export interface FileChange {
  /** Repo-relative path as the edits name it. */
  file: string;
  /**
   * The file that is written: `file` with the links on the way resolved.
   * Text behind a link is edited in its target; deleting a link deletes the
   * link and leaves the target.
   */
  target: string;
  /** Text before; null when the file does not exist yet, or a deleted link. */
  before: string | null;
  /** Text after; null when the file is deleted. */
  after: string | null;
  /** Set when a link is deleted: where it leads. */
  link?: string;
  /** Set for a new file that is a script to start. Means nothing on Windows. */
  executable?: true;
}

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code ?? "";
const isMissing = (error: unknown) => ["ENOENT", "ENOTDIR"].includes(codeOf(error));

const contains = (dir: string, path: string): boolean => {
  const rel = relative(dir, path);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
};

/** The real path of `path`, of which the last parts may not exist yet. */
async function realPlace(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    // A link to nothing would be written through, wherever it leads.
    const entry = await lstat(path).catch(() => null);
    if (!isMissing(error) || entry || dirname(path) === path) throw error;
    return join(await realPlace(dirname(path)), basename(path));
  }
}

/** Repo-relative place on the disk of an edited or deleted path. */
async function locate(realRoot: string, file: string, deleting: boolean): Promise<string> {
  const path = resolve(realRoot, file);
  const refuse = (why: string) => new WriteError("outside", [file], `${file} ${why}`);
  if (!contains(realRoot, path)) throw refuse("is outside the repository");
  let real: string;
  try {
    real = deleting ? join(await realPlace(dirname(path)), basename(path)) : await realPlace(path);
  } catch (error) {
    throw new WriteError("invalid", [file], `${file} is a link that leads nowhere`, error);
  }
  if (!contains(realRoot, real)) throw refuse("leads outside the repository through a link");
  const target = toPosix(relative(realRoot, real));
  if (target.split("/").some((part) => part.toLowerCase() === ".git"))
    throw refuse("belongs to git");
  return target;
}

/** The text of a file, or null when there is none. Text that is not UTF-8 would be damaged. */
async function currentText(path: string, file: string): Promise<string | null> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if (isMissing(error)) return null;
    throw new WriteError("invalid", [file], `${file} cannot be read: ${codeOf(error)}`, error);
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes))
    throw new WriteError("invalid", [file], `${file} is not UTF-8 text`);
  return text;
}

async function linkOf(path: string): Promise<string | undefined> {
  const entry = await lstat(path).catch(() => null);
  return entry?.isSymbolicLink() ? toPosix(await readlink(path)) : undefined;
}

export interface ResolveOptions {
  /** Leave out deletions of files that do not exist, instead of failing. */
  ignoreMissing?: boolean;
}

/** What `edits`, applied in order, make of the files under `root`. Nothing is written. */
export async function resolveEdits(
  root: string,
  edits: readonly FileEdit[],
  options: ResolveOptions = {},
): Promise<FileChange[]> {
  const realRoot = await realpath(root);
  const changes = new Map<string, FileChange>();
  for (const edit of edits) {
    const { file } = edit;
    const invalid = (why: string) => new WriteError("invalid", [file], `${file} ${why}`);
    const deleting = "delete" in edit;
    const target = await locate(realRoot, file, deleting);
    const path = join(realRoot, target);
    let change = changes.get(target);
    if (change && change.file !== file) {
      throw new WriteError(
        "invalid",
        [change.file, file],
        `${change.file} and ${file} are the same file`,
      );
    }
    if (!change) {
      const link = deleting ? await linkOf(path) : undefined;
      const before = link === undefined ? await currentText(path, file) : null;
      change = { file, target, before, after: before, ...(link === undefined ? {} : { link }) };
    }
    if (deleting) {
      if (change.after === null && change.link === undefined) {
        if (options.ignoreMissing) continue;
        throw invalid("does not exist");
      }
      change.after = null;
    } else if ("create" in edit) {
      if (change.before !== null || change.after !== null) throw invalid("exists already");
      change.after = edit.create;
      if (edit.executable) change.executable = true;
    } else {
      if (change.after === null) throw invalid("does not exist");
      const [start, end] = edit.range;
      if (start < 1 || end < start - 1 || end > countLines(change.after))
        throw invalid(`has no lines ${start}-${end}`);
      change.after = replaceLines(change.after, edit.range, edit.newText);
    }
    changes.set(target, change);
  }
  return [...changes.values()].filter((c) => c.link !== undefined || c.before !== c.after);
}

/** Identifies the changes: the files, and what each holds before and after. */
export function changesDigest(changes: readonly FileChange[]): string {
  const key = [...changes]
    .sort((a, b) => (a.target < b.target ? -1 : a.target > b.target ? 1 : 0))
    .map((c) => [
      ...[c.file, c.target, c.link ?? null, c.before, c.after],
      ...(c.executable ? ["executable"] : []),
    ]);
  return createHash("sha256").update(JSON.stringify(key)).digest("hex");
}

/** Editors and virus scanners on Windows hold a file for a moment. */
async function patiently<T>(step: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await step();
    } catch (error) {
      if (attempt >= 4 || !["EPERM", "EACCES", "EBUSY"].includes(codeOf(error))) throw error;
      await new Promise((done) => setTimeout(done, 20 * 2 ** attempt));
    }
  }
}

async function writeNew(path: string, text: string, mode?: number): Promise<void> {
  const handle = await open(path, "wx");
  try {
    await handle.writeFile(text, "utf8");
    await handle.sync();
  } catch (error) {
    await handle.close();
    await rm(path, { force: true });
    throw error;
  }
  await handle.close();
  if (mode !== undefined) await chmod(path, mode);
}

/**
 * Writes the changes, all of them or none. Files that changed since
 * `resolveEdits` read them stop it before anything is written. New texts are
 * prepared next to the old files and renamed over them, so no file is ever
 * half written; if a step fails, the steps before it are undone.
 */
export async function writeChanges(root: string, changes: readonly FileChange[]): Promise<void> {
  const realRoot = await realpath(root);
  const at = (c: FileChange) => join(realRoot, c.target);

  const assertFresh = async (c: FileChange): Promise<void> => {
    const deleting = c.after === null;
    const same =
      (await locate(realRoot, c.file, deleting)) === c.target &&
      (deleting ? (await linkOf(at(c))) === c.link : true) &&
      (c.link !== undefined || (await currentText(at(c), c.file)) === c.before);
    if (!same)
      throw new WriteError("stale", [c.file], `${c.file} changed since the preview was made`);
  };
  for (const c of changes) await assertFresh(c);

  const beside = (path: string) =>
    join(dirname(path), `.${basename(path)}.${randomBytes(6).toString("hex")}.dz-tmp`);
  const prepared = new Map<FileChange, string>();
  const kept: string[] = [];
  /** Undoes the finished steps, newest first; a step answers false when it could not be undone. */
  const undo: { file: string; run: () => Promise<boolean> }[] = [];
  let writing: FileChange | undefined;

  try {
    for (const c of changes) {
      if (c.before === null || c.after === null) continue;
      writing = c;
      const temp = beside(at(c));
      await writeNew(temp, c.after, (await stat(at(c))).mode & 0o777);
      prepared.set(c, temp);
    }
    // Deletions last: they are the steps that take something away.
    const ordered = [...changes].sort(
      (a, b) => Number(a.after === null) - Number(b.after === null),
    );
    for (const c of ordered) {
      writing = c;
      const { before, after } = c;
      const path = at(c);
      await assertFresh(c);
      if (after === null) {
        const aside = beside(path);
        await patiently(() => rename(path, aside));
        kept.push(aside);
        undo.push({
          file: c.file,
          run: async () => {
            if (await lstat(path).catch(() => null)) return false;
            await patiently(() => rename(aside, path));
            kept.splice(kept.indexOf(aside), 1);
            return true;
          },
        });
      } else if (before === null) {
        const parent = await existingParent(path);
        await mkdir(dirname(path), { recursive: true });
        undo.push({
          file: c.file,
          run: async () => {
            await removeEmpty(dirname(path), parent);
            return true;
          },
        });
        await writeNew(path, after);
        undo.push({
          file: c.file,
          run: async () => {
            if ((await currentText(path, c.file)) !== after) return false;
            await patiently(() => unlink(path));
            return true;
          },
        });
        if (c.executable) {
          // Whoever may read it may start it, as git does it.
          const { mode } = await stat(path);
          await chmod(path, (mode & 0o777) | ((mode & 0o444) >> 2));
        }
      } else {
        const temp = prepared.get(c) as string;
        const { mode } = await stat(path);
        await patiently(() => rename(temp, path));
        prepared.delete(c);
        undo.push({
          file: c.file,
          run: async () => {
            // Somebody else's newer text is not ours to throw away.
            if ((await currentText(path, c.file)) !== after) return false;
            const old = beside(path);
            await writeNew(old, before, mode & 0o777);
            try {
              await patiently(() => rename(old, path));
            } catch (error) {
              await rm(old, { force: true });
              throw error;
            }
            return true;
          },
        });
      }
    }
  } catch (error) {
    const lost: string[] = [];
    for (const step of undo.reverse()) {
      if (!(await step.run().catch(() => false))) lost.push(step.file);
    }
    for (const temp of prepared.values()) await rm(temp, { force: true }).catch(() => {});
    const file = writing?.file ?? "";
    if (lost.length > 0) {
      const aside = kept.map((path) => toPosix(relative(realRoot, path)));
      throw new WriteError(
        "partial",
        lost,
        `writing ${file} failed, and these files could not be put back: ${lost.join(", ")}${
          aside.length > 0 ? `; their old contents are in ${aside.join(", ")}` : ""
        }`,
        error,
      );
    }
    if (error instanceof WriteError) throw error;
    throw new WriteError(
      "failed",
      [file],
      `writing ${file} failed, nothing was changed: ${(error as Error).message}`,
      error,
    );
  }

  // The change is complete; what is left is tidying, which must not fail it.
  for (const path of kept) {
    await patiently(() => unlink(path)).catch(() => {});
    await removeEmpty(dirname(path), realRoot);
  }
}

/** The closest directory above `path` that exists. */
async function existingParent(path: string): Promise<string> {
  let dir = dirname(path);
  while (dirname(dir) !== dir && !(await lstat(dir).catch(() => null))) dir = dirname(dir);
  return dir;
}

/** Removes `dir` and its parents below `top` while they are empty, as git does. */
async function removeEmpty(dir: string, top: string): Promise<void> {
  for (let at = dir; contains(top, at); at = dirname(at)) {
    try {
      await rmdir(at);
    } catch {
      return;
    }
  }
}

/**
 * Applies file edits to a copy of the repository. Deleting a file the copy
 * lacks is fine: copies leave some files out.
 */
export async function applyFileEdits(root: string, edits: readonly FileEdit[]): Promise<void> {
  await writeChanges(root, await resolveEdits(root, edits, { ignoreMissing: true }));
}
