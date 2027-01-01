import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type HarnessAdapter,
  type LiveSession,
  logsNoHooks,
  type RepoRef,
  type RunName,
  type TraceFollower,
} from "@daedalyze/adapter-kit";
import { bindEvents } from "@daedalyze/engine";
import type { TraceEvent } from "@daedalyze/ir";
import type { SessionLabel } from "@daedalyze/store";
import { callText } from "./call-text.ts";
import { hintConfig } from "./hint-config.ts";
import { ADAPTERS, builtinsByVendor, type Harness, homeOf, homeRef } from "./host.ts";
import { crewOf } from "./live-crew.ts";
import { LiveModel } from "./live-model.ts";
import type {
  LiveCrew,
  LiveCrewsResult,
  LiveEventsParams,
  LiveEventsResult,
  LiveListParams,
  LiveListResult,
  LiveSessionInfo,
  SessionRef,
} from "./protocol.ts";
import { modelStructure } from "./session-hints.ts";

/** How often a followed log is read while somebody waits for its events. */
const POLL_MS = 200;
/** How often the vendor's list of running sessions is read while somebody waits for a change. */
const STATUS_MS = 1000;
/** A session nobody asked about for this long is no longer followed. */
const FORGET_MS = 60_000;
/** Events per response; the rest follows with the next cursor. */
const PAGE = 5000;
/** Longest wait of one `live/events` or `live/list` call. */
export const MAX_WAIT_MS = 25_000;

/** Reads of the log of an ended session: subagents of subagents and ends come with later ones. */
const PAST_READS = 4;

interface Followed {
  adapter: HarnessAdapter;
  info: LiveSessionInfo;
  /** Revision of the last change of `info`. */
  infoRev: number;
  statusAt: number;
  follower?: TraceFollower;
  /** The texts of calls are read and sent too; held apart, only while somebody asks for them. */
  texts: boolean;
  /** Not running when it was asked for: read once, to its end. */
  past: boolean;
  /** Names one run of revisions; a new one makes every cursor given out before start over. */
  epoch: string;
  rev: number;
  /** By `seq`, in the order of their last change; `first`: the revision it came with. */
  events: Map<
    number,
    { rev: number; first: number; event: TraceEvent; text?: string; run?: RunName }
  >;
  /**
   * The events up to a revision, folded; only for who asks what the session has called.
   * Its tokens may be those from before a correction.
   */
  folded?: { model: LiveModel; epoch: string; rev: number };
  readAt: number;
  reading?: Promise<void>;
  askedAt: number;
}

/** Corrected later, these change tokens, a decision or a version: nothing of what a session has called. */
const NO_CALLS = new Set<TraceEvent["type"]>(["model.call", "hook.fired", "session.start"]);

/** Longest name of a subagent run or of a group of them. */
const NAME = 60;

const untold = ({ traceGaps }: HarnessAdapter, running: boolean): Partial<LiveSessionInfo> => {
  const list: LiveSessionInfo["untold"] = [];
  if (running && traceGaps?.waits) list.push("waits");
  if (logsNoHooks(traceGaps)) list.push("hooks");
  return list.length > 0 ? { untold: list } : {};
};

const infoOf = (adapter: HarnessAdapter, s: LiveSession): LiveSessionInfo => ({
  vendor: adapter.id,
  sessionId: s.sessionId,
  cwd: s.cwd,
  running: true,
  status: s.status,
  ...(s.waitingFor ? { waitingFor: s.waitingFor } : {}),
  ...(s.since ? { since: s.since } : {}),
  ...(s.name ? { name: s.name } : {}),
  ...(s.startedAt ? { startedAt: s.startedAt } : {}),
  ...(s.vendorVersion ? { vendorVersion: s.vendorVersion } : {}),
  ...(s.entrypoint ? { entrypoint: s.entrypoint } : {}),
  via: s.via,
  started: s.source !== undefined,
  ...untold(adapter, true),
});

/**
 * Running sessions and their events. A session is followed while a client
 * keeps asking for its events; everything stays in memory, the trace store is
 * not touched. Clients pull with a cursor and may wait for news, so every
 * transport works, and a client that goes away leaves nothing to clean up.
 */
