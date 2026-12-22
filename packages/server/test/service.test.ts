import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import type { TraceEvent } from "@daedalyze/ir";
import { afterAll, describe, expect, it } from "vitest";
import {
  agentTree,
  contextSamples,
  driftPairs,
  HarnessService,
  serveHttp,
  serveStdio,
} from "../src/index.ts";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "../../..");
const fixtures = join(root, "fixtures");
const tmp = mkdtempSync(join(tmpdir(), "dz-service-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

let copies = 0;
function basic(): string {
  const dir = join(tmp, `basic-${copies++}`);
  cpSync(join(fixtures, "basic/repo"), dir, { recursive: true });
  return dir;
}

const codexEvents = (): (TraceEvent & { index: number })[] => {
  const raw = JSON.parse(
    readFileSync(join(fixtures, "traces/codex/expected/codex.events.json"), "utf8"),
  ) as TraceEvent[] | Record<string, TraceEvent[]>;
  const list = Array.isArray(raw) ? raw : Object.values(raw).flat();
  return list
    .filter((e) => e.sessionId === "019a0000-0000-7000-8000-000000000001")
    .map((e, index) => ({
      ...e,
      // As bindEvents leaves it when the config has the agent.
      refs: e.type === "agent.spawned" ? ["codex:agent:project:reviewer"] : e.refs,
      index,
    }));
};

describe("session views", () => {
  it("links a Codex subagent run to its agent node by parent path and name", () => {
    const tree = agentTree(codexEvents());
    expect(tree.name).toBe("main");
    expect(tree.children).toHaveLength(1);
    expect(tree.children[0]).toMatchObject({
      name: "reviewer",
      nodeId: "codex:agent:project:reviewer",
    });
  });

  it("leaves the context after a compaction unknown when the vendor did not log it", () => {
    const samples = contextSamples(codexEvents());
    const compaction = samples.find((s) => s.compactedFrom !== undefined);
    expect(compaction).toMatchObject({ context: null, compactedFrom: 5000 });
    expect(
      samples.filter((s) => s.compactedFrom === undefined).every((s) => s.context !== null),
    ).toBe(true);
  });
});

describe("caches", () => {
  it("serves the IR of the newest load after reloads that overtake each other", async () => {
    const repo = basic();
    const svc = new HarnessService({ path: repo, store: ":memory:" });
    await svc.ir();
    const agents = join(repo, ".claude", "agents");
    writeFileSync(join(agents, "extra-b.md"), "---\nname: extra-b\ndescription: b\n---\nB\n");
    const pending = svc.ir();
    const first = svc.reload();
    writeFileSync(join(agents, "extra-c.md"), "---\nname: extra-c\ndescription: c\n---\nC\n");
    rmSync(join(agents, "extra-b.md"));
    await Promise.allSettled([pending, first]);
    await svc.reload();
    const names = (await svc.ir()).nodes.filter((n) => n.kind === "agent").map((n) => n.name);
    expect(names).toContain("extra-c");
    expect(names).not.toContain("extra-b");
    await svc.close();
  });

  it("keeps a bounded number of coverage reports", async () => {
    const svc = new HarnessService({ path: basic(), store: ":memory:" });
    for (let n = 1; n <= 10; n++) await svc.coverage({ minSessions: n });
    const cache = (svc as unknown as { coverageCache: { map: Map<string, unknown> } })
      .coverageCache;
    expect(cache.map.size).toBeLessThanOrEqual(4);
    await svc.close();
  });
});

describe("overview and findings", () => {
  it("reports thresholds, drift per vendor pair and disabled components", async () => {
    const repo = basic();
    mkdirSync(join(repo, ".daedalyze"), { recursive: true });
    writeFileSync(
      join(repo, ".daedalyze", "config.yaml"),
      "budgets:\n  always_loaded_tokens: { warn: 1, fail: 1000000 }\n",
    );
    const svc = new HarnessService({ path: repo, store: ":memory:" });
    const list = await svc.contextList();
    const main = list.contexts.find((c) => c.vendor === "claude-code" && c.agent === null);
    expect(main).toMatchObject({ threshold: { warn: 1, fail: 1000000 }, level: "warn" });
    const agent = list.contexts.find((c) => c.vendor === "claude-code" && c.agent !== null);
    expect(agent?.nodeId).toMatch(/^claude-code:agent:/);

    const overview = await svc.overview();
    expect(overview.drift.pairs).toEqual([
      expect.objectContaining({ a: "claude-code", b: "codex" }),
    ]);
    expect(overview.coverage.vendorsWithoutSessions).toEqual(["claude-code", "codex"]);
    const findings = await svc.findings();
    const budget = findings.findings.find((f) => f.code === "budget/always-loaded");
    expect(budget).toMatchObject({ source: "budget", vendor: "claude-code", agent: null });
    const drift = await svc.drift();
    expect(driftPairs(drift)[0]?.diverged).toBe(
      drift.items.filter((i) => i.status === "diverged").length,
    );
    await svc.close();
  });
});

describe("transports under failure", () => {
  it("survives a notification to a client whose pipe broke", async () => {
    const svc = new HarnessService({ path: basic(), store: ":memory:" });
    const input = new PassThrough();
    let writes = 0;
    const output = new Writable({
      write(_chunk, _encoding, done) {
        writes += 1;
        done(new Error("write EPIPE"));
      },
    });
    output.on("error", () => {});
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    serveStdio(svc, input, output);
    await svc.reload();
    await new Promise((done) => setTimeout(done, 50));
    process.off("unhandledRejection", onUnhandled);
    expect(writes).toBeGreaterThan(0);
    expect(unhandled).toEqual([]);
    input.end();
    await svc.close();
  });

  it("gives the browser a per-port cookie that is not the bearer token", async () => {
    const svc = new HarnessService({ path: basic(), store: ":memory:" });
    const server = await serveHttp(svc);
    const auth = await fetch(server.url, { redirect: "manual" });
    const cookie = (auth.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    expect(cookie.startsWith(`dz_session_${server.port}=`)).toBe(true);
    const value = cookie.slice(cookie.indexOf("=") + 1);
    expect(value).not.toBe(server.token);
    const asBearer = await fetch(`http://127.0.0.1:${server.port}/rpc`, {
      method: "POST",
      headers: { authorization: `Bearer ${value}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(asBearer.status).toBe(401);
    await server.close();
    await svc.close();
  });
});
