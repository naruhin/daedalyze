/**
 * The effects on the Live canvas over time. An event of the log becomes one
 * or more short animations: a call flies out, waits, and its result flies
 * back, never before the call has arrived. Pure; the canvas draws what is
 * alive at a moment.
 */
import type { Call, CallStatus, Effect, NodeKey } from "./model.ts";

interface Span {
  /** Milliseconds on the clock of the canvas. */
  start: number;
  end: number;
}

type Look =
  | { kind: "out"; from: NodeKey; to: NodeKey }
  | { kind: "back"; from: NodeKey; to: NodeKey; status: CallStatus; tokens: number }
  /** Something reached the node: a ring opens around it. */
  | { kind: "ring"; node: NodeKey; tone?: "error" | "warn" }
  /** A failed call: pieces fly off the node, and it shakes. */
  | { kind: "shatter"; node: NodeKey }
  /** A denied call: a bar closes in front of the node. */
  | { kind: "barred"; node: NodeKey }
  /** A reply: a soft wave from the agent. */
  | { kind: "wave"; node: NodeKey }
  /** A prompt: a ring closes in on the agent. */
  | { kind: "inward"; node: NodeKey }
  /** A compaction: the context is squeezed together. */
  | { kind: "squeeze"; node: NodeKey }
  /** A few words that rise from the node. */
  | { kind: "words"; node: NodeKey; text: string; tone?: "error" | "warn" };

export type Anim = Span & Look;

export const OUT_MS = 650;
export const BACK_MS = 750;
/** Between calls of one batch: they are seen one after the other. */
const GAP_MS = 90;
const RING_MS = 600;
const WORDS_MS = 1500;
/** More at once is only noise: older ones make room. */
const MAX_ALIVE = 90;

/** Runs of an agent on one ring around it. */
const RING = 20;

/** Rings that so many runs need. */
export const ringsOf = (runs: number): number => Math.max(Math.ceil(runs / RING), 1);

/** Part of the circle the runs stand on; the label of the node is under it. */
const ARC = 0.72;

/**
 * Where the runs of an agent stand: on rings around it, evenly filled and open
 * at the bottom. `turn` counts from the top, -0.5 to 0.5.
 */
export function orbits(runs: number): { ring: number; turn: number }[] {
  const rings = ringsOf(runs);
  return Array.from({ length: runs }, (_, i) => {
    const ring = i % rings;
    const on = Math.ceil((runs - ring) / rings);
    // Rings are shifted against each other, so that dots do not stand in rays.
    const at = (Math.floor(i / rings) + 0.5 + (ring % 2 ? 0.25 : rings > 1 ? -0.25 : 0)) / on;
    return { ring, turn: (at - 0.5) * ARC };
  });
}

/** A label on the canvas: its middle at the top, and its size. */
export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The higher one stays where two lie on each other. */
  rank: number;
}

/** The labels that can be read together, as on a map: the others give way. */
export function legible<T extends LabelBox>(labels: readonly T[]): T[] {
  const kept: T[] = [];
  for (const l of [...labels].sort((a, b) => b.rank - a.rank)) {
    const free = kept.every(
      (o) =>
        Math.abs(o.x - l.x) * 2 >= o.w + l.w ||
        Math.abs(o.y + o.h / 2 - l.y - l.h / 2) * 2 >= o.h + l.h,
    );
    if (free) kept.push(l);
  }
  return kept;
}

export class Stage {
  private anims: Anim[] = [];
  /** When the flight out of a call ends; its result waits for it. */
  private readonly arrivals = new Map<string, number>();
  /** When the first thing reaches a node: until then it stays as it was. */
  private readonly litAt = new Map<NodeKey, number>();