/** What waits for the user comes first; the rest, and those among themselves, newest first. */
export const waitingFirst = (
  a: Pick<LiveSessionInfo, "status" | "startedAt">,
  b: Pick<LiveSessionInfo, "status" | "startedAt">,
): number =>
  Number(b.status === "waiting") - Number(a.status === "waiting") ||
  (b.startedAt ?? "").localeCompare(a.startedAt ?? "");

export class LiveSessions {
  private readonly followed = new Map<string, Followed>();

  constructor(
    private readonly harness: () => Promise<Harness>,
    /** Home directory with the vendor logs; default: the user's home. */
    private readonly home?: string,
    /** Imported events of a session, bound to the harness; `undefined`: not imported. */
    private readonly imported?: (ref: SessionRef) => Promise<readonly TraceEvent[] | undefined>,
    /** Own names and pins, read anew each time: another window may change them. */
    private readonly labels?: () => Promise<(ref: SessionRef) => { label?: SessionLabel }>,
  ) {}

  /** The harness changed: events have to be bound to it again. */
  clear(): void {
    this.followed.clear();
  }

  /** The own name or pin of a session changed: who waits for its events is told at once. */
  relabelled(ref: SessionRef): void {
    for (const entry of this.followed.values()) {
      if (entry.info.vendor === ref.vendor && entry.info.sessionId === ref.sessionId)
        entry.infoRev = ++entry.rev;
    }
  }

  private async repo(): Promise<RepoRef> {
    return { root: (await this.harness()).repo.root, ...homeRef(this.home) };
  }

  async list(params: LiveListParams = {}, signal?: AbortSignal): Promise<LiveListResult> {
    const deadline = Date.now() + Math.min(params.waitMs ?? 0, MAX_WAIT_MS);
    for (;;) {
      signal?.throwIfAborted();
      const list = await this.running();
      const left = deadline - Date.now();
      if (list.cursor !== params.cursor || left <= 0) return list;
      await sleep(Math.min(STATUS_MS, left), undefined, { signal });
    }
  }

  private async running(): Promise<LiveListResult> {
    const repo = await this.repo();
    const adapters = ADAPTERS.filter((a) => a.liveSessions && a.followTrace);
    const lists = await Promise.all(
      adapters.map(async (a) => ((await a.liveSessions?.(repo)) ?? []).map((s) => infoOf(a, s))),
    );
    const labelled = await this.labels?.();
    const sessions = lists
      .flat()
      .map((s) => ({ ...s, ...labelled?.(s) }))
      .sort(waitingFirst);
    return {
      cursor: createHash("sha256").update(JSON.stringify(sessions)).digest("hex").slice(0, 16),
      sessions,
      vendors: adapters.map((a) => a.id),
    };
  }

  /** What each running session has called so far. */
  async crews(): Promise<LiveCrewsResult> {
    const crews: LiveCrew[] = [];
    // One after the other: the log of a long session is large when it is read for the first time.
    for (const { vendor, sessionId, started } of (await this.running()).sessions) {
      const crew = started ? await this.crew({ vendor, sessionId }) : undefined;
      if (crew) crews.push(crew);
    }
    return { crews };
  }

  /** Of one session; a log that cannot be read now must not cost the others theirs. */
  private async crew(ref: SessionRef): Promise<LiveCrew | undefined> {
    const entry = await this.entry(ref).catch(() => undefined);
    if (!entry) return undefined;
    const model = await this.read(entry)
      .then(() => this.fold(entry))
      .catch(() => entry.folded?.model);
    return model && crewOf(model, entry.info, Date.now());
  }

  private async fold(entry: Followed): Promise<LiveModel> {
    const harness = await this.harness();
    const { epoch, events, rev } = entry;
    const known = entry.folded?.epoch === epoch ? entry.folded : undefined;
    const since = known?.rev ?? 0;
    const fresh = [...events].filter(([, e]) => e.rev > since);
    const corrected = fresh.filter(([, e]) => e.first <= since);
    // An event cannot be taken back out of the model: all of them once more, if it matters here.
    const goesOn = known && corrected.every(([, e]) => NO_CALLS.has(e.event.type));
    const model = goesOn
      ? known.model
      : new LiveModel(
          { ...modelStructure(harness), links: [], hints: hintConfig(harness.config) },
          entry.info.vendor,
        );
    model.fold(
      (goesOn ? fresh.filter(([, e]) => e.first > since) : [...events]).map(
        ([seq, { event, run }]) => ({
          seq,
          event,
          ...(run ? { run } : {}),
        }),
      ),
    );
    entry.folded = { model, epoch, rev };
    return model;
  }

