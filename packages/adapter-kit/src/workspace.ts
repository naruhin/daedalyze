import { homedir } from "node:os";
import { basename, dirname, join, posix, relative, sep } from "node:path";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import type { RepoRef } from "./adapter.ts";
import { listDir, readText, walk } from "./fs.ts";

/** Entries whose presence marks a directory as a harness root. */
const ROOT_MARKERS = [
  ".claude",
  ".codex",
  ".agents",
  ".opencode",
  "opencode.json",
  "opencode.jsonc",
  "CLAUDE.md",
  "AGENTS.md",
  ".cursorrules",
];

/** These mark one only with an entry of a harness in them. */
const SHARED: Readonly<Record<string, readonly string[]>> = {
  ".github": [
    "copilot-instructions.md",
    "instructions",
    "agents",
    "skills",
    "hooks",
    "copilot",
    "mcp.json",
  ],
  ".cursor": ["rules", "skills", "agents", "commands", "hooks.json", "mcp.json"],
};

/** Names of the files and directories a tool looks for in a directory. */
export const HARNESS_MARKS: ReadonlySet<string> = new Set([
  ...ROOT_MARKERS,
  ...Object.keys(SHARED),
]);

/**
 * Repo-relative directories that carry harness configuration of any vendor:
 * `.claude/`, `.codex/`, `.agents/`, `.opencode/`, `opencode.json`, `CLAUDE.md`,
 * `AGENTS.md` or `.cursorrules`, or a `.github/` with files for Copilot, or a `.cursor/` with
 * more than settings of the editor.
 * The root is `"."`. Dependency and VCS directories are skipped.
 */
export async function discoverRoots(repo: RepoRef): Promise<string[]> {
  const roots = new Set<string>();
  const shared = Object.keys(SHARED);
  const check = async (dir: string): Promise<void> => {
    for (const { name } of await listDir(repo.root, dir, [...ROOT_MARKERS, ...shared])) {
      const inside = SHARED[name];
      if (inside && (await listDir(repo.root, posix.join(dir, name), inside)).length === 0)
        continue;
      roots.add(dir === "" ? "." : dir);
      return;
    }
  };
  await check("");
  const dirs = new Set<string>();
  // walk() lists files; a directory is visited when it has at least one file below it.
  await walk(repo.root, "", (path) => {
    let dir = posix.dirname(path);
    while (dir !== "." && !dirs.has(dir)) {
      dirs.add(dir);
      dir = posix.dirname(dir);
    }
    return false;
  });
  const markers = new Set([...ROOT_MARKERS, ...shared]);
  for (const dir of [...dirs].sort())
    if (!dir.split("/").some((segment) => markers.has(segment))) await check(dir);
  return [...roots].sort((a, b) => (a === "." ? -1 : b === "." ? 1 : a.localeCompare(b, "en")));
}

/** The launch directory of a repo reference, normalised: `""` for the root. */
export function launchDirOf(repo: RepoRef): string {
  const dir = posix.normalize((repo.launchDir ?? "").replace(/\\/g, "/")).replace(/\/+$/, "");
  if (dir === "." || dir === "") return "";
  if (dir.startsWith("..") || posix.isAbsolute(dir)) {
    throw new Error(`launchDir must be inside the repository: ${repo.launchDir}`);
  }
  return dir;
}

/**
 * Where a repo-relative directory sits relative to the launch directory:
 * `on-path` = the launch directory itself or one of its ancestors (loaded at
 * start), `below` = inside it (loaded on demand), `aside` = neither.
 */
export function placeOf(dir: string, launchDir: string): "on-path" | "below" | "aside" {
  const d = dir === "." ? "" : dir;
  if (d === launchDir || d === "" || launchDir.startsWith(`${d}/`)) return "on-path";
  if (launchDir === "" || d.startsWith(`${launchDir}/`)) return "below";
  return "aside";
}

