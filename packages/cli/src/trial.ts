/**
 * A trial session, for `dz launch --patch` and `--without`: the last commit in
 * a git worktree of its own, with the harness changed there. The working copy
 * of the user is only read. What the session leaves in the worktree is the
 * user's: it is shown at the end and never deleted without a yes.
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { IRPatchOp } from "@daedalyze/adapter-kit";
import { localCounter } from "@daedalyze/engine";
import { resolveComponents } from "@daedalyze/runner";
import { applyEdit, previewEdit, visible } from "@daedalyze/server";
import { dataDir } from "@daedalyze/store";
import { type CommonOptions, harnessOptions } from "./common.ts";
import { previewText } from "./edit.ts";
import { git } from "./git.ts";
import { type Harness, loadHarness, UsageError } from "./harness.ts";
import { plural, program } from "./page.ts";

export interface TrialRequest {
  /** The repository as it is now. */
  harness: Harness;
  vendor: string;
  options: CommonOptions;
  /** `--patch`: the file, for the commands shown at the end, and its operations. */
  patch?: { file: string; ops: readonly IRPatchOp[] };
  /** `--without`: components as `dz edit` names them. */
  without: readonly string[];
}

export interface Trial {
  /** The repository, or the directory of it, in the worktree. */
  path: string;
  /** What is different there: the commit, the change, and what is missing. */
  about: string;
  /** The change adds a hook or an MCP server. */
  addsRuns: boolean;
  /** The command that removes the worktree. */
  removal: string;
  /** Before the start: the worktree has nothing but what was put there. */
  discard(): Promise<void>;
  /** After the session: what it changed, and whether that is nothing at all. */
  report(): Promise<{ text: string; empty: boolean }>;
}

const SHOWN = 8;
const names = (all: readonly string[]): string =>
  `${all.slice(0, SHOWN).join(", ")}${all.length > SHOWN ? `, ${all.length - SHOWN} more` : ""}`;
const parts = (output: string): string[] => output.split("\0").filter(Boolean);
// A backslash too: a POSIX shell would drop it.
const quoted = (text: string): string => (/^[\w./:-]+$/.test(text) ? text : `"${text}"`);

/** What the working copy has and the last commit does not. */
async function missing(root: string, prefix: string) {
  const status = await git(root, [
    "status",
    "--porcelain",
    "-z",
    "--no-renames",
    "--untracked-files=normal",
    "--ignored",
    "--",
    ".",
  ]);
  const changed: string[] = [];
  const untracked: string[] = [];
  const ignored: string[] = [];
  for (const entry of parts(status)) {
    // Paths are given from the top of the git repository.
    const path = entry.slice(3).slice(prefix.length) || "./";
    const list = { "??": untracked, "!!": ignored }[entry.slice(0, 2)] ?? changed;
    list.push(path);
  }
  return { changed, untracked, ignored };
}

function missingText(
  { changed, untracked, ignored }: Awaited<ReturnType<typeof missing>>,
  harness: Harness,
  vendor: string,
): string[] {
  const all = [...changed, ...untracked, ...ignored];
  if (all.length === 0) return [];
  const isMissing = (file: string) =>
    all.some(
      (path) => path === file || path === "./" || (path.endsWith("/") && file.startsWith(path)),
    );
  const own = [...harness.parts, ...harness.apart]
    .flatMap((p) => p.ir.nodes)
    .filter((n) => n.vendor === vendor && isMissing(n.source.file))
    .map((n) => n.source.file);
  const line = (what: string, list: readonly string[]) =>
    list.length > 0 ? [`  ${what}: ${names(list)}`] : [];
  return [
    "It has the last commit only. Not there:",
    ...line("changes not committed", changed),
    ...line("files not in git", untracked),
    ...line("ignored by git", ignored),
    ...line("of these, parts of the harness", [...new Set(own)].sort()),
  ];
}

/** A directory that is not there yet. It is no temporary one: the work of a session may stay in it. */
function newDirectory(root: string): string {
  const repo = basename(root).replace(/[^\w.-]+/g, "-") || "repository";
  const at = new Date().toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
  const base = join(dataDir(), "trials", `${repo}-${at}`);
  let dir = base;
  for (let i = 2; existsSync(dir); i++) dir = `${base}-${i}`;
  mkdirSync(dirname(dir), { recursive: true });
  return dir;
}

const contentOf = (file: string): Buffer | null => {
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
};

const same = (a: Buffer | null, b: Buffer | null): boolean =>
  a === null || b === null ? a === b : a.equals(b);

