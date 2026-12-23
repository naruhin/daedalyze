// @vitest-environment happy-dom
import type {
  LiveEventsParams,
  LiveEventsResult,
  LiveSessionInfo,
  StructureResult,
} from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { App } from "../src/App.tsx";
import { LiveFeed } from "../src/screens/live/feed.ts";
import {
  agentState,
  contextParts,
  type Effect,
  type FeedEvent,
  LiveModel,
  type NodeKey,
  openCalls,
  runsAround,
  shownNodes,
  shownRun,
} from "../src/screens/live/model.ts";
import { BACK_MS, OUT_MS, orbits, Stage } from "../src/screens/live/stage.ts";
import {
  callLine,
  duration,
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
    const all = shownNodes(m, true);
    const used = shownNodes(m, false);
    expect(used.nodes.length).toBeLessThan(all.nodes.length);
    expect(used.hidden).toBe(all.nodes.length - used.nodes.length);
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
    m.fold(log([result("r", "Read", 100, "ok", path)], 6));
    expect(agentState(m, REVIEWER, session(), now).state).toBe("thinking");
    m.fold(
      log(
        [
          result("g", "Agent", 900),
          { type: "agent.returned", agent: "code-reviewer", agentId: "x1", callId: "g" },
        ],
        7,
      ),
    );
    expect(agentState(m, REVIEWER, session(), now)).toEqual({ state: "off", runs: 0 });
    expect(agentState(m, MAIN, session(), now).state).toBe("thinking");
    expect(agentState(m, MAIN, session({ status: "idle" }), now).state).toBe("idle");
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
    fireEvent.click(await screen.findByRole("link", { name: "Live" }));
    const list = await screen.findByRole("list", { name: "Running sessions" });
    expect(within(list).getByText("not started yet")).toBeTruthy();
    fireEvent.click(within(list).getByRole("button", { name: /Fix the login/ }));
    expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: "L1" });

    const feed = await screen.findByRole("list", { name: "Feed, newest first" });
    const lines = within(feed).getAllByRole("button");
    expect(lines.map((l) => l.textContent)).toEqual([
      expect.stringMatching(/^Bash .*failed$/),
      expect.stringMatching(/^Read src\/api\/users\.ts1208801\.0s$/),
      expect.stringMatching(/^Prompt/),
    ]);
    // The canvas has its facts in the list too; choosing one opens its details.
    fireEvent.click(screen.getByRole("radio", { name: "By tokens" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Bash/ }));
    const details = await screen.findByRole("region", { name: "Details of Bash" });
    expect(within(details).getByText("Failed")).toBeTruthy();
    // The top navigation returns to the session followed.
    act(() => useUi.getState().showScreen("rules"));
    expect(screen.getByRole("link", { name: "Live" }).getAttribute("href")).toBe(
      "#/live/claude-code/L1",
    );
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

  it("says when nothing runs and when the session is gone", async () => {
    const fake = fakeTransport({
      "live/list": () => ({ vendors: [VENDOR], sessions: [] }),
      "live/events": () => {
        throw new RpcError(-32002, "not running");
      },
    });
    useUi.getState().showLive();
    renderWith(<App />, fake);
    await screen.findByText("No session is running here");
    act(() => useUi.getState().showLive({ vendor: VENDOR, sessionId: "gone" }));
    await screen.findByText("This session is not running");
  });
});
