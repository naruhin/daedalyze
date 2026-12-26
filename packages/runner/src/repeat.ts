/**
 * Repeat runs: does running the same dataset again give the same scores?
 * Compares two batches per scenario, vendor and ablation arm, and reports the
 * spread of run scores inside each batch. Scores of two models are no repeat, so
 * a row has one model.
 */

/** What a comparison needs of a stored run. */
export interface RepeatRun {
  dataset: string;
  scenario: string;
  vendor: string;
  ablated?: string;
  /** The model asked for; absent: the vendor's default, or a run of an older version. */
  model?: string;
  status: string;
  score: number | null;
}

export interface RepeatSide {
  /** Runs that ran (not skipped). */
  runs: number;
  /** Runs with a score. */
  scored: number;
  /** Mean of the run scores; null when none could be computed. */
  score: number | null;
  min: number | null;
  max: number | null;
}

export interface RepeatRow {
  dataset: string;
  scenario: string;
  vendor: string;
  ablated?: string;
  model?: string;
  a: RepeatSide | null;
  b: RepeatSide | null;
  /** b − a; null when either side has no score. */
  delta: number | null;
  /** |delta| ≤ tolerance; null when there is nothing to compare. */
  within: boolean | null;
}

export interface RepeatReport {
  tolerance: number;
  rows: RepeatRow[];
  /** Rows scored in both batches. */
  compared: number;
  /** Compared rows whose scores differ by more than the tolerance. */
  outside: number;
  /** The largest |delta| among compared rows; null when none. */
  maxDelta: number | null;
}

const keyOf = (r: RepeatRun) =>
  [r.dataset, r.scenario, r.vendor, r.ablated ?? "", r.model ?? ""].join("\0");

function side(runs: readonly RepeatRun[]): RepeatSide {
  const ran = runs.filter((r) => r.status !== "skipped");
  const scores = ran.map((r) => r.score).filter((s): s is number => s !== null);
  return {
    runs: ran.length,
    scored: scores.length,
    score: scores.length > 0 ? scores.reduce((x, y) => x + y, 0) / scores.length : null,
    min: scores.length > 0 ? Math.min(...scores) : null,
    max: scores.length > 0 ? Math.max(...scores) : null,
  };
}

function group(runs: readonly RepeatRun[]): Map<string, RepeatRun[]> {
  const groups = new Map<string, RepeatRun[]>();
  for (const r of runs) groups.set(keyOf(r), [...(groups.get(keyOf(r)) ?? []), r]);
  return groups;
}

/**
 * Compares batch `a` (earlier) with batch `b` (later). A row is within the
 * tolerance when the mean scores differ by at most `tolerance`; rows only one
 * batch ran are listed but not compared.
 */
export function compareBatches(
  a: readonly RepeatRun[],
  b: readonly RepeatRun[],
  tolerance: number,
): RepeatReport {
  const ga = group(a);
  const gb = group(b);
  const keys = [...new Set([...ga.keys(), ...gb.keys()])].sort((x, y) => x.localeCompare(y, "en"));
  // Rounding keeps 0.75 − 0.5 = 0.25 within a tolerance of 0.25.
  const round = (n: number) => Math.round(n * 1e9) / 1e9;
  const rows = keys.map((key): RepeatRow => {
    const first = (ga.get(key)?.[0] ?? gb.get(key)?.[0]) as RepeatRun;
    const sa = ga.has(key) ? side(ga.get(key) as RepeatRun[]) : null;
    const sb = gb.has(key) ? side(gb.get(key) as RepeatRun[]) : null;
    const delta = sa?.score != null && sb?.score != null ? round(sb.score - sa.score) : null;
    return {
      dataset: first.dataset,
      scenario: first.scenario,
      vendor: first.vendor,
      ...(first.ablated ? { ablated: first.ablated } : {}),
      ...(first.model ? { model: first.model } : {}),
      a: sa,
      b: sb,
      delta,
      within: delta === null ? null : Math.abs(delta) <= tolerance,
    };
  });
  const compared = rows.filter((r) => r.delta !== null);
  return {
    tolerance,
    rows,
    compared: compared.length,
    outside: compared.filter((r) => r.within === false).length,
    maxDelta:
      compared.length > 0 ? Math.max(...compared.map((r) => Math.abs(r.delta as number))) : null,
  };
}

/** Whether two batches ran at least one scenario on the same vendor, model and arm. */
export function sharesScenarios(a: readonly RepeatRun[], b: readonly RepeatRun[]): boolean {
  const keys = new Set(a.map(keyOf));
  return b.some((r) => keys.has(keyOf(r)));
}
