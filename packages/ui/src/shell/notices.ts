/**
 * Notices about running sessions while the user looks elsewhere: one waits for
 * them, ended in the middle of its work, is stuck, or is close to a compaction.
 * Each is off until switched on.
 * The server waits for the changes, because a page in the background may run
 * its timers only once a minute. A notice stays in the notification centre of
 * the system, so it has no session name, which may retell a prompt.
 */
import type {
  CompactionLimit,
  LiveListResult,
  LiveSessionInfo,
  SessionRef,
} from "@daedalyze/server/protocol";
import { useEffect, useRef } from "react";
import { useRpc, useTransport } from "../api.ts";
import { shortId } from "../format.ts";
import { vendorLabel } from "../labels.ts";
import type { Alert } from "../screens/live/alerts.ts";
import type { LiveFeed } from "../screens/live/feed.ts";
import { headroomOf, shownRun } from "../screens/live/model.ts";
import { type NoticeKind, useUi } from "../store.ts";
import type { Notice, Transport } from "../transport.ts";

/** How long one request waits for a change of the list. */
const WAIT_MS = 20_000;
const RETRY_MS = 5000;
/** Pause after an answer that came at once and without news. */
const EMPTY_MS = 1000;
/** One trouble gives more than one hint: the next notice about it comes no sooner. */
const STUCK_QUIET_MS = 60_000;
/** A context this full, of the size where it is usually compacted, is close to a compaction. */
const CLOSE = 0.9;
/** Below this it has been emptied: the next time it fills is told again. */
const EMPTIED = 0.5;

const TEXT = {
  // Some shells say `idle` also while a permission dialog is open.
  waits: "waits for you",
  permission: "needs your permission",
  answer: "needs your answer",
  ended: "ended while it was working",
  stuck: "may be stuck: its calls keep failing",
  slow: "may be stuck: a call runs far longer than usual",
  compaction: "is close to a compaction",
} as const;
type What = keyof typeof TEXT;

const KIND: Record<What, NoticeKind> = {
  waits: "turn",
  permission: "asks",
  answer: "asks",
  ended: "ended",
  stuck: "stuck",
  slow: "stuck",
  compaction: "compaction",
};
/** The events that the list of running sessions tells of, for all of them. */
const OF_THE_LIST: readonly NoticeKind[] = ["turn", "asks", "ended"];

const keyOf = (s: SessionRef) => `${s.vendor}/${s.sessionId}`;

export function noticeOf({ vendor, sessionId }: SessionRef, what: What): Notice {
  return {
    text: `${vendorLabel(vendor)} session ${shortId(sessionId)} ${TEXT[what]}.`,
    session: { vendor, sessionId },
  };
}

/** What changed between two lists that the user may be waiting for. */
export function noticesBetween(
  before: readonly LiveSessionInfo[],
  after: readonly LiveSessionInfo[],
): { session: SessionRef; what: What }[] {
  const known = new Set(before.map(keyOf));
  const now = new Map(after.map((s) => [keyOf(s), s]));
  // `/clear` ends a session and starts the next one: nobody has to be told.
  const replaced = new Set(after.filter((s) => !known.has(keyOf(s))).map((s) => s.vendor));
  return before.flatMap((session) => {
    const told = (what: What) => [{ session, what }];
    const s = session;
    const next = now.get(keyOf(s));
    if (next?.status === "waiting" && s.status !== "waiting") {
      // `other` is a dialog, often one the user has opened.
      const { waitingFor } = next;
      return waitingFor && waitingFor !== "other" ? told(waitingFor) : [];
    }
    if (s.status !== "busy") return [];
    if (!next) return replaced.has(s.vendor) ? [] : told("ended");
    return next.status === "idle" ? told("waits") : [];
  });
}

/** Calls `tell` when a followed session gets a new hint that it is stuck; its history is no news. */
export function watchStuck(
  feed: Pick<LiveFeed, "phase" | "partial" | "model" | "onEffects">,
  tell: () => void,
): () => void {
  let known: Set<string> | undefined;
  let toldAt = Number.NEGATIVE_INFINITY;
  const check = () => {
    if (feed.phase !== "following" || feed.partial) return;
    const ids = feed.model.hints.list
      .filter((h) => h.kind === "stuck" || h.kind === "same-failure")
      .map((h) => h.id);
    const before = known;
    known = new Set([...(before ?? []), ...ids]);
    if (!before || ids.every((id) => before.has(id))) return;
    if (Date.now() - toldAt < STUCK_QUIET_MS) return;
    toldAt = Date.now();
    tell();
  };
  check();
  return feed.onEffects(check);
}

