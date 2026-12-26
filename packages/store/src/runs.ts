import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { TraceEvent } from "@daedalyze/ir";
import { prepareStore } from "./open.ts";

/**
 * Results of scenario runs. Unlike the trace store, this is not a cache:
 * runs cost money and cannot be imported again. Tables only ever gain
 * columns; a newer database is never dropped.
 *
 * Kept: events (sizes and digests, as for imported sessions), verdicts with
 * their short details, cost and timing. Not kept: the reply text, the
 * transcript and tool inputs.
 */

export interface BatchInput {
  batchId: string;
  /** Repository root the batch ran for. */
  root: string;
  startedAt: string;
  endedAt: string;
  status: "completed" | "partial";
  stopped?: string;
  costUsd: number;
  /** Options as given: max cost, parallel, threshold, filters. */
  options: Record<string, unknown>;
}

export interface RunInput {
  runId: string;
  batchId: string;
  scenario: string;
  dataset: string;
  file: string;
  vendor: string;
  index: number;
  /** Ablation arm: id of the component taken out of the run's copy. */
  ablated?: string;
  /** The model asked for; absent: the vendor's default, or stored before version 5. */
  model?: string;
  status: string;
  error?: string;
  startedAt: string;
  durationMs: number;
  costUsd?: number;
  /** The vendor did not tell the cost, or only a part of it. */
  costUnknown?: true;
  /** What the judge's votes cost. */
  judgeCostUsd?: number;
  score: number | null;
  passed: number;
  failed: number;
  unknown: number;
  /** Grader results: label, type, weight, verdict, detail. */
  results: unknown[];
  /** Rules of the vendor in the run: loaded or not, verdicts of their checks. */
  rules?: unknown[];
  /** Network targets the sandbox refused (host and port only). */
  blocked?: string[];
  events: TraceEvent[];
}

export type BatchSummary = BatchInput & {
  runs: number;
  /** Runs whose cost is not in `costUsd`, since the vendor did not tell it. */
  unpriced?: number;
};
export type RunSummary = Omit<RunInput, "events">;

/** 2: `judge_cost_usd` and `rules` columns. 3: `ablated`. 4: `blocked`. 5: `model`. 6: `cost_unknown`. */
export const RUNS_VERSION = 6;

/** Columns added after version 1, with their types; added in place to an older database. */
const ADDED_COLUMNS: [table: string, column: string, type: string][] = [
  ["runs", "judge_cost_usd", "REAL"],
  ["runs", "rules", "TEXT"],
  ["runs", "ablated", "TEXT"],
  ["runs", "blocked", "TEXT"],
  ["runs", "model", "TEXT"],
  ["runs", "cost_unknown", "INTEGER"],
];

/**
 * Whether the cost of a run `r` is not known. Before version 6 this was not kept:
 * there a run without a cost that did not end on an error of its own is one.
 */
