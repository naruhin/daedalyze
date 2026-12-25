/**
 * Focus after a move: the control the user activated (a card, a palette
 * entry, a queue row) is usually gone with the old screen, so the focus goes
 * to the heading of the new one, which also has a screen reader read it.
 */
import { useEffect, useRef } from "react";
import { type Place, useUi } from "../store.ts";

/** What a place shows; the selected event of a session is not part of it. */
export function subjectKey(
  place: Pick<Place, "route" | "nodeId" | "context" | "session" | "missing">,
) {
  const { route, nodeId, context, session, missing } = place;
  return JSON.stringify([
    route,
    nodeId ?? null,
    context ? [context.vendor, context.agent] : null,
    session ? [session.vendor, session.sessionId] : null,
    missing ?? null,
  ]);
}

/** The subject of the place in the store now. */
export const currentSubject = () => subjectKey(useUi.getState());

/** How long to wait for the heading of a screen that is still loading. */
const HEADING_WAIT_MS = 4000;

/** The main region of the app (App.tsx). */
const mainOf = () => document.getElementById("dz-main");

/** Focuses the heading of the screen (the main region when it has none). */
export function focusScreen(heading = true): void {
  const main = mainOf();
  if (!main) return;
  const target = (heading && main.querySelector<HTMLElement>("h1")) || main;
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus({ preventScroll: true });
}

/**
 * Moves the focus to the heading of the new screen when the route or its
 * subject changes (not on the first render, not when only the selected event
 * changes). It leaves the focus alone when it is still on a control of the
 * screen (an agent card of the rail that stays) or when the new screen placed
 * it itself (Sessions gives it back to the row of the session left, the Fix
 * queue to its row).
 */
export function useFocusOnMove(): void {
  const subject = useUi(subjectKey);
  // The subject focused for last; the first render (and StrictMode's second run) moves nothing.
  const last = useRef(subject);
  useEffect(() => {
    if (last.current === subject) return;
    last.current = subject;
    const main = mainOf();
    if (!main) return;
    const active = document.activeElement;
    // Still on a control of the screen, or the new screen placed the focus itself.
    if (active && active !== document.body && active !== main && main.contains(active)) return;
    // What had the focus when the move happened; any other focus later means someone placed it.
    let anchor = active;
    const deadline = performance.now() + HEADING_WAIT_MS;
    let frame = 0;
    const attempt = () => {
      const now = document.activeElement;
      if (now && now !== anchor && now !== document.body) return;
      if (main.querySelector("h1")) {
        focusScreen();
        return;
      }
      // The screen is loading: keep the keyboard in the page meanwhile.
      if (!anchor || anchor === document.body || !anchor.isConnected) {
        focusScreen(false);
        anchor = main;
      }
      if (performance.now() < deadline) frame = requestAnimationFrame(attempt);
    };
    attempt();
    return () => cancelAnimationFrame(frame);
  }, [subject]);
}

/** Long enough for a list to focus the row after the one that is gone. */
const RESCUE_MS = 100;

/**
 * Gives the focus to the screen when what had it is gone, e.g. the row of a
 * finding that was fixed: the keyboard must not be left outside the page.
 */
export function rescueFocus(): void {
  setTimeout(() => {
    // The page may be gone by then: a test that ended took its document along.
    if (typeof document === "undefined") return;
    const active = document.activeElement;
    if (!active || active === document.body) focusScreen();
  }, RESCUE_MS);
}
