import type {
  ChangedNotification,
  ImportProgressNotification,
  SessionRef,
} from "@daedalyze/server/protocol";
import { create } from "zustand";
import { type EditorName, saveEditor, storedEditor } from "./editor.ts";
import { applyTheme, DEFAULT_THEME, type ThemeName } from "./theme.ts";

/** Events of a running session that a notice can tell of, each with its own switch. */
export const NOTICE_KINDS = ["turn", "asks", "ended", "stuck", "compaction"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

/**
 * The screens of the UI. `context` is home: the loadout of one agent. `item`
 * is the page of one component, `session` the page of one session, `live` a
 * session that runs now, `trends` the past sessions by week. The other
 * routes are lists or overviews. `firstrun` opens at start when nothing is
 * imported yet; `notfound` stands in for an item, session or link that does
 * not exist in the current data.
 */
export const ROUTES = [
  "context",
  "item",
  "sessions",
  "session",
  "vendors",
  "map",
  "structure",
  "tests",
  "rules",
  "live",
  "trends",
  "firstrun",
  "notfound",
] as const;
export type Route = (typeof ROUTES)[number];

export const isRoute = (value: unknown): value is Route =>
  (ROUTES as readonly unknown[]).includes(value);

/** The screens of the navigation, in the order of Alt+1…9 (older than the groups, and kept). */
export const NAV_ROUTES = [
  "context",
  "structure",
  "sessions",
  "vendors",
  "map",
  "tests",
  "rules",
  "live",
  "trends",
] as const satisfies Route[];
export type NavRoute = (typeof NAV_ROUTES)[number];

export const ROUTE_TITLES: Record<Route, string> = {
  context: "Context",
  item: "Component",
  sessions: "Sessions",
  session: "Session",
  vendors: "Vendors",
  map: "Usage map",
  structure: "Structure",
  tests: "Tests",
  rules: "Rules",
  live: "Live",
  trends: "Trends",
  firstrun: "First run",
  notfound: "Not found",
};

/** The navigation: what the agents get, how it is wired, what they did, and whether it works. */
export const NAV_GROUPS: readonly { title: string; routes: readonly [NavRoute, ...NavRoute[]] }[] =
  [
    { title: "Context", routes: ["context"] },
    { title: "Structure", routes: ["structure", "map", "vendors"] },
    { title: "Sessions", routes: ["sessions", "live", "trends"] },
    { title: "Tests", routes: ["tests", "rules"] },
  ];

export const GROUP_OF = Object.fromEntries(
  NAV_GROUPS.flatMap((group) => group.routes.map((route) => [route, group])),
) as Record<NavRoute, (typeof NAV_GROUPS)[number]>;

/** The name of a screen inside its group. */
export const NAV_TITLES: Record<NavRoute, string> = {
  context: "Context",
  structure: "Graph",
  map: "Usage map",
  vendors: "Vendors",
  sessions: "History",
  live: "Live",
  trends: "Trends",
  tests: "Scenarios",
  rules: "Rules",
};

/** The screen of the navigation a route belongs to: a session is under Sessions. */
export const NAV_OF: Record<Route, NavRoute | undefined> = {
  context: "context",
  item: undefined,
  sessions: "sessions",
  session: "sessions",
  vendors: "vendors",
  map: "map",
  structure: "structure",
  tests: "tests",
  rules: "rules",
  live: "live",
  trends: "trends",
  firstrun: undefined,
  notfound: undefined,
};

/** Screens of the four-tab UI before the redesign; links and the VS Code shell may still name them. */
export const LEGACY_TABS = ["overview", "graph", "context", "sessions"] as const;
export type LegacyTab = (typeof LEGACY_TABS)[number];

/** A screen of the old UI as a route of the new one. */
export function routeOfTab(tab: string): Route | undefined {
  if (isRoute(tab)) return tab;
  if (tab === "overview") return "context";
  if (tab === "graph") return "structure";
  return undefined;
}

export interface ContextRef {
  vendor: string;
  /** `null` for the main agent. */
  agent: string | null;
}

/** Where the user is: a screen and what it shows. */
export interface Place {
  route: Route;
  /** `item`: the component shown. */
  nodeId?: string;
  /** `context`: the agent shown (vendor and agent); absent: the first agent. */
  context?: ContextRef;
  /** `session`: the session shown. */
  session?: SessionRef;
  /** `session`: index of the selected event (`EventsResult.events[].index`). */
  event?: number;
  /** `live`: the running session followed, or `new` to wait for the next one; absent: the list. */
  live?: SessionRef | "new";
  /** `live` with `new`: a session started since this moment (ms) is the one waited for, also if it is there already. */
  since?: number;
  /** `notfound`: what was asked for (the id, or the link), for the page to name it. */
  missing?: string;
}

/** The place a top-nav entry opens: Context keeps the agent shown last, Live the session. */
export function navPlace(route: NavRoute, last: Pick<Place, "context" | "live">): Place {
  if (route === "context" && last.context) return { route, context: last.context };
  if (route === "live" && last.live) return { route, live: last.live };
  return { route };
}

/** Places kept for "Back"; older ones are dropped. */
const HISTORY_LIMIT = 50;

export interface UiState extends Place {
  /** Earlier places, the most recent last. A move to another screen or subject pushes the place left. */
  history: Place[];
  /** Colour theme; `setTheme` also sets `<html data-theme>`. */
  theme: ThemeName;
  /** Progress of the running `trace/import`, from the server's `trace/progress`. */
  importProgress?: ImportProgressNotification;
  /** The last change of the harness files the server saw, for the note about it. */
  filesChanged?: { change: ChangedNotification; at: number };
  /** The command palette (Ctrl+K, `/`) is open, with this text in its field. */
  palette: { open: boolean; query: string };
  /** The Fix queue drawer is open (below 1180 px the right rail is a drawer). */
  queueOpen: boolean;
  /** The agent rail drawer is open (below 760 px the left rail is a drawer). */
  railOpen: boolean;
  /** Single-key shortcuts (`/`, `[`, `]`) are on; they can be switched off (WCAG 2.1.4). */
  shortcuts: boolean;
  /** The Live feed shows commands, patterns and URLs of calls; off until switched on. */
  liveCommands: boolean;
  /** What the user wants to hear of a running session while looking elsewhere; at first nothing. */
  liveNotices: readonly NoticeKind[];
  /** "Getting started" shows on Context until its steps are done; it can be hidden. */
  guide: boolean;
  /** Browser: new session logs are imported when the page opens; off until switched on. */
  autoImport: boolean;
  /** Browser: the editor whose links open files; `none` copies the path. */
  editor: EditorName;
  /** The place was set by the user or a link: the start rule (first run) no longer applies. */
  placed: boolean;

  /** Goes to a place. A move to another route, component or session is a history entry. */
  navigate(place: Place): void;
  /** A screen of the top navigation; Context keeps the agent shown last. */
  showScreen(route: Route): void;
  /** Context of an agent (`agent: null`: the main agent). */
  showContext(context?: ContextRef): void;
  /** The page of a component. */
  showNode(nodeId: string): void;
  /** The page of a session, optionally at an event. */
  showSession(session: SessionRef, event?: number): void;
  /** Follows a running session, waits for the next one (`new`), or shows the list. */
  showLive(live?: SessionRef | "new"): void;
  /** The awaited session has started: follows it in place of the wait, without a history entry. */
  attachLive(session: SessionRef): void;
  /** Selects an event on the session page (no history entry); `undefined` clears it. */
  selectEvent(event: number | undefined): void;
  /** The not-found page for something asked for. */
  showMissing(what: string): void;
  /** Returns to the last place in `history`. */
  back(): void;
  /** Goes to a place without recording history (URL changes, messages from the shell). */
  restore(place: Place): void;
  setTheme(theme: ThemeName): void;
  openPalette(query?: string): void;
  closePalette(): void;
  /** Opens or closes the Fix queue drawer; opening it closes the agent rail drawer. */
  setQueueOpen(open: boolean): void;
  /** Opens or closes the agent rail drawer; opening it closes the Fix queue drawer. */
  setRailOpen(open: boolean): void;
  setShortcuts(on: boolean): void;
  setLiveCommands(on: boolean): void;
  setLiveNotice(kind: NoticeKind, on: boolean): void;
  setGuide(on: boolean): void;
  setAutoImport(on: boolean): void;
  setEditor(editor: EditorName): void;

  /** @deprecated Old screens: a tab name of the four-tab UI, mapped to a route. */
  setTab(tab: LegacyTab | Route): void;
  /** @deprecated Old screens: sets the component without moving. */
  selectNode(nodeId: string | undefined): void;
}

export const placeOf = (s: Place): Place => ({
  route: s.route,
  ...(s.nodeId !== undefined ? { nodeId: s.nodeId } : {}),
  ...(s.context !== undefined ? { context: s.context } : {}),
  ...(s.session !== undefined ? { session: s.session } : {}),
  ...(s.event !== undefined ? { event: s.event } : {}),
  ...(s.live !== undefined ? { live: s.live } : {}),
  ...(s.live === "new" && s.since !== undefined ? { since: s.since } : {}),
  ...(s.missing !== undefined ? { missing: s.missing } : {}),
});

/** What a route shows: two places with the same subject differ only in details (agent, event). */
function subjectOf(p: Place): string {
  if (p.route === "item") return `item:${p.nodeId ?? ""}`;
  if (p.route === "session") return `session:${p.session?.vendor}/${p.session?.sessionId}`;
  if (p.route === "live") {
    return typeof p.live === "object"
      ? `live:${p.live.vendor}/${p.live.sessionId}`
      : `live:${p.live ?? ""}`;
  }
  if (p.route === "notfound") return `notfound:${p.missing ?? ""}`;
  return p.route;
}

const SHORTCUTS_KEY = "daedalyze.shortcuts";
const LIVE_COMMANDS_KEY = "daedalyze.live.commands";
const LIVE_NOTICES_KEY = "daedalyze.live.notices";
const GUIDE_KEY = "daedalyze.guide";
/** One origin per repository (`uiPort` of the CLI), so the consent holds for one repository. */
const AUTO_IMPORT_KEY = "daedalyze.import.auto";

function storedSwitch(key: string, standard: boolean): boolean {
  try {
    const value = globalThis.localStorage?.getItem(key);
    return value === "on" || (value !== "off" && standard);
  } catch {
    return standard;
  }
}

function storeSwitch(key: string, on: boolean): void {
  try {
    globalThis.localStorage?.setItem(key, on ? "on" : "off");
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

/** Before the events had switches of their own there was one for these. */
const FIRST_NOTICES: readonly NoticeKind[] = ["turn", "asks", "ended", "stuck"];

export function storedNotices(): NoticeKind[] {
  try {
    const value = globalThis.localStorage?.getItem(LIVE_NOTICES_KEY) ?? "off";
    const kinds = value === "on" ? FIRST_NOTICES : value.split(",");
    return NOTICE_KINDS.filter((k) => kinds.includes(k));
  } catch {
    return [];
  }
}

function storeNotices(kinds: readonly NoticeKind[]): void {
  try {
    globalThis.localStorage?.setItem(LIVE_NOTICES_KEY, kinds.join(",") || "off");
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}

export const useUi = create<UiState>((set, get) => {
  /**
   * Moves to `place`. The items of other screens stay (Context keeps its
   * agent); a move to another subject remembers the place left.
   */
  const go = (place: Place) =>
    set((s) => {
      const next: Partial<UiState> = {
        route: place.route,
        event: place.event,
        missing: place.missing,
        placed: true,
        ...(place.nodeId !== undefined ? { nodeId: place.nodeId } : {}),
        ...(place.context !== undefined ? { context: place.context } : {}),
        ...(place.session !== undefined ? { session: place.session } : {}),
        // Live without a session is its list; other screens leave the followed one as it is.
        ...(place.route === "live" ? { live: place.live, since: place.since } : {}),
      };
      const same = subjectOf({ ...s, ...next } as Place) === subjectOf(s);
      return same ? next : { ...next, history: [...s.history, placeOf(s)].slice(-HISTORY_LIMIT) };
    });
  return {
    route: "context",
    history: [],
    theme: DEFAULT_THEME,
    palette: { open: false, query: "" },
    queueOpen: false,
    railOpen: false,
    shortcuts: storedSwitch(SHORTCUTS_KEY, true),
    liveCommands: storedSwitch(LIVE_COMMANDS_KEY, false),
    liveNotices: storedNotices(),
    guide: storedSwitch(GUIDE_KEY, true),
    autoImport: storedSwitch(AUTO_IMPORT_KEY, false),
    editor: storedEditor(),
    placed: false,
    navigate: go,
    showScreen: (route) => go({ route }),
    showContext: (context) => go({ route: "context", ...(context ? { context } : {}) }),
    showNode: (nodeId) => go({ route: "item", nodeId }),
    showSession: (session, event) =>
      go({ route: "session", session, ...(event !== undefined ? { event } : {}) }),
    showLive: (live) => go({ route: "live", ...(live ? { live } : {}) }),
    attachLive: (live) => set({ live }),
    selectEvent: (event) => set({ event }),
    showMissing: (missing) => go({ route: "notfound", missing }),
    back: () =>
      set((s) => {
        const last = s.history.at(-1);
        // The items open on other screens stay as they are.
        return last
          ? { event: undefined, missing: undefined, ...last, history: s.history.slice(0, -1) }
          : {};
      }),
    restore: (place) =>
      set({
        nodeId: undefined,
        context: undefined,
        session: undefined,
        live: undefined,
        since: undefined,
        event: undefined,
        missing: undefined,
        placed: true,
        ...place,
      }),
    setTheme: (theme) => {
      applyTheme(theme);
      set({ theme });
    },
    openPalette: (query = "") => set({ palette: { open: true, query } }),
    closePalette: () => set({ palette: { open: false, query: get().palette.query } }),
    setQueueOpen: (queueOpen) => set(queueOpen ? { queueOpen, railOpen: false } : { queueOpen }),
    setRailOpen: (railOpen) => set(railOpen ? { railOpen, queueOpen: false } : { railOpen }),
    setShortcuts: (shortcuts) => {
      storeSwitch(SHORTCUTS_KEY, shortcuts);
      set({ shortcuts });
    },
    setLiveCommands: (liveCommands) => {
      storeSwitch(LIVE_COMMANDS_KEY, liveCommands);
      set({ liveCommands });
    },
    setLiveNotice: (kind, on) => {
      const chosen = get().liveNotices;
      const liveNotices = NOTICE_KINDS.filter((k) => (k === kind ? on : chosen.includes(k)));
      storeNotices(liveNotices);
      set({ liveNotices });
    },
    setAutoImport: (autoImport) => {
      storeSwitch(AUTO_IMPORT_KEY, autoImport);
      set({ autoImport });
    },
    setGuide: (guide) => {
      storeSwitch(GUIDE_KEY, guide);
      set({ guide });
    },
    setEditor: (editor) => {
      saveEditor(editor);
      set({ editor });
    },
    setTab: (tab) => go({ route: routeOfTab(tab) ?? "context" }),
    selectNode: (nodeId) => set({ nodeId }),
  };
});

/**
 * Opens what a `focus` message of the VS Code shell names: a component, a
 * session, or a screen (`route`, or `tab` with the old tab names: overview →
 * Context, graph → Structure).
 */
export function applyFocus(message: {
  route?: string;
  tab?: string;
  nodeId?: string;
  session?: SessionRef;
}): void {
  const ui = useUi.getState();
  const route = routeOfTab(message.route ?? message.tab ?? "");
  if (message.nodeId) ui.showNode(message.nodeId);
  else if (message.session && route === "live") ui.showLive(message.session);
  else if (message.session) ui.showSession(message.session);
  else if (route) ui.showScreen(route);
}

/** `TAB_TITLES` of the old screens. */
export const TAB_TITLES: Record<Route, string> = ROUTE_TITLES;
