/**
 * The page that has this one in a frame. It may send what happens to the work of a session
 * outside of it, and ask for a session at a moment; it is told what the user clicked. Only
 * the window right around this one is heard, and the server lets only pages the user named
 * be that window (`--frame-ancestor`). Without a frame nothing of this runs.
 */
import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { useEffect, useSyncExternalStore } from "react";
import type { Alert } from "../screens/live/alerts.ts";
import { sessionsOf } from "../screens/live/isles.ts";
import { groupsOf, SESSION_ID, type WorkGroup } from "../screens/live/works.ts";
import { useUi } from "../store.ts";

/** Sessions of this vendor are the ones such a page knows. */
const VENDOR = "claude-code";

export interface Host {
  /** It can show the terminal of a session. */
  terminal: boolean;
  groups: readonly WorkGroup[];
  /** Sessions it knows to run on this computer, in any directory. */
  sessions: readonly LiveSessionInfo[];
  /** A moment to show once its session is here. */
  wanted?: { session: string; at: string | null };
}

const NOBODY: Host = { terminal: false, groups: [], sessions: [] };
let host = NOBODY;
/** Of the page around this one; known after its first message. */
let origin: string | undefined;
const listeners = new Set<() => void>();

function change(next: Partial<Host>): void {
  host = { ...host, ...next };
  for (const listener of listeners) listener();
}

/** Takes in one message; what does not have the right shape is dropped. */
export function hear(data: unknown): void {
  if (typeof data !== "object" || data === null) return;
  const m = data as Record<string, unknown>;
  if (m.type === "live:host") change({ terminal: m.terminal === true });
  else if (m.type === "live:works") change({ groups: groupsOf(m.groups) });
  else if (m.type === "live:sessions") change({ sessions: sessionsOf(m.sessions, VENDOR) });
  else if (m.type === "live:show") {
    const { session, at } = m;
    if (typeof session !== "string" || !SESSION_ID.test(session)) return;
    const time = typeof at === "string" && !Number.isNaN(Date.parse(at)) ? at : null;
    change({ wanted: { session, at: time } });
    useUi.getState().showLive({ vendor: VENDOR, sessionId: session });
  }
}

/** The wanted moment is on screen. */
export function shown(): void {
  const { wanted: _, ...rest } = host;
  host = rest;
}

export function forget(): void {
  host = NOBODY;
  origin = undefined;
}

type Told =
  | { type: "live:open"; id: string }
  | { type: "live:terminal"; session: string }
  | {
      type: "live:alerts";
      session: string;
      alerts: { id: string; level: Alert["level"]; text: string }[];
    };

/** Nothing is sent before the page around this one has said who it is. */
export function tellHost(message: Told): void {
  if (origin) window.parent.postMessage(message, origin);
}

export function useHost(): Host {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => host,
  );
}

/** Listens to the page around this one while the app is open. */
export function useHostMessages(): void {
  useEffect(() => {
    if (window.parent === window) return;
    const take = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      origin = event.origin;
      hear(event.data);
    };
    window.addEventListener("message", take);
    // It says nothing about the session, so any page may hear it.
    window.parent.postMessage({ type: "live:ready" }, "*");
    return () => {
      window.removeEventListener("message", take);
      forget();
    };
  }, []);
}
