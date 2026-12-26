import type { TraceEvent } from "@daedalyze/ir";
import { describe, expect, it } from "vitest";
import {
  compareSessions,
  type TrendSession,
  trendSession,
  trendValues,
  trendWeeks,
  type UnboundRef,
  weekValues,
} from "../src/index.ts";

const session = (over: Partial<TrendSession> = {}): TrendSession => ({
  vendor: "v",
  sessionId: "s",
  start: 0,
  end: 0,
  model: "m",
  context: 1000,
  toolCalls: 10,
  failures: 0,
  denials: 0,
  compactions: 0,
  components: 0,
  ...over,
});

const event = (over: Partial<TraceEvent> & Pick<TraceEvent, "type">, ts = "2026-12-01T10:00:00Z") =>
  ({ ts, sessionId: "s", vendor: "v", agentPath: ["main"], refs: [], ...over }) as TraceEvent;
const call = (inputTokens: number, ts: string, agentPath = ["main"], more = {}) =>
  event({ type: "model.call", model: "m", inputTokens, outputTokens: 1, agentPath, ...more }, ts);
const START = Date.parse("2026-12-01T10:00:00Z");
const about = { vendor: "v", sessionId: "s", start: START };

describe("trendSession", () => {
  it("takes the earliest call of the main agent, whatever the order of the log", () => {
    const events = [
      call(9, "2026-12-01T10:00:01Z", ["main", "sub#1"]),
      call(500, "2026-12-01T10:05:00Z"),
      call(100, "2026-12-01T10:00:02Z", ["main"], { cachedTokens: 20, cacheWriteTokens: 3 }),
    ];
    const got = trendSession(about, events, []);
    expect(got).toMatchObject({ context: 123, model: "m", start: START });
    expect(got?.end).toBe(Date.parse("2026-12-01T10:05:00Z"));
  });

  it("counts results by their status, and components once, also those that are gone", () => {
    const hook = (rawEvent: string, hookName: string) =>
      event({ type: "hook.fired", rawEvent, hookName, decision: "none" });
    const unbound: UnboundRef[] = [
      { kind: "hook", name: "PreToolUse:Bash", event: hook("PreToolUse", "PreToolUse:Bash") },
      { kind: "hook", name: "PreToolUse:Read", event: hook("PreToolUse", "PreToolUse:Read") },
      { kind: "skill", name: "gone", event: event({ type: "skill.invoked", skill: "gone" }) },
    ];
    const result = (status: "ok" | "error" | "denied") =>
      event({ type: "tool.result", callId: "c", tool: "t", status });
    const got = trendSession(
      about,
      [
        call(10, "2026-12-01T10:00:02Z"),
        event({ type: "tool.call", callId: "c", tool: "t", refs: ["v:skill:project:a"] }),
        event({ type: "skill.invoked", skill: "a", refs: ["v:skill:project:a"] }),
        result("ok"),
        result("error"),
        result("denied"),
        event({ type: "context.compacted", tokensBefore: 5 }),
      ],
      unbound,
    );
    expect(got).toMatchObject({
      toolCalls: 1,
      failures: 1,
      denials: 1,
      compactions: 1,
      components: 3,
    });
  });

  it("leaves out a session that never called the model, and one without a time", () => {
    expect(
      trendSession(about, [event({ type: "session.start", from: "log" })], []),
    ).toBeUndefined();
    expect(
      trendSession({ ...about, start: Number.NaN }, [call(1, "2026-12-01T10:00:00Z")], []),
    ).toBeUndefined();
  });

  it("keeps a session whose first call has no count", () => {
    expect(trendSession(about, [call(0, "2026-12-01T10:00:00Z")], [])?.context).toBeNull();
  });
});

