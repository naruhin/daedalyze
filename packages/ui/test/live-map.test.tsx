// @vitest-environment happy-dom
/** The map of running sessions: what an island says, and that it moves only while something happens. */
import type { LiveCrew, LiveCrewMember, LiveSessionInfo } from "@daedalyze/server/protocol";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.tsx";
import {
  Archipelago,
  heights,
  type Mood,
  type Placed,
  type World,
} from "../src/screens/live/archipelago.ts";
import { Crowd } from "../src/screens/live/crowd.ts";
import {
  countText,
  crewText,
  moodOf,
  roughly,
  sessionsOf,
  withShort,
} from "../src/screens/live/isles.ts";
import type { LiveColors } from "../src/screens/live/LiveCanvas.tsx";
import { LOOKS, makeLook } from "../src/screens/live/looks/index.ts";
import { agentSize, Slots, sizeBy } from "../src/screens/live/slots.ts";
import { forget } from "../src/shell/host.ts";
import { useUi } from "../src/store.ts";
import { fakeTransport, renderWith, resetUi } from "./fake.tsx";

const VENDOR = "claude-code";
const ID = "1b6f0c52-3d1e-4a7b-9c40-5e2a7d9f1a01";
const FAR = "8e04d7a3-52c9-4f16-b1de-0c7a93f65b02";
const MIN = 60_000;
const session = (more: Partial<LiveSessionInfo> = {}): LiveSessionInfo => ({
  vendor: VENDOR,
  sessionId: ID,
  cwd: "/w/basic",
  running: true,
  status: "busy",
  startedAt: "2026-12-25T10:00:00.000Z",
  via: "registry",
  started: true,
  ...more,
});

// The test page has none; the icons are drawn with it.
vi.stubGlobal("Path2D", class {});

type Crew = readonly LiveCrewMember[];
const callsOf = (members: Crew) => members.reduce((sum, m) => sum + m.uses, 0);
const placed = (key: string, mood: Mood, members?: Crew): Placed => ({
  key,
  mood,
  crew: members && { calls: callsOf(members), members: [...members] },
  x: 200,
  y: 150,
  w: 372,
  h: 236,
});
const member = (label: string, uses: number, more: Partial<LiveCrewMember> = {}) => ({
  key: `t:${label}`,
  kind: "tool",
  label,
  uses,
  ...more,
});

