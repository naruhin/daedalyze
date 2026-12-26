import type { TraceEvent } from "@daedalyze/ir";

/**
 * A vendor CLI tells the cost of a run in its last line. A run that was cut
 * off never writes it: that cost is not known, which is not the same as zero.
 * The totals say so, and the limits count such a run by an estimate.
 */

/** Cost of several runs: `costUsd` is what was told, so a lower bound when some told nothing. */
export interface Spent {
  costUsd: number;
  /** Runs whose cost is not known in full; absent when there are none. */
  unpriced?: number;
}

export interface RunTokens {
  /** All that the model read, from the cache too. */
  input: number;
  cached: number;
  output: number;
}

/** Tokens of every model call of a run, subagents included; null without a call in the log. */
export function runTokens(events: readonly TraceEvent[]): RunTokens | null {
  const calls = events.flatMap((e) => (e.type === "model.call" ? [e] : []));
  if (calls.length === 0) return null;
  const sum = (of: (e: (typeof calls)[number]) => number) => calls.reduce((n, e) => n + of(e), 0);
  return {
    input: sum((e) => e.inputTokens + (e.cachedTokens ?? 0) + (e.cacheWriteTokens ?? 0)),
    cached: sum((e) => e.cachedTokens ?? 0),
    output: sum((e) => e.outputTokens),
  };
}

interface Costed {
  status: string;
  costUsd?: number;
  judgeCostUsd?: number;
  costUnknown?: true;
}

/** The known cost of runs, and how many of them it leaves out. */
export function spentOn(runs: readonly Costed[]): Spent {
  const unpriced = runs.filter((r) => r.costUnknown).length;
  return {
    costUsd: runs.reduce((sum, r) => sum + (r.costUsd ?? 0) + (r.judgeCostUsd ?? 0), 0),
    ...(unpriced > 0 ? { unpriced } : {}),
  };
}

/**
 * What runs without a cost count for in the limits. The first that is there:
 * the tokens of the run at the highest price per token that runs of the batch
 * on the same model had; the average of past runs of the scenario; all that
 * was left for the run. Never more than that, since the CLI had it as a limit.
 */
export class CostGuess {
  private readonly rates = new Map<string, number>();

  /** Learns the price of a token from a run that told its cost. */
  learn(vendor: string, costUsd: number, events: readonly TraceEvent[]): void {
    const tokens = runTokens(events);
    const key = priceKey(vendor, events);
    if (!tokens || costUsd <= 0) return;
    const rate = costUsd / (tokens.input + tokens.output);
    this.rates.set(key, Math.max(rate, this.rates.get(key) ?? 0));
  }

  of(vendor: string, events: readonly TraceEvent[], average: number | undefined, left: number) {
    const tokens = runTokens(events);
    const rate = this.rates.get(priceKey(vendor, events));
    const guess = tokens && rate ? rate * (tokens.input + tokens.output) : (average ?? left);
    return Math.min(guess, left);
  }
}

/** The models called: a subagent on another one has another price. */
const priceKey = (vendor: string, events: readonly TraceEvent[]): string =>
  [
    vendor,
    ...new Set(events.flatMap((e) => (e.type === "model.call" ? [e.model] : [])).sort()),
  ].join("\0");
