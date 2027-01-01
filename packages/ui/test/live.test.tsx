// @vitest-environment happy-dom

import type { Hint } from "@daedalyze/server/live-model";
import type {
  LiveEventsParams,
  LiveEventsResult,
  LiveSessionInfo,
  SessionsResult,
  StructureResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import { LiveFeed } from "../src/screens/live/feed.ts";
import { nodeText } from "../src/screens/live/LiveCanvas.tsx";
import { legible } from "../src/screens/live/labels.ts";
import { LOOKS } from "../src/screens/live/looks/index.ts";
import {
  agentState,
  contextParts,
  type Effect,
  type FeedEvent,
  fullness,
  headroomOf,
  isQuiet,
  LiveModel,
  type LiveNode,
  lastFailed,
  type NodeKey,
  openCalls,
  runsAround,
  shownRun,
} from "../src/screens/live/model.ts";
import { marksOf, playTime } from "../src/screens/live/PlayerBar.tsx";
import {
  countAt,
  Player,
  placeAt,
  reelOf,
  speedFor,
  timeAt,
  WAIT_MS,
} from "../src/screens/live/player.ts";
import { BACK_MS, OUT_MS, orbits, Stage } from "../src/screens/live/stage.ts";
import {
  callLine,
  duration,
  hintText,
  repoPath,
  rowText,
  shortPath,
  tintOf,
} from "../src/screens/live/text.ts";
import { useUi } from "../src/store.ts";
import { RpcError } from "../src/transport.ts";
import { fakeTransport, recorded, renderWith, resetUi } from "./fake.tsx";

afterEach(() => {
  cleanup();
  resetUi();
});

const VENDOR = "claude-code";
const MAIN = "a:claude-code:main";
const REVIEWER = "a:claude-code:agent:code-reviewer";
const SKILL = "claude-code:skill:project:security-checklist";
const structure = () => recorded<StructureResult>("structure/get");
const model = () => new LiveModel(structure(), VENDOR);
const T0 = Date.parse("2026-12-20T10:00:00Z");

/** Events a second apart, numbered from `from`. */
function log(steps: Record<string, unknown>[], from = 1): FeedEvent[] {
  return steps.map((step, i) => ({
    seq: from + i,
    event: {
      ts: new Date(T0 + (from + i) * 1000).toISOString(),
      sessionId: "L1",
      agentPath: ["main"],
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      ...step,
    } as unknown as FeedEvent["event"],
  }));
}
const reply = (context: number, output: number, more = {}) => ({
  type: "model.call",
  model: "m",
  inputTokens: 5,
  outputTokens: output,
  cachedTokens: context - 5,
  ...more,
});
const call = (callId: string, tool: string, more = {}) => ({
  type: "tool.call",
  callId,
  tool,
  ...more,
});
const result = (callId: string, tool: string, bytes: number, status = "ok", more = {}) => ({
  type: "tool.result",
  callId,
  tool,
  status,
  resultBytes: bytes,
  ...more,
});
const session = (more: Partial<LiveSessionInfo> = {}): LiveSessionInfo => ({
  vendor: VENDOR,
  sessionId: "L1",
  cwd: "/w/basic",
  running: true,
  status: "busy",
  startedAt: new Date(T0).toISOString(),
  via: "registry",
  started: true,
  ...more,
});

describe("LiveModel", () => {
  it("shows the harness before the first event, unused and loaded apart", () => {
    const m = model();
    expect(m.nodes.get(MAIN)).toMatchObject({ main: true, uses: 0 });
    expect(m.nodes.get(`n:${SKILL}`)).toMatchObject({ kind: "skill", uses: 0 });
    expect(m.nodes.get("n:claude-code:instruction:project:CLAUDE.md")).toMatchObject({
      loaded: true,
      tokens: 152,
    });
    // Another vendor's components are not its harness.
    expect([...m.nodes.keys()].some((k) => k.includes("codex"))).toBe(false);
    const quiet = [...m.nodes.values()].filter(isQuiet).map((n) => n.key);
    expect(quiet).toContain(`n:${SKILL}`);
    expect(quiet).not.toContain(MAIN);
    expect(quiet).not.toContain("n:claude-code:instruction:project:CLAUDE.md");
  });

  it("counts an agent that worked as used, also when no call names it", () => {
    const m = model();
    m.fold(log([reply(9000, 40, { agentPath: ["main", "planner#p1"] })]));
    const planner = [...m.nodes.values()].find((n) => n.label === "planner");
    expect(planner).toMatchObject({ kind: "agent", uses: 0, output: 40 });
    expect(planner && isQuiet(planner)).toBe(false);
    expect(planner && nodeText(planner)).toBe("Subagent · wrote 40 tokens");
  });

  it("estimates a result by its bytes, then takes the growth of the context", () => {
    const m = model();
    m.fold(log([reply(10_000, 100), call("a", "Read"), result("a", "Read", 2300)]));
    const read = m.nodes.get("t:Read");
    expect(m.calls.get("a")).toMatchObject({ status: "ok", tokens: 1000, wrote: 100 });
    expect(read).toMatchObject({ uses: 1, tokens: 1000, estimated: 1000 });
    m.fold(log([reply(11_300, 50)], 4));
    // 11,300 − 10,000 − 100 written before.
    expect(m.calls.get("a")).toMatchObject({ tokens: 1200, measured: true });
    expect(read).toMatchObject({ tokens: 1200, estimated: 0, sent: 1200 });
    // Every further request sends it again.
    m.fold(log([reply(11_350, 10)], 5));
    expect(read?.sent).toBe(2400);
    expect(contextParts(shownRun(m, MAIN, session(), T0))).toEqual([
      { key: "start", label: "First request", tokens: 10_000, exact: true },
      { key: "results", label: "Call results", tokens: 1200, exact: false },
      { key: "replies", label: "Replies", tokens: 150, exact: true },
    ]);
  });

  it("shares the growth of parallel calls by their bytes", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("a", "Read"),
        call("b", "Grep"),
        result("a", "Read", 3000),
        result("b", "Grep", 1000),
        reply(12_100, 10),
      ]),
    );
    expect(m.calls.get("a")?.tokens).toBe(1500);
    expect(m.calls.get("b")?.tokens).toBe(500);
    // The reply's own tokens stand on its first call only.
    expect(m.calls.get("b")?.wrote).toBeUndefined();
  });

  it("gives an image, which has no size in the log, what the texts leave over", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("a", "Read"),
        call("b", "Grep"),
        result("a", "Read", 0),
        result("b", "Grep", 2300),
      ]),
    );
    expect(m.calls.get("a")?.tokens).toBeUndefined();
    m.fold(log([reply(12_600, 10)], 6));
    expect(m.calls.get("b")?.tokens).toBe(1000);
    expect(m.calls.get("a")).toMatchObject({ tokens: 1500, measured: true });
  });

  it("keeps the estimate when a prompt came in between", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("a", "Read"),
        result("a", "Read", 2300),
        { type: "prompt.submitted", bytes: 9000 },
        reply(16_000, 10),
      ]),
    );
    expect(m.calls.get("a")).toMatchObject({ tokens: 1000 });
    expect(m.calls.get("a")?.measured).toBeUndefined();
  });

  it("starts the context over at a compaction", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("a", "Read"),
        result("a", "Read", 2300),
        reply(11_100, 10),
        { type: "context.compacted", tokensBefore: 11_110, tokensAfter: 3000, trigger: "auto" },
      ]),
    );
    const run = shownRun(m, MAIN, session(), T0);
    expect(run).toMatchObject({ context: 3000, base: undefined });
    const sent = m.nodes.get("t:Read")?.sent;
    m.fold(log([reply(4000, 10)], 6));
    // What was compacted away is not sent any more.
    expect(m.nodes.get("t:Read")?.sent).toBe(sent);
    expect(contextParts(run)).toEqual([
      { key: "start", label: "First request", tokens: 4000, exact: true },
    ]);
    expect(m.totals.compactions).toBe(1);
  });

  it("aims a call at the skill, server or agent the log names behind it", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("s", "Skill"),
        { type: "skill.invoked", skill: "security-checklist", callId: "s", refs: [SKILL] },
        call("m", "mcp__tracker__search"),
        { type: "mcp.call", server: "tracker", tool: "search", callId: "m", refs: [] },
        call("g", "Agent"),
        {
          type: "agent.spawned",
          agent: "code-reviewer",
          agentId: "x1",
          callId: "g",
          refs: ["claude-code:agent:project:code-reviewer"],
        },
      ]),
    );
    expect(m.calls.get("s")?.target).toBe(`n:${SKILL}`);
    expect(m.calls.get("m")?.target).toBe("t:mcp:tracker");
    expect(m.calls.get("g")?.target).toBe(REVIEWER);
    // The tools that only stood in for them are gone.
    for (const t of ["t:Skill", "t:Agent", "t:mcp__tracker__search"]) {
      expect(m.nodes.has(t as "t:")).toBe(false);
      expect(m.edges.has(`${MAIN}>${t}`)).toBe(false);
    }
    expect(m.rows.filter((r) => r.call).map((r) => r.node)).toEqual([
      `n:${SKILL}`,
      "t:mcp:tracker",
      REVIEWER,
    ]);
  });

  it("follows subagent runs and tells what an agent does", () => {
    const m = model();
    const path = { agentPath: ["main", "code-reviewer#x1"] };
    m.fold(
      log([
        reply(10_000, 100),
        call("g", "Agent"),
        {
          type: "agent.spawned",
          agent: "code-reviewer",
          agentId: "x1",
          callId: "g",
          refs: ["claude-code:agent:project:code-reviewer"],
        },
        reply(5000, 40, path),
        call("r", "Read", path),
      ]),
    );
    const now = T0 + 6000;
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "calling", runs: 1 });
    expect(agentState(m, MAIN, session(), now)).toEqual({ state: "calling", runs: 1 });
    expect(openCalls(m, session(), now).map((c) => c.id)).toEqual(["g", "r"]);
    expect(m.edges.get(`${REVIEWER}>t:Read`)?.uses).toBe(1);
    const returned = {
      type: "agent.returned",
      agent: "code-reviewer",
      agentId: "x1",
      callId: "g",
    };
    m.fold(log([result("r", "Read", 100, "ok", path)], 6));
    expect(agentState(m, REVIEWER, session(), now).state).toBe("thinking");
    m.fold(log([result("g", "Agent", 900), returned], 7));
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "off", runs: 0 });
    // A line from before its end that is read late changes nothing; new work does.
    m.fold(log([call("late", "Read", path)], 6));
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "off", runs: 0 });
    m.fold(log([call("more", "Read", path)], 20));
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "calling", runs: 1 });
    m.fold(log([result("more", "Read", 100, "ok", path), returned], 21));
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "off", runs: 0 });
    expect(agentState(m, MAIN, session(), now).state).toBe("thinking");
    expect(agentState(m, MAIN, session({ status: "idle" }), now).state).toBe("idle");
    // A status that is not told: only an open call says that it works.
    expect(agentState(m, MAIN, session({ status: "unknown" }), now).state).toBe("idle");
    const open = model();
    open.fold(log([reply(1000, 10), call("o", "Bash")]));
    expect(agentState(open, MAIN, session({ status: "unknown" }), now).state).toBe("calling");
    const waiting = session({ status: "waiting", waitingFor: "permission" });
    expect(agentState(m, MAIN, waiting, now).state).toBe("asking");
    expect(agentState(m, MAIN, session({ running: false }), now).state).toBe("off");
  });

  it("shows runs that no call of their own started, and lets each go when it ends", () => {
    const m = model();
    const at = (id: string) => ["main", `workflow-subagent#${id}`];
    const spawn = (agentId: string) => ({
      type: "agent.spawned",
      agent: "workflow-subagent",
      agentId,
    });
    m.fold(
      log([
        call("w", "Workflow"),
        result("w", "Workflow", 900),
        spawn("1"),
        reply(9000, 10, { agentPath: at("1") }),
        spawn("2"),
        reply(9000, 10, { agentPath: at("2") }),
        call("s", "WebSearch", { agentPath: at("2") }),
      ]),
    );
    const key = "a:claude-code:agent:workflow-subagent";
    const now = T0 + 9000;
    expect(m.nodes.get(key)).toMatchObject({ kind: "agent", uses: 2 });
    expect(m.edges.get(`${MAIN}>${key}`)).toMatchObject({ uses: 2 });
    expect(runsAround(m, key, session(), now).map((r) => r.pending.size)).toEqual([0, 1]);
    m.fold(log([{ ...spawn("1"), type: "agent.returned" }], 8));
    expect(agentState(m, key, session(), now)).toEqual({ state: "calling", runs: 1 });
  });

  it("gives every group of runs a node, a colour and the names of its runs", () => {
    const m = model();
    const start = (agentId: string, name: string, phase: string, from: number, agent = "worker") =>
      log(
        [
          { type: "agent.spawned", agent, agentId },
          reply(9000, 10, { agentPath: ["main", `${agent}#${agentId}`] }),
        ],
        from,
      ).map((e, i) =>
        i === 0 ? { ...e, run: { name, group: { id: `w/${phase}`, name: phase } } } : e,
      );
    m.fold([
      ...start("1", "Cat", "Write", 1),
      ...start("2", "Dog", "Write", 3),
      ...start("3", "Judge", "Vote", 5),
      // An agent of the config stays its component, whatever it works for.
      ...start("4", "Check", "Vote", 7, "code-reviewer"),
    ]);
    const agents = [...m.nodes.values()].filter((n) => n.kind === "agent" && n.tint !== undefined);
    expect(agents.map((n) => [n.label, n.uses, n.tint])).toEqual(
      expect.arrayContaining([
        ["Write", 2, 0],
        ["Vote", 1, 1],
        ["code-reviewer", 1, 2],
      ]),
    );
    expect(agents).toHaveLength(3);
    const write = agents.find((n) => n.label === "Write")?.key as NodeKey;
    expect(runsAround(m, write, session(), T0).map((r) => r.name)).toEqual(["Cat", "Dog"]);
    expect(m.nodes.get(REVIEWER)?.tint).toBe(2);
    expect(new Set([0, 1, 7, 8, 16].map((t) => tintOf(t))).size).toBe(5);
  });

  it("counts failures and denials apart, and lets go of calls without a result", () => {
    const m = model();
    m.fold(
      log([
        reply(10_000, 100),
        call("a", "Bash"),
        result("a", "Bash", 100, "error"),
        call("b", "Bash"),
        result("b", "Bash", 100, "denied"),
        call("c", "Bash"),
        { type: "prompt.submitted", bytes: 10 },
      ]),
    );
    expect(m.nodes.get("t:Bash")).toMatchObject({ uses: 3, errors: 1, denied: 1 });
    expect(m.totals).toMatchObject({ calls: 3, errors: 1, denied: 1 });
    expect(m.calls.get("c")?.status).toBe("lost");
    expect(openCalls(m, session(), T0)).toEqual([]);
    // The result came after all.
    m.fold(log([result("c", "Bash", 100)], 8));
    expect(m.calls.get("c")?.status).toBe("ok");
  });

  it("folds a recorded session of the server without losing a call", () => {
    const events = (
      recorded<{ events: (FeedEvent["event"] & { index: number })[] }>("sessions/events", {
        vendor: VENDOR,
        sessionId: "S1",
      }).events ?? []
    ).map((event) => ({ seq: event.index, event }));
    const m = model();
    m.fold(events);
    expect(m.totals.calls).toBe(events.filter((e) => e.event.type === "tool.call").length);
    for (const c of m.calls.values()) expect(m.nodes.has(c.target)).toBe(true);
    for (const e of m.edges.values()) {
      expect(m.nodes.has(e.from) && m.nodes.has(e.to)).toBe(true);
    }
    for (const r of m.rows) expect(rowText(m, r, "/w/basic")[0]).not.toBe("");
  });
});

