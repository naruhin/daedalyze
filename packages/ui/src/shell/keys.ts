import { useEffect } from "react";
import { useRpc } from "../api.ts";
import { useHelp } from "../help.ts";
import { NAV_ROUTES, navPlace, useUi } from "../store.ts";
import { isTyping } from "./AgentRail.tsx";
import { useFix } from "./fixState.ts";
import { useNew } from "./newState.ts";
import { useNaming } from "./SessionName.tsx";

/**
 * Keys of the whole app:
 * - Ctrl+K (⌘K): the command palette; `/` too while single-key shortcuts are on.
 * - Alt+1…9: Context, Graph, History, Vendors, Usage map, Scenarios, Rules, Live, Trends (digits alone are taken in VS Code);
 *   Context keeps its agent, Live its session.
 * - `?`: the list of keys, while single-key shortcuts are on.
 * - Alt+←: back. In the browser, with an empty in-app history, history.ts handles it.
 * - Esc: closes the fix queue drawer and the agent rail drawer.
 * Screens add their own keys (←/→ on a session, J/K/O/C/F/D in the fix queue).
 */
export function useShellKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const ui = useUi.getState();
      if (
        ui.palette.open ||
        useFix.getState().row ||
        useNew.getState().start ||
        useNaming.getState().session
      )
        return;
      if (useHelp.getState().open) return;
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
        ui.openPalette();
        e.preventDefault();
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const digit = /^Digit([1-9])$/.exec(e.code);
        const route = digit ? NAV_ROUTES[Number(digit[1]) - 1] : undefined;
        if (route) {
          ui.navigate(navPlace(route, ui));
          e.preventDefault();
        } else if (e.key === "ArrowLeft" && ui.history.length > 0) {
          ui.back();
          e.preventDefault();
        }
        return;
      }
      if (e.key === "Escape" && (ui.queueOpen || ui.railOpen)) {
        ui.setQueueOpen(false);
        ui.setRailOpen(false);
        return;
      }
      if (
        e.key === "/" &&
        ui.shortcuts &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isTyping(e.target)
      ) {
        ui.openPalette();
        e.preventDefault();
      }
      if (
        e.key === "?" &&
        ui.shortcuts &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        !isTyping(e.target)
      ) {
        useHelp.getState().show("keys");
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/**
 * The start rule of the Loadout: with no imported session (and an adapter
 * that can import), the app opens on First run instead of Context, unless a
 * link, the URL or a message already chose a place.
 */
export function useStartRoute(): void {
  const placed = useUi((s) => s.placed);
  const init = useRpc("initialize");
  const sessions = useRpc("sessions/list", undefined, { enabled: !placed });
  const traces = init.data?.vendors.some((v) => v.traces) ?? false;
  const empty = sessions.data?.total === 0;
  useEffect(() => {
    if (placed || !traces || !empty) return;
    const ui = useUi.getState();
    if (!ui.placed && ui.route === "context") ui.restore({ route: "firstrun" });
  }, [placed, traces, empty]);
}