describe("trendValues", () => {
  it("is a median for tokens and a share of all calls for failures", () => {
    const values = trendValues([
      session({ context: 100, toolCalls: 1, failures: 1 }),
      session({ context: 200, toolCalls: 99, denials: 1, compactions: 3, components: 2 }),
      session({ context: 9000, toolCalls: 0 }),
      session({ context: null, toolCalls: 0 }),
    ]);
    expect(values.context).toEqual({ value: 200, low: 150, high: 4600, of: 3 });
    // Not the mean of 100 % and 0 %: a session with one call does not weigh like one with 99.
    expect(values.failures).toEqual({ value: 1, count: 1, of: 100 });
    expect(values.denials).toEqual({ value: 1, count: 1, of: 100 });
    expect(values.compactions).toEqual({ value: 0.75, count: 3, of: 4 });
    expect(values.components).toEqual({ value: 0.5, count: 2, of: 4 });
  });

  it("has no value where there is nothing to count", () => {
    const values = trendValues([]);
    expect(Object.values(values).map((v) => v.value)).toEqual([null, null, null, null, null]);
    expect(trendValues([session({ toolCalls: 0 })]).failures.value).toBeNull();
  });
});

describe("weeks", () => {
  const now = new Date(2026, 11, 26, 15).getTime(); // a Saturday

  it("start on Monday in local time and join without a gap, also over a change of the clock", () => {
    const weeks = trendWeeks(now, 52);
    expect(weeks).toHaveLength(52);
    expect(weeks.at(-1)).toEqual({
      from: new Date(2026, 11, 21).getTime(),
      to: new Date(2026, 11, 28).getTime(),
    });
    for (const [i, week] of weeks.entries()) {
      const from = new Date(week.from);
      expect([from.getDay(), from.getHours()]).toEqual([1, 0]);
      if (i > 0) expect(week.from).toBe(weeks[i - 1]?.to);
    }
  });

  it("puts a Sunday into the week that ends", () => {
    const sunday = new Date(2026, 11, 27, 23, 59).getTime();
    expect(trendWeeks(sunday, 1)[0]?.from).toBe(new Date(2026, 11, 21).getTime());
  });

  it("marks weeks with some sessions but under five, and gives an empty one no values", () => {
    const weeks = trendWeeks(now, 3);
    const at = (week: number, count: number) =>
      Array.from({ length: count }, (_, i) => session({ start: (weeks[week]?.from ?? 0) + i }));
    const got = weekValues(weeks, [...at(0, 4), ...at(2, 5)]);
    expect(got.map((w) => [w.sessions, w.few])).toEqual([
      [4, true],
      [0, false],
      [5, false],
    ]);
    expect(got[1]?.values.context.value).toBeNull();
  });
});

describe("compareSessions", () => {
  const some = (count: number, over: Partial<TrendSession>) =>
    Array.from({ length: count }, (_, i) => session({ start: i, ...over }));

  it("has both sides with what they ran", () => {
    const { before, after, alsoChanged } = compareSessions(
      some(6, { context: 100, vendorVersion: "1" }),
      some(2, { context: 50, vendorVersion: "1" }),
    );
    expect(before).toMatchObject({ sessions: 6, few: false, from: 0, to: 5 });
    expect(after).toMatchObject({ sessions: 2, few: true });
    expect([before.values.context.value, after.values.context.value]).toEqual([100, 50]);
    expect(before.models).toEqual([{ name: "m", sessions: 6 }]);
    expect(alsoChanged).toEqual([]);
  });

  it("names the model and the version when a quarter of the sessions ran another", () => {
    const mixed = [...some(6, { model: "a" }), ...some(2, { model: "b" })];
    expect(compareSessions(some(8, { model: "a" }), mixed).alsoChanged).toEqual(["model"]);
    const once = [...some(7, { model: "a" }), ...some(1, { model: "b" })];
    expect(compareSessions(some(8, { model: "a" }), once).alsoChanged).toEqual([]);
    expect(
      compareSessions(some(5, { vendorVersion: "1" }), some(5, { vendorVersion: "2" })).alsoChanged,
    ).toEqual(["version"]);
  });

  it("has nothing to say about an empty side", () => {
    const { before, alsoChanged } = compareSessions([], some(3, {}));
    expect(before).toMatchObject({ sessions: 0, few: false, models: [] });
    expect(before.from).toBeUndefined();
    expect(alsoChanged).toEqual([]);
  });
});