describe("Hints", () => {
  const kinds = (m: LiveModel) => m.hints.list.map((h) => `${h.kind}×${h.count}`);
  const FILE = { paths: ["/w/basic/a.ts"], inputDigest: "d1" };
  const read = (id: string, more = {}, bytes = 2300) => [
    call(id, "Read", { ...FILE, ...more }),
    result(id, "Read", bytes),
  ];

  it("tells a file read again from one that changed or was forgotten", () => {
    const m = model();
    m.fold(log([...read("a"), ...read("b")]));
    expect(kinds(m)).toEqual([]);
    m.fold(log(read("c"), 5));
    expect(kinds(m)).toEqual(["reread×3"]);
    expect(m.hints.list[0]).toMatchObject({ path: "/w/basic/a.ts", tokens: 2000 });
    expect(hintText(m, m.hints.list[0] as Hint, "/w/basic")[0]).toBe(
      "Read a.ts: the same part 3 times",
    );
    m.fold(log(read("d"), 7));
    expect(kinds(m)).toEqual(["reread×4"]);

    const quiet = (steps: Record<string, unknown>[]) => {
      const other = model();
      other.fold(log(steps));
      return kinds(other);
    };
    const edit = [call("e", "Edit", FILE), result("e", "Edit", 10)];
    expect(quiet([...read("a"), ...read("b"), ...edit, ...read("c")])).toEqual([]);
    expect(quiet([...read("a"), ...read("b"), ...read("c", {}, 2400)])).toEqual([]);
    expect(quiet([...read("a"), ...read("b"), ...read("c", { inputDigest: "d2" })])).toEqual([]);
    const image = (id: string) => [call(id, "Read", FILE), result(id, "Read", 0)];
    expect(quiet([...image("a"), ...image("b"), ...image("c")])).toEqual([]);
    const cut = { type: "context.compacted", tokensBefore: 9000, tokensAfter: 100 };
    expect(quiet([...read("a"), ...read("b"), cut, ...read("c")])).toEqual([]);
    const sub = { agentPath: ["main", "x#1"] };
    const elsewhere = [
      call("c", "Read", { ...FILE, ...sub }),
      result("c", "Read", 2300, "ok", sub),
    ];
    expect(quiet([...read("a"), ...read("b"), ...elsewhere])).toEqual([]);
  });

  it("notices calls that keep failing, being denied or blocked", () => {
    const m = model();
    const fail = (id: string) => [
      reply(10_000, 10),
      call(id, "Bash", { inputDigest: "same" }),
      result(id, "Bash", 10, "error"),
    ];
    m.fold(log([...fail("a"), ...fail("b"), ...fail("c"), reply(10_100, 10)]));
    expect(kinds(m)).toEqual(["same-failure×3", "stuck×3"]);
    const deny = (id: string) => [call(id, "WebFetch"), result(id, "WebFetch", 10, "denied")];
    m.fold(log([...deny("d"), ...deny("e"), ...deny("f")], 20));
    expect(kinds(m).at(-1)).toBe("denied×3");
    const hook = (decision: string) => ({ type: "hook.fired", rawEvent: "Stop", decision });
    const h = model();
    h.fold(log(["allow", "allow", "allow", "block", "block"].map(hook)));
    expect(kinds(h)).toEqual([]);
    h.fold(log([hook("block")], 9));
    expect(h.hints.list[0]).toMatchObject({ kind: "hook-blocks", count: 3, of: 6 });
  });

  it("notices a result that fills the context, and a context that fills again", () => {
    const m = model();
    m.fold(
      log([
        reply(40_000, 100),
        call("a", "Read", { paths: ["/w/basic/big.md"] }),
        result("a", "Read", 60_000),
        reply(70_100, 100),
      ]),
    );
    expect(m.hints.list[0]).toMatchObject({ kind: "heavy", tokens: 30_000 });
    expect(hintText(m, m.hints.list[0] as Hint, "/w/basic")[0]).toBe(
      "Read big.md took 43% of the context",
    );
    const cut = { type: "context.compacted", tokensBefore: 160_000, tokensAfter: 20_000 };
    m.fold(log([cut, reply(90_000, 10), reply(150_000, 10), cut], 10));
    expect(kinds(m).at(-1)).toBe("refilled×2");
  });
});

