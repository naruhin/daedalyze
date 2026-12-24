// @vitest-environment happy-dom
/** What the graph of a session shows, what is found on it, what alarms, and what a page around it sends. */
import type { LiveSessionInfo, StructureResult } from "@daedalyze/server/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { kindLabel } from "../src/labels.ts";
import { alertsOf, usualTime } from "../src/screens/live/alerts.ts";
import { find, LEVELS, storeDetail, storedDetail, visible } from "../src/screens/live/detail.ts";
import { type FeedEvent, LiveModel, type NodeKey } from "../src/screens/live/model.ts";
import { groupsOf, placed, STEP, type Work, worksOf } from "../src/screens/live/works.ts";
import { recorded } from "./fake.tsx";

const VENDOR = "claude-code";
const MAIN = "a:claude-code:main";
const SKILL: NodeKey = "n:claude-code:skill:project:security-checklist";
const RULES: NodeKey = "n:claude-code:instruction:project:CLAUDE.md";
const T0 = Date.parse("2026-12-20T10:00:00Z");
const ID = "caef0bcf-cacc-4c61-a579-c59dcc5ec131";

const log = (steps: Record<string, unknown>[]): FeedEvent[] =>
  steps.map((step, i) => ({
    seq: i + 1,
    event: {
      ts: new Date(T0 + (i + 1) * 1000).toISOString(),
      sessionId: ID,
      agentPath: ["main"],
      vendor: VENDOR,
      origin: "observed",
      refs: [],
      ...step,
    } as unknown as FeedEvent["event"],
  }));
const call = (callId: string, tool: string, more = {}) => ({
  type: "tool.call",
  callId,
  tool,
  ...more,
});
const result = (callId: string, tool: string, bytes = 100, more = {}) => ({
  type: "tool.result",
  callId,
  tool,
  status: "ok",
  resultBytes: bytes,
  ...more,
});
const played = (steps: Record<string, unknown>[]) => {
  const m = new LiveModel(recorded<StructureResult>("structure/get"), VENDOR);
  m.fold(log(steps));
  return m;
};
const session = (more: Partial<LiveSessionInfo> = {}): LiveSessionInfo => ({
  vendor: VENDOR,
  sessionId: ID,
  cwd: "/w/basic",
  running: true,
  status: "busy",
  startedAt: new Date(T0).toISOString(),
  via: "registry",
  started: true,
  ...more,
});
const none = new Set<string>();

