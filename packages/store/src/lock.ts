import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { isBusy } from "./open.ts";

/**
 * Holds a lock among the processes of this machine, until the returned
 * function is called; undefined when another one holds it. It is the lock of
 * an empty database, so the system frees it when the process ends, however it
 * ends: no stale lock can block the next one.
 */
export async function takeLock(file: string): Promise<(() => void) | undefined> {
  const { DatabaseSync } = await import("node:sqlite");
  mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec("PRAGMA busy_timeout = 0");
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    if (isBusy(error)) return undefined;
    throw error;
  }
  return () => {
    try {
      db.exec("ROLLBACK");
    } finally {
      db.close();
    }
  };
}