describe("Room before a compaction", () => {
  const main = (m: LiveModel) => shownRun(m, MAIN, session(), T0);
  const past = [{ model: "m", tokens: 100_000, compactions: 7 }];

  it("is what is left to where the model was compacted, and for how many requests", () => {
    const m = model();
    expect(headroomOf(m, main(m), past)).toBeUndefined();
    m.fold(log([10, 20, 30].map((k) => reply(k * 1000, 10))));
    expect(headroomOf(m, main(m), past)).toEqual({
      limit: 100_000,
      compactions: 7,
      own: false,
      left: 70_000,
    });
    m.fold(
      log(
        [40, 50, 60].map((k) => reply(k * 1000, 10)),
        5,
      ),
    );
    expect(headroomOf(m, main(m), past)).toMatchObject({ left: 40_000, requests: 4 });
    // The limit of another model says nothing.
    expect(headroomOf(m, main(m), [{ model: "x", tokens: 1, compactions: 1 }])).toBeUndefined();
    m.fold(log([reply(120_000, 10)], 9));
    expect(headroomOf(m, main(m), past)).toMatchObject({ left: 0 });
  });

  it("goes by the compactions of the session itself once there are two", () => {
    const m = model();
    const cut = (tokensBefore: number, trigger = "auto") => ({
      type: "context.compacted",
      tokensBefore,
      tokensAfter: 5000,
      trigger,
    });
    m.fold(log([reply(50_000, 10), cut(60_000), reply(10_000, 10), cut(20_000, "manual")]));
    m.fold(log([reply(10_000, 10)], 5));
    expect(headroomOf(m, main(m), past)).toMatchObject({ own: false, limit: 100_000 });
    expect(headroomOf(m, main(m), [])).toBeUndefined();
    m.fold(log([cut(62_000), reply(10_000, 10)], 6));
    expect(headroomOf(m, main(m), past)).toMatchObject({ own: true, limit: 60_000, left: 50_000 });
  });

  it("is told as a share for the weather: nothing while nobody knows the limit", () => {
    const m = model();
    const full = (limits: typeof past) => fullness(m, session(), T0, limits);
    expect(full(past)).toBe(0);
    m.fold(log([reply(80_000, 10)]));
    expect(full([])).toBe(0);
    expect(full(past)).toBeCloseTo(0.8);
    m.fold(log([reply(130_000, 10)], 5));
    expect(full(past)).toBe(1);
  });
});

