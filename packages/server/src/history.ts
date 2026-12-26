import { GIT_ENV, readGit } from "./git.ts";
import type { HistoryState } from "./protocol.ts";

/** A commit of the current branch with the files it changed below the repository directory. */
export interface HistoryCommit {
  sha: string;
  /** Epoch ms. */
  at: number;
  title: string;
  files: { file: string; change: "added" | "changed" | "removed" }[];
}

export interface History {
  state: HistoryState;
  /** Newest first. */
  commits: HistoryCommit[];
}

/** Which files matter: globs with `*` and `**`, and single files. */
export interface HistoryPaths {
  globs: readonly string[];
  files: readonly string[];
}

/** More commits of the harness than this are not read. */
const MAX_COMMITS = 1000;
/**
 * A partial clone must not fetch what it lacks: nothing here goes to the network.
 * Older versions of git do not know the first variable, so no protocol is allowed either.
 */
const ENV = { ...GIT_ENV, GIT_NO_LAZY_FETCH: "1", GIT_ALLOW_PROTOCOL: "none" };
const FORMAT = "--format=%H%x00%P%x00%ct%x00%s%x00%b%x00";
const LISTING = ["rev-list", "--first-parent", "--encoding=UTF-8", FORMAT];

const git = (root: string, args: readonly string[], input?: string) =>
  readGit(root, args, ENV, input);

interface Listed {
  sha: string;
  parent?: string;
  at: number;
  title: string;
}

/** Commits as `FORMAT` prints them. A message cannot have a NUL in it, so it cannot pose as a field. */
function listed(output: string): Listed[] {
  const fields = output.split("\0");
  const commits: Listed[] = [];
  for (let i = 0; i + 4 < fields.length; i += 5) {
    const [head = "", parents = "", time = "", subject = "", body = ""] = fields.slice(i, i + 5);
    const [parent, second] = parents.split(" ").filter(Boolean);
    // "Merge pull request #1 from a/b" says less than the title below it.
    const below = second ? body.split("\n").find((line) => line.trim() !== "") : undefined;
    commits.push({
      // Before the format git prints a line of its own: `commit <id>`.
      sha: head.slice(head.lastIndexOf("\n") + 1),
      ...(parent ? { parent } : {}),
      at: Number(time) * 1000,
      title: (below ?? subject).trim(),
    });
  }
  return commits;
}

const CHANGES: Record<string, "added" | "removed"> = { A: "added", D: "removed" };

/** Files each commit changed compared with its first parent. */
async function changedFiles(
  root: string,
  commits: readonly Listed[],
): Promise<Map<string, HistoryCommit["files"]>> {
  const output = await git(
    root,
    [
      "diff-tree",
      "--stdin",
      "--root",
      "-r",
      "-z",
      "--relative",
      "--no-renames",
      "--no-ext-diff",
      "--name-status",
    ],
    // With a parent named, git takes it for the only one: a merge is what it brought in.
    commits.map(({ sha, parent }) => `${sha}${parent ? ` ${parent}` : ""}\n`).join(""),
  );
  const files = new Map<string, HistoryCommit["files"]>();
  const ids = new Set(commits.map((c) => c.sha));
  let current: HistoryCommit["files"] = [];
  const tokens = output.split("\0");
  for (let i = 0; i < tokens.length; i++) {
    const token = (tokens[i] ?? "").trim();
    if (ids.has(token)) {
      current = [];
      files.set(token, current);
    } else if (token !== "") {
      // A status, and the path after it.
      current.push({ file: tokens[++i] ?? "", change: CHANGES[token] ?? "changed" });
    }
  }
  return files;
}

async function withFiles(root: string, commits: readonly Listed[]): Promise<HistoryCommit[]> {
  if (commits.length === 0) return [];
  const files = await changedFiles(root, commits);
  return commits.map(({ sha, at, title }) => ({ sha, at, title, files: files.get(sha) ?? [] }));
}

/** Whether there is a commit to start from, and whether the first ones are missing. */
async function stateOf(root: string): Promise<HistoryState> {
  try {
    await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"]);
  } catch {
    return "none";
  }
  const shallow = await git(root, ["rev-parse", "--is-shallow-repository"]);
  return shallow.trim() === "true" ? "cut" : "read";
}

/**
 * Commits of the current branch since a moment that changed one of the paths,
 * as the branch got them: a merge is one commit. An error of git is a state,
 * since the sessions can be shown without the commits.
 */
export async function harnessHistory(
  root: string,
  { globs, files }: HistoryPaths,
  since: number,
): Promise<History> {
  // The stdin of git has one path per line.
  const paths = [
    ...globs.map((glob) => `:(glob)${glob}`),
    ...files.filter((file) => !/[\n\r]/.test(file)).map((file) => `:(literal)${file}`),
  ];
  try {
    const state = await stateOf(root);
    if (state === "none" || paths.length === 0) return { state, commits: [] };
    const commits = listed(
      await git(
        root,
        [
          ...LISTING,
          `--max-age=${Math.floor(since / 1000)}`,
          `--max-count=${MAX_COMMITS}`,
          "--stdin",
          "HEAD",
        ],
        `--\n${paths.join("\n")}\n`,
      ),
    )
      // Where a shallow clone ends, a commit looks as if it had added every file.
      .filter((commit) => state !== "cut" || commit.parent);
    return { state, commits: await withFiles(root, commits) };
  } catch {
    return { state: "failed", commits: [] };
  }
}

/** One commit by its id, whatever it changed; `undefined` when there is none. */
export async function historyCommit(root: string, id: string): Promise<HistoryCommit | undefined> {
  try {
    const sha = (
      await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", `${id}^{commit}`])
    ).trim();
    const commits = listed(await git(root, [...LISTING, "--max-count=1", sha]));
    return (await withFiles(root, commits))[0];
  } catch {
    return undefined;
  }
}
