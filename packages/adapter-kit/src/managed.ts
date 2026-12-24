import { join, posix } from "node:path";
import type { RepoRef } from "./adapter.ts";
import { listDir, readText, walk } from "./fs.ts";
import { HOME_PREFIX } from "./workspace.ts";

/**
 * Files of the managed layer live in a system directory of the vendor, so they
 * are shown as `managed:<vendor>/<path in that directory>`. Where the
 * directory is, `RepoRef.managedDirs` says: without an entry for a vendor
 * nothing of its managed layer is read.
 */
export const MANAGED_PREFIX = "managed:";

export const managedFile = (vendor: string, rel: string): string =>
  `${MANAGED_PREFIX}${vendor}/${rel}`;

/** Whether a source file is outside the repository: the user or the managed layer. */
export const isOutsideRepo = (file: string): boolean =>
  file.startsWith(HOME_PREFIX) || file.startsWith(MANAGED_PREFIX);

/** The disk path of a `managed:<vendor>/…` file, or null when it is not one or leaves its directory. */
export function managedDiskPath(repo: RepoRef, file: string): string | null {
  if (!file.startsWith(MANAGED_PREFIX)) return null;
  const path = file.slice(MANAGED_PREFIX.length);
  const slash = path.indexOf("/");
  const dir = slash > 0 ? repo.managedDirs?.[path.slice(0, slash)] : undefined;
  const rel = inDir(path.slice(slash + 1));
  return dir && rel ? join(dir, rel) : null;
}

function inDir(rel: string): string | null {
  const path = posix.normalize(rel.replace(/\\/g, "/"));
  return path === ".." || path.startsWith("../") || posix.isAbsolute(path) ? null : path;
}

/** A policy directory the user may not read counts as empty, as does a missing one. */
export async function readable<T>(read: Promise<T>, otherwise: T): Promise<T> {
  try {
    return await read;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (["EACCES", "EPERM", "ENOTDIR"].includes(code)) return otherwise;
    throw error;
  }
}

export async function readManagedText(
  repo: RepoRef,
  vendor: string,
  rel: string,
): Promise<string | null> {
  const dir = repo.managedDirs?.[vendor];
  const path = inDir(rel);
  return dir && path ? readable(readText(dir, path), null) : null;
}

export async function listManagedDir(
  repo: RepoRef,
  vendor: string,
  rel: string,
): Promise<{ name: string; isDirectory: boolean }[]> {
  const dir = repo.managedDirs?.[vendor];
  const path = inDir(rel);
  return dir && path ? readable(listDir(dir, path), []) : [];
}

export async function walkManaged(
  repo: RepoRef,
  vendor: string,
  rel: string,
  match: (path: string, name: string) => boolean,
): Promise<string[]> {
  const dir = repo.managedDirs?.[vendor];
  const path = inDir(rel);
  return dir && path ? readable(walk(dir, path, match), []) : [];
}