describe("The detail of the graph", () => {
  // Read did the work, Glob next to nothing.
  const busy = () =>
    played([
      ...["a", "b", "c"].flatMap((id) => [call(id, "Read"), result(id, "Read", 90_000)]),
      call("g", "Glob"),
      result("g", "Glob", 10),
    ]);

  it("hides more with every step", () => {
    const m = busy();
    const sizes = LEVELS.map((l) => visible(m, { level: l.value, off: none }).size);
    expect(sizes[0]).toBe(m.nodes.size);
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
    const at = (level: "used" | "often") => visible(m, { level, off: none });
    expect(at("used").has(SKILL)).toBe(false);
    expect(at("used").has("t:Glob")).toBe(true);
    // Used once, and light.
    expect(at("often").has("t:Glob")).toBe(false);
    expect(at("often").has("t:Read")).toBe(true);
    expect(at("often").has(RULES)).toBe(false);
  });

  it("shows what works at every level, and what was asked for in any case", () => {
    const m = busy();
    const strict = { level: "often", off: none } as const;
    expect(visible(m, strict, { works: ["t:Glob"] }).has("t:Glob")).toBe(true);
    expect(visible(m, strict, { asked: [SKILL] }).has(SKILL)).toBe(true);
    const off = { level: "all", off: new Set(["t:Glob"]) } as const;
    expect(visible(m, off).has("t:Glob")).toBe(false);
    expect(visible(m, off, { works: ["t:Glob"] }).has("t:Glob")).toBe(false);
    expect(visible(m, off, { asked: ["t:Glob"] }).has("t:Glob")).toBe(true);
  });

  it("keeps a component on its agent, and lets both go together", () => {
    const sub = { agentPath: ["main", "planner#p1"] };
    const m = played([
      ...["a", "b", "c"].flatMap((id) => [
        call(id, "WebSearch", sub),
        result(id, "WebSearch", 90_000, sub),
      ]),
    ]);
    const planner = [...m.nodes.values()].find((n) => n.label === "planner");
    expect(planner).toBeDefined();
    if (!planner) return;
    const often = visible(m, { level: "often", off: none });
    expect(often.has("t:WebSearch")).toBe(true);
    expect(often.has(planner.key)).toBe(true);
    const off = new Set([planner.nodeId ?? planner.key]);
    const without = visible(m, { level: "used", off });
    expect(without.has(planner.key)).toBe(false);
    expect(without.has("t:WebSearch")).toBe(false);
  });

  it("remembers the choice, and forgets what it cannot read", () => {
    expect(storedDetail()).toEqual({ level: "used", off: none });
    storeDetail({ level: "main", off: new Set(["t:Glob"]) });
    expect(storedDetail()).toEqual({ level: "main", off: new Set(["t:Glob"]) });
    localStorage.setItem("daedalyze.live.level", "huge");
    localStorage.setItem("daedalyze.live.off", "{");
    expect(storedDetail().off.size).toBe(0);
    expect(storedDetail().level).toBe("used");
  });
  afterEach(() => localStorage.clear());

  it("finds a component by a part of its name or by its kind", () => {
    const m = busy();
    const names = (text: string) => find(m, text, kindLabel).map((n) => n.label);
    expect(names("rea")[0]).toBe("Read");
    expect(names("check")).toContain("security-checklist");
    expect(names("skill security")).toEqual(["security-checklist"]);
    expect(names("  ")).toEqual([]);
    expect(names("nothing like it")).toEqual([]);
  });
});

describe("Alerts", () => {
  const texts = (m: LiveModel, s: LiveSessionInfo, after: number) =>
    alertsOf(m, s, T0 + after).map((a) => [a.level, a.key, a.text]);

  it("are silent while a session works as usual, and after its end", () => {
    const m = played([call("a", "Bash")]);
    expect(texts(m, session(), 30_000)).toEqual([]);
    expect(texts(m, session({ running: false }), 9_000_000)).toEqual([]);
  });

  it("name the call that waits for a permission", () => {
    const m = played([call("a", "Bash")]);
    const waits = session({ status: "waiting", waitingFor: "permission" });
    // A call that waits for the user is not slow too.
    expect(texts(m, waits, 9_000_000)).toEqual([["wait", "t:Bash", "Needs your permission: Bash"]]);
    expect(texts(played([]), session({ status: "waiting", waitingFor: "answer" }), 5000)).toEqual([
      ["wait", MAIN, "Needs your answer"],
    ]);
  });

  it("tell a call that runs far longer than usual", () => {
    const quick = ["a", "b", "c"].flatMap((id) => [call(id, "Bash"), result(id, "Bash")]);
    const m = played([...quick, call("d", "Bash")]);
    const open = m.calls.get("d");
    expect(open && usualTime(m, open)).toBe(1000);
    // Seven seconds in: the call began at the seventh.
    expect(texts(m, session(), 7000 + 59_000)).toEqual([]);
    expect(texts(m, session(), 7000 + 65_000)).toEqual([
      ["stuck", "t:Bash", "Bash runs for 1m 05s, usually 1.0s"],
    ]);
    // Nothing is known about this one.
    const unknown = played([call("x", "WebFetch")]);
    expect(texts(unknown, session(), 1000 + 299_000)).toEqual([]);
    expect(texts(unknown, session(), 1000 + 301_000)).toEqual([
      ["stuck", "t:WebFetch", "WebFetch runs for 5m 01s"],
    ]);
  });

  it("tell a silent subagent next to one that works, and all silent ones once", () => {
    const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();
    const spawn = (id: string) => [
      { ...call(id, "Agent"), ts: at(1) },
      { type: "agent.spawned", agent: "Explore", callId: id, ts: at(1) },
    ];
    const reads = (run: string, minutes: number) => ({
      ...call(`${run}${minutes}`, "Read"),
      agentPath: ["main", `Explore#${run}`],
      ts: at(minutes),
    });
    // One from before has ended without a word: nobody waits for it.
    const steps = [reads("old", 0), ...spawn("a"), ...spawn("b"), reads("x", 2), reads("y", 2)];
    const silent = (m: LiveModel) =>
      texts(m, session(), 32 * 60_000).filter(([, , text]) => text?.includes("silent"));
    expect(silent(played([...steps, reads("y", 31)])).map(([, , text]) => text)).toEqual([
      "Explore: silent for 30m 00s",
    ]);
    expect(silent(played(steps))).toHaveLength(1);
    expect(silent(played([...steps, reads("x", 30), reads("y", 31)]))).toEqual([]);
  });

  it("name what keeps failing for as long as it fails, and a little longer", () => {
    const steps = Array.from({ length: 10 }, (_, i) => {
      const ts = new Date(T0 + (i + 1) * 60_000).toISOString();
      const id = `f${i}`;
      return [
        { ...call(id, "Bash", { inputDigest: "same" }), ts },
        { ...result(id, "Bash", 10, { status: "error" }), ts },
      ];
    }).flat();
    const failed = ["failed", "t:Bash", "Bash keeps failing"];
    const m = played(steps);
    expect(texts(m, session(), 11 * 60_000)).toEqual([failed]);
    expect(texts(m, session(), 14 * 60_000)).toEqual([]);
  });
});

