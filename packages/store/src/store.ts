import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { TraceEvent, type TraceEventType } from "@daedalyze/ir";
import { openReadOnly, prepareStore } from "./open.ts";

/** A vendor log file a session was imported from. Raw logs are never copied. */
export interface SourceFile {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface SessionInput {
  vendor: string;
  sessionId: string;
  /** Working directory the session ran in; sessions are listed per repository by it. */
  cwd?: string;
  sources: SourceFile[];
  /** Version of the importer that produced the events; a different one re-imports the session. */
  importer?: string;
  events: TraceEvent[];
}

export interface SessionSummary {
  vendor: string;
  sessionId: string;
  cwd: string | null;
  model: string | null;
  vendorVersion: string | null;
  startedAt: string | null;
  endedAt: string | null;
  events: number;
  importedAt: string;
  importer: string | null;
  sources: SourceFile[];
}

export interface SessionFilter {
  vendor?: string;
  /** Sessions whose cwd is this directory or below it. */
  under?: string;
  limit?: number;
}

export interface EventFilter {
  types?: readonly TraceEventType[];
}

/**
 * Bumped when the tables change or an importer fix changes the events of
 * unchanged logs; an older database is rebuilt, it is only a cache.
 * 2: Claude Code sessions opened by bookkeeping lines were stored without cwd.
 * 3: Claude Code hook runs were counted twice (the run and its added context).
 * 4: sessions record the importer version; importer fixes no longer need a bump here.
 */
export const STORE_VERSION = 4;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sessions (
  vendor TEXT NOT NULL,
  session_id TEXT NOT NULL,
  cwd TEXT,
  model TEXT,
  vendor_version TEXT,
  started_at TEXT,
  ended_at TEXT,
  events INTEGER NOT NULL,
  imported_at TEXT NOT NULL,
  sources TEXT NOT NULL,
  importer TEXT,
  PRIMARY KEY (vendor, session_id)
);
CREATE INDEX IF NOT EXISTS sessions_cwd ON sessions (cwd);
CREATE TABLE IF NOT EXISTS events (
  vendor TEXT NOT NULL,
  session_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (vendor, session_id, seq)
);
CREATE INDEX IF NOT EXISTS events_type ON events (type);
`;

const normalizeDir = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");

/**
 * Trace store on SQLite (`node:sqlite`). It is a cache: deleting the file
 * loses nothing that cannot be imported again from the vendor logs.
 */
export class TraceStore {
  private constructor(private readonly db: DatabaseSync) {}

  /** Opens or creates the store. `":memory:"` gives a throwaway store. */
  static async open(file: string): Promise<TraceStore> {
    // Loaded lazily: `node:sqlite` prints an experimental warning on import in Node 22.
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    prepareStore(db, STORE_VERSION, () => {
      db.exec("DROP TABLE IF EXISTS events; DROP TABLE IF EXISTS sessions;");
      db.exec(SCHEMA);
    });
    return new TraceStore(db);
  }

  /** For reading only: creates and migrates nothing, so the version must be the current one. */
  static async openReadOnly(file: string): Promise<TraceStore> {
    return new TraceStore(await openReadOnly(file));
  }

  close(): void {
    this.db.close();
  }

  /**
   * True when the session was imported from exactly these files (same size and
   * modification time), so importing it again would change nothing.
   */
  isCurrent(
    vendor: string,
    sessionId: string,
    sources: readonly SourceFile[],
    importer?: string,
  ): boolean {
    const row = this.db
      .prepare("SELECT sources, importer FROM sessions WHERE vendor = ? AND session_id = ?")
      .get(vendor, sessionId) as { sources: string; importer: string | null } | undefined;
    if (!row || row.importer !== (importer ?? null)) return false;
    const key = (files: readonly SourceFile[]) =>
      JSON.stringify([...files].sort((a, b) => (a.path < b.path ? -1 : 1)));
    return key(JSON.parse(row.sources) as SourceFile[]) === key(sources);
  }

  /** Replaces the session and its events. Events are validated against the schema. */
  putSession(input: SessionInput): void {
    const events = input.events.map((event) => TraceEvent.parse(event));
    const start = events.find((e) => e.type === "session.start");
    const times = events.map((e) => e.ts).sort();
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare("DELETE FROM events WHERE vendor = ? AND session_id = ?")
        .run(input.vendor, input.sessionId);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO sessions
           (vendor, session_id, cwd, model, vendor_version, started_at, ended_at, events, imported_at, sources, importer)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.vendor,
          input.sessionId,
          input.cwd !== undefined ? normalizeDir(input.cwd) : null,
          start?.type === "session.start" ? (start.model ?? null) : null,
          start?.type === "session.start" ? (start.vendorVersion ?? null) : null,
          times[0] ?? null,
          times.at(-1) ?? null,
          events.length,
          new Date().toISOString(),
          JSON.stringify(input.sources),
          input.importer ?? null,
        );
      const insert = this.db.prepare(
        "INSERT INTO events (vendor, session_id, seq, ts, type, data) VALUES (?, ?, ?, ?, ?, ?)",
      );
      events.forEach((event, seq) => {
        insert.run(input.vendor, input.sessionId, seq, event.ts, event.type, JSON.stringify(event));
      });
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Sessions, newest first. */
  sessions(filter: SessionFilter = {}): SessionSummary[] {
    const where: string[] = [];
    const params: string[] = [];
    if (filter.vendor) {
      where.push("vendor = ?");
      params.push(filter.vendor);
    }
    if (filter.under) {
      const dir = normalizeDir(filter.under);
      // Windows paths are case-insensitive; vendors log the drive letter in either case.
      const col = process.platform === "win32" ? "lower(cwd)" : "cwd";
      const key = process.platform === "win32" ? dir.toLowerCase() : dir;
      where.push(`(${col} = ? OR substr(${col}, 1, ?) = ?)`);
      params.push(key, String(key.length + 1), `${key}/`);
    }
    const sql = `SELECT * FROM sessions ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
      ORDER BY started_at DESC ${filter.limit ? `LIMIT ${Math.trunc(filter.limit)}` : ""}`;
    return (this.db.prepare(sql).all(...params) as Record<string, unknown>[]).map((row) => ({
      vendor: String(row.vendor),
      sessionId: String(row.session_id),
      cwd: (row.cwd as string | null) ?? null,
      model: (row.model as string | null) ?? null,
      vendorVersion: (row.vendor_version as string | null) ?? null,
      startedAt: (row.started_at as string | null) ?? null,
      endedAt: (row.ended_at as string | null) ?? null,
      events: Number(row.events),
      importedAt: String(row.imported_at),
      importer: (row.importer as string | null) ?? null,
      sources: JSON.parse(String(row.sources)) as SourceFile[],
    }));
  }

  /** Events of one session in import order. */
  events(vendor: string, sessionId: string, filter: EventFilter = {}): TraceEvent[] {
    const types = filter.types ?? [];
    const typeClause = types.length ? ` AND type IN (${types.map(() => "?").join(", ")})` : "";
    const rows = this.db
      .prepare(
        `SELECT data FROM events WHERE vendor = ? AND session_id = ?${typeClause} ORDER BY seq`,
      )
      .all(vendor, sessionId, ...types) as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as TraceEvent);
  }

  /** Removes sessions; returns how many were removed. */
  deleteSessions(filter: SessionFilter = {}): number {
    const sessions = this.sessions(filter);
    this.db.exec("BEGIN");
    for (const s of sessions) {
      this.db
        .prepare("DELETE FROM events WHERE vendor = ? AND session_id = ?")
        .run(s.vendor, s.sessionId);
      this.db
        .prepare("DELETE FROM sessions WHERE vendor = ? AND session_id = ?")
        .run(s.vendor, s.sessionId);
    }
    this.db.exec("COMMIT");
    return sessions.length;
  }
}