/** Makes the worktree and changes the harness in it. Leaves nothing behind when that fails. */
export async function openTrial(request: TrialRequest): Promise<Trial> {
  const { harness, vendor, options, patch, without } = request;
  const { root } = harness.repo;
  const commit = await git(root, ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
    .then((text) => text.trim())
    .catch(() => "");
  if (commit === "")
    throw new UsageError(
      `a trial needs a git repository with a commit, and ${root} is none. To try the change here, write it with ${program()} edit`,
    );
  const prefix = (await git(root, ["rev-parse", "--show-prefix"])).trim();
  const lacks = await missing(root, prefix);

  const dir = newDirectory(root);
  const removal = `git -C ${quoted(root)} worktree remove --force ${quoted(dir)}`;
  const discard = async () => {
    await git(root, ["worktree", "remove", "--force", dir]);
  };
  await git(root, ["worktree", "add", "--quiet", "--detach", dir, commit]);
  try {
    const path = join(dir, prefix);
    if (!existsSync(path)) throw new UsageError(`${root} is not in the last commit`);
    const target = harnessOptions(path, options);
    const { ir } = await loadHarness(target);
    const hint = "The trial starts from the last commit: what is not committed is not there";
    const removed = without.map((component): IRPatchOp => {
      const found = resolveComponents(ir, component, [vendor]);
      if ("error" in found) throw new UsageError(`${found.error}\n${hint}`);
      const [node] = found.nodes;
      if (!node) throw new UsageError(`no component "${component}"`);
      return { op: "remove", id: node.id };
    });
    const change = { ops: [...(patch?.ops ?? []), ...removed] };
    const result = await previewEdit(target, change, localCounter());
    if ("refused" in result)
      throw new UsageError(visible([...result.refused.map((r) => r.reason), hint].join("\n")));
    const { preview } = result;
    if (preview.files.length === 0)
      throw new UsageError("there is nothing to try: the change is in the last commit already");
    // Nothing runs yet. Whether it may is decided by the checks before the start.
    const files = await applyEdit(target, change, preview.id, { insist: true });
    const written = new Map(
      files.map((file) => [`${prefix}${file}`, contentOf(join(path, file))] as const),
    );

    const about = [
      `Trial in ${dir}`,
      ...missingText(lacks, harness, vendor),
      "It is a copy, no sandbox: the session can still reach your files by their full path.",
      "",
    ];
    return {
      path,
      about: `${visible(about.join("\n"))}\n${previewText(preview)}\n`,
      removal,
      addsRuns: (preview.runs ?? []).length > 0,
      discard,
      report: () => reportOf({ dir, commit, written, request, removal }),
    };
  } catch (error) {
    await discard();
    throw error;
  }
}

const WORD: Record<string, string> = { A: "new", D: "deleted" };

/** What is different from the commit and the change of the trial. */
async function changesOf(
  dir: string,
  commit: string,
  written: ReadonlyMap<string, Buffer | null>,
): Promise<string[]> {
  const compare = ["diff", "--no-renames", "--no-ext-diff", "--no-textconv", "-z"];
  const [states, counts, untracked, ignored] = await Promise.all([
    git(dir, [...compare, "--name-status", commit]),
    git(dir, [...compare, "--numstat", commit]),
    git(dir, ["ls-files", "-z", "--others", "--exclude-standard"]),
    git(dir, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"]),
  ]);
  const lines = new Map<string, string>();
  for (const entry of parts(counts)) {
    const [added, deleted, ...path] = entry.split("\t");
    if (added !== "-") lines.set(path.join("\t"), `  +${added} -${deleted}`);
  }
  const found = new Map<string, string>();
  const all = parts(states);
  for (let i = 0; i + 1 < all.length; i += 2) {
    const path = all[i + 1] ?? "";
    found.set(
      path,
      `${(WORD[all[i] ?? ""] ?? "changed").padEnd(8)} ${path}${lines.get(path) ?? ""}`,
    );
  }
  for (const path of parts(untracked)) found.set(path, `${"new".padEnd(8)} ${path}`);
  for (const [path, content] of written) {
    if (same(contentOf(join(dir, path)), content)) found.delete(path);
    else found.set(path, `${"changed".padEnd(8)} ${path}  (the trial had changed it too)`);
  }
  for (const path of parts(ignored))
    found.set(path, `${"new".padEnd(8)} ${path}  (ignored by git)`);
  return [...found].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line);
}

const LISTED = 40;

async function reportOf(trial: {
  dir: string;
  commit: string;
  written: ReadonlyMap<string, Buffer | null>;
  request: TrialRequest;
  removal: string;
}): Promise<{ text: string; empty: boolean }> {
  const { dir, commit, written, request, removal } = trial;
  const { harness, vendor, patch, without } = request;
  const { root } = harness.repo;
  const changes = await changesOf(dir, commit, written);
  const commits = Number(await git(dir, ["rev-list", "--count", `${commit}..HEAD`]));
  const empty = changes.length === 0 && commits === 0;
  const at = quoted(root);
  const out = [
    "",
    empty
      ? "The session changed no files."
      : `The session changed ${plural(changes.length, "file")}${commits > 0 ? ` and made ${plural(commits, "commit")}` : ""}:`,
    ...changes.slice(0, LISTED).map((line) => `  ${line}`),
    ...(changes.length > LISTED ? [`  ${changes.length - LISTED} more`] : []),
    "",
    "To write the change of the harness into the repository:",
    ...(patch ? [`  ${program()} edit --patch ${quoted(patch.file)} ${at}`] : []),
    ...without.map((c) => `  ${program()} edit ${quoted(c)} ${at} --remove --vendor ${vendor}`),
  ];
  if (!empty)
    out.push(
      `The work of the session stays in ${dir}`,
      ...(commits > 0
        ? ["Its commits are on no branch: make one there before you remove it."]
        : []),
      `When you no longer need it: ${removal}`,
    );
  return { text: `${visible(out.join("\n"))}\n`, empty };
}