describe("The works around a session", () => {
  const work = (id: string, more: Partial<Work> = {}): Work => ({
    id,
    kind: "build",
    label: id,
    state: "running",
    note: "",
    opens: "CI",
    after: [],
    ...more,
  });

  it("are taken in only in their right shape", () => {
    const good = work("build:shop-api", { note: "#12" });
    const bad = [
      work("no colon"),
      { ...good, id: "x:1", kind: "bomb" },
      { ...good, id: "x:2", state: "?" },
      { ...good, id: "x:3", label: 7 },
      good,
      null,
    ];
    const groups = groupsOf([
      { sessions: [ID, "../x"], title: "RD2021-27522", works: [good, ...bad] },
      { sessions: ["nobody"], title: "", works: [good] },
      "text",
    ]);
    expect(groups).toEqual([{ sessions: [ID], title: "RD2021-27522", works: [good] }]);
    expect(worksOf(groups, ID)).toHaveLength(1);
    expect(worksOf(groups, "other")).toEqual([]);
    expect(groupsOf({ length: 3 })).toEqual([]);
    expect(
      groupsOf([{ sessions: [ID], works: [{ ...good, label: `a\n${"b".repeat(90)}` }] }])[0]
        ?.works[0]?.label,
    ).toHaveLength(60);
  });

  it("stand in a row from the first to the last, none on another", () => {
    const works = [
      work("approval:1"),
      work("push:a", { after: ["approval:1"] }),
      work("push:b", { after: ["approval:1"] }),
      work("build:a", { after: ["push:a"] }),
      work("deploy:1", { after: ["build:a", "push:b"] }),
    ];
    const at = placed(works);
    const x = (id: string) => at.get(id)?.x ?? Number.NaN;
    expect(x("push:a")).toBe(x("push:b"));
    expect(x("deploy:1") - x("approval:1")).toBe(3 * STEP.x);
    expect(new Set([...at.values()].map((p) => `${p.x},${p.y}`)).size).toBe(works.length);
    // Works that wait for each other end somewhere too.
    const circle = [work("a:1", { after: ["a:2"] }), work("a:2", { after: ["a:1"] })];
    expect(placed(circle).size).toBe(2);
  });
});
