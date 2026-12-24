/**
 * Notices about running sessions while the user looks elsewhere: one waits for
 * them, ended in the middle of its work, or is stuck. Off until switched on.
 * The server waits for the changes, because a page in the background may run
 * its timers only once a minute. A notice stays in the notification centre of
 * the system, so it has no session name, which may retell a prompt.
 */
import type { LiveListResult, LiveSessionInfo, SessionRef } from "@daedalyze/server/protocol";
import { useEffect, useRef } from "react";
import { useTransport } from "../api.ts";
import { shortId } from "../format.ts";
import { vendorLabel } from "../labels.ts";
import type { Alert } from "../screens/live/alerts.ts";
import type { LiveFeed } from "../screens/live/feed.ts";
import { useUi } from "../store.ts";
import type { Notice, Transport } from "../transport.ts";

/** How long one request waits for a change of the list. */
const WAIT_MS = 20_000;
const RETRY_MS = 5000;
/** Pause after an answer that came at once and without news. */
const EMPTY_MS = 1000;
/** One trouble gives more than one hint: the next notice about it comes no sooner. */
const STUCK_QUIET_MS = 60_000;

const TEXT = {
  // Some shells say `idle` also while a permission dialog is open.
  waits: "waits for you",
  permission: "needs your permission",
  answer: "needs your answer",
  ended: "ended while it was working",
  stuck: "may be stuck: its calls keep failing",
  slow: "may be stuck: a call runs far longer than usual",
} as const;

const keyOf = (s: SessionRef) => `${s.vendor}/${s.sessionId}`;

export function noticeOf({ vendor, sessionId }: SessionRef, what: keyof typeof TEXT): Notice {
  return {
    text: `${vendorLabel(vendor)} session ${shortId(sessionId)} ${TEXT[what]}.`,
    session: { vendor, sessionId },
  };
}

/** What changed between two lists that the user may be waiting for. */
export function noticesBetween(
  before: readonly LiveSessionInfo[],
  after: readonly LiveSessionInfo[],
): Notice[] {
  const known = new Set(before.map(keyOf));
  const now = new Map(after.map((s) => [keyOf(s), s]));
  // `/clear` ends a session and starts the next one: nobody has to be told.
  const replaced = new Set(after.filter((s) => !known.has(keyOf(s))).map((s) => s.vendor));
  return before.flatMap((s) => {
    const next = now.get(keyOf(s));
    if (next?.status === "waiting" && s.status !== "waiting") {
      // `other` is a dialog, often one the user has opened.
      const { waitingFor } = next;
      return waitingFor && waitingFor !== "other" ? [noticeOf(s, waitingFor)] : [];
    }
    if (s.status !== "busy") return [];
    if (!next) return replaced.has(s.vendor) ? [] : [noticeOf(s, "ended")];
    return next.status === "idle" ? [noticeOf(s, "waits")] : [];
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

/** Shows a notice unless it is switched off or the user is looking at the page. */
function show(transport: Transport, notice: Notice): void {
  if (useUi.getState().liveNotices && !document.hasFocus()) transport.notices?.show(notice);
}

export function useStuckNotice(feed: LiveFeed): void {
  const transport = useTransport();
  useEffect(
    () => watchStuck(feed, () => show(transport, noticeOf(feed.ref, "stuck"))),
    [feed, transport],
  );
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
    show(transport, noticeOf({ vendor, sessionId }, "slow"));
  }, [slow, transport, vendor, sessionId]);
}

/** Watches the list of running sessions while notices are on, whatever screen is open. */
export function useNotices(): void {
  const transport = useTransport();
  const on = useUi((s) => s.liveNotices) && transport.notices !== undefined;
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
        for (const notice of noticesBetween(last.sessions, next.sessions)) show(transport, notice);
      if (last?.cursor === next.cursor && Date.now() - asked < EMPTY_MS) pause = EMPTY_MS;
      last = next;
    } catch {
      pause = RETRY_MS;
    }
    if (pause && !signal.aborted) await new Promise((done) => setTimeout(done, pause));
  }
}
