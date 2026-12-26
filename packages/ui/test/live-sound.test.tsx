// @vitest-environment happy-dom
/** What the looks with a sound play: only for a call, and always in one harmony. */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FeedEvent, LiveModel } from "../src/screens/live/model.ts";
import { useSound } from "../src/screens/live/sound/index.ts";
import { ALARM, COMPACTION, type Part, type Song, score } from "../src/screens/live/sound/score.ts";

const parts = (...kinds: string[]): Part[] => kinds.map((kind) => ({ key: kind, kind, from: 0 }));
const KINDS = ["agent", "tool", "mcpServer", "skill", "hook", "command", "instruction", "document"];
const SONGS: Song[] = ["cat", "concert", "oiia", "bunker"];

describe("The score", () => {
  it("is silent without a call", () => {
    for (const song of SONGS)
      for (let step = 0; step < 64; step++) expect(score(song, step, [])).toEqual([]);
  });

  it("sings U I I A over and over", () => {
    const sung = Array.from({ length: 8 }, (_, i) =>
      score("cat", i, parts("tool")).find((n) => n.voice === "cat"),
    );
    expect(sung.map((n) => n?.word).join(" ")).toBe("U I I A U I I A");
  });

  it("says the words of the meme with one voice, and stops to look", () => {
    const said = Array.from({ length: 32 }, (_, i) => score("oiia", i, parts(...KINDS)));
    expect(said.map((notes) => notes.map((n) => n.word).join("") || "-").join("")).toBe(
      "OIIAIOOIIIAI----OIIAIOOIIIAI----",
    );
    expect(said[1]?.[0]).toMatchObject({ word: "I", after: "O" });
    expect(score("oiia", 64 + 1, parts("tool"))).toHaveLength(1);
    expect(score("oiia", 80 + 1, parts("tool"))).toEqual([]);
  });

  it("stays in one key, whoever plays", () => {
    // A minor: A B C D E F G.
    const key = new Set([0, 2, 3, 5, 7, 8, 10]);
    for (const song of SONGS)
      for (let step = 0; step < 64; step++)
        for (const note of score(song, step, parts(...KINDS)))
          if (note.midi !== undefined) expect(key.has((note.midi - 45 + 120) % 12)).toBe(true);
  });

  it("gives every kind of component a part of its own", () => {
    const heard = (kind: string) =>
      new Set(
        Array.from({ length: 16 }, (_, i) => score("concert", i, parts(kind)))
          .flat()
          .map((n) => n.voice)
          .filter((v) => v !== "bass"),
      );
    expect(heard("tool")).toEqual(new Set(["kick", "snare"]));
    expect(heard("skill")).toEqual(new Set(["guitar"]));
    expect(heard("agent")).toEqual(new Set(["choir"]));
    // One drummer for ten tools.
    const ten = parts(...Array.from({ length: 10 }, () => "tool"));
    expect(score("concert", 0, ten)).toEqual(score("concert", 0, parts("tool")));
  });

  it("plays the melody of the hall the same from both ends", () => {
    const tune = Array.from({ length: 64 }, (_, i) =>
      score("concert", i, parts("skill")).find((n) => n.voice === "guitar"),
    ).map((n) => n?.midi);
    expect([...tune].reverse()).toEqual(tune);
  });

  it("gives every kind of room in the bunker a noise of its own", () => {
    const base = new Set(["hum", "bass", "hat"]);
    const noise = (kind: string) =>
      Array.from({ length: 16 }, (_, i) => score("bunker", i, parts(kind)))
        .flat()
        .filter((n) => !base.has(n.voice))
        .map((n) => `${n.voice}${n.midi ?? ""}`)
        .join(" ");
    const all = KINDS.map(noise);
    expect(all).not.toContain("");
    expect(new Set(all).size).toBe(KINDS.length);
  });

  it("plays only the raid at a compaction, and nothing after its end", () => {
    const long = ALARM.bunker ?? 0;
    const alarm = { key: COMPACTION, kind: COMPACTION, from: 8 };
    const voices = Array.from({ length: long }, (_, i) =>
      score("bunker", 8 + i, [...parts("tool", "skill"), alarm]),
    ).map((notes) => notes.map((n) => n.voice));
    expect(voices[0]).toEqual(["boom"]);
    expect(voices.flat()).toContain("siren");
    expect(voices.flat()).not.toContain("hum");
    // The last sound begins before the raid is over.
    expect(voices.at(-1)).toEqual([]);
  });

  it("does not sing a long call to the end", () => {
    const sings = (step: number) =>
      score("cat", step, parts("tool")).some((n) => n.voice === "cat");
    expect(Array.from({ length: 32 }, (_, i) => sings(64 + i)).filter(Boolean)).toHaveLength(8);
  });
});

