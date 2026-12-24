/**
 * Follows a running session: asks for its events with a cursor and a wait,
 * folds them into a `LiveModel` and tells who listens. The canvas hears every
 * batch at once; React renders at most a few times a second.
 */
import type {
  LiveEventsResult,
  LiveSessionInfo,
  SessionRef,
  StructureResult,
} from "@daedalyze/server/protocol";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useTransport } from "../../api.ts";
import { RpcError, type Transport } from "../../transport.ts";
import { type Effect, type FeedEvent, LiveModel } from "./model.ts";

/** How long one request waits for news. */
const WAIT_MS = 20_000;
/** React renders at most this often. */
const RENDER_MS = 250;
/** Pause after an answer that came at once and empty. */
const EMPTY_MS = 250;
const RETRY_MS = [500, 1000, 2000, 5000];
/** JSON-RPC code of a session that does not run (`ErrorCodes.NotFound`). */
const NOT_FOUND = -32002;

/** `gone`: it did not run when it was asked for. */
export type FeedPhase = "loading" | "following" | "ended" | "gone";

/** `jump`: what is shown is another moment; animations of the last one are over. */
export type EffectListener = (effects: readonly Effect[], jump?: boolean) => void;

export class LiveFeed {
  model: LiveModel;
  session: LiveSessionInfo | undefined;
  phase: FeedPhase = "loading";
  /** The last request failed; it is tried again. */
  error: Error | undefined;
  /** It had ended when it was asked for. */
  past = false;
  /** Grows with every event taken in. */
  changes = 0;
  /** Grows when the events so far are others: sent again, with commands or without. */
  generation = 0;

  private readonly events = new Map<number, FeedEvent>();
  private cursor: string | undefined;
  private texts = false;
  /** The answers up to `more: false` are history sent again, not news. */
  private behind = false;
  private version = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly renders = new Set<() => void>();
  private readonly effects = new Set<EffectListener>();

  constructor(
    private readonly transport: Pick<Transport, "request">,
    readonly ref: SessionRef,
    private structure: StructureResult,
  ) {
    this.model = new LiveModel(structure, ref.vendor);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.renders.add(listener);
    return () => this.renders.delete(listener);
  };
  readonly getVersion = (): number => this.version;

  /** More of the history is on its way: what is here so far is only its beginning. */
  get partial(): boolean {
    return this.behind;
  }

  /** Every event so far, in no order. */
  all(): Iterable<FeedEvent> {
    return this.events.values();
  }

  /** A model of the same components before the first event. */
  blank(): LiveModel {
    return new LiveModel(this.structure, this.ref.vendor);
  }

  /** Calls `listener` for every batch, also one that has nothing to animate. */
  onEffects(listener: EffectListener): () => void {
    this.effects.add(listener);
    return () => this.effects.delete(listener);
  }

  /** The config changed: the same events on the new components. */
  setStructure(structure: StructureResult): void {
    if (structure === this.structure) return;
    this.structure = structure;
    this.generation += 1;
    this.rebuild();
    this.tell([]);
  }

  /**
   * Ask for the commands of calls, or no longer. Taken away they are gone from
   * here at once; asked for, they come with the whole session, so `run` has to
   * start again.
   */
  setTexts(texts: boolean): void {
    if (texts === this.texts) return;
    this.texts = texts;
    this.cursor = undefined;
    if (texts) return;
    for (const [seq, { text: _, ...item }] of this.events) this.events.set(seq, item);
    this.generation += 1;
    this.rebuild();
    this.tell([]);
  }

  private rebuild(): void {
    this.model = new LiveModel(this.structure, this.ref.vendor);
    this.model.fold([...this.events.values()]);
  }

