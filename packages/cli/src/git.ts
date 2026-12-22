import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { UsageError } from "./harness.ts";

/** Files larger than this are not harness configuration and are left out. */
const MAX_FILE = 512 * 1024;
/** A base tree with more files than this is refused rather than copied. */
const MAX_FILES = 50_000;
const SKIP_DIRS = new Set(["node_modules", ".git"]);

/**
 * Git is run only with plumbing that reads objects (`rev-parse`, `ls-tree`,
 * `cat-file`): no checkout, so no smudge filters, and no index or worktree
 * access, so no fsmonitor. Both are also switched off explicitly, together
 * with hooks, in case a repository's own config sets them.
 */
const GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

function git(cwd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      [...GIT_ARGS, ...args],
      { cwd, env: GIT_ENV, maxBuffer: 256 * 1024 * 1024, encoding: "buffer" },
      (error, stdout, stderr) => {
        if (error) {
          const message = Buffer.from(stderr).toString("utf8").trim() || error.message;
          reject(new UsageError(`git ${args[0]}: ${message}`));
        } else resolve(Buffer.from(stdout).toString("utf8"));
      },
    );
  });
}

export interface BaseTree {
  /** Directory with the repository's files as of the ref. */
  dir: string;
  ref: string;
  commit: string;
  files: number;
  cleanup(): void;
}

interface Blob {
  sha: string;
  path: string;
}

/**
 * Line endings as a checkout would write them: when the working copy of the
 * file uses CRLF (`core.autocrlf` on Windows) and the stored text uses LF, the
 * base copy gets CRLF too, so token counts do not differ by `\r` alone.
 */
function withWorkingEol(content: Buffer, working: string): Buffer {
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

/** Reads blobs with one `git cat-file --batch` and writes them under `dir`. */
function writeBlobs(cwd: string, blobs: Blob[], dir: string): Promise<void> {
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
      let at = 0;
      for (const blob of blobs) {
        const eol = out.indexOf(0x0a, at);
        const header = out.subarray(at, eol).toString("utf8").split(" ");
        const size = Number(header[2]);
        if (header[1] !== "blob" || !Number.isFinite(size)) {
          reject(new UsageError(`git cat-file: unexpected object for ${blob.path}`));
          return;
        }
        const target = join(dir, blob.path);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(
          target,
          withWorkingEol(out.subarray(eol + 1, eol + 1 + size), join(cwd, blob.path)),
        );
        at = eol + 1 + size + 1;
      }
      resolve();
    });
    child.stdin.end(`${blobs.map((b) => b.sha).join("\n")}\n`);
  });
}

/**
 * Copies the files of the repository at `root` as of `ref` into a temporary
 * directory, keeping paths relative to `root` (which may be a subdirectory of
 * the git work tree). Symlinks, submodules, `node_modules` and large files are
 * left out.
 */
export async function baseTree(root: string, ref: string): Promise<BaseTree> {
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
  const blobs: Blob[] = [];
  for (const entry of listing.split("\0")) {
    if (entry === "") continue;
    const tab = entry.indexOf("\t");
    const [mode, type, sha, size] = entry.slice(0, tab).split(/\s+/);
    const path = entry.slice(tab + 1).slice(prefix.length);
    if (type !== "blob" || mode === "120000" || !sha) continue;
    if (Number(size) > MAX_FILE) continue;
    if (path.split("/").some((segment) => SKIP_DIRS.has(segment) || segment === "..")) continue;
    blobs.push({ sha, path });
  }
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