describe("Components whose last call failed", () => {
  const fail = (id: string, status: string) => ({ ...result(id, "Bash", 10), status });

  it("are those until a later call succeeds", () => {
    const m = model();
    m.fold(log([call("a", "Bash"), fail("a", "error"), call("b", "Read"), result("b", "Read", 9)]));
    const [key] = [...lastFailed(m).keys()];
    expect([...lastFailed(m).values()]).toEqual(["a"]);
    expect(m.nodes.get(key as NodeKey)?.label).toBe("Bash");
    // The next call runs: nobody knows yet.
    m.fold(log([call("c", "Bash")], 10));
    expect(lastFailed(m).size).toBe(1);
    m.fold(log([fail("c", "error")], 20));
    expect([...lastFailed(m).values()]).toEqual(["c"]);
    m.fold(log([call("d", "Bash"), result("d", "Bash", 9)], 30));
    expect(lastFailed(m).size).toBe(0);
  });
});

describe("Stage", () => {
  const made = () => {
    const m = model();
    return { m, effects: m.fold(log([call("a", "Read"), result("a", "Read", 5000)])) };
  };

  it("brings a result back only after its call has arrived", () => {
    const { effects } = made();
    const stage = new Stage();
    stage.play(effects, 0, () => "≈2,174");
    expect(stage.at(10).map((a) => a.kind)).toEqual(["out"]);
    expect(stage.reached("t:Read", 10)).toBe(false);
    const later = stage.at(OUT_MS + 5).map((a) => a.kind);
    expect(later).toContain("back");
    expect(later).toContain("words");
    expect(stage.reached("t:Read", OUT_MS + 5)).toBe(true);
    stage.at(OUT_MS + BACK_MS * 4);
    expect(stage.busy).toBe(false);
  });

  it("stands every run of an agent on a place of its own", () => {
    for (const runs of [2, 16, 21, 45]) {
      const places = orbits(runs).map(({ ring, turn }) => `${ring}:${turn.toFixed(4)}`);
      expect(new Set(places).size).toBe(runs);
    }
    expect(Math.max(...orbits(45).map((o) => o.ring))).toBe(2);
  });

  it("lets labels give way that would lie on a more important one", () => {
    const at = (id: string, x: number, rank: number) => ({ id, x, y: 0, w: 40, h: 13, rank });
    const kept = legible([at("small", 10, 0.2), at("agent", 0, 1), at("far", 60, 0)]);
    expect(kept.map((l) => l.id)).toEqual(["agent", "far"]);
  });

  it("gives failures and denials a shape of their own", () => {
    const m = model();
    const stage = new Stage();
    const effects: Effect[] = m.fold(
      log([
        call("a", "Bash"),
        result("a", "Bash", 10, "error"),
        call("b", "Edit"),
        result("b", "Edit", 10, "denied"),
      ]),
    );
    stage.play(effects, 0, () => "");
    const kinds = stage.at(OUT_MS + 400).map((a) => a.kind);
    expect(kinds).toContain("shatter");
    expect(kinds).toContain("barred");
  });

  it("keeps a node lit that has worked before, and drops a flood", () => {
    const { effects } = made();
    const stage = new Stage();
    stage.play(
      effects,
      0,
      () => "",
      () => false,
    );
    expect(stage.reached("t:Read", 1)).toBe(true);
    for (let i = 0; i < 100; i++) stage.play(effects, 1, () => "");
    expect(stage.at(100_000).length).toBe(0);
    for (let i = 0; i < 100; i++) stage.play(effects, 200_000, () => "");
    expect(stage.at(230_000).length).toBeLessThanOrEqual(90);
  });
});

