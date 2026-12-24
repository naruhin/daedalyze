import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { prepareStore } from "./open.ts";

/**
 * What the user said about sessions: own names and pins. Unlike the trace
 * store, this is not a cache: nobody but the user can bring it back. It is
 * kept by vendor and session id, so it outlives the imported sessions and is
 * there again when they are imported anew.
 */

export interface SessionLabel {
  /** Name given by the user; absent: the automatic one. */
  name?: string;
  pinned?: true;
}

export interface LabelChange {
  /** `null` or blank: back to the automatic name. Absent: left as it is. */
  name?: string | null;
  /** Absent: left as it is. */
  pinned?: boolean;
}

/** Longest own name of a session, in characters. */
export const MAX_SESSION_NAME = 200;

export const LABELS_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS session_labels (
  vendor TEXT NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (vendor, session_id)
);
`;

/** One line without control characters: names are printed in terminals too. */
const oneLine = (name: string): string => name.replace(/[\p{Cc}\s]+/gu, " ").trim();

const labelOf = (row: Record<string, unknown>): SessionLabel => ({
  ...(typeof row.name === "string" ? { name: row.name } : {}),
  ...(row.pinned ? { pinned: true } : {}),
});

/** Key of a session in `LabelStore.all`. */
export const labelKey = (vendor: string, sessionId: string): string => `${vendor}\0${sessionId}`;

export class LabelStore {
  private constructor(private readonly db: DatabaseSync) {}

  /** Opens or creates the label store. `":memory:"` gives a throwaway store. */
  static async open(file: string): Promise<LabelStore> {
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
      prepareStore(db, LABELS_VERSION, (version) => {
        if (version > LABELS_VERSION) {
          throw new Error(
            `${file} was written by a newer Daedalyze (label store ${version}); update to read it`,
          );
        }
        db.exec(SCHEMA);
      });
    } catch (error) {
      db.close();
      throw error;
    }
    return new LabelStore(db);
  }

  close(): void {
    this.db.close();
  }

  /** Every label, by `labelKey`. */
  all(): Map<string, SessionLabel> {
    const rows = this.db.prepare("SELECT * FROM session_labels").all() as Record<string, unknown>[];
    return new Map(rows.map((r) => [labelKey(String(r.vendor), String(r.session_id)), labelOf(r)]));
  }

  /** Changes what `change` names and returns the label as it is then; `{}`: none is left. */
  set(vendor: string, sessionId: string, change: LabelChange): SessionLabel {
    const name = change.name === undefined ? undefined : oneLine(change.name ?? "") || null;
    if (name && name.length > MAX_SESSION_NAME) {
      throw new Error(`a session name has at most ${MAX_SESSION_NAME} characters`);
    }
    const where = "WHERE vendor = ? AND session_id = ?";
    // Field by field: another window may change the other one at the same time.
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db
        .prepare("INSERT OR IGNORE INTO session_labels (vendor, session_id) VALUES (?, ?)")
        .run(vendor, sessionId);
      if (name !== undefined) {
        this.db.prepare(`UPDATE session_labels SET name = ? ${where}`).run(name, vendor, sessionId);
      }
      if (change.pinned !== undefined) {
        this.db
          .prepare(`UPDATE session_labels SET pinned = ? ${where}`)
          .run(change.pinned ? 1 : 0, vendor, sessionId);
      }
      const row = this.db
        .prepare(`SELECT * FROM session_labels ${where}`)
        .get(vendor, sessionId) as Record<string, unknown>;
      const label = labelOf(row);
      if (label.name === undefined && !label.pinned) {
        this.db.prepare(`DELETE FROM session_labels ${where}`).run(vendor, sessionId);
      }
      this.db.exec("COMMIT");
      return label;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
}