/** Prefixes repo-relative globs written relative to `dir`. */
export function underDir(dir: string, globs: readonly string[]): string[] {
  const d = dir === "." ? "" : dir;
  return globs.map((glob) => (d === "" ? glob : posix.join(d, glob.replace(/^\.?\//, ""))));
}

/** The home directory of a repo reference. */
export function homeDirOf(repo: RepoRef): string {
  return repo.homeDir ?? homedir();
}

/** The path in `root`, "" for the root itself; null when it is not in it. */
export function inside(root: string, path: string): string | null {
  const rel = relative(root, path).split(sep).join("/");
  return rel === ".." || rel.startsWith("../") || posix.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)
    ? null
    : rel;
}

/** Where a home-relative path is on the disk. */
export interface HomeSpot {
  /** What links may not lead out of: the home, or a directory moved out of it. */
  root: string;
  /** The path in `root`. */
  rel: string;
  /** The home-relative form of a path in `root`, as source files have it. */
  shown(path: string): string;
}

const homeRelative = (rel: string): string =>
  posix.normalize(rel.replace(/\\/g, "/")).replace(/\/$/, "");

const isAtOrIn = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);

/** Looks up a home-relative path, also in a directory a vendor keeps elsewhere. */
export function homeSpot(repo: RepoRef, rel: string): HomeSpot {
  const home = homeDirOf(repo);
  const moves = Object.entries(repo.movedHome ?? {});
  if (moves.length === 0) return { root: home, rel, shown: (path) => path };
  const shownIn = (root: string) => (path: string) => homePathOf(repo, join(root, path)) ?? path;
  const wanted = homeRelative(rel);
  const [name, moved] = moves.find(([dir]) => isAtOrIn(wanted, dir)) ?? [];
  if (name === undefined || !moved) return { root: home, rel, shown: shownIn(home) };
  const below = wanted.slice(name.length + 1);
  // Links between the home and a directory in it stay allowed, whatever its name is.
  const inHome = inside(home, join(moved.path, below));
  if (inHome !== null) return { root: home, rel: inHome, shown: shownIn(home) };
  const root = moved.file ? dirname(moved.path) : moved.path;
  return { root, rel: moved.file ? basename(moved.path) : below, shown: shownIn(root) };
}

/** The absolute path of a home-relative one. */
export function homeDiskPath(repo: RepoRef, rel: string): string {
  const at = homeSpot(repo, rel);
  return join(at.root, at.rel);
}

/**
 * The home-relative form of an absolute path, as source files have it; null for
 * one outside the home. The usual directory of a vendor that uses another one
 * has none: its name stands for the other.
 */
export function homePathOf(repo: RepoRef, path: string): string | null {
  const moves = Object.entries(repo.movedHome ?? {});
  const found = moves
    .flatMap(([name, moved]) => {
      const rel = inside(moved.path, path);
      if (rel === null || (moved.file && rel !== "")) return [];
      return [{ shown: rel === "" ? name : `${name}/${rel}`, below: rel.length }];
    })
    // The closest one: a file that moved into a directory is not a part of it.
    .sort((a, b) => a.below - b.below)[0];
  if (found) return found.shown;
  const rel = inside(homeDirOf(repo), path);
  return rel === null || moves.some(([name]) => isAtOrIn(rel, name)) ? null : rel;
}

/**
 * Home-relative paths an adapter must never open: credentials, transcripts,
 * history, caches and per-session state of Claude Code, Codex, Copilot CLI, Cursor and OpenCode, and
 * where other programs keep keys. Checked on every read and walk of the home
 * directory, so neither a bug in an adapter nor the config of a repository
 * can leak them into the IR.
 */
const SENSITIVE_HOME = [
  // With `CLAUDE_CONFIG_DIR` it is in the directory, with its copies.
  /^\.claude(\/\.claude)?\.json/,
  /^\.claude\/\.credentials\.json$/,
  /^\.claude\/(history\.jsonl|stats-cache\.json|policy-limits\.json|remote-settings[^/]*\.json)$/,
  /^\.claude\/(projects|sessions|session-env|shell-snapshots|file-history|paste-cache|image-cache|uploads|tasks|todos|plans|debug|child-logs|backups|feedback|feedback-bundles|usage-data|statsig|logs|jobs|daemon|agent-memory)(\/|$)/,
  /^\.claude\/plugins\/data(\/|$)/,
  /^\.codex\/(auth\.json|history\.jsonl)$/,
  /^\.codex\/plugins\/data(\/|$)/,
  /^\.codex\/(sessions|archived_sessions|log|memories|sqlite)(\/|$)/,
  /^\.copilot\/(config|permissions-config|providers)\.json$/,
  /^\.copilot\/(session-store\.db|command-history)/,
  /^\.copilot\/(session-state|logs|mcp-oauth-config|mcp-secrets|plugin-data|ide)(\/|$)/,
  /^\.cursor\/(?!(?:rules|skills|agents|commands|plugins)(?:\/|$)|(?:mcp|hooks|permissions|sandbox)\.json$).+/,
  /^\.cursor\/plugins\/(?!local(?:\/|$)).+/,
  // Tokens stand in the database of the sessions too, a password in the state.
  /^\.(?:local\/(?:share|state)|cache)\/opencode(\/|$)/,
  /\.heapsnapshot$/,
  /^\.(ssh|gnupg|aws|azure|kube|docker|password-store)(\/|$)/,
  /^\.config\/(gcloud|gh|github-copilot|op)(\/|$)/,
  /^\.(netrc|npmrc|pypirc|pgpass|git-credentials)$/,
];

export function isSensitiveHomePath(rel: string): boolean {
  const path = posix.normalize(rel.replace(/\\/g, "/")).replace(/^\.\//, "");
  return path.startsWith("..") || SENSITIVE_HOME.some((pattern) => pattern.test(path));
}

/** `isSensitiveHomePath`, also for a path into a directory that stands for another one. */
export function isClosedHomePath(repo: RepoRef, rel: string): boolean {
  if (isSensitiveHomePath(rel)) return true;
  if (!repo.movedHome) return false;
  const shown = homePathOf(repo, join(homeDirOf(repo), homeRelative(rel)));
  return shown !== null && isSensitiveHomePath(shown);
}

/** Prefix that marks a source file of the user layer. */
export const HOME_PREFIX = "~/";

/** Reads a home-relative file, refusing sensitive paths. */
export async function readHomeText(repo: RepoRef, rel: string): Promise<string | null> {
  if (isClosedHomePath(repo, rel)) throw new Error(`refusing to read sensitive home path ~/${rel}`);
  const at = homeSpot(repo, rel);
  return readText(at.root, at.rel);
}

/** A manifest path (`./x`) resolved inside the plugin root, or null when it leaves it. */
export function insidePlugin(root: string, path: string): string | null {
  if (path === "." || path === "./") return root;
  if (!path.startsWith("./") || path.includes("\\")) return null;
  const joined = posix.normalize(posix.join(root, path)).replace(/\/$/, "");
  return joined === root || joined.startsWith(`${root}/`) ? joined : null;
}

/** The parts of a JSON file an adapter picked, with line ranges into the file. */
export interface HomeJsonPart<T> {
  value: T;
  /** 1-based first and last line of the value at `path`, if present. */
  range(path: readonly (string | number)[]): [number, number] | undefined;
}

/**
 * Reads parts of a home file that is sensitive as a whole, such as a vendor
 * state file that also holds account data. Only what `pick` returns leaves
 * this function; `pick` must copy the few fields it needs and nothing else.
 * Use it only for files on the sensitive list whose configuration part the
 * spec names; everything else goes through `readHomeText`.
 */
export async function readHomeJsonPart<T>(
  repo: RepoRef,
  rel: string,
  pick: (root: unknown) => T,
): Promise<HomeJsonPart<T> | null> {
  const path = posix.normalize(rel.replace(/\\/g, "/"));
  if (path.startsWith("..")) throw new Error(`refusing to read outside home: ~/${rel}`);
  const at = homeSpot(repo, path);
  const text = await readText(at.root, at.rel, { part: true });
  if (text === null) return null;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  const value = pick(root);
  const tree = parseTree(text);
  const lineAt = (offset: number) => text.slice(0, offset).split("\n").length;
  return {
    value,
    range(at) {
      const node = tree && findNodeAtLocation(tree, [...at]);
      return node ? [lineAt(node.offset), lineAt(node.offset + node.length)] : undefined;
    },
  };
}

/** Walks a home-relative directory, never entering or returning sensitive paths. */
export async function walkHome(
  repo: RepoRef,
  rel: string,
  match: (path: string, name: string) => boolean,
): Promise<string[]> {
  if (isClosedHomePath(repo, rel)) return [];
  const at = homeSpot(repo, rel);
  const isOpen = (path: string) => !isClosedHomePath(repo, at.shown(path));
  const files = await walk(
    at.root,
    at.rel,
    (path, name) => isOpen(path) && match(at.shown(path), name),
    isOpen,
  );
  return files.map(at.shown);
}

/** Lists a home-relative directory, without sensitive entries. */
export async function listHomeDir(
  repo: RepoRef,
  rel: string,
): Promise<{ name: string; isDirectory: boolean }[]> {
  if (isClosedHomePath(repo, rel)) return [];
  const at = homeSpot(repo, rel);
  const entries = await listDir(at.root, at.rel);
  return entries.filter((entry) => !isClosedHomePath(repo, posix.join(rel, entry.name)));
}
