/** Plays the look that is on: who has a call now, for as long as it has it. */

import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { useEffect, useRef, useState } from "react";
import { isHeld, type LiveModel, openCalls } from "../model.ts";
import {
  ALARM,
  COMPACTION,
  HELLO,
  isSong,
  type Part,
  PHRASE,
  type Song,
  STEP_MS,
  score,
} from "./score.ts";
import { type Desk, deskOf, play } from "./voices.ts";

/** Notes are given to the sound card this long before they are heard. */
const AHEAD_S = 0.25;
const TICK_MS = 80;

interface Playing extends Part {
  /** Plays to the end of this step; without a number while its call runs. */
  until: number;
  open: boolean;
}

/** One band for the page. It has no timer and no audio while there is nothing to play. */
class Band {
  private desk: (Desk & { ctx: AudioContext }) | undefined;
  private song: Song | undefined;
  private readonly parts = new Map<string, Playing>();
  private step = 0;
  /** When the next step starts, by the clock of the sound card. */
  private next = 0;
  private timer: ReturnType<typeof setInterval> | undefined;

  /** What is played from now on; nothing for a look without a sound. */
  set(song: Song | undefined): void {
    if (song === this.song) return;
    this.song = song;
    this.parts.clear();
    this.rest();
    this.step = 0;
  }

  /** A click: a browser lets a page sound only after one. */
  wake(): void {
    if (!this.song) return;
    if (!this.desk) {
      const Audio = globalThis.AudioContext;
      if (!Audio) return;
      this.desk = deskOf(new Audio()) as Desk & { ctx: AudioContext };
    }
    if (this.desk.ctx.state === "suspended") void this.desk.ctx.resume();
    if (this.parts.size > 0) this.start();
  }

  /** The components with a call now. */
  hold(calls: ReadonlyMap<string, string>): void {
    for (const [key, kind] of calls) this.join(key, kind, true);
    for (const part of this.parts.values()) if (!calls.has(part.key)) part.open = false;
  }

  /** A component plays its phrase: a call that is over already, or a click on it. */
  join(key: string, kind: string, open = false): void {
    if (!this.song) return;
    const old = this.parts.get(key);
    if (old) old.open = open;
    const until = this.step + PHRASE[this.song];
    if (!old) this.parts.set(key, { key, kind, from: this.step, until, open });
    else if (!open) old.until = until;
    if (this.desk) this.start();
  }

  /** A compaction, for a song that has a scene for it; it starts anew with every one. */
  alarm(): void {
    const long = this.song && ALARM[this.song];
    if (!long) return;
    const until = this.step + long;
    this.parts.set(COMPACTION, {
      key: COMPACTION,
      kind: COMPACTION,
      from: this.step,
      until,
      open: false,
    });
    if (this.desk) this.start();
  }

  private start(): void {
    if (this.timer !== undefined) return;
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.tick();
  }

  private rest(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private tick(): void {
    const { desk, song } = this;
    if (!desk || !song || desk.ctx.state !== "running") return;
    // Behind another tab nobody sees who plays: a frame that is not shown has no width.
    const heard = !document.hidden && window.innerWidth > 0;
    const long = STEP_MS[song] / 1000;
    if (this.next < desk.ctx.currentTime) this.next = desk.ctx.currentTime + 0.05;
    while (this.next < desk.ctx.currentTime + AHEAD_S) {
      for (const [key, p] of this.parts)
        if (!p.open && this.step >= p.until) this.parts.delete(key);
      if (this.parts.size === 0) {
        // The next one to play starts the song from its beginning.
        this.step = 0;
        this.rest();
        return;
      }
      if (heard)
        for (const note of score(song, this.step, [...this.parts.values()]))
          play(desk, note, this.next, note.long * long);
      this.step++;
      this.next += long;
    }
  }
}

const band = new Band();

const KEY = "daedalyze.live.sound";
const storedSound = (): boolean => {
  try {
    return globalThis.localStorage?.getItem(KEY) !== "off";
  } catch {
    return true;
  }
};

/** Components that join at once when many were called between two pictures. */
const JOIN = 4;

export interface Sound {
  /** The look has a sound. */
  has: boolean;
  on: boolean;
  /** A compaction is heard too. */
  alarm: boolean;
  turn: (on: boolean) => void;
  /** Plays a phrase of one component. */
  play: (key: string, kind: string) => void;
}

/** The sound of a look over what the graph shows now; a graph that stands still is silent. */
export function useSound(
  look: string,
  model: LiveModel,
  session: LiveSessionInfo | undefined,
  now: number,
  frozen = false,
): Sound {
  const [on, setOn] = useState(storedSound);
  const song = on && isSong(look) ? look : undefined;
  /** After the first picture a change of the song is a choice of the user. */
  const opened = useRef(false);
  const uses = useRef<
    { of: LiveModel; count: Map<string, number>; compactions: number } | undefined
  >(undefined);

  useEffect(() => {
    band.set(song);
    const chosen = opened.current;
    opened.current = true;
    if (!song) return;
    if (chosen) for (const kind of HELLO[song]) band.join(`hello:${kind}`, kind);
    const wake = () => band.wake();
    wake();
    window.addEventListener("pointerdown", wake);
    window.addEventListener("keydown", wake);
    return () => {
      window.removeEventListener("pointerdown", wake);
      window.removeEventListener("keydown", wake);
      band.set(undefined);
    };
  }, [song]);

  useEffect(() => {
    if (!song) {
      uses.current = undefined;
      return;
    }
    const kindOf = (key: string) => model.nodes.get(key as never)?.kind ?? "tool";
    const calls = frozen
      ? []
      : openCalls(model, session, now).filter((c) => !isHeld(c, model, session));
    band.hold(new Map(calls.map((c) => [c.target, kindOf(c.target)])));
    // Calls shorter than the time between two pictures: their component was used once more.
    const before = uses.current?.of === model ? uses.current.count : undefined;
    const count = new Map([...model.nodes.values()].map((n) => [n.key as string, n.uses]));
    const more = [...count].filter(([key, n]) => before && n > (before.get(key) ?? 0));
    if (more.length <= JOIN)
      for (const [key] of more)
        if (!calls.some((c) => c.target === key)) band.join(key, kindOf(key));
    const compactions = model.totals.compactions;
    // Only the one that is seen: a jump to another moment passes many.
    const seen = uses.current?.of === model ? uses.current.compactions : compactions;
    if (compactions === seen + 1 && more.length <= JOIN) band.alarm();
    uses.current = { of: model, count, compactions };
  });

  return {
    has: isSong(look),
    on,
    alarm: isSong(look) && ALARM[look] !== undefined,
    turn: (next) => {
      setOn(next);
      try {
        globalThis.localStorage?.setItem(KEY, next ? "on" : "off");
      } catch {
        // Storage blocked: the choice lasts until the page reloads.
      }
    },
    play: (key, kind) => {
      if (!song) return;
      band.join(key, kind);
      band.wake();
    },
  };
}
