import { formatPlace, parsePlace } from "./location.ts";
import { type Place, useUi } from "./store.ts";

/** `history.state` of the entries the UI writes: how many of its own entries lie before it. */
interface EntryState {
  dzDepth: number;
}

const depthOf = (state: unknown): number | undefined => {
  const depth = (state as Partial<EntryState> | null)?.dzDepth;
  return typeof depth === "number" ? depth : undefined;
};

const hashOf = (place: Place) => `#${formatPlace(place)}`;

/** No place in the URL yet: the start rule (first run) may still pick one. */
const isEmptyHash = (hash: string) => hash === "" || hash === "#" || hash === "#/";

const isAltLeft = (e: KeyboardEvent) =>
  e.key === "ArrowLeft" && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey;

/**
 * Keeps the place in the URL hash and the browser history in step with the UI
 * (`daedalyze ui`): a reload keeps the place, a link opens it. A change of screen
 * (what the in-app Back returns from) is a new browser entry; a change within
 * a screen replaces the entry. So the browser Back, the mouse back button,
 * the in-app Back and Alt+← all step back through the same places, and Alt+←
 * on the first place does not leave the app. Returns a function that stops it.
 */
export function syncBrowserHistory(win: Window = window): () => void {
  const history = win.history;
  /** Depth of the current entry: 0 for the first place of the app. */
  let depth = depthOf(history.state) ?? 0;
  /** A popstate is applied: the store changes it makes are not new entries. */
  let applying = false;
  /** The in-app Back stepped the browser back; its popstate brings a place already shown. */
  let pendingBack = false;

  const start = isEmptyHash(win.location.hash) ? undefined : parsePlace(win.location.hash);
  if (start && formatPlace(start) !== formatPlace(useUi.getState()))
    useUi.getState().restore(start);
  if (start || !isEmptyHash(win.location.hash)) {
    history.replaceState({ dzDepth: depth } satisfies EntryState, "", hashOf(useUi.getState()));
  } else {
    history.replaceState({ dzDepth: depth } satisfies EntryState, "", win.location.hash);
  }

  const unsubscribe = useUi.subscribe((state, prev) => {
    if (applying || pendingBack) return;
    const hash = hashOf(state);
    if (state.history.length > prev.history.length) {
      depth += 1;
      history.pushState({ dzDepth: depth } satisfies EntryState, "", hash);
    } else if (state.history.length < prev.history.length && depth > 0) {
      pendingBack = true;
      history.back();
    } else if (win.location.hash !== hash) {
      history.replaceState({ dzDepth: depth } satisfies EntryState, "", hash);
    }
  });

  const onPop = (event: PopStateEvent) => {
    const entry = depthOf(event.state);
    const back = entry !== undefined && entry < depth;
    // No state: a hash typed or followed by a link, a new entry after this one.
    depth = entry ?? depth + 1;
    const own = pendingBack;
    pendingBack = false;
    const place = parsePlace(win.location.hash);
    const ui = useUi.getState();
    if (!own && place && formatPlace(place) !== formatPlace(ui)) {
      applying = true;
      try {
        const last = ui.history.at(-1);
        // Back to the place the in-app history holds: it also has the items of other screens.
        if (back && last && formatPlace(last) === formatPlace(place)) ui.back();
        else ui.restore(place);
      } finally {
        applying = false;
      }
    }
    history.replaceState({ dzDepth: depth } satisfies EntryState, "", hashOf(useUi.getState()));
  };

  // Alt+← with nothing in the in-app history: back in the browser while the
  // entries are the app's, nothing on the first one (App handles the rest).
  const onKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || !isAltLeft(e) || useUi.getState().history.length > 0) return;
    e.preventDefault();
    if (depth > 0) history.back();
  };

  win.addEventListener("popstate", onPop);
  win.addEventListener("keydown", onKey);
  return () => {
    unsubscribe();
    win.removeEventListener("popstate", onPop);
    win.removeEventListener("keydown", onKey);
  };
}