describe("LiveFeed", () => {
  const batch = (events: FeedEvent[], more: Partial<LiveEventsResult> = {}): LiveEventsResult => ({
    session: session(),
    cursor: `c${events.at(-1)?.seq ?? 0}`,
    reset: false,
    events,
    more: false,
    ...more,
  });
  const feedOf = (request: (params: LiveEventsParams) => Promise<LiveEventsResult>) =>
    new LiveFeed(
      {
        request: (_method: string, params: unknown) => request(params as LiveEventsParams),
      } as never,
      { vendor: VENDOR, sessionId: "L1" },
      structure(),
    );

  it("plays only what happens after attaching", () => {
    const feed = feedOf(() => Promise.reject(new Error("unused")));
    const seen: number[] = [];
    feed.onEffects((e) => seen.push(e.length));
    feed.take(batch(log([call("a", "Read")]), { reset: true, more: true }));
    feed.take(batch(log([result("a", "Read", 10)], 2)));
    feed.take(batch(log([call("b", "Grep")], 3)));
    expect(seen).toEqual([0, 0, 1]);
    expect(feed.phase).toBe("following");
  });

  it("folds again when an earlier event changes, and plays only what is new", () => {
    const feed = feedOf(() => Promise.reject(new Error("unused")));
    const effects: string[] = [];
    feed.take(batch(log([call("a", "Read"), call("h", "Bash")]), { reset: true }));
    feed.onEffects((list) => effects.push(...list.map((e) => e.type)));
    const again = log([call("h", "Bash")], 2);
    feed.take(batch([...again, ...log([result("a", "Read", 10)], 3)]));
    expect(feed.model.totals.calls).toBe(2);
    expect(feed.model.calls.get("a")?.status).toBe("ok");
    expect(effects).toEqual(["result"]);
  });

  it("folds a history in several answers in the order of time", () => {
    const reads = (from: number) =>
      log(
        [
          call(`r${from}`, "Read", { paths: ["/w/basic/a.ts"], inputDigest: "d" }),
          result(`r${from}`, "Read", 2300),
        ],
        from,
      );
    // The subagent edits the file between the reads of the main agent, but its log comes last.
    const sub = { agentPath: ["main", "x#1"] };
    const edit = log(
      [call("e", "Edit", { paths: ["/w/basic/a.ts"], ...sub }), result("e", "Edit", 10, "ok", sub)],
      5,
    );
    const feed = feedOf(() => Promise.reject(new Error("unused")));
    feed.take(batch([...reads(1), ...reads(3), ...reads(7)], { reset: true, more: true }));
    expect(feed.model.hints.list.map((h) => h.kind)).toEqual(["reread"]);
    feed.take(batch(edit));
    expect(feed.model.hints.list).toEqual([]);
  });

  it("does not play history that comes again in several answers", () => {
    const feed = feedOf(() => Promise.reject(new Error("unused")));
    feed.take(batch(log([call("a", "Read")]), { reset: true }));
    const seen: number[] = [];
    feed.onEffects((e) => seen.push(e.length));
    feed.take(batch(log([call("a", "Read")]), { reset: true, more: true }));
    feed.take(batch(log([call("b", "Read")], 2), { more: true }));
    feed.take(batch(log([call("c", "Read")], 3)));
    feed.take(batch(log([call("d", "Read")], 4)));
    expect(seen).toEqual([0, 0, 0, 1]);
  });

  it("asks for commands from the start, and forgets them when they are switched off", async () => {
    const asked: LiveEventsParams[] = [];
    const feed = feedOf(async (params) => {
      asked.push(params);
      const [event] = log([call("a", "Bash")]) as [FeedEvent];
      return batch([params.texts ? { ...event, text: "git status" } : event], {
        reset: true,
        session: session({ running: false }),
      });
    });
    const { signal } = new AbortController();
    await feed.run(signal);
    expect(feed.model.calls.get("a")?.text).toBeUndefined();
    feed.setTexts(true);
    await feed.run(signal);
    expect(feed.model.calls.get("a")?.text).toBe("git status");
    feed.setTexts(false);
    // At once, before the server answers.
    expect(feed.model.calls.get("a")?.text).toBeUndefined();
    await feed.run(signal);
    expect(asked.map((p) => [p.cursor, p.texts])).toEqual([
      [undefined, undefined],
      [undefined, true],
      [undefined, undefined],
    ]);
  });

  it("asks with the cursor, tries again after a failure and stops at the end", async () => {
    const asked: LiveEventsParams[] = [];
    const feed = feedOf(async (params) => {
      asked.push(params);
      if (asked.length === 1) return batch(log([call("a", "Read")]), { reset: true });
      if (asked.length === 2) throw new Error("socket closed");
      return batch([], { session: session({ running: false }) });
    });
    await feed.run(new AbortController().signal);
    expect(asked.map((p) => [p.cursor, !!p.waitMs])).toEqual([
      [undefined, false],
      ["c1", true],
      ["c1", true],
    ]);
    expect(feed.phase).toBe("ended");
    expect(feed.error).toBeUndefined();
  });

  it("tells a session that never ran from one that ended", async () => {
    const missing = () => Promise.reject(new RpcError(-32002, "not running"));
    const gone = feedOf(missing);
    await gone.run(new AbortController().signal);
    expect(gone.phase).toBe("gone");
    const ended = feedOf(missing);
    ended.take(batch(log([call("a", "Read")]), { reset: true }));
    await ended.run(new AbortController().signal);
    expect(ended.phase).toBe("ended");
    expect(ended.session?.running).toBe(false);
  });
});