  /** Events after the cursor; waits up to `waitMs` for the first one. `undefined`: not running. */
  async events(
    params: LiveEventsParams,
    signal?: AbortSignal,
  ): Promise<LiveEventsResult | undefined> {
    const deadline = Date.now() + Math.min(params.waitMs ?? 0, MAX_WAIT_MS);
    for (;;) {
      signal?.throwIfAborted();
      const entry = await this.entry(params);
      if (!entry) return undefined;
      await this.read(entry);
      const result = this.since(entry, params.cursor);
      if (result.news || Date.now() >= deadline) {
        const { reply } = result;
        const labelled = await this.labels?.();
        return { ...reply, session: { ...reply.session, ...labelled?.(reply.session) } };
      }
      await sleep(Math.min(POLL_MS, Math.max(1, deadline - Date.now())), undefined, { signal });
    }
  }

  private async entry(ref: LiveEventsParams): Promise<Followed | undefined> {
    const now = Date.now();
    for (const [key, e] of this.followed)
      if (now - e.askedAt > FORGET_MS) this.followed.delete(key);
    const texts = ref.texts === true;
    const key = [ref.vendor, ref.sessionId, texts].join("\u0000");
    const known = this.followed.get(key);
    // Asked for from the start again, a past session may have been resumed since.
    if (known && !(known.past && !ref.cursor)) {
      known.askedAt = now;
      return known;
    }
    const adapter = ADAPTERS.find((a) => a.id === ref.vendor);
    const session = await this.find(adapter, ref.sessionId);
    if (adapter && !session && ref.past) {
      const past = await this.past(adapter, ref, texts);
      if (past) this.followed.set(key, past);
      return past;
    }
    if (!adapter || !session) return undefined;
    if (known?.past) this.followed.delete(key);
    // Another call for the same session may have been faster.
    const made = this.followed.get(key) ?? {
      adapter,
      info: infoOf(adapter, session),
      infoRev: 0,
      statusAt: now,
      ...(session.source ? { follower: adapter.followTrace?.(session.source, { texts }) } : {}),
      texts,
      past: false,
      epoch: randomUUID(),
      rev: 0,
      events: new Map(),
      readAt: 0,
      askedAt: now,
    };
    this.followed.set(key, made);
    return made;
  }

  /** A session that has ended: from its log while there is one, else as it was imported. */
  private async past(
    adapter: HarnessAdapter,
    ref: SessionRef,
    texts: boolean,
  ): Promise<Followed | undefined> {
    const repo = await this.repo();
    const source = adapter.followTrace
      ? (await adapter.traceSources?.(repo))?.find((s) => s.sessionId === ref.sessionId)
      : undefined;
    const stored = source ? undefined : await this.imported?.(ref);
    if (!source && !stored) return undefined;
    const now = Date.now();
    const entry: Followed = {
      adapter,
      info: {
        vendor: adapter.id,
        sessionId: ref.sessionId,
        cwd: repo.root,
        running: false,
        status: "unknown",
        via: "log",
        started: true,
        ...untold(adapter, false),
      },
      infoRev: 0,
      statusAt: now,
      texts,
      past: true,
      epoch: randomUUID(),
      rev: 0,
      events: new Map(),
      readAt: 0,
      askedAt: now,
    };
    if (source) {
      entry.follower = adapter.followTrace?.(source, { texts, ended: true });
      for (let i = 0; i < PAST_READS; i++) await this.take(entry);
      entry.follower = undefined;
    } else
      stored?.forEach((event, seq) => {
        const rev = ++entry.rev;
        entry.events.set(seq, { rev, first: rev, event });
      });
    const start = [...entry.events.values()].find((e) => e.event.type === "session.start")?.event;
    if (start?.type === "session.start") {
      entry.info.startedAt = start.ts;
      if (start.cwd) entry.info.cwd = start.cwd;
      if (start.vendorVersion) entry.info.vendorVersion = start.vendorVersion;
    }
    return entry;
  }