const COST_UNKNOWN = `coalesce(r.cost_unknown, r.cost_usd IS NULL AND
  (r.status NOT IN ('skipped', 'error') OR (r.status = 'error' AND r.error = 'stopped')))`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS batches (
  batch_id TEXT PRIMARY KEY,
  root TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT NOT NULL,
  status TEXT NOT NULL,
  stopped TEXT,
  cost_usd REAL NOT NULL,
  options TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS batches_root ON batches (root);
CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  batch_id TEXT NOT NULL,
  scenario TEXT NOT NULL,
  dataset TEXT NOT NULL,
  file TEXT NOT NULL,
  vendor TEXT NOT NULL,
  idx INTEGER NOT NULL,
  status TEXT NOT NULL,
  error TEXT,
  started_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL,
  cost_usd REAL,
  score REAL,
  passed REAL NOT NULL,
  failed REAL NOT NULL,
  unknown REAL NOT NULL,
  results TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_batch ON runs (batch_id);
CREATE INDEX IF NOT EXISTS runs_scenario ON runs (vendor, scenario);
CREATE TABLE IF NOT EXISTS run_events (
  run_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (run_id, seq)
);
`;

const normalizeDir = (path: string): string => path.replace(/\\/g, "/").replace(/\/+$/, "");
const rootKey = (path: string) =>
  process.platform === "win32" ? normalizeDir(path).toLowerCase() : normalizeDir(path);

export class RunStore {
  private constructor(private readonly db: DatabaseSync) {}

  /** Opens or creates the run store. `":memory:"` gives a throwaway store. */
  static async open(file: string): Promise<RunStore> {
    const { DatabaseSync } = await import("node:sqlite");
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    const db = new DatabaseSync(file);
    try {
      prepareStore(db, RUNS_VERSION, (version) => {
        if (version > RUNS_VERSION) {
          throw new Error(
            `${file} was written by a newer Daedalyze (run store ${version}); update to read it`,
          );
        }
        db.exec(SCHEMA);
        for (const [table, column, type] of ADDED_COLUMNS) {
          const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
          if (!columns.some((c) => c.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
          }
        }
      });
    } catch (error) {
      db.close();
      throw error;
    }
    return new RunStore(db);
  }

  close(): void {
    this.db.close();
  }

  /** Stores a batch and its runs in one transaction. Events are validated. */
  putBatch(batch: BatchInput, runs: readonly RunInput[]): void {
    const checked = runs.map((r) => ({ ...r, events: r.events.map((e) => TraceEvent.parse(e)) }));
    this.db.exec("BEGIN");
    try {
      this.db
        .prepare(
          `INSERT OR REPLACE INTO batches
           (batch_id, root, started_at, ended_at, status, stopped, cost_usd, options)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          batch.batchId,
          rootKey(batch.root),
          batch.startedAt,
          batch.endedAt,
          batch.status,
          batch.stopped ?? null,
          batch.costUsd,
          JSON.stringify(batch.options),
        );
      const run = this.db.prepare(
        `INSERT OR REPLACE INTO runs
         (run_id, batch_id, scenario, dataset, file, vendor, idx, status, error, started_at,
          duration_ms, cost_usd, score, passed, failed, unknown, results, judge_cost_usd, rules,
          ablated, blocked, model, cost_unknown)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const event = this.db.prepare(
        "INSERT OR REPLACE INTO run_events (run_id, seq, data) VALUES (?, ?, ?)",
      );
      for (const r of checked) {
        run.run(
          r.runId,
          batch.batchId,
          r.scenario,
          r.dataset,
          r.file,
          r.vendor,
          r.index,
          r.status,
          r.error ?? null,
          r.startedAt,
          Math.round(r.durationMs),
          r.costUsd ?? null,
          r.score,
          r.passed,
          r.failed,
          r.unknown,
          JSON.stringify(r.results),
          r.judgeCostUsd ?? null,
          r.rules ? JSON.stringify(r.rules) : null,
          r.ablated ?? null,
          r.blocked && r.blocked.length > 0 ? JSON.stringify(r.blocked) : null,
          r.model ?? null,
          r.costUnknown ? 1 : 0,
        );
        r.events.forEach((e, seq) => {
          event.run(r.runId, seq, JSON.stringify(e));
        });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /** Batches of a repository, newest first. */
  batches(root: string, limit = 20): BatchSummary[] {
    const rows = this.db
      .prepare(
        `SELECT b.*, (SELECT count(*) FROM runs r WHERE r.batch_id = b.batch_id) AS runs,
           (SELECT count(*) FROM runs r WHERE r.batch_id = b.batch_id AND ${COST_UNKNOWN}) AS unpriced
         FROM batches b WHERE root = ? ORDER BY started_at DESC LIMIT ?`,
      )
      .all(rootKey(root), Math.trunc(limit)) as Record<string, unknown>[];
    return rows.map((row) => ({
      batchId: String(row.batch_id),
      root: String(row.root),
      startedAt: String(row.started_at),
      endedAt: String(row.ended_at),
      status: row.status as BatchInput["status"],
      ...(row.stopped ? { stopped: String(row.stopped) } : {}),
      costUsd: Number(row.cost_usd),
      options: JSON.parse(String(row.options)) as Record<string, unknown>,
      runs: Number(row.runs),
      ...(Number(row.unpriced) > 0 ? { unpriced: Number(row.unpriced) } : {}),
    }));
  }

  /** Runs of a batch in plan order. */
  runs(batchId: string): RunSummary[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, ${COST_UNKNOWN} AS no_cost FROM runs r WHERE batch_id = ?
         ORDER BY dataset, scenario, vendor, model, idx`,
      )
      .all(batchId) as Record<string, unknown>[];
    return rows.map((row) => ({
      runId: String(row.run_id),
      batchId: String(row.batch_id),
      scenario: String(row.scenario),
      dataset: String(row.dataset),
      file: String(row.file),
      vendor: String(row.vendor),
      index: Number(row.idx),
      ...(typeof row.ablated === "string" ? { ablated: row.ablated } : {}),
      ...(typeof row.model === "string" ? { model: row.model } : {}),
      status: String(row.status),
      ...(row.error ? { error: String(row.error) } : {}),
      startedAt: String(row.started_at),
      durationMs: Number(row.duration_ms),
      ...(row.cost_usd !== null ? { costUsd: Number(row.cost_usd) } : {}),
      ...(row.no_cost ? { costUnknown: true as const } : {}),
      score: row.score === null ? null : Number(row.score),
      passed: Number(row.passed),
      failed: Number(row.failed),
      unknown: Number(row.unknown),
      results: JSON.parse(String(row.results)) as unknown[],
      ...(row.judge_cost_usd !== null && row.judge_cost_usd !== undefined
        ? { judgeCostUsd: Number(row.judge_cost_usd) }
        : {}),
      ...(typeof row.rules === "string" ? { rules: JSON.parse(row.rules) as unknown[] } : {}),
      ...(typeof row.blocked === "string" ? { blocked: JSON.parse(row.blocked) as string[] } : {}),
    }));
  }

  /**
   * Rule results of the runs of a repository's last `batches` batches, newest
   * first; runs without them (skipped, failed early, older versions) left out.
   */
  ruleRuns(
    root: string,
    batches = 20,
  ): { vendor: string; startedAt: string; ablated?: string; rules: unknown[] }[] {
    const rows = this.db
      .prepare(
        `SELECT r.vendor, r.started_at, r.ablated, r.rules FROM runs r JOIN batches b USING (batch_id)
         WHERE r.rules IS NOT NULL AND r.batch_id IN (
           SELECT batch_id FROM batches WHERE root = ? ORDER BY started_at DESC LIMIT ?)
         ORDER BY b.started_at DESC, r.started_at DESC`,
      )
      .all(rootKey(root), Math.trunc(batches)) as Record<string, unknown>[];
    return rows.map((row) => ({
      vendor: String(row.vendor),
      startedAt: String(row.started_at),
      ...(typeof row.ablated === "string" ? { ablated: row.ablated } : {}),
      rules: JSON.parse(String(row.rules)) as unknown[],
    }));
  }

  /**
   * Runs of a repository's last `batches` batches that ran the harness as it
   * is (no ablation arm), newest batch first; for coverage and comparisons.
   */
  baselineRuns(
    root: string,
    batches = 20,
  ): {
    runId: string;
    batchId: string;
    batchStartedAt: string;
    dataset: string;
    scenario: string;
    vendor: string;
    status: string;
    error?: string;
    score: number | null;
    costUsd?: number;
    costUnknown?: true;
  }[] {
    const rows = this.db
      .prepare(
        `SELECT r.run_id, r.batch_id, b.started_at AS batch_started_at, r.dataset, r.scenario,
                r.vendor, r.status, r.error, r.score, r.cost_usd, r.judge_cost_usd,
                ${COST_UNKNOWN} AS no_cost
         FROM runs r JOIN batches b USING (batch_id)
         WHERE r.ablated IS NULL AND r.batch_id IN (
           SELECT batch_id FROM batches WHERE root = ? ORDER BY started_at DESC LIMIT ?)
         ORDER BY b.started_at DESC, r.dataset, r.scenario, r.vendor, r.idx`,
      )
      .all(rootKey(root), Math.trunc(batches)) as Record<string, unknown>[];
    return rows.map((row) => {
      const cost =
        row.cost_usd === null && row.judge_cost_usd === null
          ? undefined
          : Number(row.cost_usd ?? 0) + Number(row.judge_cost_usd ?? 0);
      return {
        runId: String(row.run_id),
        batchId: String(row.batch_id),
        batchStartedAt: String(row.batch_started_at),
        dataset: String(row.dataset),
        scenario: String(row.scenario),
        vendor: String(row.vendor),
        status: String(row.status),
        ...(row.error ? { error: String(row.error) } : {}),
        score: row.score === null ? null : Number(row.score),
        ...(cost !== undefined ? { costUsd: cost } : {}),
        ...(row.no_cost ? { costUnknown: true as const } : {}),
      };
    });
  }

  runEvents(runId: string): TraceEvent[] {
    const rows = this.db
      .prepare("SELECT data FROM run_events WHERE run_id = ? ORDER BY seq")
      .all(runId) as { data: string }[];
    return rows.map((r) => JSON.parse(r.data) as TraceEvent);
  }

  /**
   * Mean cost of runs that reported all of it, with what their judge cost: of a
   * scenario on a vendor, or of every scenario; with `model` only on that one.
   */
  averageCost(vendor: string, scenario?: string, model?: string): number | undefined {
    const row = this.db
      .prepare(
        `SELECT avg(cost_usd + coalesce(judge_cost_usd, 0)) AS avg FROM runs r
         WHERE vendor = ? AND cost_usd IS NOT NULL AND status != 'skipped' AND NOT ${COST_UNKNOWN}
         AND (? IS NULL OR scenario = ?) AND (? IS NULL OR model = ?)`,
      )
      .get(vendor, scenario ?? null, scenario ?? null, model ?? null, model ?? null) as {
      avg: number | null;
    };
    return row.avg ?? undefined;
  }
}
