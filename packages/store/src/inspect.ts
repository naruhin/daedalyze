import { accessSync, constants, existsSync, statSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { LABELS_VERSION } from "./labels.ts";
import { openReadOnly } from "./open.ts";
import { RUNS_VERSION } from "./runs.ts";
import { STORE_VERSION } from "./store.ts";

export type StoreKind = "sessions" | "runs" | "labels";

const VERSIONS: Record<StoreKind, number> = {
  sessions: STORE_VERSION,
  runs: RUNS_VERSION,
  labels: LABELS_VERSION,
};

/**
 * `missing`: not there yet, and it can be created. `older`, `newer`: written by
 * another version of Daedalyze. `denied`: no right to read or write it, or to
 * create it. `broken`: not a database, or a damaged one.
 */
export type StoreState =
  | { state: "missing" | "ok" }
  | { state: "older" | "newer"; version: number }
  | { state: "denied" | "broken"; error: string };

/** Why the file cannot be read and written, or created; `null` when it can. */
function denial(file: string): string | null {
  try {
    if (existsSync(file)) {
      if (!statSync(file).isFile()) return "not a file";
      accessSync(file, constants.R_OK | constants.W_OK);
    }
    let dir = dirname(file);
    while (!existsSync(dir) && dirname(dir) !== dir) dir = dirname(dir);
    if (!statSync(dir).isDirectory()) return `${dir} is not a directory`;
    accessSync(dir, constants.W_OK);
    return null;
  } catch (error) {
    return (error as Error).message;
  }
}

/** The state of a store. Reads only: no migration, no new file. */
export async function inspectStore(kind: StoreKind, file: string): Promise<StoreState> {
  const denied = denial(file);
  if (denied) return { state: "denied", error: denied };
  if (!existsSync(file)) return { state: "missing" };
  let db: DatabaseSync | undefined;
  try {
    db = await openReadOnly(file);
    const check = db.prepare("PRAGMA quick_check(1)").get() as { quick_check: string };
    if (check.quick_check !== "ok") return { state: "broken", error: check.quick_check };
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as {
      user_version: number;
    };
    if (version === VERSIONS[kind]) return { state: "ok" };
    return { state: version < VERSIONS[kind] ? "older" : "newer", version };
  } catch (error) {
    return { state: "broken", error: (error as Error).message };
  } finally {
    db?.close();
  }
}
