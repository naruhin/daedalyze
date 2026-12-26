import { existsSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

/** How long a process waits for another one that holds the database, ms. */
const BUSY_TIMEOUT_MS = 5000;

const userVersion = (db: DatabaseSync): number =>
  (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;

/** `SQLITE_BUSY`, extended codes included. */
export const isBusy = (error: unknown): boolean =>
  ((error as { errcode?: number }).errcode ?? 0) % 256 === 5;

/**
 * Switching to WAL needs the file for itself, and SQLite may refuse at once
 * instead of waiting. WAL is a property of the file, so only the first
 * processes to open a new store ever retry.
 */
function useWal(db: DatabaseSync): void {
  const deadline = Date.now() + BUSY_TIMEOUT_MS;
  for (;;) {
    try {
      db.exec("PRAGMA journal_mode = WAL");
      return;
    } catch (error) {
      if (!isBusy(error) || Date.now() > deadline) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

/**
 * Prepares a store several processes may open at once (two editor windows, or
 * the CLI next to one): waits for locks, and lets one process at a time bring
 * the tables to `version`. `migrate` gets the version it starts from.
 */
export function prepareStore(
  db: DatabaseSync,
  version: number,
  migrate: (from: number) => void,
): void {
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  useWal(db);
  if (userVersion(db) === version) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have done it while this one waited.
    const from = userVersion(db);
    if (from !== version) {
      migrate(from);
      db.exec(`PRAGMA user_version = ${version}`);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * Opens a database without changing anything on disk. Even a reader of a WAL
 * database creates `-wal` and `-shm`, unless the file is declared immutable;
 * that is only right while no other process has it open, and then those two
 * files are not there.
 */
export async function openReadOnly(file: string): Promise<DatabaseSync> {
  const { DatabaseSync } = await import("node:sqlite");
  const url = pathToFileURL(file);
  const inUse = existsSync(`${file}-wal`) && existsSync(`${file}-shm`);
  if (!inUse) url.searchParams.set("immutable", "1");
  return new DatabaseSync(url, { readOnly: true });
}
