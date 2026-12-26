import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { GIT_ARGS, GIT_ENV, readGit } from "@daedalyze/server";
import { UsageError } from "./harness.ts";

/** Files larger than this are not harness configuration and are left out. */
const MAX_FILE = 512 * 1024;
/** A base tree with more files than this is refused rather than copied. */
const MAX_FILES = 50_000;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

/** Output of a git command; its failure is one of the input. */
export const git = (cwd: string, args: string[]): Promise<string> =>
  readGit(cwd, args).catch((error: Error) => {
    throw new UsageError(error.message);
  });

export interface BaseTree {
  /** Directory with the repository's files as of the ref. */
  dir: string;
  ref: string;
  commit: string;
  files: number;
  cleanup(): void;
}

/** One entry of a git tree. */
export interface TreeEntry {
  /** `100755` for an executable file, `120000` for a link, `160000` for a submodule. */
  mode: string;
  sha: string;
  /** Bytes of a file or link. */
  size: number;
  /** Relative to the directory that was asked for. */
  path: string;
}

/** What the directory `root` of a repository holds as of `ref`. */
export async function treeOf(
  root: string,
  ref: string,
): Promise<{ commit: string; entries: TreeEntry[] }> {
  const commit = (
    await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`])
  ).trim();
  if (commit === "") throw new UsageError(`unknown git ref: ${ref}`);
  const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
  const listing = await git(root, [
    "ls-tree",
    "-r",
    "-z",
    "-l",
    "--full-tree",
    commit,
    ...(prefix ? ["--", prefix] : []),
  ]);
  const entries: TreeEntry[] = [];
  for (const entry of listing.split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    const [mode, , sha, size] = entry.slice(0, tab).split(/\s+/);
    const path = entry.slice(tab + 1).slice(prefix.length);
    if (!mode || !sha || path.split("/").includes("..")) continue;
    entries.push({ mode, sha, size: Number(size) || 0, path });
  }
  return { commit, entries };
}

/**
 * Line endings as a checkout would write them: when the working copy of the
 * file uses CRLF (`core.autocrlf` on Windows) and the stored text uses LF, the
 * base copy gets CRLF too, so token counts do not differ by `\r` alone.
 */
export function withWorkingEol(content: Buffer, working: string): Buffer {
  if (content.includes(0) || content.includes("\r\n")) return content;
  let current: Buffer;
  try {
    current = readFileSync(working);
  } catch {
    return content;
  }
  if (!current.subarray(0, 64 * 1024).includes("\r\n")) return content;
  return Buffer.from(content.toString("utf8").replace(/\n/g, "\r\n"), "utf8");
}

/** The contents of blobs, read with one `git cat-file --batch`. */
export function readBlobs(
  cwd: string,
  blobs: readonly Pick<TreeEntry, "sha" | "path">[],
): Promise<Buffer[]> {
  if (blobs.length === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawn("git", [...GIT_ARGS, "cat-file", "--batch"], { cwd, env: GIT_ENV });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new UsageError(`git cat-file exited with ${code}`));
        return;
      }
      const out = Buffer.concat(chunks);
      const contents: Buffer[] = [];
      let at = 0;
      for (const blob of blobs) {
        const eol = out.indexOf(0x0a, at);
        const header = out.subarray(at, eol).toString("utf8").split(" ");
        const size = Number(header[2]);
        if (header[1] !== "blob" || !Number.isFinite(size)) {
          reject(new UsageError(`git cat-file: unexpected object for ${blob.path}`));
          return;
        }
        contents.push(out.subarray(eol + 1, eol + 1 + size));
        at = eol + 1 + size + 1;
      }
      resolve(contents);
    });
    child.stdin.end(`${blobs.map((b) => b.sha).join("\n")}\n`);
  });
}

/** Writes files of the repository at `root` under `dir`. */
export async function writeBlobs(
  root: string,
  blobs: readonly TreeEntry[],
  dir: string,
): Promise<void> {
  const contents = await readBlobs(root, blobs);
  blobs.forEach((blob, i) => {
    const target = join(dir, blob.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, withWorkingEol(contents[i] as Buffer, join(root, blob.path)));
  });
}

/**
 * Copies the files of the repository at `root` as of `ref` into a temporary
 * directory, keeping paths relative to `root` (which may be a subdirectory of
 * the git work tree). Symlinks, submodules, `node_modules` and large files are
 * left out.
 */
export async function baseTree(root: string, ref: string): Promise<BaseTree> {
  const { commit, entries } = await treeOf(root, ref);
  const blobs = entries.filter(
    (e) =>
      e.mode.startsWith("100") &&
      e.size <= MAX_FILE &&
      !e.path.split("/").some((segment) => SKIP_DIRS.has(segment)),
  );
  if (blobs.length > MAX_FILES) {
    throw new UsageError(`${ref} has ${blobs.length} files under ${root}; more than ${MAX_FILES}`);
  }
  const dir = mkdtempSync(join(tmpdir(), "dz-base-"));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    await writeBlobs(root, blobs, dir);
  } catch (error) {
    cleanup();
    throw error;
  }
  return { dir, ref, commit, files: blobs.length, cleanup };
}
