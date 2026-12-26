import { posix, resolve } from "node:path";
import type { Layer } from "@daedalyze/ir";
import type { RepoRef } from "./adapter.ts";
import { listDir, readText, realFile, walkLinked } from "./fs.ts";
import { managedFile, readable } from "./managed.ts";
import {
  HOME_PREFIX,
  homeDirOf,
  homeDiskPath,
  homePathOf,
  homeSpot,
  inside,
  isClosedHomePath,
} from "./workspace.ts";

export type OnUnread = (path: string, target: "outside" | "missing") => void;

/** A tree of files a vendor reads from: the repository, the home or a directory of the organization. */
export interface Place {
  layer: Layer;
  /** Its absolute path. */
  root: string;
  /** A path in it as the IR writes it. */
  show(rel: string): string;
  /** The absolute path of a path in it. */
  path(rel: string): string;
  /** The path in it of an absolute one, "" for the root itself; null when it is not in it. */
  within(path: string): string | null;
  read(rel: string): Promise<string | null>;
  list(rel: string): Promise<{ name: string; isDirectory: boolean }[]>;
  /** All files below a directory, links followed. */
  files(rel: string, onUnread?: OnUnread): Promise<string[]>;
}

/** A directory of components, by the place it is in. */
export interface Base {
  place: Place;
  dir: string;
}

export const repoPlace = (repo: RepoRef): Place => ({
  layer: "project",
  root: repo.root,
  show: (rel) => rel,
  path: (rel) => resolve(repo.root, rel),
  within: (path) => inside(repo.root, path),
  read: (rel) => readText(repo.root, rel),
  list: (rel) => listDir(repo.root, rel),
  files: (rel, onUnread) => walkLinked(repo.root, rel, onUnread),
});

/** Nothing of the private places of the home is read, also not through a link. */
export function homePlace(repo: RepoRef): Place {
  const isClosed = (rel: string) => isClosedHomePath(repo, rel);
  const closed = async (rel: string) => {
    if (isClosed(rel)) return true;
    const at = homeSpot(repo, rel);
    return isClosed(at.shown(await realFile(at.root, at.rel)));
  };
  return {
    layer: "user",
    root: homeDirOf(repo),
    show: (rel) => `${HOME_PREFIX}${rel}`,
    path: (rel) => homeDiskPath(repo, rel),
    within: (path) => homePathOf(repo, path),
    read: async (rel) => {
      if (await closed(rel)) return null;
      const at = homeSpot(repo, rel);
      return readText(at.root, at.rel);
    },
    list: async (rel) => {
      if (await closed(rel)) return [];
      const at = homeSpot(repo, rel);
      const entries = await listDir(at.root, at.rel);
      return entries.filter((e) => !isClosed(posix.join(rel, e.name)));
    },
    files: (rel, onUnread) => homeFiles(repo, rel, onUnread),
  };
}

/** All files below a directory of the home, links followed, without the private places. */
export async function homeFiles(
  repo: RepoRef,
  rel: string,
  onUnread?: OnUnread,
): Promise<string[]> {
  if (isClosedHomePath(repo, rel)) return [];
  const at = homeSpot(repo, rel);
  const files = await walkLinked(
    at.root,
    at.rel,
    onUnread && ((path, target) => onUnread(at.shown(path), target)),
    (path) => isClosedHomePath(repo, at.shown(path)),
  );
  return files.map(at.shown);
}

/** `key`: of `RepoRef.managedDirs`. */
export function managedPlace(repo: RepoRef, key: string): Place | null {
  const root = repo.managedDirs?.[key];
  return root
    ? {
        layer: "managed",
        root,
        show: (rel) => managedFile(key, rel),
        path: (rel) => resolve(root, rel),
        within: (path) => inside(root, path),
        read: (rel) => readable(readText(root, rel), null),
        list: (rel) => readable(listDir(root, rel), []),
        files: (rel) => readable(walkLinked(root, rel), []),
      }
    : null;
}

/**
 * The directory a setting names: `~/x`, an absolute path, or one relative to
 * `from`. Null when it is neither in the repository nor in the home, where
 * nothing is read.
 */
export function placeOfDir(dir: string, from: Base, repo: Place, home: Place | null): Base | null {
  const path = absolute(dir, from, home);
  if (path === null) return null;
  for (const place of [repo, home]) {
    const rel = place?.within(path);
    if (place && typeof rel === "string") return { place, dir: rel };
  }
  return null;
}

export function absolute(dir: string, from: Base, home: Place | null): string | null {
  if (/^~(?:[\\/]|$)/.test(dir)) return home && resolve(home.root, `.${dir.slice(1)}`);
  return resolve(from.place.path(from.dir), dir);
}

/** A path in a directory, "" for the root of the place. */
export const join = (dir: string, name: string): string => (dir === "" ? name : `${dir}/${name}`);

/** The root and every directory down to the launch directory, root first. */
export const launchPathOf = (launch: string): string[] => [
  "",
  ...launch
    .split("/")
    .filter(Boolean)
    .map((_, i, parts) => parts.slice(0, i + 1).join("/")),
];

/** A path relative to the repository or a plugin, normalised; null for any that leaves it. */
export function insideRepo(dir: string): string | null {
  const path = dir
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/)+/, "")
    .replace(/\/+$/, "");
  return path === "" || /^(?:\/|~|[A-Za-z]:)|(?:^|\/)\.\.(?:\/|$)/.test(path) ? null : path;
}
