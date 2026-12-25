/**
 * Whether a component changes the result, from the scores of runs with and
 * without it. Pure: the same scores give the same verdict.
 *
 * The spread is judged by a permutation test: if the component did nothing,
 * the runs of a case could as well be dealt out to the two sides at random.
 * How often such a deal gives a difference at least as large as the real one
 * is `p`. Runs are dealt out within their case only, so that easy and hard
 * cases do not mix. This assumes nothing about how scores are distributed.
 */

/** What a verdict needs. */
export const VERDICT = {
  /** A difference that chance gives at most this often is taken as real. */
  alpha: 0.05,
  /** A smaller difference of the mean scores is none, whatever the test says. */
  minDelta: 0.1,
  /** Cases scored on both sides. */
  cases: 3,
  /** Runs of a case on each side, to say that there is no difference. */
  runs: 5,
} as const;

export type VerdictKind = "helps" | "harms" | "no-difference" | "not-used" | "not-enough-data";

/** Scores of one case: the runs with the component and those without it. */
export interface CaseScores {
  /** Named in a verdict that rests on this case alone. */
  name?: string;
  with: readonly number[];
  without: readonly number[];
}

export interface ArmVerdict {
  kind: VerdictKind;
  /** How often chance alone gives such a difference; null with nothing to compare. */
  p: number | null;
  /** Cases scored on both sides. */
  cases: number;
  /** Runs per side of the case that has the fewest; 0 without cases. */
  runs: number;
  /** Cases among them that failed in every run on both sides; absent when none did. */
  failed?: number;
  /**
   * With "helps" and "harms": the one case the verdict rests on. It has more
   * than half of the difference, and the others do not show any without it.
   */
  onlyIn?: string;
}

const DEALS = 20_000;

/** A small seeded generator (mulberry32): the test must not change from call to call. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Two-sided p of the mean difference over the cases; every case has a run on both sides. */
export function permutationP(cases: readonly CaseScores[]): number {
  // Sorted: runs end in any order, and that must not matter.
  const pools = cases.map((c) => ({
    scores: [...c.with, ...c.without].sort((a, b) => a - b),
    n: c.with.length,
  }));
  /** Difference of a case whose side with the component has `n` scores of this sum. */
  const diff = (sum: number, total: number, n: number, size: number) =>
    (total - sum) / (size - n) - sum / n;
  const totals = pools.map((p) => p.scores.reduce((a, b) => a + b, 0));
  const seen = Math.abs(
    cases.reduce((acc, c, i) => {
      const { n, scores } = pools[i] as (typeof pools)[number];
      const own = c.with.reduce((a, b) => a + b, 0);
      return acc + diff(own, totals[i] as number, n, scores.length);
    }, 0),
  );
  const next = random(1);
  let hits = 0;
  for (let deal = 0; deal < DEALS; deal++) {
    let sum = 0;
    for (const [i, { scores, n }] of pools.entries()) {
      // The first `n` places of a shuffle are the side with the component.
      let own = 0;
      for (let k = 0; k < n; k++) {
        const j = k + Math.floor(next() * (scores.length - k));
        const taken = scores[j] as number;
        scores[j] = scores[k] as number;
        scores[k] = taken;
        own += taken;
      }
      sum += diff(own, totals[i] as number, n, scores.length);
    }
    // 1e-9: sums of thirds are not exact.
    if (Math.abs(sum) >= seen - 1e-9) hits += 1;
  }
  // The real deal is one of the possible ones, so p is never 0.
  return (hits + 1) / (DEALS + 1);
}

const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/** Too hard to show anything: "no difference" must not rest on such a case. */
const alwaysFails = (c: CaseScores) => [...c.with, ...c.without].every((score) => score < 1e-9);

/** Positive when the results are better without the component. */
const caseDelta = (c: CaseScores) => mean(c.without) - mean(c.with);

/** What the scores show beyond chance, however few the cases are. */
function shown(cases: readonly CaseScores[], p: number): "helps" | "harms" | undefined {
  const delta = mean(cases.map(caseDelta));
  // 1e-9: 0.7 - 0.6 is a little less than 0.1.
  if (p > VERDICT.alpha || Math.abs(delta) < VERDICT.minDelta - 1e-9) return undefined;
  return delta < 0 ? "helps" : "harms";
}

/**
 * The case that makes the verdict alone. A verdict of many small differences
 * may be lost with any of its cases, for want of runs: such a one is no single
 * case, so more than half of the whole difference is asked for as well.
 */
function onlyCase(cases: readonly CaseScores[], kind: "helps" | "harms"): string | undefined {
  const deltas = cases.map(caseDelta);
  const sum = Math.abs(deltas.reduce((a, b) => a + b, 0));
  const sign = kind === "helps" ? -1 : 1;
  const at = deltas.findIndex((d) => d * sign > sum / 2 + 1e-9);
  // Two of them, with others the other way round: no single one.
  if (at < 0 || deltas.some((d, i) => i > at && d * sign > sum / 2 + 1e-9)) return undefined;
  const others = cases.filter((_, i) => i !== at);
  if (others.length > 0 && shown(others, permutationP(others)) === kind) return undefined;
  return cases[at]?.name ?? `case ${at + 1}`;
}

/**
 * `unused`: runs with the component asked for it, and it was used in none of
 * them. Then a difference cannot come from it.
 */
export function verdictOf(all: readonly CaseScores[], unused = false): ArmVerdict {
  const cases = all.filter((c) => c.with.length > 0 && c.without.length > 0);
  const perSide = (c: CaseScores) => Math.min(c.with.length, c.without.length);
  const failed = cases.filter(alwaysFails).length;
  const base = {
    p: cases.length > 0 ? permutationP(cases) : null,
    cases: cases.length,
    runs: cases.length > 0 ? Math.min(...cases.map(perSide)) : 0,
    ...(failed > 0 ? { failed } : {}),
  };
  if (unused) return { kind: "not-used", ...base };
  if (base.p === null || cases.length < VERDICT.cases) return { kind: "not-enough-data", ...base };
  const kind = shown(cases, base.p);
  if (kind) {
    const onlyIn = onlyCase(cases, kind);
    return { kind, ...base, ...(onlyIn === undefined ? {} : { onlyIn }) };
  }
  const telling = cases.filter((c) => perSide(c) >= VERDICT.runs && !alwaysFails(c));
  const enough = telling.length >= VERDICT.cases;
  return { kind: enough ? "no-difference" : "not-enough-data", ...base };
}