describe("The sound of a look", () => {
  let started = 0;
  /** Counts what is given to the sound card, and lets its clock run with the test's. */
  class FakeAudio {
    static made = 0;
    state = "running";
    sampleRate = 100;
    destination = {};
    private readonly from = Date.now();
    constructor() {
      FakeAudio.made++;
      // biome-ignore lint/correctness/noConstructorReturn: every other node is the same
      return new Proxy(this, {
        get: (me, name: string) => {
          if (name === "currentTime") return (Date.now() - me.from) / 1000;
          if (name in me) return me[name as keyof FakeAudio];
          return () => node;
        },
      });
    }
  }
  const node: unknown = new Proxy(
    {},
    {
      get: (_, name) => {
        if (name === "numberOfChannels") return 0;
        if (name === "connect") return (to: unknown) => to;
        if (name === "start") return () => started++;
        if (name === "getChannelData") return () => [];
        return typeof name === "string" && /^(set|exp|lin|stop)/.test(name) ? () => {} : node;
      },
      set: () => true,
    },
  );

  // biome-ignore lint/correctness/noComponentHookFactories: only for these tests
  function Probe({
    look,
    of = model,
    status,
    frozen,
  }: {
    look: string;
    of?: LiveModel;
    status?: LiveSessionInfo["status"];
    frozen?: boolean;
  }) {
    const session = status && ({ running: true, status } as LiveSessionInfo);
    const sound = useSound(look, of, session, 0, frozen);
    return (
      <button type="button" onClick={() => sound.turn(!sound.on)}>
        {String(sound.on)}
      </button>
    );
  }
  const model = new LiveModel({ agents: [], items: [], links: [] }, "claude-code");

  beforeEach(() => {
    localStorage.clear();
    started = 0;
    FakeAudio.made = 0;
    vi.useFakeTimers();
    vi.stubGlobal("AudioContext", FakeAudio);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it("greets when it is chosen, and then waits for a call", () => {
    const { rerender } = render(<Probe look="blocks" />);
    pass(2000);
    expect([FakeAudio.made, started]).toEqual([0, 0]);
    rerender(<Probe look="cat" />);
    pass(3000);
    const hello = started;
    expect(hello).toBeGreaterThan(20);
    pass(20_000);
    expect(started).toBe(hello);
    expect(vi.getTimerCount()).toBe(0);
  });

  /** A phrase had the time to end; then what is played in ten seconds. */
  const heard = () => {
    pass(10_000);
    const before = started;
    pass(10_000);
    return started - before;
  };
  const calling = () => {
    const m = new LiveModel({ agents: [], items: [], links: [] }, "claude-code");
    const event = { ts: "2026-12-20T10:00:00Z", agentPath: ["main"], refs: [] };
    m.fold([
      { seq: 1, event: { ...event, type: "tool.call", callId: "a", tool: "Bash" } },
    ] as unknown as FeedEvent[]);
    return m;
  };

  it("plays while a call runs, not while it waits for the user or the player is paused", () => {
    const of = calling();
    const { rerender } = render(<Probe look="concert" of={of} status="busy" />);
    act(() => void window.dispatchEvent(new Event("pointerdown")));
    expect(heard()).toBeGreaterThan(0);
    rerender(<Probe look="concert" of={of} status="waiting" />);
    expect(heard()).toBe(0);
    rerender(<Probe look="concert" of={of} status="busy" />);
    expect(heard()).toBeGreaterThan(0);
    rerender(<Probe look="concert" of={of} status="busy" frozen />);
    expect(heard()).toBe(0);
  });

  it("sounds the alarm for a compaction that is seen, in a look that has one", () => {
    // The band outlives a test: its clock must not go back to before the last one.
    vi.setSystemTime(Date.now() + 3_600_000);
    const compacted = () => {
      const m = calling();
      const event = { ts: "2026-12-20T10:00:01Z", agentPath: ["main"], refs: [] };
      const more = { type: "context.compacted", tokensBefore: 9, tokensAfter: 1, trigger: "auto" };
      return { m, now: () => m.fold([{ seq: 2, event: { ...event, ...more } }] as never) };
    };
    const extra = (look: string) => {
      const { m, now } = compacted();
      const { rerender, unmount } = render(<Probe look={look} of={m} status="idle" />);
      act(() => void window.dispatchEvent(new Event("pointerdown")));
      pass(10_000);
      const before = started;
      now();
      rerender(<Probe look={look} of={m} status="idle" />);
      pass(10_000);
      unmount();
      return started - before;
    };
    expect(extra("concert")).toBe(0);
    expect(extra("bunker")).toBeGreaterThan(10);
  });

  it("says nothing on its own when a page opens with it, nor when it is off", () => {
    const { rerender, getByRole } = render(<Probe look="concert" />);
    pass(5000);
    expect(started).toBe(0);
    act(() => getByRole("button").click());
    expect(localStorage.getItem("daedalyze.live.sound")).toBe("off");
    rerender(<Probe look="cat" />);
    pass(5000);
    expect(started).toBe(0);
  });
});
