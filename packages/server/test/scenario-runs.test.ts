import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type DockerExec, type Driver, fakeDriver } from "@daedalyze/runner";
import { RunStore } from "@daedalyze/store";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dispatch, HarnessService, serveHttp } from "../src/index.ts";
import { ErrorCodes, type RunBatch, type RunParams } from "../src/protocol.ts";
import type { RunHooks } from "../src/sandbox.ts";

let tmp = "";
let repo = "";
let services: HarnessService[] = [];

const write = (path: string, text: string) => {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
};
const scenario = (name: string, extra = "") =>
  write(
    `.daedalyze/scenarios/${name}.yaml`,
    `prompt: Task ${name}\nruns: 2\n${extra}expect:\n  - regex: done\n`,
  );
const runStore = () => join(tmp, "data", "runs.sqlite");

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "dz-uiruns-"));
  repo = join(tmp, "repo");
  services = [];
  write("CLAUDE.md", "# App\n");
  scenario("release");
  scenario("review");
});
afterEach(async () => {
  await Promise.all(services.map((s) => s.close()));
  rmSync(tmp, { recursive: true, force: true });
});

function serviceWith(runHooks: RunHooks): HarnessService {
  const service = new HarnessService({
    path: repo,
    store: ":memory:",
    runStore: runStore(),
    runHooks,
  });
  services.push(service);
  return service;
}
const call = <T>(service: HarnessService, method: string, params?: unknown) =>
  dispatch(service, method, params, {
    signal: new AbortController().signal,
    notify: () => {},
  }) as Promise<T>;

const ALL: RunParams = { scenarios: ["default/release", "default/review"], maxCostUsd: 5 };

