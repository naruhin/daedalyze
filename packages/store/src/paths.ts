import { existsSync, mkdirSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** Name of the cache directory before the project was named Daedalyze. */
const LEGACY_NAME = "harness-devtools";

function cacheBase(): string {
  return (
    process.env.XDG_CACHE_HOME ??
    (process.platform === "win32" && process.env.LOCALAPPDATA
      ? process.env.LOCALAPPDATA
      : join(homedir(), ".cache"))
  );
}

/**
 * Moves the cache of the former working title to `current`, once: imported
 * sessions and the token cache survive the rename. When the move fails (the
 * old store is open in another process), the old directory stays in use.
 */
export function migrateLegacyCache(base: string, current: string): string {
  if (existsSync(current)) return current;
  const legacy = join(base, LEGACY_NAME);
  if (!existsSync(legacy)) return current;
  try {
    renameSync(legacy, current);
    return current;
  } catch {
    return legacy;
  }
}

/**
 * The user's cache directory for Daedalyze, outside any repository:
 * `$XDG_CACHE_HOME`, `%LOCALAPPDATA%` on Windows, otherwise `~/.cache`,
 * then `daedalyze`.
 */
export function cacheDir(): string {
  const base = cacheBase();
  return migrateLegacyCache(base, join(base, "daedalyze"));
}

/** Default location of the store database. */
export const defaultStoreFile = (): string => join(cacheDir(), "store.sqlite");

function dataBase(): string {
  if (process.env.XDG_DATA_HOME) return process.env.XDG_DATA_HOME;
  if (process.platform === "win32" && process.env.APPDATA) return process.env.APPDATA;
  if (process.platform === "darwin") return join(homedir(), "Library", "Application Support");
  return join(homedir(), ".local", "share");
}

/**
 * The user's data directory for Daedalyze: what cannot be rebuilt, unlike the
 * cache. `$XDG_DATA_HOME`, `%APPDATA%` on Windows, `~/Library/Application
 * Support` on macOS, otherwise `~/.local/share`, then `daedalyze`.
 */
export function dataDir(): string {
  return join(dataBase(), "daedalyze");
}

/** SQLite files of a database in WAL mode; the main file last. */
const sqliteFiles = (file: string) => [`${file}-wal`, `${file}-shm`, file];

/**
 * Moves a SQLite database (with its WAL files) from `from` to `to`, once.
 * When `to` exists, or there is nothing to move, `to` is the answer. When a
 * move fails (the database is open in another process, another volume), what
 * was moved goes back and `from` stays in use.
 */
export function migrateDatabase(from: string, to: string): string {
  if (existsSync(to) || !existsSync(from)) return to;
  const moved: [string, string][] = [];
  try {
    mkdirSync(dirname(to), { recursive: true });
    const targets = sqliteFiles(to);
    sqliteFiles(from).forEach((source, i) => {
      if (!existsSync(source)) return;
      renameSync(source, targets[i] as string);
      moved.push([source, targets[i] as string]);
    });
    return to;
  } catch {
    for (const [source, target] of moved.reverse()) {
      try {
        renameSync(target, source);
      } catch {
        // Left where it is; the next start tries again.
      }
    }
    return from;
  }
}

/**
 * Results of scenario runs: they cost money and cannot be imported again, so
 * they live in the data directory, not in the cache. A database from the
 * cache directory (before 2026-12-22) moves over on first use.
 */
export const defaultRunStoreFile = (): string =>
  migrateDatabase(join(cacheDir(), "runs.sqlite"), join(dataDir(), "runs.sqlite"));

/** Own names and pins of sessions: made by the user, so not in the cache. */
export const defaultLabelStoreFile = (): string => join(dataDir(), "labels.sqlite");

/** Where the stores are now. Unlike the functions above it moves nothing. */
export function storeLocations(): { sessions: string; runs: string; labels: string } {
  const base = cacheBase();
  const legacy = join(base, LEGACY_NAME);
  let cache = join(base, "daedalyze");
  if (!existsSync(cache) && existsSync(legacy)) cache = legacy;
  const runs = join(dataDir(), "runs.sqlite");
  const old = join(cache, "runs.sqlite");
  return {
    sessions: join(cache, "store.sqlite"),
    runs: !existsSync(runs) && existsSync(old) ? old : runs,
    labels: defaultLabelStoreFile(),
  };
}
