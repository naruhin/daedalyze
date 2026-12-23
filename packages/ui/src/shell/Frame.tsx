import {
  createContext,
  type KeyboardEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { useUi } from "../store.ts";
import { rescueFocus } from "./focus.ts";
import { useQueueState } from "./queueState.ts";

/** The scrolling element of the right rail, for lists in it that virtualize. */
export const RailScrollContext = createContext<HTMLElement | null>(null);

export const useRailScroll = () => useContext(RailScrollContext);

/** Frames to wait for the Context screen to show its queue after a move. */
const QUEUE_WAIT_FRAMES = 60;

/** Shows the queue of the current screen; false when the screen has none. */
function showQueueHere(): boolean {
  const rail = document.getElementById("dz-fix-queue");
  if (!rail) return false;
  if (getComputedStyle(rail).position === "fixed") {
    // A drawer (narrow window): the Frame focuses it when it opens.
    useUi.getState().setQueueOpen(true);
  } else {
    const row = rail.querySelector<HTMLElement>('[data-row][tabindex="0"]');
    (row ?? rail).focus();
  }
  return true;
}

/**
 * Opens the Fix queue from anywhere: on a screen with the queue rail it
 * focuses its current row (wide) or opens the drawer (narrow); elsewhere it
 * goes to Context first and does the same there. The focus moves a frame
 * later, once a palette or menu that ran it has closed.
 */
export function openQueue(): void {
  whenQueueShows(() => {});
}

/** As `openQueue`, then focuses the first row with one of `codes`, of `level` if there is one. */
export function openQueueAt(codes: readonly string[], level: string): void {
  // The filter could hide the row.
  whenQueueShows(() => useQueueState.setState({ scope: "all", wanted: { codes, level } }));
}

function whenQueueShows(then: () => void): void {
  if (!document.getElementById("dz-fix-queue")) useUi.getState().showContext();
  let frames = 0;
  const wait = () => {
    if (showQueueHere()) then();
    else if (++frames < QUEUE_WAIT_FRAMES) requestAnimationFrame(wait);
  };
  requestAnimationFrame(wait);
}

/** Below this width (px) the agent rail is a drawer; keep in step with theme.css. */
export const RAIL_DRAWER_BELOW = 760;

/** True when `el` is laid out as a drawer (narrow window), not as a column. */
const isDrawer = (el: HTMLElement | null): el is HTMLElement =>
  !!el && getComputedStyle(el).position === "fixed";

/**
 * A drawer takes the focus when it opens (`target` of it, else the drawer)
 * and gives it back to what had it when it closes.
 */
function useDrawerFocus(
  open: boolean,
  drawer: HTMLElement | null,
  target?: (drawer: HTMLElement) => HTMLElement | null,
) {
  const opener = useRef<Element | null>(null);
  useEffect(() => {
    if (!drawer) return;
    if (open) {
      opener.current = document.activeElement;
      if (isDrawer(drawer)) (target?.(drawer) ?? drawer).focus({ preventScroll: true });
    } else if (opener.current instanceof HTMLElement) {
      if (opener.current.isConnected) opener.current.focus({ preventScroll: true });
      // Gone meanwhile, e.g. a statement whose findings were dismissed in the drawer.
      else rescueFocus();
      opener.current = null;
    }
  }, [open, drawer, target]);
}

/** The current card of the agent rail, where its drawer puts the focus. */
const currentCard = (rail: HTMLElement) =>
  rail.querySelector<HTMLElement>('[aria-current="true"]') ??
  rail.querySelector<HTMLElement>("button");

/**
 * The layout of a screen with rails, as in the Loadout: an optional `left`
 * rail (the agent switcher, `<AgentRail/>`), the screen in the middle and an
 * optional `right` rail (`<FixQueue/>`). Each column scrolls on its own.
 * Below 1180 px the right rail becomes a drawer, opened from a bar at the top
 * of the screen (`bar`, e.g. `<FixQueueBar/>`) or with
 * `useUi.getState().setQueueOpen(true)`. Below 760 px the left rail becomes a
 * drawer too, opened from `leftBar` (e.g. `<AgentRailToggle/>`, a button with
 * `aria-controls="dz-agent-rail"`) or `setRailOpen(true)`; a pick in it
 * closes it. Both bars share one sticky strip; one drawer is open at a time;
 * Esc or the scrim closes it. `scroll={false}`: the middle does not scroll
 * (a screen with its own scrolling or virtualized parts). `label`: accessible
 * name of the middle.
 */
export function Frame({
  left,
  leftBar,
  right,
  bar,
  children,
  scroll = true,
  label,
}: {
  left?: ReactNode;
  leftBar?: ReactNode;
  right?: ReactNode;
  bar?: ReactNode;
  children: ReactNode;
  scroll?: boolean;
  label?: string;
}) {
  const queueOpen = useUi((s) => s.queueOpen);
  const railOpen = useUi((s) => s.railOpen);
  const setQueueOpen = useUi((s) => s.setQueueOpen);
  const setRailOpen = useUi((s) => s.setRailOpen);
  const [queue, setQueue] = useState<HTMLElement | null>(null);
  const [rail, setRail] = useState<HTMLElement | null>(null);

  useDrawerFocus(!!right && queueOpen, right ? queue : null);
  useDrawerFocus(!!left && railOpen, left ? rail : null, currentCard);

  // Leaving the screen closes the drawers.
  useEffect(
    () => () => {
      useUi.getState().setQueueOpen(false);
      useUi.getState().setRailOpen(false);
    },
    [],
  );

  // A window grown past the drawer width shows the rail as a column: the drawer is closed.
  useEffect(() => {
    if (!left || typeof window.matchMedia !== "function") return;
    const wide = window.matchMedia(`(min-width: ${RAIL_DRAWER_BELOW}px)`);
    const onChange = () => {
      if (wide.matches) useUi.getState().setRailOpen(false);
    };
    wide.addEventListener?.("change", onChange);
    return () => wide.removeEventListener?.("change", onChange);
  }, [left]);

  const closeOnEscape = (open: boolean, close: () => void) => (e: KeyboardEvent) => {
    if (e.key === "Escape" && open) {
      e.stopPropagation();
      close();
    }
  };

  return (
    <div
      className="dz-frame"
      data-left={left ? "" : undefined}
      data-right={right ? "" : undefined}
      data-queue-open={right && queueOpen ? "" : undefined}
      data-rail-open={left && railOpen ? "" : undefined}
    >
      {left && (
        <aside
          ref={setRail}
          id="dz-agent-rail"
          className="dz-rail"
          aria-label="Agents"
          tabIndex={-1}
          onKeyDown={closeOnEscape(railOpen, () => setRailOpen(false))}
          onClick={(e) => {
            // A pick in the drawer closes it (the column ignores the flag).
            if (railOpen && (e.target as Element).closest("button, a")) setRailOpen(false);
          }}
        >
          {left}
        </aside>
      )}
      <section className="dz-center" data-scroll={scroll ? undefined : "false"} aria-label={label}>
        {((left && leftBar) || (right && bar)) && (
          <div className="dz-framebar">
            {left && leftBar}
            {right && bar}
          </div>
        )}
        {children}
      </section>
      {right && (
        <aside
          ref={setQueue}
          id="dz-fix-queue"
          className="dz-queue-rail"
          aria-label="Fix queue"
          tabIndex={-1}
          onKeyDown={closeOnEscape(queueOpen, () => setQueueOpen(false))}
        >
          <RailScrollContext.Provider value={queue}>{right}</RailScrollContext.Provider>
        </aside>
      )}
      {(left || right) && (
        // A pointer convenience; Esc and the Close button close a drawer from the keyboard.
        <button
          type="button"
          className="dz-scrim border-0 p-0"
          tabIndex={-1}
          aria-label={railOpen ? "Close the agent list" : "Close the fix queue"}
          onClick={() => {
            setQueueOpen(false);
            setRailOpen(false);
          }}
        />
      )}
    </div>
  );
}