/** What a canvas is told for one frame of a world with one session, and when it wants the next. */
function frame(world: World, mood: Mood, now: number, still = false, crew?: Crew): string {
  const told: string[] = [];
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const gradient = { addColorStop: () => {} };
  const ctx = new Proxy(state, {
    get: (_, name: string) =>
      name in state
        ? state[name]
        : (...args: unknown[]) => {
            told.push(`${name}(${args.map((a) => (typeof a === "object" ? "·" : a)).join()})`);
            return name.startsWith("create") ? gradient : undefined;
          },
    set: (_, name: string, value) => {
      state[name] = value;
      told.push(`${name} = ${typeof value === "object" ? "·" : value}`);
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
  const next = world.draw(ctx, { w: 400, h: 300 }, [placed("k", mood, crew)], now, still);
  return [...told, `next: ${next}`].join("\n");
}

const tones = { bg: "#101010", fg: "#fff", fg2: "#ccc", muted: "#888", dark: true };
const colors = (of: LiveColors["of"] = () => "#4c8dd6"): LiveColors =>
  ({
    ...tones,
    font: "sans-serif",
    link: { used: "#777" },
    warn: "#e0a030",
    ok: "#40b070",
    kind: () => "#4c8dd6",
    of,
  }) as unknown as LiveColors;

const MOODS: Mood[] = ["works", "permission", "answer", "asks", "turn", "left", "runs"];

/** Blocks has islands of its own; in every other look a session is an agent. */
const worlds: [name: string, make: () => World][] = LOOKS.map(({ value }) => [
  value,
  value === "blocks" ? () => new Archipelago(colors()) : () => new Crowd(makeLook(value), colors()),
]);

describe.each(worlds)("The map in the look %s", (_, make) => {
  const moves = (mood: Mood, still = false, crew?: Crew): boolean => {
    const world = make();
    frame(world, mood, 1000, still, crew);
    return frame(world, mood, 1090, still, crew) !== frame(world, mood, 1180, still, crew);
  };

  it("moves only while a session works or is stopped until the user answers", () => {
    expect(MOODS.filter((mood) => moves(mood))).toEqual(["works", "permission", "answer", "asks"]);
    expect(MOODS.filter((mood) => moves(mood, true))).toEqual([]);
  });

  it("is painted again only as long as something moves", () => {
    const goesOn = (mood: Mood, still: boolean) =>
      !frame(make(), mood, 1000, still).endsWith("next: undefined");
    expect(MOODS.filter((mood) => goesOn(mood, false))).toEqual(MOODS.slice(0, 4));
    expect(MOODS.filter((mood) => goesOn(mood, true))).toEqual([]);
  });

  it("shows every state differently, with reduced motion too", () => {
    const states = MOODS.filter((mood) => mood !== "asks");
    const drawn = states.map((mood) => frame(make(), mood, 1000, true));
    expect(new Set(drawn).size).toBe(states.length);
  });

  it("shows what a session has called, how much, and what is open", () => {
    const crews: Crew[] = [
      [],
      [member("Bash", 1)],
      [member("Bash", 500)],
      [member("Bash", 1, { state: "open" })],
      [member("Bash", 1), member("deploy", 1, { kind: "skill" })],
      Array.from({ length: 16 }, (_, i) => member(`T${i}`, 1)),
    ];
    const drawn = crews.map((crew) => frame(make(), "turn", 1000, true, crew));
    expect(new Set(drawn).size).toBe(crews.length);
  });

  it("moves for a call of a subagent after the turn, not for what was called before", () => {
    const open = [member("reviewer", 1, { kind: "agent", state: "open" })];
    expect(moves("turn", false, open)).toBe(true);
    expect(moves("turn", true, open)).toBe(false);
    expect(frame(make(), "turn", 1000, false, open)).toMatch(/next: 0$/);
    expect(moves("turn", false, [member("Bash", 40)])).toBe(false);
    expect(moves("turn", false, [member("Bash", 40, { state: "held" })])).toBe(false);
  });
});

describe("What a session has called", () => {
  const crew = (size: number, members: Crew): LiveCrew => ({
    vendor: VENDOR,
    sessionId: ID,
    calls: callsOf(members),
    size,
    members: [...members],
  });

  it("keeps its places while it is shown", () => {
    const slots = new Slots(3);
    const of = (...keys: string[]) =>
      slots.of(
        "s",
        keys.map((key) => ({ key })),
      );
    expect(of("a", "b")).toEqual([0, 1]);
    expect(of("b", "c", "a")).toEqual([1, 2, 0]);
    expect(of("d", "b", "c", "a")).toEqual([-1, 1, 2, 0]);
    // The place of the one that went is free.
    expect(of("b", "c", "d")).toEqual([1, 2, 0]);
    slots.keep(new Set());
    expect(of("d")).toEqual([0]);
  });

  it("is drawn larger with more calls, up to an end", () => {
    const sizes = [0, 10, 100, 1000, 3000].map(agentSize);
    expect([...sizes].sort()).toEqual(sizes);
    expect(new Set(sizes).size).toBe(5);
    expect(agentSize(1e9)).toBe(agentSize(1e6));
    expect(agentSize(undefined)).toBeGreaterThan(agentSize(0));
    expect(sizeBy(0, 0.14, 0.085)).toBe(0.14);
  });

  it("counts a call as open that began and ended between two looks", () => {
    const states = (now: LiveCrew, before?: LiveCrew) =>
      withShort(now, before).members.map((m) => m.state);
    const now = crew(3, [member("Bash", 5), member("Read", 2), member("Edit", 1)]);
    // Attached just now: when they were called is not known.
    expect(states(now)).toEqual([undefined, undefined, undefined]);
    expect(states(now, now)).toEqual([undefined, undefined, undefined]);
    const before = crew(2, [member("Bash", 4), member("Read", 2)]);
    expect(states(now, before)).toEqual(["open", undefined, "open"]);
    // Not one of the shown ones before: it may have been called long ago.
    expect(states(now, { ...before, size: 30 })).toEqual(["open", undefined, undefined]);
    const held = crew(1, [member("Bash", 5, { state: "held" })]);
    expect(states(held, before)).toEqual(["held"]);
  });

  it("is told in words", () => {
    expect(crewText(crew(0, []))).toBe("no calls yet");
    expect(crewText(crew(1, [member("Bash", 1)]))).toBe("1 call to 1 component");
    expect(crewText(crew(30, [member("Bash", 1200)]))).toBe("1,200 calls to 30 components");
  });
});

describe("Agents on the map", () => {
  it("have different colours, and keep them when another session comes or goes", () => {
    const asked: (number | undefined)[] = [];
    const world = new Crowd(
      undefined,
      colors(({ tint }) => {
        asked.push(tint);
        return "#4c8dd6";
      }),
    );
    const ctx = new Proxy({} as Record<string, unknown>, {
      get: (state, name: string) => state[name] ?? (() => ({ addColorStop: () => {} })),
    }) as unknown as CanvasRenderingContext2D;
    const tintsOf = (keys: string[]) => {
      asked.length = 0;
      const places = keys.map((key) => placed(key, "turn"));
      world.draw(ctx, { w: 400, h: 300 }, places, 0, false);
      return [...asked];
    };
    const keys = Array.from({ length: 12 }, (_, i) => `s${i}`);
    const all = tintsOf(keys);
    expect(new Set(all).size).toBe(12);
    expect(tintsOf(keys.slice(3))).toEqual(all.slice(3));
    expect(tintsOf([...keys, "s12"]).slice(3, 12)).toEqual(all.slice(3));
  });
});

describe("An island", () => {
  it("has the same shape every time, and room for what stands on it", () => {
    expect(heights("a")).toEqual(heights("a"));
    expect(heights("a")).not.toEqual(heights("b"));
    for (const key of ["a", "b", ID, FAR])
      for (const [i, j] of [
        [2, 8],
        [8, 2],
        [7, 7],
      ] as const)
        expect(heights(key)[i]?.[j]).toBe(3);
  });
});

describe("What an island says", () => {
  const now = Date.parse("2026-12-25T12:00:00Z");
  const ago = (min: number) => new Date(now - min * MIN).toISOString();

  it("is in the mood of its session", () => {
    const mood = (more: Partial<LiveSessionInfo>) => moodOf(session(more), now);
    expect(mood({})).toBe("works");
    expect(mood({ status: "waiting", waitingFor: "permission" })).toBe("permission");
    expect(mood({ status: "waiting", waitingFor: "answer" })).toBe("answer");
    expect(mood({ status: "waiting" })).toBe("asks");
    expect(mood({ status: "idle", since: ago(59) })).toBe("turn");
    expect(mood({ status: "idle", since: ago(60) })).toBe("left");
    // The vendor does not say since when: no guess.
    expect(mood({ status: "idle" })).toBe("turn");
    expect(mood({ status: "idle", started: false })).toBe("runs");
    expect(mood({ status: "unknown" })).toBe("runs");
  });

  it("tells a time roughly, and how many sessions are in which state", () => {
    expect([0.5, 1, 59, 60, 47 * 60, 48 * 60].map((min) => roughly(min * MIN))).toEqual([
      "",
      "1 min",
      "59 min",
      "1 h",
      "47 h",
      "2 days",
    ]);
    expect(roughly(Number.NaN)).toBe("");
    expect(countText(["works", "works", "answer", "left", "turn", "runs"])).toBe(
      "1 needs you now, 2 work, 2 wait for the next prompt",
    );
    expect(countText(["runs"])).toBe("");
  });

  it("takes sessions of the page around it only in the right shape", () => {
    expect(sessionsOf("all", VENDOR)).toEqual([]);
    const sent = [
      { id: "../../etc", name: "x" },
      null,
      { id: ID, name: `  A\n${"b".repeat(200)}`, status: "sleeping", since: "yesterday", cwd: 7 },
      { id: FAR, name: "Far", status: "waiting", waitingFor: "money", since: "2026-12-25T10:00Z" },
    ];
    const [odd, far, ...rest] = sessionsOf(sent, VENDOR);
    expect(rest).toEqual([]);
    expect(odd).toMatchObject({ sessionId: ID, status: "unknown", cwd: "" });
    expect(odd?.name).toHaveLength(120);
    expect(odd).not.toHaveProperty("since");
    expect(far).toMatchObject({ waitingFor: "other", since: "2026-12-25T10:00:00.000Z" });
  });
});

describe("The map of running sessions", () => {
  const parent = { postMessage: vi.fn() };
  const say = (data: unknown) =>
    act(() => {
      const event = new MessageEvent("message", { data, origin: "http://127.0.0.1:9000" });
      Object.defineProperty(event, "source", { value: parent });
      window.dispatchEvent(event);
    });
  const open = (own = true, crews?: LiveCrew[]) => {
    const since = new Date(Date.now() - 5 * MIN - 1000).toISOString();
    const sessions = [
      session({ sessionId: "young", name: "Ship it", startedAt: "2026-12-25T11:00:00.000Z" }),
      session({ name: "Fix it", status: "waiting", waitingFor: "permission", since }),
    ];
    const fake = fakeTransport({
      "live/limits": () => ({ limits: [] }),
      "live/list": () => ({ cursor: "1", vendors: [VENDOR], sessions: own ? sessions : [] }),
      "live/events": () => new Promise(() => {}),
      ...(crews ? { "live/crews": () => ({ crews }) } : {}),
    });
    act(() => useUi.getState().showLive());
    renderWith(<App />, fake);
  };
  const isles = () =>
    within(screen.getByRole("list", { name: "Running sessions" }))
      .getAllByRole("button")
      .map((b) => b.textContent);
  const toMap = async () => fireEvent.click(await screen.findByRole("radio", { name: "Map" }));

  beforeEach(() => {
    resetUi();
    localStorage.clear();
    parent.postMessage.mockClear();
  });
  afterEach(() => {
    cleanup();
    forget();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it("is chosen once, says what each session does and opens one", async () => {
    open();
    await toMap();
    expect(localStorage.getItem("daedalyze.live.view")).toBe("map");
    // The oldest first: a new island does not move the others.
    expect(isles()).toEqual(["Fix itneeds your permission · 5 min", "Ship itworking"]);
    screen.getByText("1 needs you now, 1 works");
    cleanup();
    open();
    await screen.findByText("Fix it");
    fireEvent.click(screen.getByRole("button", { name: /^Fix it/ }));
    expect(useUi.getState().live).toEqual({ vendor: VENDOR, sessionId: ID });
  });

  it("says how much each session has called, and what", async () => {
    const members = [member("Bash", 3), member("deploy", 1, { kind: "skill" })];
    open(true, [{ vendor: VENDOR, sessionId: ID, calls: 4, size: 2, members }]);
    await toMap();
    await screen.findByText("4 calls to 2 components");
    expect(isles()).toEqual([
      "Fix itneeds your permission · 5 min4 calls to 2 components",
      "Ship itworking",
    ]);
    expect(screen.getByRole("button", { name: /^Fix it/ }).title).toBe("Bash: 3\ndeploy: 1");
  });

  it("has the looks of the graph, one choice for both", async () => {
    open();
    await toMap();
    screen.getByText("the mill turns = works");
    fireEvent.keyDown(screen.getByRole("button", { name: "Look: Blocks" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Frogs" }));
    expect(localStorage.getItem("daedalyze.live.look")).toBe("frogs");
    expect(document.querySelector(".lv-map")?.getAttribute("data-look")).toBe("frogs");
    screen.getByText("arcs run around it = works");
    expect(screen.queryByText("the mill turns = works")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: /^Fix it/ }));
    await screen.findByRole("link", { name: "Running sessions" });
    expect(document.querySelector(".lv-map")).toBeNull();
    await screen.findByRole("button", { name: "Look: Frogs" });
  });

  it("has the sessions only the page around it knows, and asks it for their terminal", async () => {
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
    open();
    await toMap();
    const sessions = [
      { id: ID, name: "Fix it", status: "busy", cwd: "/w/basic" },
      { id: FAR, name: "Far away", status: "idle", cwd: "/other", startedAt: "2026-12-26T00:00Z" },
    ];
    say({ type: "live:sessions", sessions });
    // It cannot show a terminal: a click would do nothing.
    expect(isles()).toHaveLength(2);
    say({ type: "live:host", terminal: true });
    expect(isles()).toHaveLength(3);
    expect(isles()[2]).toBe("Far awaywaiting for you/other");
    fireEvent.click(screen.getByRole("button", { name: /^Far away/ }));
    expect(useUi.getState().live).toBeUndefined();
    expect(parent.postMessage.mock.calls.map(([m]) => m)).toContainEqual({
      type: "live:terminal",
      session: FAR,
    });
  });

  it("is there for them too when nothing runs in this repository", async () => {
    vi.spyOn(window, "parent", "get").mockReturnValue(parent as unknown as Window);
    open(false);
    await screen.findByText(/^Start Claude Code/);
    expect(screen.queryByRole("radio", { name: "Map" })).toBeNull();
    say({ type: "live:host", terminal: true });
    say({ type: "live:sessions", sessions: [{ id: FAR, name: "Far away", status: "busy" }] });
    await toMap();
    expect(isles()).toEqual(["Far awayworking"]);
  });
});