describe("Player", () => {
  afterEach(() => vi.useRealTimers());

  /** One event at each second given. */
  const at = (steps: [number, Record<string, unknown>][]): FeedEvent[] =>
    steps.map(([s, step], i) => {
      const [item] = log([step], i + 1) as [FeedEvent];
      const ts = new Date(T0 + s * 1000).toISOString();
      return { ...item, event: { ...item.event, ts } as FeedEvent["event"] };
    });
  const story = at([
    [0, { type: "prompt.submitted", bytes: 10 }],
    [1, reply(10_000, 100)],
    [1, call("a", "Read")],
    [2, result("a", "Read", 2300)],
    // The user was away for an hour.
    [3602, { type: "prompt.submitted", bytes: 10 }],
    [3603, call("b", "Bash")],
    [3604, result("b", "Bash", 10, "error")],
  ]);
  const made = (running: boolean) => {
    const feed = new LiveFeed(
      { request: () => Promise.reject(new Error("unused")) } as never,
      { vendor: VENDOR, sessionId: "L1" },
      structure(),
    );
    const take = (events: FeedEvent[], more: Partial<LiveEventsResult> = {}) =>
      feed.take({
        session: session({ running }),
        cursor: "c",
        reset: false,
        events,
        more: false,
        ...more,
      });
    const player = new Player(feed);
    const seen: [string[], boolean][] = [];
    player.onEffects((e, jump) => seen.push([e.map((x) => x.type), !!jump]));
    const stop = player.connect();
    return { feed, take, player, seen, stop };
  };

  it("cuts long waits short and keeps the time of the log", () => {
    const reel = reelOf([...story].reverse());
    expect(reel.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(reel.places).toEqual([0, 1000, 1000, 2000, 2000 + WAIT_MS, 6000, 7000]);
    expect(reel.moments.map((m) => [m.at, m.kind])).toEqual([
      [0, "prompt"],
      [5000, "prompt"],
      [7000, "error"],
    ]);
    expect([countAt(reel, 0), countAt(reel, 1000), countAt(reel, 9000)]).toEqual([1, 3, 7]);
    // Half of the wait on the bar is half an hour of the clock.
    expect(timeAt(reel, 3500)).toBe(T0 + 1802_000);
    expect(placeAt(reel, T0 + 1802_000)).toBe(3500);
    const hinted = reelOf(story, [new Date(T0 + 1802_000).toISOString()]);
    expect(hinted.moments[1]).toEqual({ at: 3500, kind: "hint" });
    expect(timeAt(reelOf([]), 5)).toBe(0);
    expect([60_000, 1_000_000, 1e9].map(speedFor)).toEqual([1, 10, 100]);
  });

  it("plays a past session from its start and stops at its end", () => {
    vi.useFakeTimers();
    const { take, player, seen, stop } = made(false);
    take(story, { reset: true });
    expect(player).toMatchObject({ playing: true, edge: false, place: 0, speed: 1 });
    expect(player.model.totals.calls).toBe(0);
    vi.advanceTimersByTime(1100);
    expect(player.model.totals.calls).toBe(1);
    expect(player.session).toMatchObject({ running: true, status: "busy" });
    vi.advanceTimersByTime(1500);
    // The next thing is a prompt: it waited for the user.
    expect(player.session?.status).toBe("idle");
    vi.advanceTimersByTime(10_000);
    expect(player).toMatchObject({ playing: false, place: 7000 });
    expect(player.session?.running).toBe(false);
    expect(player.model.totals).toMatchObject({ calls: 2, errors: 1 });
    expect(seen.flatMap(([types]) => types)).toEqual([
      "reply",
      "call",
      "result",
      "prompt",
      "call",
      "result",
    ]);
    player.play();
    expect(player).toMatchObject({ playing: true, place: 0 });
    stop();
    vi.advanceTimersByTime(5000);
    expect(player.place).toBe(0);
  });

  it("shows any moment as it stood, without playing what led to it", () => {
    vi.useFakeTimers();
    const { take, player, seen } = made(false);
    take(story, { reset: true });
    player.pause();
    seen.length = 0;
    player.seek(6500);
    expect(player.model.totals).toMatchObject({ calls: 2, errors: 0 });
    player.seek(500);
    expect(player.model.totals.calls).toBe(0);
    expect(seen).toEqual([
      [[], true],
      [[], true],
    ]);
    expect(player.frozen).toBe(true);
    player.jump(1);
    expect(player.place).toBe(5000);
    player.jump(1);
    expect(player.place).toBe(7000);
    player.jump(-1);
    player.jump(-1);
    expect(player.place).toBe(0);
  });

  it("leaves a running session, misses nothing meanwhile and comes back", () => {
    vi.useFakeTimers();
    const { feed, take, player, seen } = made(true);
    take(story.slice(0, 4), { reset: true });
    expect(player.edge).toBe(true);
    expect(player.model).toBe(feed.model);
    player.pause();
    expect(player).toMatchObject({ edge: false, place: 2000 });
    take(story.slice(4));
    expect(feed.model.totals.calls).toBe(2);
    expect(player.model.totals.calls).toBe(1);
    expect(player.place).toBe(2000);
    seen.length = 0;
    player.setSpeed(10);
    player.play();
    vi.advanceTimersByTime(1000);
    // It has caught up with what runs now.
    expect(player).toMatchObject({ edge: true, playing: false });
    expect(player.model).toBe(feed.model);
    take(log([call("c", "Grep")], 8));
    expect(seen.at(-1)).toEqual([["call"], false]);
  });

  it("keeps the moment when the history is sent again with commands", () => {
    vi.useFakeTimers();
    const { take, player } = made(false);
    take(story, { reset: true });
    player.pause();
    player.seek(6500);
    const texts = story.map((e) => (e.seq === 6 ? { ...e, text: "pnpm test" } : e));
    take(texts.slice(0, 3), { reset: true, more: true });
    expect(player.place).toBe(6500);
    take(texts.slice(3));
    expect(player.place).toBe(6500);
    expect(player.model.calls.get("b")?.text).toBe("pnpm test");
    expect(player.playing).toBe(false);
  });

  it("marks the worst of several moments at one place", () => {
    const reel = {
      ...reelOf([]),
      length: 1600,
      moments: [
        { at: 0, kind: "prompt" as const },
        { at: 801, kind: "error" as const },
        { at: 802, kind: "denied" as const },
      ],
    };
    expect(marksOf(reel)).toEqual([
      { at: 0, kind: "prompt" },
      { at: 0.5, kind: "error" },
    ]);
    expect([0, 61_000, 3_723_000].map(playTime)).toEqual(["0:00", "1:01", "1:02:03"]);
  });
});

describe("Live texts", () => {
  it("writes durations and paths", () => {
    expect([400, 12_300, 245_000, 7_800_000].map(duration)).toEqual([
      "0.4s",
      "12s",
      "4m 05s",
      "2h 10m",
    ]);
    expect(repoPath("C:\\w\\Basic\\src\\a.ts", "c:/w/basic")).toBe("src/a.ts");
    expect(repoPath("/elsewhere/a.ts", "/w/basic")).toBe("/elsewhere/a.ts");
    expect(shortPath("packages/ui/src/screens/live/index.tsx")).toBe(
      "…/src/screens/live/index.tsx",
    );
    expect(shortPath("a.ts")).toBe("a.ts");
  });
});

describe("Commands of calls", () => {
  it("follow the path or the component of the call, cut to a line", () => {
    const m = model();
    const withText = (events: FeedEvent[], text: string) => events.map((e) => ({ ...e, text }));
    m.fold([
      ...log([call("a", "Bash")]),
      ...withText(log([call("b", "Grep", { paths: ["/w/basic/src"] })], 2), "TODO"),
      ...withText(log([call("c", "Bash")], 3), "x".repeat(300)),
    ]);
    const lines = [...m.calls.values()].map((c) => callLine(m, c, "/w/basic"));
    expect(lines.slice(0, 2)).toEqual(["Bash", "Grep src TODO"]);
    expect(lines[2]).toMatch(/^Bash x+…$/);
    expect(lines[2]).toHaveLength(90);
  });
});

describe("Live screen", () => {
  const events = log([
    { type: "prompt.submitted", bytes: 10 },
    reply(10_000, 120),
    call("a", "Read", { paths: ["/w/basic/src/api/users.ts"] }),
    result("a", "Read", 2300),
    reply(11_000, 80),
    call("b", "Bash"),
    result("b", "Bash", 100, "error"),
  ]);
  /** Answers with the events once, then waits like the server until the call is dropped. */
  const transport = (sessions: LiveSessionInfo[]) => {
    const state = { sessions };
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [{ model: "m", tokens: 100_000, compactions: 7 }] }),
      "live/list": () => ({ vendors: [VENDOR], sessions: state.sessions }),
      "live/events": (p) => {
        const params = p as LiveEventsParams;
        if (params.cursor) return new Promise(() => {});
        const texts = events.map((e) =>
          params.texts && e.event.type === "tool.call" && e.event.tool === "Bash"
            ? { ...e, text: "pnpm test" }
            : e,
        );
        return { session: session(), cursor: "c", reset: true, events: texts, more: false };
      },
    });
    return { fake, state };
  };

  it("lists the running sessions and follows one", async () => {
    const { fake } = transport([
      session({ name: "Fix the login" }),
      session({ sessionId: "L2-not-started", started: false, status: "idle" }),
    ]);
    renderWith(<App />, fake);
    fireEvent.click(await screen.findByRole("link", { name: "Sessions" }));
    fireEvent.click(await screen.findByRole("link", { name: "Live" }));
    const list = await screen.findByRole("list", { name: "Running sessions" });
    expect(within(list).getByText("not started yet")).toBeTruthy();
    fireEvent.click(within(list).getByRole("link", { name: /Fix the login/ }));
    expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: "L1" });

    const feed = await screen.findByRole("list", { name: "Feed, newest first" });
    const lines = within(feed).getAllByRole("button");
    expect(lines.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Bash .*failed$/),
      expect.stringMatching(/^Read src\/api\/users\.ts1208801\.0s$/),
      expect.stringMatching(/^Prompt/),
    ]);
    const context = screen.getByRole("region", { name: "Context of Main agent" });
    expect(context.textContent).toContain(
      "≈89k left before a compaction, usual at 100k (of 7; some come earlier)",
    );
    // The canvas has its facts in the list too; choosing one opens its details.
    fireEvent.click(screen.getByRole("radio", { name: "By tokens" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Bash/ }));
    const details = await screen.findByRole("region", { name: "Details of Bash" });
    expect(within(details).getByText("Failed")).toBeTruthy();
    // The top navigation returns to the session followed.
    act(() => useUi.getState().showScreen("rules"));
    fireEvent.click(screen.getByRole("link", { name: "Sessions" }));
    expect(screen.getByRole("link", { name: "Live" }).getAttribute("href")).toBe(
      "#/live/claude-code/L1",
    );
  });

  it("says that a session needs a permission, and for which call", async () => {
    const waiting = session({ name: "Ship it", status: "waiting", waitingFor: "permission" });
    const open = log([reply(10_000, 120), call("a", "Bash")]);
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: [VENDOR], sessions: [waiting] }),
      "live/events": (p) =>
        (p as LiveEventsParams).cursor
          ? new Promise(() => {})
          : { session: waiting, cursor: "c", reset: true, events: open, more: false },
    });
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
    fireEvent.click(await screen.findByRole("link", { name: /Ship it.*needs your permission/ }));
    await screen.findByText("Needs your permission: Bash", { selector: ".lv-state" });
  });

  it("says what the vendor does not tell instead of showing nothing", async () => {
    const quiet = session({ name: "Ship it", untold: ["waits", "hooks"] });
    const open = log([reply(10_000, 120), call("a", "Bash")]);
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: [VENDOR], sessions: [quiet] }),
      "live/events": (p) =>
        (p as LiveEventsParams).cursor
          ? new Promise(() => {})
          : { session: quiet, cursor: "c", reset: true, events: open, more: false },
    });
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
    fireEvent.click(await screen.findByRole("link", { name: /Ship it.*working or asking you/ }));
    await screen.findByText("Running Bash, or asking you about it");
    expect(screen.getByText(/does not log hook runs/)).toBeTruthy();
    const hook = { kind: "hook", uses: 0, loaded: false } as unknown as LiveNode;
    expect(nodeText(hook, quiet)).toContain("its runs are not logged");
    expect(nodeText(hook, session())).toContain("not used in this session");
    expect(nodeText({ ...hook, uses: 2 }, quiet)).toContain("2 uses");
  });

  it("shows commands only after they are switched on, and remembers it", async () => {
    const { fake } = transport([session()]);
    const asked = () =>
      fake.requests
        .filter((r) => r.method === "live/events")
        .map((r) => (r.params as LiveEventsParams).texts);
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "L1" }));
    renderWith(<App />, fake);
    const show = await screen.findByRole("button", { name: "Show commands" });
    await screen.findByRole("list", { name: "Feed, newest first" });
    expect(screen.queryByText(/pnpm test/)).toBeNull();
    expect(asked()).not.toContain(true);
    fireEvent.click(show);
    await screen.findByText(/pnpm test/);
    expect(localStorage.getItem("daedalyze.live.commands")).toBe("on");
    fireEvent.click(screen.getByRole("button", { name: "Hide commands" }));
    await waitFor(() => expect(screen.queryByText(/pnpm test/)).toBeNull());
    await waitFor(() => expect(asked().at(-1)).toBeUndefined());
    expect(localStorage.getItem("daedalyze.live.commands")).toBe("off");
  });

  it("changes the look of the graph, and remembers it", async () => {
    const { fake } = transport([session()]);
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "L1" }));
    renderWith(<App />, fake);
    fireEvent.keyDown(await screen.findByRole("button", { name: "Look: Blocks" }), {
      key: "Enter",
    });
    const looks = await screen.findAllByRole("menuitemradio");
    expect(looks.map((n) => n.textContent?.replace("✓", ""))).toEqual(LOOKS.map((l) => l.label));
    expect(looks.filter((l) => l.getAttribute("aria-checked") === "true")).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Neon" }));
    expect(await screen.findByRole("button", { name: "Look: Neon" })).toBeTruthy();
    expect(localStorage.getItem("daedalyze.live.look")).toBe("neon");
    screen.getByText(/a still link = no call now/);
  });

  it("shows as much of the harness as was chosen, and remembers it", async () => {
    const { fake } = transport([session()]);
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "L1" }));
    renderWith(<App />, fake);
    const levels = await screen.findByRole("radiogroup", { name: "Show" });
    const count = (name: RegExp) =>
      Number(within(levels).getByRole("radio", { name }).textContent?.match(/\d+$/)?.[0]);
    expect(within(levels).getByRole("radio", { checked: true }).textContent).toMatch(/^In use/);
    // Every step to the right hides more, and says how many are left before it is chosen.
    const counts = [/^Everything/, /^In use/, /^Used a lot/, /^Main only/].map(count);
    expect([...counts].sort((x, y) => y - x)).toEqual(counts);
    expect(counts[0]).toBeGreaterThan(counts[1] as number);
    fireEvent.click(within(levels).getByRole("radio", { name: /^Used a lot/ }));
    expect(localStorage.getItem("daedalyze.live.level")).toBe("often");
  });

  it("finds a component by name, takes it off the graph and brings it back", async () => {
    const { fake } = transport([session()]);
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "L1" }));
    renderWith(<App />, fake);
    const field = await screen.findByRole("combobox", { name: "Find a component" });
    fireEvent.change(field, { target: { value: "no such thing" } });
    screen.getByText("No component has this name");
    fireEvent.change(field, { target: { value: "bas" } });
    const found = screen.getByRole("listbox", { name: "Components found" });
    expect(within(found).getByRole("option", { selected: true }).textContent).toMatch(/^Bash/);
    fireEvent.keyDown(field, { key: "Enter" });
    const details = await screen.findByRole("region", { name: "Details of Bash" });
    const used = () => screen.getByRole("radio", { name: /^In use/ }).textContent;
    const before = used();
    fireEvent.click(within(details).getByRole("button", { name: "Hide on the graph" }));
    expect(screen.queryByRole("region", { name: "Details of Bash" })).toBeNull();
    expect(used()).not.toBe(before);
    fireEvent.click(screen.getByRole("button", { name: "Bring back 1" }));
    expect(used()).toBe(before);
  });

  it("says in the graph that a session waits, and shows where", async () => {
    const waiting = session({ status: "waiting", waitingFor: "permission" });
    const open = log([reply(10_000, 120), call("a", "Bash")]);
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: [VENDOR], sessions: [waiting] }),
      "live/events": (p) =>
        (p as LiveEventsParams).cursor
          ? new Promise(() => {})
          : { session: waiting, cursor: "c", reset: true, events: open, more: false },
    });
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "L1" }));
    renderWith(<App />, fake);
    const list = await screen.findByRole("list", { name: "Needs you" });
    fireEvent.click(within(list).getByRole("button", { name: "Needs your permission: Bash" }));
    await screen.findByRole("region", { name: "Details of Bash" });
  });

  it("waits for a new session and follows it without a history entry", async () => {
    const old = session({ sessionId: "old" });
    const { fake, state } = transport([old]);
    useUi.getState().showLive("new");
    const before = useUi.getState().history.length;
    renderWith(<App />, fake);
    await screen.findByRole("heading", { name: "Waiting for a new session" });
    await waitFor(() => expect(fake.requests.some((r) => r.method === "live/list")).toBe(true));
    expect(useUi.getState().live).toBe("new");
    state.sessions = [session(), old];
    await waitFor(
      () => expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: "L1" }),
      { timeout: 4000 },
    );
    expect(useUi.getState().history).toHaveLength(before);
  });

  it("takes a session started since the given moment, though it was there first", async () => {
    const old = session({ sessionId: "old", startedAt: "2026-12-20T10:00:00.000Z" });
    const { fake } = transport([session({ startedAt: "2026-12-20T12:00:01.000Z" }), old]);
    const since = Date.parse("2026-12-20T12:00:00.000Z");
    useUi.getState().restore({ route: "live", live: "new", since });
    renderWith(<App />, fake);
    await waitFor(() => expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: "L1" }));
  });

  it("says when nothing runs and when the session is gone", async () => {
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [{ model: "m", tokens: 100_000, compactions: 7 }] }),
      "live/list": () => ({ vendors: [VENDOR], sessions: [] }),
      "live/events": () => {
        throw new RpcError(-32002, "not running");
      },
    });
    useUi.getState().showLive();
    renderWith(<App />, fake);
    await screen.findByText("No session is running here");
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "gone" }));
    await screen.findByText("This session was not found");
  });

  it("plays a session that has ended, from its page or the list", async () => {
    const asked: LiveEventsParams[] = [];
    const item = recorded<SessionsResult>("sessions/list").sessions[0];
    const ref = { vendor: item?.vendor ?? "", sessionId: item?.sessionId ?? "" };
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [{ model: "m", tokens: 100_000, compactions: 7 }] }),
      "live/list": () => ({ vendors: [VENDOR], sessions: [] }),
      "live/events": (p) => {
        asked.push(p as LiveEventsParams);
        const ended = session({ ...ref, running: false, status: "unknown", via: "log" });
        return { session: ended, cursor: "c", reset: true, events, more: false };
      },
    });
    useUi.getState().showLive();
    renderWith(<App />, fake);
    const list = await screen.findByRole("region", { name: "Replay a session" });
    fireEvent.click(within(list).getAllByRole("link")[0] as HTMLElement);
    expect(useUi.getState().live).toEqual(ref);
    await screen.findByText("Sessions · replay");
    expect(asked[0]).toMatchObject({ ...ref, past: true });

    const bar = await screen.findByRole("region", { name: "Playback" });
    expect(within(bar).queryByRole("button", { name: "Live" })).toBeNull();
    fireEvent.click(within(bar).getByRole("button", { name: "Pause" }));
    await within(bar).findByRole("button", { name: "Play" });
    // To the end by the slider: the failure is there, and it can start again.
    fireEvent.change(within(bar).getByRole("slider"), { target: { value: "6000" } });
    await within(bar).findByRole("button", { name: "Play again" });
    const feed = screen.getByRole("list", { name: "Feed, newest first" });
    expect(within(feed).getAllByRole("button")).toHaveLength(3);
    fireEvent.change(within(bar).getByRole("slider"), { target: { value: "0" } });
    await waitFor(() => expect(within(feed).getAllByRole("button")).toHaveLength(1));

    fireEvent.click(screen.getByRole("link", { name: "Session page" }));
    fireEvent.click(await screen.findByRole("link", { name: "Replay" }));
    expect(useUi.getState().route).toBe("live");
  });
});