/** Calls `tell` when the context of the main agent comes close to a compaction, once until it is emptied. */
export function watchRoom(
  feed: Pick<LiveFeed, "phase" | "partial" | "model" | "session" | "onEffects">,
  limits: readonly CompactionLimit[],
  tell: () => void,
): () => void {
  // What was full before it was looked at is no news.
  let quiet: boolean | undefined;
  const check = () => {
    if (feed.phase !== "following" || feed.partial) return;
    const { model } = feed;
    const run = shownRun(model, model.mainKey, feed.session, Date.now());
    const room = headroomOf(model, run, limits);
    const full = room && run?.context !== undefined ? run.context / room.limit : 0;
    const close = full >= CLOSE;
    if (close && quiet === false) tell();
    quiet = close || (quiet === true && full >= EMPTIED);
  };
  check();
  return feed.onEffects(check);
}

/** Shows a notice unless its kind is switched off or the user is looking at the page. */
function show(transport: Transport, session: SessionRef, what: What): void {
  if (useUi.getState().liveNotices.includes(KIND[what]) && !document.hasFocus())
    transport.notices?.show(noticeOf(session, what));
}

export function useStuckNotice(feed: LiveFeed): void {
  const transport = useTransport();
  useEffect(() => watchStuck(feed, () => show(transport, feed.ref, "stuck")), [feed, transport]);
}

export function useRoomNotice(feed: LiveFeed): void {
  const transport = useTransport();
  const on = useUi((s) => s.liveNotices.includes("compaction")) && transport.notices !== undefined;
  const { vendor } = feed.ref;
  const limits = useRpc("live/limits", { vendor }, { enabled: on }).data?.limits;
  useEffect(() => {
    if (!on || !limits) return;
    return watchRoom(feed, limits, () => show(transport, feed.ref, "compaction"));
  }, [on, feed, limits, transport]);
}

/** Tells of every call that runs far longer than usual, once; of several at a time together. */
export function useSlowNotice(ref: SessionRef, alerts: readonly Alert[]): void {
  const transport = useTransport();
  const told = useRef(new Set<string>());
  const slow = alerts
    .filter((a) => a.level === "stuck")
    .map((a) => a.id)
    .join("\n");
  const { vendor, sessionId } = ref;
  useEffect(() => {
    const fresh = slow.split("\n").filter((id) => id && !told.current.has(id));
    if (fresh.length === 0) return;
    for (const id of fresh) told.current.add(id);
    show(transport, { vendor, sessionId }, "slow");
  }, [slow, transport, vendor, sessionId]);
}

/** Watches the list of running sessions while notices are on, whatever screen is open. */
export function useNotices(): void {
  const transport = useTransport();
  const on =
    useUi((s) => OF_THE_LIST.some((k) => s.liveNotices.includes(k))) &&
    transport.notices !== undefined;
  useEffect(() => {
    if (!on) return;
    const stop = new AbortController();
    void watchList(transport, stop.signal);
    return () => stop.abort();
  }, [on, transport]);
}

async function watchList(transport: Transport, signal: AbortSignal): Promise<void> {
  let last: LiveListResult | undefined;
  while (!signal.aborted) {
    const asked = Date.now();
    let pause = 0;
    try {
      const next: LiveListResult = await transport.request(
        "live/list",
        last ? { cursor: last.cursor, waitMs: WAIT_MS } : undefined,
        signal,
      );
      if (signal.aborted) return;
      if (last)
        for (const { session, what } of noticesBetween(last.sessions, next.sessions))
          show(transport, session, what);
      if (last?.cursor === next.cursor && Date.now() - asked < EMPTY_MS) pause = EMPTY_MS;
      last = next;
    } catch {
      pause = RETRY_MS;
    }
    if (pause && !signal.aborted) await new Promise((done) => setTimeout(done, pause));
  }
}