  private async find(
    adapter: HarnessAdapter | undefined,
    sessionId: string,
  ): Promise<LiveSession | undefined> {
    if (!adapter?.liveSessions || !adapter.followTrace) return undefined;
    return (await adapter.liveSessions(await this.repo())).find((s) => s.sessionId === sessionId);
  }

  /** Reads what is new; calls that come together share one read. */
  private read(entry: Followed): Promise<void> {
    if (entry.reading) return entry.reading;
    if (Date.now() - entry.readAt < POLL_MS) return Promise.resolve();
    entry.reading = this.readNow(entry).finally(() => {
      entry.reading = undefined;
      entry.readAt = Date.now();
    });
    return entry.reading;
  }

  private async readNow(entry: Followed): Promise<void> {
    // The status first: once a session is gone, its log is complete and read below.
    if (entry.info.running && Date.now() - entry.statusAt >= STATUS_MS) {
      entry.statusAt = Date.now();
      const session = await this.find(entry.adapter, entry.info.sessionId);
      const info: LiveSessionInfo = session
        ? infoOf(entry.adapter, session)
        : {
            ...entry.info,
            running: false,
            status: "unknown",
            waitingFor: undefined,
            since: undefined,
          };
      if (JSON.stringify(info) !== JSON.stringify(entry.info)) {
        entry.info = info;
        entry.infoRev = ++entry.rev;
      }
      if (session?.source) {
        const { texts } = entry;
        entry.follower ??= entry.adapter.followTrace?.(session.source, { texts });
      }
    }
    await this.take(entry);
  }

  /** Takes in what the log has more than before. */
  private async take(entry: Followed): Promise<void> {
    if (!entry.follower) return;
    // Loaded first: a config that cannot be read must not cost events already taken.
    const harness = await this.harness();
    const batch = await entry.follower.poll();
    if (batch.reset) {
      entry.epoch = randomUUID();
      entry.events.clear();
    }
    if (batch.events.length === 0) return;
    const paths = { root: harness.repo.root, home: this.home ?? homedir() };
    const named = ({ name, group }: RunName): RunName => ({
      ...(name ? { name: callText(name, paths, NAME) } : {}),
      ...(group ? { group: { id: group.id, name: callText(group.name, paths, NAME) } } : {}),
    });
    const { events } = bindEvents(
      harness.ir,
      batch.events.map((e) => e.event),
      {
        root: harness.repo.root,
        ...homeOf(harness),
        builtins: builtinsByVendor(),
      },
    );
    batch.events.forEach(({ seq, text, run }, i) => {
      const rev = ++entry.rev;
      const first = entry.events.get(seq)?.first ?? rev;
      // Deleted first: a changed event moves to the end of the map.
      entry.events.delete(seq);
      entry.events.set(seq, {
        rev,
        first,
        event: events[i] as TraceEvent,
        ...(entry.texts && text ? { text: callText(text, paths) } : {}),
        ...(run ? { run: named(run) } : {}),
      });
    });
  }

  private since(
    entry: Followed,
    cursor: string | undefined,
  ): { news: boolean; reply: LiveEventsResult } {
    const [epoch, at] = cursor?.split(".") ?? [];
    const known = epoch === entry.epoch && /^\d+$/.test(at ?? "");
    const after = known ? Number(at) : -1;
    const events: LiveEventsResult["events"] = [];
    let last = entry.rev;
    let more = false;
    for (const [seq, { rev, event, text, run }] of entry.events) {
      if (rev <= after) continue;
      if (events.length === PAGE) {
        more = true;
        break;
      }
      events.push({ seq, event, ...(text ? { text } : {}), ...(run ? { run } : {}) });
      last = rev;
    }
    return {
      news: !known || events.length > 0 || entry.infoRev > after,
      reply: {
        session: entry.info,
        cursor: `${entry.epoch}.${more ? last : entry.rev}`,
        reset: !known,
        events,
        more,
      },
    };
  }
}
