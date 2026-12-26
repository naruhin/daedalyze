import { execFile } from "node:child_process";

/**
 * Git is run only with plumbing that reads objects (`rev-parse`, `rev-list`,
 * `ls-tree`, `diff-tree`, `cat-file`): no checkout, so no smudge filters, and no index or worktree
 * access, so no fsmonitor. Both are also switched off explicitly, together
 * with hooks, in case a repository's own config sets them. The exceptions
 * are what the user starts: a trial session of `dz launch` makes a worktree, and
 * `dz policy update` fetches one commit into a temporary directory.
 */
export const GIT_ARGS = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];
export const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };

/** Output of a git command, given `input` on stdin; rejects with its message when it fails. */
export function readGit(
  cwd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = GIT_ENV,
  input?: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      "git",
      [...GIT_ARGS, ...args],
      { cwd, env, maxBuffer: 256 * 1024 * 1024, encoding: "buffer" },
      (error, stdout, stderr) => {
        if (error) {
          const message = Buffer.from(stderr).toString("utf8").trim() || error.message;
          reject(new Error(`git ${args[0]}: ${message}`));
        } else resolve(Buffer.from(stdout).toString("utf8"));
      },
    );
    if (input === undefined) return;
    // Git may stop before it has read all; its exit code says why.
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

/**
 * How a file on the disk compares with the last commit. `none`: there is no
 * git repository, or no commit to compare with.
 */
export type GitState = "committed" | "modified" | "untracked" | "none";

/** Line endings may differ by `core.autocrlf` alone. */
const lf = (text: string) => text.replace(/\r\n/g, "\n");

/** State of files given by their repo-relative paths and present texts. */
export async function gitStates(
  root: string,
  files: ReadonlyMap<string, string>,
): Promise<Map<string, GitState>> {
  let prefix: string;
  try {
    await readGit(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
    prefix = (await readGit(root, ["rev-parse", "--show-prefix"])).trim();
  } catch {
    return new Map([...files.keys()].map((file) => [file, "none"]));
  }
  const states = await Promise.all(
    [...files].map(async ([file, text]): Promise<[string, GitState]> => {
      const committed = await readGit(root, ["cat-file", "blob", `HEAD:${prefix}${file}`]).catch(
        () => null,
      );
      if (committed === null) return [file, "untracked"];
      return [file, lf(committed) === lf(text) ? "committed" : "modified"];
    }),
  );
  return new Map(states);
}