  /**
   * Schedules a batch. `say` writes the tokens of a result, or nothing;
   * `dark` tells whether a node has not been lit so far.
   */
  play(
    effects: readonly Effect[],
    now: number,
    say: (call: Call) => string,
    dark: (node: NodeKey) => boolean = () => true,
  ): void {
    let start = now;
    for (const e of effects) {
      switch (e.type) {
        case "call": {
          const { agent, target, id } = e.call;
          this.fly(agent, target, start, dark(target));
          this.arrivals.set(id, start + OUT_MS);
          start += GAP_MS;
          break;
        }
        case "result": {
          const { call } = e;
          const at = Math.max(start, this.arrivals.get(call.id) ?? 0);
          this.arrivals.delete(call.id);
          this.result(call, at, say(call));
          start += GAP_MS;
          break;
        }
        case "loaded":
          this.add(
            { kind: "back", from: e.node, to: e.agent, status: "ok", tokens: 0 },
            start,
            BACK_MS,
          );
          this.add({ kind: "ring", node: e.node }, start, RING_MS);
          start += GAP_MS;
          break;
        case "hook":
          this.add(
            { kind: "ring", node: e.node, ...(e.blocked ? { tone: "warn" as const } : {}) },
            start,
            RING_MS,
          );
          if (e.blocked) {
            this.add({ kind: "barred", node: e.node }, start, 900);
            this.add(
              { kind: "words", node: e.node, text: "blocked", tone: "warn" },
              start,
              WORDS_MS,
            );
          } else {
            this.add(
              { kind: "back", from: e.node, to: e.agent, status: "ok", tokens: 0 },
              start,
              BACK_MS,
            );
          }
          break;
        case "reply":
          this.add({ kind: "wave", node: e.agent }, start, 900);
          break;
        case "prompt":
          this.add({ kind: "inward", node: e.agent }, start, 800);
          break;
        case "compacted":
          this.add({ kind: "squeeze", node: e.agent }, start, 1400);
          this.add({ kind: "words", node: e.agent, text: "compacted" }, start, 2200);
          break;
        case "error":
          this.add({ kind: "shatter", node: e.agent }, start, 800);
          this.add({ kind: "words", node: e.agent, text: "error", tone: "error" }, start, WORDS_MS);
          break;
      }
    }
    this.prune(now);
  }

  private fly(from: NodeKey, to: NodeKey, start: number, dark: boolean): void {
    this.add({ kind: "out", from, to }, start, OUT_MS);
    this.add({ kind: "ring", node: to }, start + OUT_MS, RING_MS);
    if (dark && !this.litAt.has(to)) this.litAt.set(to, start + OUT_MS);
  }

  private result(call: Call, at: number, text: string): void {
    const { agent, target } = call;
    const status = call.status ?? "ok";
    if (status === "lost") return;
    if (status === "error") {
      this.add({ kind: "shatter", node: target }, at, 800);
      this.add({ kind: "words", node: target, text: "failed", tone: "error" }, at, WORDS_MS);
    }
    if (status === "denied") {
      this.add({ kind: "barred", node: target }, at, 900);
      this.add({ kind: "words", node: target, text: "denied", tone: "warn" }, at, WORDS_MS);
    }
    this.add(
      { kind: "back", from: target, to: agent, status, tokens: call.tokens ?? 0 },
      at,
      BACK_MS,
    );
    if (text && status === "ok") {
      this.add({ kind: "words", node: target, text }, at, WORDS_MS);
    }
  }

  private add(look: Look, start: number, ms: number): void {
    this.anims.push({ ...look, start, end: start + ms });
  }

  private prune(now: number): void {
    this.anims = this.anims.filter((a) => a.end > now);
    if (this.anims.length > MAX_ALIVE) this.anims.splice(0, this.anims.length - MAX_ALIVE);
    // A call that never got its result.
    for (const [id, at] of this.arrivals) if (now - at > 600_000) this.arrivals.delete(id);
  }

  /** What is seen at a moment. */
  at(now: number): Anim[] {
    this.prune(now);
    return this.anims.filter((a) => a.start <= now);
  }

  /** Something moves or is about to. */
  get busy(): boolean {
    return this.anims.length > 0;
  }

  /** When the last of them ends; 0 without any. */
  get until(): number {
    return this.anims.reduce((max, a) => Math.max(max, a.end), 0);
  }

  /** The first call to the node has arrived, or there was none to wait for. */
  reached(node: NodeKey, now: number): boolean {
    return (this.litAt.get(node) ?? 0) <= now;
  }

  clear(): void {
    this.anims = [];
    this.arrivals.clear();
    this.litAt.clear();
  }
}

/** Where a value from 0 to 1 is in the life of an animation. */
export const progress = (a: Span, now: number): number =>
  Math.min(Math.max((now - a.start) / (a.end - a.start), 0), 1);

/** Slow at both ends. */
export const ease = (t: number): number => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2);
