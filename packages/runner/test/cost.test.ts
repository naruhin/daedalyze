import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type ExecuteOptions,
  executePlan,
  type FakeScript,
  fakeDriver,
  loadDataset,
  planRuns,
  summarize,
} from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runs of one scenario on a scripted vendor; `context` is the input of its one model call. */
async function batchOf(
  scripts: readonly Partial<FakeScript>[],
  options: Partial<ExecuteOptions> = {},
  vendor = "claude-code",
) {
  const root = mkdtempSync(join(tmpdir(), "dz-cost-"));
  dirs.push(root);
  mkdirSync(join(root, ".daedalyze/scenarios"), { recursive: true });
  writeFileSync(
    join(root, ".daedalyze/scenarios/a.yaml"),
    "prompt: a\nexpect: [{ regex: done }]\n",
  );
  const { scenarios } = await loadDataset(root);
  const plan = planRuns(scenarios, { vendors: [vendor], runs: scripts.length });
  const reply = { actions: [{ reply: "done" }], contextStep: 990 };
  const batch = await executePlan(plan, {
    root,
    drivers: { [vendor]: fakeDriver(vendor, (_, call) => ({ ...reply, ...scripts[call - 1] })) },
    ...options,
  });
  return { batch, statuses: batch.records.map((r) => r.status) };
}

const timeout = { status: "timeout" } as const;
const many = <T>(n: number, x: T): T[] => Array.from({ length: n }, () => x);

describe("runs that end without telling their cost", () => {
  it("are not shown as free", async () => {
    const { batch } = await batchOf([{ costUsd: 0.2 }, timeout]);
    expect(batch).toMatchObject({ status: "completed", costUsd: 0.2, unpriced: 1 });
    expect(batch.records[1]).toMatchObject({ status: "timeout", costUnknown: true });
    expect(batch.records[1]).not.toHaveProperty("costUsd");
    expect(summarize(batch.records)[0]).toMatchObject({ costUsd: 0.2, unpriced: 1 });
    // All costs told: no word about it.
    const told = await batchOf([{ costUsd: 0.2 }, { costUsd: 0 }]);
    expect(told.batch).not.toHaveProperty("unpriced");
  });

  it("count toward the limit by their tokens, at the price of the other runs", async () => {
    // $0.10 for 1000 tokens, so 2000 tokens are $0.20: 0.1 + 0.2 + 0.2 reaches 0.45.
    const { batch, statuses } = await batchOf(
      [{ costUsd: 0.1 }, ...many(5, { ...timeout, contextStep: 1990 })],
      { maxCostUsd: 0.45 },
    );
    expect(statuses).toEqual(["completed", ...many(2, "timeout"), ...many(3, "skipped")]);
    expect(batch).toMatchObject({ status: "partial", costUsd: 0.1, unpriced: 2 });
    expect(batch.stopped).toBe(
      "the batch reached --max-cost $0.45, with $0.35 assumed for 2 runs that ended without telling a cost",
    );
  });

  it("count by the average of past runs, else as all that was left", async () => {
    const history = { average: () => 0.2, vendorAverage: () => undefined };
    const known = await batchOf(many(4, timeout), { maxCostUsd: 0.4, history });
    expect(known.statuses).toEqual(["timeout", "timeout", "skipped", "skipped"]);
    const nothing = await batchOf(many(3, timeout), { maxCostUsd: 0.4 });
    expect(nothing.statuses).toEqual(["timeout", "skipped", "skipped"]);
    // Without a limit there is nothing to stop.
    expect((await batchOf(many(3, timeout))).statuses).toEqual(many(3, "timeout"));
  });

  it("count for nothing with a vendor that never tells a cost", async () => {
    const { batch, statuses } = await batchOf(
      many(3, {}),
      { maxCostUsd: 0.1, neverPriced: new Set(["codex"]) },
      "codex",
    );
    expect(statuses).toEqual(many(3, "completed"));
    expect(batch).toMatchObject({ status: "completed", costUsd: 0, unpriced: 3 });
  });

  it("cost nothing when the model was never reached", async () => {
    const driver = async () => {
      throw new Error("no such image");
    };
    const { batch, statuses } = await batchOf([{}, {}], {
      maxCostUsd: 0.1,
      drivers: { "claude-code": driver },
    });
    expect(statuses).toEqual(["error", "error"]);
    expect(batch).not.toHaveProperty("unpriced");
  });

  it("make the cost of a second try a lower bound", async () => {
    const lost = async (request: Parameters<ReturnType<typeof fakeDriver>>[0]) => {
      const outcome = await fakeDriver("claude-code", () => ({ actions: [{ reply: "done" }] }))(
        request,
      );
      return { ...outcome, status: "error" as const, error: "read ECONNRESET" };
    };
    let calls = 0;
    const again = fakeDriver("claude-code", () => ({
      costUsd: 0.1,
      actions: [{ reply: "done" }],
    }));
    const { batch } = await batchOf([{}], {
      drivers: { "claude-code": (request) => (calls++ === 0 ? lost(request) : again(request)) },
    });
    expect(batch.records[0]).toMatchObject({
      status: "completed",
      costUsd: 0.1,
      costUnknown: true,
      retried: "read ECONNRESET",
    });
  });
});
