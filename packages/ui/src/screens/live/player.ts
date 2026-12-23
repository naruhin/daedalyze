/**
 * Plays a session on the Live screen. At the edge it hands on what the feed
 * brings; away from it, it holds a model of its own, folded up to a moment,
 * and goes on from there by its own clock. A past session has no edge: it is
 * played from its start.
 *
 * The time of the bar is not that of the clock: waits longer than a few
 * seconds are cut short, or a night between two prompts would be all there is
 * to see. What is shown as time comes from the log.
 */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import type { EffectListener, FeedPhase, LiveFeed } from "./feed.ts";
import type { Effect, FeedEvent, LiveModel } from "./model.ts";

/** What the canvas and the panels show, whether it runs now or is played. */
export interface View {
  readonly model: LiveModel;
  readonly session: LiveSessionInfo | undefined;
  readonly phase: FeedPhase;
  /** The moment shown, in milliseconds since 1970: now, or a moment of the log. */
  clock(): number;
  /** Nothing goes on by itself. */
  readonly frozen: boolean;
  onEffects(listener: EffectListener): () => void;
}

/** Longest wait between two events on the bar. */
export const WAIT_MS = 3000;
export const SPEEDS = [1, 2, 5, 10, 30, 100] as const;
/** A session is first played at the lowest speed that shows it within this time. */
const SHOW_MS = 180_000;
/** Between two steps of the playback. */
const TICK_MS = 50;
/** The bar is rendered at most this often while it plays. */
const RENDER_MS = 200;

export type MomentKind = "prompt" | "error" | "denied" | "compacted" | "hint";
export interface Moment {
  /** On the bar. */
  at: number;
  kind: MomentKind;
}

/** A session laid out on the bar. */
export interface Reel {
  events: readonly FeedEvent[];
  /** Time of each event by the clock. */
  times: readonly number[];
  /** Its place on the bar, with the long waits cut short. */
  places: readonly number[];
  length: number;
  moments: readonly Moment[];
}

/** `hints`: times at which there was something to say. */
export function reelOf(source: Iterable<FeedEvent>, hints: readonly string[] = []): Reel {
  const events = [...source].sort((a, b) =>
    a.event.ts < b.event.ts ? -1 : a.event.ts > b.event.ts ? 1 : a.seq - b.seq,
  );
  const times: number[] = [];
  const places: number[] = [];
  const moments: Moment[] = [];
  let place = 0;
  for (const { event } of events) {
    const before = times.at(-1);
    const time = Date.parse(event.ts) || before || 0;
    if (before !== undefined) place += Math.min(Math.max(time - before, 0), WAIT_MS);
    times.push(time);
    places.push(place);
    const kind = momentOf(event);
    if (kind) moments.push({ at: place, kind });
  }
  const reel = { events, times, places, length: place, moments };
  for (const ts of hints) moments.push({ at: placeAt(reel, Date.parse(ts)), kind: "hint" });
  moments.sort((a, b) => a.at - b.at);
  return reel;
}

function momentOf(e: FeedEvent["event"]): MomentKind | undefined {
  switch (e.type) {
    case "prompt.submitted":
      return "prompt";
    case "context.compacted":
      return "compacted";
    case "error":
      return "error";
    case "tool.result":
      return e.status === "error" ? "error" : e.status === "denied" ? "denied" : undefined;
    default:
      return undefined;
  }
}