async function start(service: HarnessService, params: RunParams = ALL): Promise<RunBatch> {
  const plan = await service.runPlan(params);
  return call<RunBatch>(service, "runs/start", { ...params, id: plan.id });
}
async function until(service: HarnessService, done: (b: RunBatch) => boolean): Promise<RunBatch> {
  for (let i = 0; i < 1000; i++) {
    const { batch } = await service.runState();
    if (batch && done(batch)) return structuredClone(batch);
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("the batch did not get there");
}
const ended = (service: HarnessService) => until(service, (b) => b.phase === "ended");
const stored = async () => {
  const store = await RunStore.open(runStore());
  try {
    const [batch] = store.batches(repo);
    return { batch, runs: batch ? store.runs(batch.batchId) : [] };
  } finally {
    store.close();
  }
};

/** A driver whose runs each wait for a `go`, or until they are stopped. */
function held() {
  let gos = 0;
  let wake = () => {};
  const inner = fakeDriver("claude-code", () => ({ costUsd: 0.1, actions: [{ reply: "done" }] }));
  const driver: Driver = async (request) => {
    request.signal?.addEventListener("abort", () => wake());
    while (gos === 0) {
      request.signal?.throwIfAborted();
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
    }
    gos -= 1;
    return inner(request);
  };
  const go = () => {
    gos += 1;
    wake();
  };
  return { driver, go };
}

describe("scenario runs of the server", () => {
  it("shows a plan, starts exactly that one, and keeps the results", async () => {
    let calls = 0;
    const service = serviceWith({
      drivers: {
        "claude-code": fakeDriver("claude-code", ({ prompt }) => {
          calls += 1;
          return { costUsd: 0.1, actions: [{ reply: prompt.includes("release") ? "no" : "done" }] };
        }),
      },
    });
    const reasons: string[] = [];
    service.onChanged((c) => reasons.push(c.reason));
    const plan = await service.runPlan({ ...ALL, runs: 1 });
    expect(plan).toMatchObject({
      vendors: ["claude-code"],
      runs: 2,
      maxCostUsd: 5,
      blocked: [],
      missingKeys: [],
      judge: null,
      estimate: { expected: null, unknown: 2 },
    });
    expect(calls).toBe(0);

    // Another limit, or another scenario text, is another plan.
    const other = { ...ALL, runs: 1, maxCostUsd: 50, id: plan.id };
    await expect(call(service, "runs/start", other)).rejects.toMatchObject({
      code: ErrorCodes.Stale,
    });
    scenario("release", "description: changed\n");
    await expect(
      call(service, "runs/start", { ...ALL, runs: 1, id: plan.id }),
    ).rejects.toMatchObject({ code: ErrorCodes.Stale });
    expect(calls).toBe(0);

    await start(service, { ...ALL, runs: 1 });
    const batch = await ended(service);
    expect(batch).toMatchObject({ runs: 2, ended: 2, costUsd: 0.2 });
    expect(batch.stopped).toBeUndefined();
    expect(batch.scenarios).toMatchObject([
      { scenario: "release", ended: 1, score: 0, failed: [{ fail: 1, runs: 1 }] },
      { scenario: "review", ended: 1, score: 1, failed: [] },
    ]);
    await expect.poll(() => reasons).toEqual(["runs", "runs"]);
    const { batch: kept, runs } = await stored();
    expect(kept).toMatchObject({ batchId: batch.batchId, status: "completed", costUsd: 0.2 });
    expect(runs).toHaveLength(2);
    expect((await service.tests()).batches[0]?.batchId).toBe(batch.batchId);
    // Now there is a history.
    const next = await service.runPlan({ ...ALL, maxCostUsd: 0.3 });
    expect(next.estimate.expected).toBeCloseTo(0.4);
    expect(next.warnings.join()).toContain("above the limit");
  });

  it("stops at the cost limit", async () => {
    const service = serviceWith({
      drivers: {
        "claude-code": fakeDriver("claude-code", () => ({
          costUsd: 0.4,
          actions: [{ reply: "done" }],
        })),
      },
    });
    await start(service, { ...ALL, maxCostUsd: 0.5 });
    const batch = await ended(service);
    expect(batch).toMatchObject({ ended: 4, costUsd: 0.8 });
    expect(batch.stopped).toContain("$0.5");
    expect(batch.scenarios.map((s) => [s.ended, s.skipped])).toEqual([
      [2, 0],
      [0, 2],
    ]);
    expect((await stored()).batch?.status).toBe("partial");
  });

  it("runs one batch at a time, and cancelling keeps the runs that ended", async () => {
    const { driver, go } = held();
    const service = serviceWith({ drivers: { "claude-code": driver } });
    const { batchId } = await start(service);
    await until(service, (b) => b.scenarios[0]?.running === true);
    await expect(start(service)).rejects.toMatchObject({ code: ErrorCodes.Busy });
    expect((await service.runPlan(ALL)).blocked).toEqual(["a batch is running here already"]);
    // Another window has a server of its own.
    const second = serviceWith({ drivers: { "claude-code": driver } });
    await expect(start(second)).rejects.toMatchObject({
      code: ErrorCodes.Busy,
      message: expect.stringContaining("another Daedalyze window"),
    });

    go();
    await until(service, (b) => b.ended === 1 && b.scenarios[0]?.running === true);
    // Stored at once: nothing paid for is lost if the program goes away now.
    expect(await stored()).toMatchObject({
      batch: { status: "partial", stopped: "the program ended before the batch did", runs: 1 },
    });
    await expect(call(service, "runs/cancel", { batchId: "other" })).rejects.toMatchObject({
      code: ErrorCodes.Busy,
    });
    expect((await call<RunBatch>(service, "runs/cancel", { batchId })).phase).toBe("stopping");
    const batch = await ended(service);
    expect(batch).toMatchObject({ stopped: "stopped", costUsd: 0.1 });
    // The run that was cut off is no failure: the one that ended decides.
    expect(batch.scenarios[0]).toMatchObject({ ended: 2, score: 1 });
    const { batch: kept, runs } = await stored();
    expect(kept).toMatchObject({ status: "partial", stopped: "stopped" });
    expect(runs.filter((r) => r.status === "completed")).toHaveLength(1);

    // Free again, for the other window too.
    await start(second);
    await until(second, (b) => b.scenarios[0]?.running === true);
  });

  it("goes on when the page is gone, and tells it when it is back", async () => {
    const { driver, go } = held();
    const service = serviceWith({ drivers: { "claude-code": driver } });
    const server = await serveHttp(service);
    const connect = async () => {
      const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, {
        headers: { authorization: `Bearer ${server.token}` },
      } as unknown as string[]);
      await new Promise((resolve, reject) => {
        ws.onopen = resolve;
        ws.onerror = reject;
      });
      return {
        ws,
        ask: (method: string, params?: unknown) =>
          new Promise<{ result: { batch: RunBatch } }>((resolve) => {
            ws.addEventListener("message", ({ data }) => {
              const message = JSON.parse(String(data));
              if (message.id === 1) resolve(message);
            });
            ws.send(JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }));
          }),
      };
    };
    try {
      const { id } = await service.runPlan(ALL);
      const first = await connect();
      await first.ask("runs/start", { ...ALL, id });
      first.ws.close();
      await until(service, (b) => b.scenarios[0]?.running === true);
      go();
      await until(service, (b) => b.ended === 1);
      const again = await connect();
      const { result } = await again.ask("runs/state");
      expect(result.batch).toMatchObject({ phase: "running", ended: 1, runs: 4 });
      again.ws.close();
    } finally {
      await server.close();
    }
  });

  it("starts a run again that lost its connection, and says so", async () => {
    let calls = 0;
    const inner = fakeDriver("claude-code", () => ({ costUsd: 0.1, actions: [{ reply: "done" }] }));
    const service = serviceWith({
      drivers: {
        "claude-code": async (request) => {
          calls += 1;
          if (calls === 1) throw new Error("connect ECONNRESET 1.2.3.4:443");
          return inner(request);
        },
      },
    });
    await start(service, { scenarios: ["default/release"], runs: 1, maxCostUsd: 1 });
    const batch = await ended(service);
    expect(calls).toBe(2);
    expect(batch.scenarios[0]).toMatchObject({ ended: 1, score: 1 });
    expect(batch.scenarios[0]?.notes).toEqual([
      "started again, the first try ended with: connect ECONNRESET 1.2.3.4:443",
    ]);
  });

  it("names the variable that is missing, never its value, and starts nothing", async () => {
    const asked: string[][] = [];
    const exec: DockerExec = async (args) => {
      asked.push(args);
      return { code: 0, stdout: "29.0.0", stderr: "" };
    };
    const without = serviceWith({ sandbox: { exec, hostEnv: {} } });
    const plan = await without.runPlan(ALL);
    expect(plan.missingKeys).toMatchObject([
      { vendor: "claude-code", variables: expect.arrayContaining(["ANTHROPIC_API_KEY"]) },
    ]);
    await expect(start(without)).rejects.toMatchObject({
      code: ErrorCodes.ConfigError,
      message: expect.stringContaining("ANTHROPIC_API_KEY"),
    });
    expect(asked.every(([command]) => command === "version" || command === "image")).toBe(true);
    const withKey = serviceWith({
      sandbox: { exec, hostEnv: { ANTHROPIC_API_KEY: "sk-secret-value" } },
    });
    const ready = await withKey.runPlan(ALL);
    expect(ready.missingKeys).toEqual([]);
    expect(JSON.stringify(ready)).not.toContain("sk-secret-value");
    const none = serviceWith({
      sandbox: { exec: async () => ({ code: 1, stdout: "", stderr: "" }), hostEnv: {} },
    });
    expect((await none.runPlan(ALL)).blocked.join()).toContain("need Docker");
  });

  it("stops the container of the agent, also when the server is closed", async () => {
    const calls: string[] = [];
    let up = () => {};
    let agent = () => {};
    const running = new Promise<void>((resolve) => {
      up = resolve;
    });
    const exec: DockerExec = async (args) => {
      calls.push(args.slice(0, 2).join(" "));
      if (args[0] === "run" && !args.includes("-d")) {
        up();
        await new Promise<void>((resolve) => {
          agent = resolve;
        });
        return { code: 137, stdout: "", stderr: "" };
      }
      if (args[0] === "kill") agent();
      return { code: 0, stdout: "29.0.0", stderr: "" };
    };
    const service = serviceWith({
      sandbox: { exec, hostEnv: { ANTHROPIC_API_KEY: "k" } },
    });
    await start(service);
    await running;
    await service.close();
    expect(calls.some((c) => c.startsWith("kill dz-run-"))).toBe(true);
    expect(calls.at(-1)).toBe("network rm");
    expect((await service.runState()).batch).toMatchObject({ phase: "ended", stopped: "stopped" });
    expect((await stored()).batch).toMatchObject({ status: "partial", stopped: "stopped" });
    expect(readdirSync(join(tmp, "data")).some((f) => f.endsWith(".lock"))).toBe(true);
  });
});
