import { existsSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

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

/** Results of scenario runs: kept apart from the trace cache, which may be rebuilt. */
export const defaultRunStoreFile = (): string => join(cacheDir(), "runs.sqlite");
