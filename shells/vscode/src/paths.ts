import { realpath } from "node:fs/promises";
import nodePath from "node:path";

type PathApi = Pick<typeof nodePath, "isAbsolute" | "relative" | "resolve" | "sep">;

function inside(root: string, target: string, api: PathApi): boolean {
  const rel = api.relative(root, target);
  if (rel === "" || api.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(`..${api.sep}`) && !rel.startsWith("../");
}

/**
 * Resolves a repo-relative `file` (as the server and the UI report it) against
 * the workspace folder `root`. Returns `undefined` for anything that would
 * leave the folder: `..` segments, absolute paths, drive letters, UNC paths,
 * the user layer (`~/…`), the managed layer (`managed:…`) and the folder itself. Lexical only; see
 * {@link resolveInsideReal} for symlinks.
 */
export function resolveInside(
  root: string,
  file: string,
  api: PathApi = nodePath,
): string | undefined {
  if (typeof file !== "string" || file === "" || file.includes("\0")) return undefined;
  // The managed layer; on Windows a `:` would also name a file stream.
  if (file.startsWith("managed:")) return undefined;
  if (file === "~" || file.startsWith("~/") || file.startsWith("~\\")) return undefined;
  // Absolute in either convention: `/etc`, `\\server\share`, `C:\x`, `C:x`.
  if (api.isAbsolute(file) || /^[a-zA-Z]:/.test(file) || /^[\\/]/.test(file)) return undefined;
  const base = api.resolve(root);
  const target = api.resolve(base, file);
  return inside(base, target, api) ? target : undefined;
}

/**
 * {@link resolveInside}, then the same check on the real paths, so a symlink
 * inside the folder cannot point outside it. `undefined` also when the file
 * does not exist.
 */
export async function resolveInsideReal(root: string, file: string): Promise<string | undefined> {
  const target = resolveInside(root, file);
  if (!target) return undefined;
  try {
    const [realRoot, realTarget] = await Promise.all([realpath(root), realpath(target)]);
    return inside(realRoot, realTarget, nodePath) ? target : undefined;
  } catch {
    return undefined;
  }
}

/** Directories of the user layer that the adapters read, relative to the home directory. */
export const USER_LAYER_DIRS: readonly string[] = [
  ".claude",
  ".codex",
  ".agents",
  ".copilot",
  ".cursor",
];

/** Files in those directories that are never opened: credentials. */
const USER_LAYER_SECRETS: readonly string[] = [".claude/.credentials.json", ".codex/auth.json"];

/** In these the account and the sessions are next to the harness: only what the adapters read is opened. */
const USER_LAYER_ONLY: Readonly<Record<string, RegExp>> = {
  ".copilot":
    /^\.copilot\/(copilot-instructions\.md$|(settings|mcp-config)\.json$|(instructions|skills|agents|hooks|installed-plugins)\/)/,
  ".cursor": /^\.cursor\/((mcp|hooks)\.json$|(rules|skills|agents|commands|plugins\/local)\/)/,
};

/** Case-insensitive: refusing too much is fine on a case-sensitive disk. */
function isSecret(homeRelative: string): boolean {
  const path = homeRelative.replace(/\\/g, "/").toLowerCase();
  const only = USER_LAYER_ONLY[path.split("/")[0] ?? ""];
  return USER_LAYER_SECRETS.includes(path) || (only !== undefined && !only.test(path));
}

/** Where the files reported by the server may live. */
export interface SourceRoots {
  /** The workspace folder: repo-relative files. */
  workspace: string;
  /** The home directory, only while `daedalyze.userLayer` is on: `~/…` files. */
  home?: string | undefined;
  /** Directories of the user layer that are not in the home, by their name there. */
  moved?: Readonly<Record<string, string>>;
}

/** Variables that move a directory of the user layer, as the adapters declare them. */
const USER_LAYER_VARIABLES: Readonly<Record<string, string>> = {
  ".claude": "CLAUDE_CONFIG_DIR",
  ".codex": "CODEX_HOME",
  ".copilot": "COPILOT_HOME",
};

/** What those variables say; a relative path starts at `cwd`, where the server runs. */
export function movedUserLayer(
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(USER_LAYER_VARIABLES).flatMap(([dir, name]) => {
      const value = env[name];
      return value ? [[dir, nodePath.resolve(cwd, value)]] : [];
    }),
  );
}

/** Whether `file` is a user-layer path as the server reports it (`~/.claude/…`). */
export function isUserLayerFile(file: string): boolean {
  return typeof file === "string" && (file.startsWith("~/") || file.startsWith("~\\"));
}

/**
 * Resolves a `~/…` file against `home`, inside one of {@link USER_LAYER_DIRS}.
 * Returns the resolved path and the directory it must stay in.
 */
function resolveUserLayer(
  { home, moved }: Pick<SourceRoots, "home" | "moved">,
  file: string,
  api: PathApi,
): { target: string; dir: string } | undefined {
  if (!home) return undefined;
  const target = resolveInside(home, file.slice(2), api);
  if (!target) return undefined;
  const parts = api.relative(api.resolve(home), target).split(/[\\/]/);
  const first = parts[0] ?? "";
  if (parts.length < 2 || !USER_LAYER_DIRS.includes(first)) return undefined;
  if (isSecret(parts.join("/"))) return undefined;
  const dir = moved?.[first] ?? api.resolve(home, first);
  return { target: api.resolve(dir, ...parts.slice(1)), dir };
}

/**
 * Resolves a file reported by the server or the UI. Repo-relative files must
 * stay inside the workspace folder ({@link resolveInside}); `~/…` files of the
 * user layer are allowed only when `roots.home` is set, and only inside
 * {@link USER_LAYER_DIRS} (credentials excepted). Lexical only.
 */
export function resolveSource(
  roots: SourceRoots,
  file: string,
  api: PathApi = nodePath,
): string | undefined {
  if (typeof file !== "string") return undefined;
  if (isUserLayerFile(file)) {
    return resolveUserLayer(roots, file, api)?.target;
  }
  return resolveInside(roots.workspace, file, api);
}

/**
 * {@link resolveSource}, then the same containment on the real paths (against
 * the workspace folder, or the user-layer directory), so a symlink cannot point
 * elsewhere. `undefined` also when the file does not exist.
 */
export async function resolveSourceReal(
  roots: SourceRoots,
  file: string,
): Promise<string | undefined> {
  if (typeof file !== "string") return undefined;
  if (!isUserLayerFile(file)) return resolveInsideReal(roots.workspace, file);
  const resolved = resolveUserLayer(roots, file, nodePath);
  if (!resolved) return undefined;
  try {
    const [realDir, realTarget] = await Promise.all([
      realpath(resolved.dir),
      realpath(resolved.target),
    ]);
    if (!inside(realDir, realTarget, nodePath)) return undefined;
    // A link to the credentials from elsewhere in the same directory.
    const name = nodePath.basename(resolved.dir);
    if (isSecret(`${name}/${nodePath.relative(realDir, realTarget)}`)) return undefined;
    return resolved.target;
  } catch {
    return undefined;
  }
}

/** A 1-based line from an untrusted message: a positive integer, or 1. */
export function safeLine(line: unknown): number {
  return typeof line === "number" && Number.isInteger(line) && line >= 1 ? line : 1;
}