  /** Follows until the session ends or `signal` aborts. */
  async run(signal: AbortSignal): Promise<void> {
    let failures = 0;
    while (!signal.aborted) {
      const asked = Date.now();
      let batch: LiveEventsResult;
      try {
        batch = await this.transport.request(
          "live/events",
          {
            vendor: this.ref.vendor,
            sessionId: this.ref.sessionId,
            past: true,
            ...(this.cursor ? { cursor: this.cursor } : {}),
            ...(this.phase === "following" ? { waitMs: WAIT_MS } : {}),
            ...(this.texts ? { texts: true } : {}),
          },
          signal,
        );
      } catch (error) {
        if (signal.aborted) return;
        if (error instanceof RpcError && error.code === NOT_FOUND) {
          // The server forgot it, or it never ran.
          this.phase = this.session ? "ended" : "gone";
          if (this.session) this.session = { ...this.session, running: false };
          this.error = undefined;
          this.tell([]);
          return;
        }
        this.error = error as Error;
        this.tell([]);
        await pause(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] as number, signal);
        failures += 1;
        continue;
      }
      if (signal.aborted) return;
      failures = 0;
      this.error = undefined;
      this.take(batch);
      if (!batch.more && !batch.session.running) return;
      if (batch.events.length === 0 && Date.now() - asked < 50) await pause(EMPTY_MS, signal);
    }
  }

  /** Takes one answer in. Public for tests. */
  take(batch: LiveEventsResult): void {
    // What happened before attaching is shown as it stands, not played.
    const live = this.phase === "following" && !batch.reset && !this.behind;
    // A long history comes log by log, a subagent's after the main one: once all of it is here
    // it is folded anew in the order of time, on which sizes and hints depend.
    const complete = this.behind && !batch.more && !batch.reset;
    this.behind = batch.more && !live;
    if (!this.session) this.past = !batch.session.running;
    this.session = batch.session;
    this.cursor = batch.cursor;
    if (batch.reset) {
      this.events.clear();
      this.generation += 1;
    }
    if (batch.events.length > 0) this.changes += 1;
    const changed = batch.events.some((e) => this.events.has(e.seq));
    for (const e of batch.events) this.events.set(e.seq, e);
    let effects: Effect[] = [];
    if (batch.reset || changed || complete) {
      const known = this.model.calls;
      this.rebuild();
      // A changed event is a detail of an earlier one; what is new in the batch still plays.
      if (live) {
        for (const { event } of batch.events) {
          if (event.type !== "tool.call" && event.type !== "tool.result") continue;
          const call = this.model.calls.get(event.callId);
          const before = known.get(event.callId);
          if (call && !before && event.type === "tool.call") effects.push({ type: "call", call });
          if (call?.status && !before?.status && event.type === "tool.result")
            effects.push({ type: "result", call });
        }
      }
    } else {
      effects = this.model.fold(batch.events);
      if (!live) effects = [];
    }
    if (!batch.more) this.phase = batch.session.running ? "following" : "ended";
    this.tell(effects);
  }

  private tell(effects: readonly Effect[]): void {
    for (const listener of this.effects) listener(effects);
    if (this.timer) return;
    const render = () => {
      this.timer = undefined;
      this.version += 1;
      for (const listener of this.renders) listener();
    };
    this.timer = setTimeout(render, this.version === 0 ? 0 : RENDER_MS);
  }
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((done) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      done();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener("abort", finish, { once: true });
  });
}

/** Follows a session while the component is mounted; `texts`: with the commands of its calls. */
export function useLiveFeed(ref: SessionRef, structure: StructureResult, texts: boolean): LiveFeed {
  const transport = useTransport();
  const { vendor, sessionId } = ref;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new structure goes to the same feed
  const feed = useMemo(
    () => new LiveFeed(transport, { vendor, sessionId }, structure),
    [transport, vendor, sessionId],
  );
  useEffect(() => feed.setStructure(structure), [feed, structure]);
  useEffect(() => {
    feed.setTexts(texts);
    const stop = new AbortController();
    void feed.run(stop.signal);
    return () => stop.abort();
  }, [feed, texts]);
  useSyncExternalStore(feed.subscribe, feed.getVersion);
  return feed;
}