/** How many events have happened at a place of the bar. */
export function countAt(reel: Reel, place: number): number {
  let low = 0;
  let high = reel.places.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((reel.places[mid] as number) <= place) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The time of the clock at a place of the bar: inside a wait it runs faster. */
export function timeAt(reel: Reel, place: number): number {
  const n = countAt(reel, place);
  const [time, from] = [reel.times[n - 1], reel.places[n - 1]];
  if (time === undefined || from === undefined) return reel.times[0] ?? 0;
  const [next, to] = [reel.times[n], reel.places[n]];
  if (next === undefined || to === undefined || to <= from) return time;
  return time + ((place - from) / (to - from)) * (next - time);
}

/** The place of a time of the clock. */
export function placeAt(reel: Reel, time: number): number {
  let n = 0;
  while (n < reel.times.length && (reel.times[n] as number) <= time) n++;
  if (n === 0) return 0;
  const from = reel.places[n - 1] as number;
  const [next, to] = [reel.times[n], reel.places[n]];
  const at = reel.times[n - 1] as number;
  if (next === undefined || to === undefined || next <= at) return from;
  return from + ((time - at) / (next - at)) * (to - from);
}

/** The lowest speed that shows the whole reel in a few minutes. */
export const speedFor = (length: number): number =>
  SPEEDS.find((s) => length / s <= SHOW_MS) ?? (SPEEDS.at(-1) as number);

export class Player implements View {
  playing = false;
  speed = 1;
  /** Shows what the feed has, as it comes. */
  edge = true;
  /** On the bar; at the edge its end. */
  place = 0;

  private own: LiveModel | undefined;
  /** Events of the reel folded into `own`. */
  private folded = 0;
  private laid: { reel: Reel; changes: number; generation: number } | undefined;
  private chosen = false;
  private opened = false;
  private version = 0;
  private lastTick = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private renderer: ReturnType<typeof setTimeout> | undefined;
  private readonly renders = new Set<() => void>();
  private readonly effects = new Set<EffectListener>();

  constructor(readonly feed: LiveFeed) {}

  /** Listens to the feed until the returned function is called. */
  connect(): () => void {
    const off = this.feed.onEffects((effects) => {
      this.open();
      // At the edge the feed itself says when to render.
      if (this.edge) this.emit(effects);
      else this.follow();
    });
    this.open();
    return () => {
      off();
      this.halt();
      clearTimeout(this.renderer);
      this.renderer = undefined;
    };
  }

  // ---------- what is shown ----------

  get model(): LiveModel {
    return this.edge ? this.feed.model : (this.own ?? this.feed.model);
  }
  get phase(): FeedPhase {
    return this.feed.phase;
  }
  get frozen(): boolean {
    return !this.edge && !this.playing;
  }
  get reel(): Reel {
    const { changes, generation } = this.feed;
    const { laid } = this;
    if (laid && this.feed.partial) return laid.reel;
    if (!laid || laid.changes !== changes || laid.generation !== generation) {
      const reel = reelOf(
        this.feed.all(),
        this.feed.model.hints.list.map((h) => h.ts),
      );
      this.laid = { reel, changes, generation };
      return reel;
    }
    return laid.reel;
  }
  /** Away from the edge: what the session did at the moment shown. */
  get session(): LiveSessionInfo | undefined {
    const { session } = this.feed;
    if (this.edge || !session) return session;
    const { events } = this.reel;
    if (this.folded >= events.length) return session;
    // Nothing of the main agent until the next prompt: it waited for the user.
    let next = this.folded;
    while (next < events.length && (events[next]?.event.agentPath.length ?? 0) > 1) next++;
    const waits = events[next]?.event.type === "prompt.submitted";
    return { ...session, running: true, status: waits ? "idle" : "busy" };
  }
  clock(): number {
    return this.edge ? Date.now() : timeAt(this.reel, this.place);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.renders.add(listener);
    return () => this.renders.delete(listener);
  };
  readonly getVersion = (): number => this.version;
  onEffects(listener: EffectListener): () => void {
    this.effects.add(listener);
    return () => this.effects.delete(listener);
  }

  // ---------- control ----------

  play(): void {
    if (this.edge) {
      // The end of a session that has ended: from the start again.
      if (this.feed.session?.running) return;
      this.seek(0);
    } else if (this.place >= this.reel.length) {
      if (this.feed.session?.running) {
        this.toEdge();
        return;
      }
      this.seek(0);
    }
    this.playing = true;
    this.lastTick = Date.now();
    this.ticker ??= setInterval(() => this.tick(), TICK_MS);
    this.tell([]);
  }

  pause(): void {
    if (this.edge) this.seek(this.reel.length);
    this.halt();
    this.tell([]);
  }

  /** Shows a place of the bar as it stood; nothing flies. */
  seek(place: number): void {
    const { reel } = this;
    this.place = Math.min(Math.max(place, 0), reel.length);
    const count = countAt(reel, this.place);
    if (this.edge || !this.own || count < this.folded) this.start();
    this.edge = false;
    this.advance(count);
    this.lastTick = Date.now();
    this.tell([], true);
  }

  /** Shows the moment of a time of the log. */
  seekTime(ts: string): void {
    this.seek(placeAt(this.reel, Date.parse(ts)));
  }

  /** To the next or the last moment of a kind worth a look, or to the end or the start. */
  jump(direction: 1 | -1, kinds?: readonly MomentKind[]): void {
    const at = this.edge ? this.reel.length : this.place;
    // While it plays, "back" has to get past the moment just shown.
    const slack = this.playing && !this.edge ? 700 * this.speed : 1;
    const moments = this.reel.moments.filter((m) => !kinds || kinds.includes(m.kind));
    const to =
      direction > 0
        ? moments.find((m) => m.at > at + 1)
        : moments.findLast((m) => m.at < at - slack);
    if (to || !this.edge || direction < 0)
      this.seek(to?.at ?? (direction > 0 ? this.reel.length : 0));
  }

  setSpeed(speed: number): void {
    this.speed = speed;
    this.chosen = true;
    this.render(true);
  }

  /** Back to what runs now. */
  toEdge(): void {
    this.halt();
    this.edge = true;
    this.own = undefined;
    this.folded = 0;
    this.tell([], true);
  }

  // ---------- inside ----------

  /** The first full answer of a session that has ended starts its replay. */
  private open(): void {
    const { phase, session } = this.feed;
    if (this.opened || phase === "loading") return;
    this.opened = true;
    if (phase !== "ended" || session?.running || !this.feed.past) return;
    if (!this.chosen) this.speed = speedFor(this.reel.length);
    this.seek(0);
    this.play();
  }

  /** The feed has more, or something else: keep the moment shown. */
  private follow(): void {
    // As laid out before the news.
    const before = this.laid?.reel;
    const { reel } = this;
    if (reel === before || (before && this.sameUntil(before, reel))) {
      this.render();
      return;
    }
    this.place = placeAt(reel, before ? timeAt(before, this.place) : 0);
    this.start();
    this.advance(countAt(reel, this.place));
    this.tell([], true);
  }

  private sameUntil(before: Reel, now: Reel): boolean {
    for (let i = 0; i < this.folded; i++) if (before.events[i] !== now.events[i]) return false;
    return true;
  }

  private start(): void {
    this.own = this.feed.blank();
    this.folded = 0;
  }

  private advance(count: number) {
    const next = this.reel.events.slice(this.folded, count);
    this.folded = Math.max(this.folded, count);
    return next.length > 0 && this.own ? this.own.fold(next) : [];
  }

  private tick(): void {
    const now = Date.now();
    // A tab in the background is called rarely: go on, do not leap.
    const passed = Math.min(now - this.lastTick, 250);
    this.lastTick = now;
    const { reel } = this;
    this.place = Math.min(this.place + passed * this.speed, reel.length);
    const effects = this.advance(countAt(reel, this.place));
    if (this.place >= reel.length) {
      if (this.feed.session?.running) {
        this.toEdge();
        return;
      }
      this.halt();
    }
    if (effects.length > 0 || !this.playing) this.tell(effects);
    else this.render();
  }

  private halt(): void {
    this.playing = false;
    clearInterval(this.ticker);
    this.ticker = undefined;
  }

  private emit(...news: Parameters<EffectListener>): void {
    for (const listener of this.effects) listener(...news);
  }

  private tell(effects: readonly Effect[], jump?: boolean): void {
    this.emit(effects, jump);
    this.render(jump);
  }

  /** `now`: the user did something and wants to see it. */
  private render(now = false): void {
    if (now) {
      clearTimeout(this.renderer);
      this.renderer = undefined;
    }
    if (this.renderer) return;
    this.renderer = setTimeout(
      () => {
        this.renderer = undefined;
        this.version += 1;
        for (const listener of this.renders) listener();
      },
      this.playing && !now ? RENDER_MS : 0,
    );
  }
}

/** The player of a feed while the component is mounted. */
export function usePlayer(feed: LiveFeed): Player {
  const player = useMemo(() => new Player(feed), [feed]);
  useEffect(() => player.connect(), [player]);
  useSyncExternalStore(player.subscribe, player.getVersion);
  return player;
}
