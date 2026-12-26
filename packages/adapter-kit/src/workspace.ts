import { homedir } from "node:os";
import { posix } from "node:path";
import { findNodeAtLocation, parseTree } from "jsonc-parser";
import type { RepoRef } from "./adapter.ts";
import { listDir, readText, walk } from "./fs.ts";

/** Entries whose presence marks a directory as a harness root. */
const ROOT_MARKERS = [
  ".claude",
  ".codex",
  ".agents",
  ".opencode",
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

/**
 * Repo-relative directories that carry harness configuration of any vendor:
 * `.claude/`, `.codex/`, `.agents/`, `.opencode/`, `CLAUDE.md`, `AGENTS.md` or
 * `.cursorrules`, or a `.github/` with files for Copilot, or a `.cursor/` with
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

/**
 * Home-relative paths an adapter must never open: credentials, transcripts,
 * history, caches and per-session state of Claude Code, Codex, Copilot CLI and Cursor, and where
 * other programs keep keys. Checked on every read and walk of the home
 * directory, so neither a bug in an adapter nor the config of a repository
 * can leak them into the IR.
 */
const SENSITIVE_HOME = [
  /^\.claude\.json$/,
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
  /^\.cursor\/(?!(?:rules|skills|agents|commands|plugins)(?:\/|$)|(?:mcp|hooks)\.json$).+/,
  /^\.cursor\/plugins\/(?!local(?:\/|$)).+/,
  /\.heapsnapshot$/,
  /^\.(ssh|gnupg|aws|azure|kube|docker|password-store)(\/|$)/,
  /^\.config\/(gcloud|gh|github-copilot|op)(\/|$)/,
  /^\.(netrc|npmrc|pypirc|pgpass|git-credentials)$/,
];

export function isSensitiveHomePath(rel: string): boolean {
  const path = posix.normalize(rel.replace(/\\/g, "/")).replace(/^\.\//, "");
  return path.startsWith("..") || SENSITIVE_HOME.some((pattern) => pattern.test(path));
}

/** Prefix that marks a source file of the user layer. */
export const HOME_PREFIX = "~/";

/** Reads a home-relative file, refusing sensitive paths. */
export async function readHomeText(repo: RepoRef, rel: string): Promise<string | null> {
  if (isSensitiveHomePath(rel)) throw new Error(`refusing to read sensitive home path ~/${rel}`);
  return readText(homeDirOf(repo), rel);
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
  const text = await readText(homeDirOf(repo), path, { part: true });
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
  if (isSensitiveHomePath(rel)) return [];
  return walk(
    homeDirOf(repo),
    rel,
    (path, name) => !isSensitiveHomePath(path) && match(path, name),
    (path) => !isSensitiveHomePath(path),
  );
}

/** Lists a home-relative directory, without sensitive entries. */
export async function listHomeDir(
  repo: RepoRef,
  rel: string,
): Promise<{ name: string; isDirectory: boolean }[]> {
  if (isSensitiveHomePath(rel)) return [];
  const entries = await listDir(homeDirOf(repo), rel);
  return entries.filter((entry) => !isSensitiveHomePath(posix.join(rel, entry.name)));
}
