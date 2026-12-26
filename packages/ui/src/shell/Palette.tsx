import { useQueries } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Dialog } from "radix-ui";
import {
  type CSSProperties,
  type KeyboardEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { keyOf, useImport, useOpener, useReload, useRpc, useTransport } from "../api.ts";
import { kindColor } from "../components.tsx";
import { shortId } from "../format.ts";
import { useHelp } from "../help.ts";
import {
  agentLabel,
  kindLabel,
  type NamedNode,
  nodeDisplayName,
  sessionFacts,
  sessionName,
  vendorLabel,
} from "../labels.ts";
import { GROUP_OF, NAV_ROUTES, NAV_TITLES, type NavRoute, ROUTE_TITLES, useUi } from "../store.ts";
import { saveTheme, THEMES, themeHint, themeLabel } from "../theme.ts";
import { Icon } from "../ui/icons.tsx";
import { Kbd } from "../ui/primitives.tsx";
import { useNodeNames, useQueueRows } from "./data.ts";
import { useInspectRow } from "./FixQueue.tsx";
import { openQueue } from "./Frame.tsx";
import { currentSubject } from "./focus.ts";
import { useStartGuide } from "./Help.tsx";
import { useNew } from "./newState.ts";

export type PaletteGroup =
  "Go to" | "Agents" | "Components" | "Sessions" | "Findings" | "Files" | "Actions";

const GROUPS: PaletteGroup[] = [
  "Go to",
  "Components",
  "Agents",
  "Sessions",
  "Findings",
  "Files",
  "Actions",
];

/** One thing the palette can jump to or do. */
export interface PaletteEntry {
  id: string;
  group: PaletteGroup;
  title: string;
  /** Muted text after the title: kind, vendor, file. */
  sub?: string;
  /** Right column: a code, a count, a shortcut. */
  right?: string;
  /** Icon name (a kind, `session`, `screen`, `finding`, `action`, `file`). */
  icon: string;
  /** Icon colour (a CSS colour). */
  color?: string;
  run(): void;
  /** The action places the focus itself: closing the palette does not give it back. */
  focuses?: boolean;
}

/** With an empty query: this many entries of each long group. */
const EMPTY_PER_GROUP = 4;
/** With a query: at most this many entries per group. */
const MAX_PER_GROUP = 200;
/** Above this many rows the list renders only the rows in view. */
const VIRTUAL_FROM = 60;
/** Sessions listed in the palette: the newest; an older one is found by its full id. */
const SESSION_LIMIT = 500;

/** The pinned ones come first: with an empty query they are the ones shown. */
const SESSIONS = { limit: SESSION_LIMIT, pinnedFirst: true };

/** A query that could be a whole session id (a uuid, a hex or word id), not a phrase. */
const looksLikeSessionId = (q: string) => /^[\w.-]{8,}$/.test(q) && /\d/.test(q);

/**
 * A session older than the listed ones, by its exact id: one `sessions/get`
 * per vendor with logs, only when the list is cut and the query is an id.
 */
function useOlderSession(query: string, enabled: boolean): PaletteEntry | undefined {
  const transport = useTransport();
  const init = useRpc("initialize");
  const id = query.trim();
  const vendors = [
    ...new Set((init.data?.vendors ?? []).filter((v) => v.traces).flatMap((v) => v.vendors)),
  ];
  const results = useQueries({
    queries: vendors.map((vendor) => ({
      queryKey: keyOf("sessions/get", { vendor, sessionId: id }),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        transport.request("sessions/get", { vendor, sessionId: id }, signal),
      enabled: enabled && looksLikeSessionId(id),
      retry: false,
    })),
  });
  const detail = results.find((r) => r.data)?.data;
  if (!detail || !enabled) return undefined;
  const { session: found, summary, label } = detail;
  const named = { ...found, ...(summary ? { summary } : {}), ...(label ? { label } : {}) };
  return {
    id: `session:${found.vendor}/${found.sessionId}`,
    group: "Sessions",
    title: sessionName(named),
    sub: `${sessionFacts(named)} · ${shortId(found.sessionId)} · older than the newest ${SESSION_LIMIT}`,
    right: `${found.events} events`,
    icon: "session",
    color: "var(--dz-fg-2)",
    run: () => ui().showSession({ vendor: found.vendor, sessionId: found.sessionId }),
  };
}

/** Where a screen is in the navigation, when its own name does not say it: `Structure › Graph`. */
function subOf(route: NavRoute): string | undefined {
  const { title, routes } = GROUP_OF[route];
  return routes.length > 1 ? `${title} › ${NAV_TITLES[route]}` : undefined;
}

/** The store now: actions of the entries read it when they run. */
const ui = () => useUi.getState();

/** Entries whose text holds every word of the query, best first: title start, title, rest. */
export function matchEntries(entries: readonly PaletteEntry[], query: string): PaletteEntry[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...entries];
  const scored: [PaletteEntry, number][] = [];
  for (const e of entries) {
    const title = e.title.toLowerCase();
    const all = `${title} ${e.sub ?? ""} ${e.right ?? ""} ${e.group}`.toLowerCase();
    if (!words.every((w) => all.includes(w))) continue;
    const first = words[0] ?? "";
    scored.push([e, title.startsWith(first) ? 0 : words.every((w) => title.includes(w)) ? 1 : 2]);
  }
  return scored.sort((a, b) => a[1] - b[1]).map(([e]) => e);
}

/** Everything the palette offers, from the server's answers. */
function useEntries(open: boolean): PaletteEntry[] {
  const transport = useTransport();
  const opener = useOpener();
  const ir = useRpc("workspace/ir", undefined, { enabled: open });
  const sessions = useRpc("sessions/list", SESSIONS, { enabled: open });
  const contexts = useRpc("context/list", undefined, { enabled: open });
  const init = useRpc("initialize");
  const { rows } = useQueueRows();
  const nameOf = useNodeNames();
  const inspect = useInspectRow();
  const reload = useReload();
  const importing = useImport();
  const start = useRef(() => {});
  start.current = useStartGuide();
  // What the entries say about the current state; the actions read the store when run.
  const theme = useUi((s) => s.theme);
  const shortcuts = useUi((s) => s.shortcuts);
  const lastRoute = useUi((s) => s.history.at(-1)?.route);

  return useMemo(() => {
    const out: PaletteEntry[] = [];
    for (const route of NAV_ROUTES) {
      out.push({
        id: `screen:${route}`,
        group: "Go to",
        title: ROUTE_TITLES[route],
        sub: subOf(route),
        right: "screen",
        icon:
          route === "map" ||
          route === "structure" ||
          route === "live" ||
          route === "vendors" ||
          route === "trends"
            ? route
            : "screen",
        color: "var(--dz-fg-2)",
        run: () => ui().showScreen(route),
      });
    }
    for (const node of ir.data?.nodes ?? []) {
      out.push({
        id: `node:${node.id}`,
        group: "Components",
        title: nodeDisplayName(node as NamedNode),
        sub: `${kindLabel(node.kind)} · ${vendorLabel(node.vendor)} · ${node.source.file}`,
        right: node.kind,
        icon: node.kind,
        color: kindColor(node.kind),
        run: () => ui().showNode(node.id),
      });
    }
    for (const c of contexts.data?.contexts ?? []) {
      out.push({
        id: `agent:${c.vendor}/${c.agent ?? ""}`,
        group: "Agents",
        title: agentLabel(c.agent),
        sub: `${vendorLabel(c.vendor)} · context at start`,
        right: "agent",
        icon: "agent",
        color: "var(--dz-fg-2)",
        run: () => ui().showContext({ vendor: c.vendor, agent: c.agent }),
      });
    }
    for (const s of sessions.data?.sessions ?? []) {
      const top = s.summary?.topSkill;
      const name = sessionName(s);
      const facts = sessionFacts(s);
      out.push({
        id: `session:${s.vendor}/${s.sessionId}`,
        group: "Sessions",
        title: name,
        sub: [
          s.label?.pinned ? "pinned" : undefined,
          name === facts ? undefined : facts,
          shortId(s.sessionId),
          top ? `skill ${top}` : undefined,
        ]
          .filter(Boolean)
          .join(" · "),
        right: `${s.events} events`,
        icon: "session",
        color: "var(--dz-fg-2)",
        run: () => ui().showSession({ vendor: s.vendor, sessionId: s.sessionId }),
      });
    }
    for (const row of rows) {
      out.push({
        id: `finding:${row.id}`,
        group: "Findings",
        title: row.title,
        sub: row.findings[0]?.code,
        right: row.impact,
        icon: "finding",
        color: `var(--dz-${row.level})`,
        run: () => inspect(row),
      });
    }
    const files = new Map<string, { line: number; nodeId: string }>();
    for (const node of ir.data?.nodes ?? []) {
      if (!files.has(node.source.file)) {
        files.set(node.source.file, { line: node.source.range[0], nodeId: node.id });
      }
    }
    for (const [file, { line, nodeId }] of files) {
      const open = opener({ file, line });
      out.push({
        id: `file:${file}`,
        group: "Files",
        title: file,
        sub: open ? "open in the editor" : `component ${nameOf(nodeId) ?? ""}`,
        right: "file",
        icon: "file",
        color: "var(--dz-fg-2)",
        run: open ?? (() => ui().showNode(nodeId)),
      });
    }
    const traces = init.data?.vendors.some((v) => v.traces) ?? false;
    const actions: Omit<PaletteEntry, "group" | "icon">[] = [
      {
        id: "action:new",
        title: "New component",
        sub: "create a skill, an agent, a command or an instruction",
        right: "dz new",
        run: () => useNew.getState().open(),
        focuses: true,
      },
      {
        id: "action:workflow",
        title: "New workflow",
        sub: "agents that plan, build and review, or do and check",
        right: "dz init --blueprint",
        run: () => useNew.getState().open({ kind: "workflow" }),
        focuses: true,
      },
      ...(traces
        ? [
            {
              id: "action:import",
              title: "Import sessions",
              right: "trace/import",
              run: () => importing.mutate(undefined),
            },
          ]
        : []),
      {
        id: "action:reload",
        title: "Reload the harness files",
        right: "workspace/reload",
        run: () => reload.mutate(),
      },
      {
        id: "action:queue",
        title: "Open the fix queue",
        right: "J K O C D",
        run: openQueue,
        focuses: true,
      },
      ...THEMES.map((value) => ({
        id: `action:theme-${value}`,
        title: `Theme: ${themeLabel(value, transport.host)}`,
        sub: themeHint(value, transport.host),
        right: theme === value ? "current" : "theme",
        run: () => {
          ui().setTheme(value);
          saveTheme(value, transport.host);
        },
      })),
      { id: "action:guide", title: "Getting started", right: "help", run: () => start.current() },
      {
        id: "action:glossary",
        title: "Glossary",
        sub: "what the words mean",
        right: "help",
        run: () => useHelp.getState().show("glossary"),
        focuses: true,
      },
      {
        id: "action:keys",
        title: "Keyboard shortcuts",
        sub: "the list of keys",
        right: shortcuts ? "?" : "help",
        run: () => useHelp.getState().show("keys"),
        focuses: true,
      },
      {
        id: "action:shortcuts",
        title: `Single-key shortcuts: turn ${shortcuts ? "off" : "on"}`,
        sub: "single keys / ? [ ]",
        right: "settings",
        run: () => ui().setShortcuts(!ui().shortcuts),
      },
      ...(lastRoute
        ? [
            {
              id: "action:back",
              title: `Back to ${ROUTE_TITLES[lastRoute]}`,
              right: "Alt+←",
              run: () => ui().back(),
            },
          ]
        : []),
    ];
    for (const a of actions) {
      out.push({
        ...a,
        group: "Actions",
        icon: a.id === "action:import" ? "import" : a.id === "action:reload" ? "reload" : "action",
        color: "var(--dz-fg-2)",
      });
    }
    return out;
  }, [
    ir.data,
    sessions.data,
    contexts.data,
    init.data,
    rows,
    nameOf,
    inspect,
    transport,
    opener,
    reload,
    importing,
    theme,
    shortcuts,
    lastRoute,
  ]);
}

type Row =
  | { type: "group"; group: PaletteGroup; count: number }
  | { type: "option"; entry: PaletteEntry; index: number };

/**
 * The command palette (Ctrl+K, and `/` while single-key shortcuts are on):
 * jumps to any screen, component, agent, session, finding or file, and runs
 * actions (import, reload, theme, the fix queue, shortcuts). Arrows move,
 * Enter runs, Esc closes and gives the focus back. Mounted once by the App;
 * open it with `useUi.getState().openPalette(query?)`.
 */
export function CommandPalette() {
  const open = useUi((s) => s.palette.open);
  const initial = useUi((s) => s.palette.query);
  const close = useUi((s) => s.closePalette);
  // Closing gives the focus back to where it was, unless the entry moved to another
  // place (the heading of the new screen takes it) or placed the focus itself.
  const openedAt = useRef("");
  const handoff = useRef(false);
  useEffect(() => {
    if (open) {
      openedAt.current = currentSubject();
      handoff.current = false;
    }
  }, [open]);
  const done = (entry?: PaletteEntry) => {
    handoff.current = !!entry?.focuses;
    close();
  };
  return (
    <Dialog.Root open={open} onOpenChange={(next) => !next && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="dz-palette-bg" />
        <Dialog.Content
          className="dz-blade dz-palette"
          aria-describedby={undefined}
          onCloseAutoFocus={(e) => {
            if (handoff.current || currentSubject() !== openedAt.current) e.preventDefault();
            handoff.current = false;
          }}
        >
          <Dialog.Title className="sr-only">Find</Dialog.Title>
          {open && <PaletteBody initial={initial} onDone={done} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PaletteBody({
  initial,
  onDone,
}: {
  initial: string;
  onDone: (entry?: PaletteEntry) => void;
}) {
  const listed = useEntries(true);
  const [query, setQuery] = useState(initial);
  const sessionList = useRpc("sessions/list", SESSIONS);
  const cut = (sessionList.data?.total ?? 0) > (sessionList.data?.sessions.length ?? 0);
  const older = useOlderSession(query, cut);
  const entries = useMemo(
    () => (older && !listed.some((e) => e.id === older.id) ? [...listed, older] : listed),
    [listed, older],
  );
  const [active, setActive] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const counts = useMemo(() => {
    const n = { components: 0, sessions: 0, findings: 0 };
    for (const e of entries) {
      if (e.group === "Components") n.components++;
      if (e.group === "Sessions") n.sessions++;
      if (e.group === "Findings") n.findings++;
    }
    return n;
  }, [entries]);

  const rows = useMemo<Row[]>(() => {
    const matched = matchEntries(entries, query);
    const empty = query.trim() === "";
    const out: Row[] = [];
    let index = 0;
    for (const group of GROUPS) {
      const inGroup = matched.filter((e) => e.group === group);
      const limited =
        empty && group !== "Go to" && group !== "Actions"
          ? inGroup.slice(0, EMPTY_PER_GROUP)
          : inGroup.slice(0, MAX_PER_GROUP);
      if (limited.length === 0) continue;
      out.push({ type: "group", group, count: inGroup.length });
      for (const entry of limited) out.push({ type: "option", entry, index: index++ });
    }
    return out;
  }, [entries, query]);
  const options = useMemo(
    () => rows.flatMap((r) => (r.type === "option" ? [r.entry] : [])),
    [rows],
  );
  const current = Math.min(active, Math.max(options.length - 1, 0));
  const virtual = rows.length > VIRTUAL_FROM;
  const virtualizer = useVirtualizer({
    count: virtual ? rows.length : 0,
    getScrollElement: () => list.current,
    estimateSize: (i) => (rows[i]?.type === "group" ? 32 : 36),
    overscan: 8,
  });

  // Keep the active option in view.
  useEffect(() => {
    const at = rows.findIndex((r) => r.type === "option" && r.index === current);
    if (at < 0) return;
    if (virtual) virtualizer.scrollToIndex(at, { align: "auto" });
    else
      list.current
        ?.querySelector(`[data-option="${current}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
  }, [current, rows, virtual, virtualizer]);

  const run = (entry: PaletteEntry | undefined) => {
    if (!entry) return;
    onDone(entry);
    entry.run();
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") setActive(Math.min(current + 1, options.length - 1));
    else if (e.key === "ArrowUp") setActive(Math.max(current - 1, 0));
    else if (e.key === "PageDown") setActive(Math.min(current + 8, options.length - 1));
    else if (e.key === "PageUp") setActive(Math.max(current - 8, 0));
    else if (e.key === "Home" && e.ctrlKey) setActive(0);
    else if (e.key === "End" && e.ctrlKey) setActive(options.length - 1);
    else if (e.key === "Enter") run(options[current]);
    else return;
    e.preventDefault();
  };

  const optionId = (i: number) => `dz-palette-opt-${i}`;
  const render = (row: Row) =>
    row.type === "group" ? (
      <div className="dz-palette-group" role="presentation">
        {row.group}
        {query.trim() !== "" && row.count > 0 ? ` · ${row.count}` : ""}
        {row.group === "Sessions" && cut && (
          <span className="dz-po-s">
            {" "}
            · newest {SESSION_LIMIT} of {sessionList.data?.total}; type a full id for an older one
          </span>
        )}
      </div>
    ) : (
      // biome-ignore lint/a11y/useKeyWithClickEvents: options are chosen with the arrows and Enter in the field (aria-activedescendant)
      <div
        id={optionId(row.index)}
        role="option"
        tabIndex={-1}
        aria-selected={row.index === current}
        data-option={row.index}
        className="dz-palette-opt"
        style={{ "--k": row.entry.color } as CSSProperties}
        onClick={() => run(row.entry)}
        onMouseMove={() => row.index !== current && setActive(row.index)}
      >
        <Icon name={row.entry.icon} size={18} />
        <span className="dz-po-t">
          {row.entry.title}
          {row.entry.sub && <span className="dz-po-s">{row.entry.sub}</span>}
        </span>
        {row.entry.right && <span className="dz-po-r">{row.entry.right}</span>}
      </div>
    );

  return (
    <>
      <div className="dz-palette-field">
        <Icon name="search" size={18} />
        <input
          // biome-ignore lint/a11y/noAutofocus: the palette exists to type into
          autoFocus
          type="text"
          role="combobox"
          aria-expanded="true"
          aria-controls="dz-palette-list"
          aria-autocomplete="list"
          aria-activedescendant={options.length > 0 ? optionId(current) : undefined}
          aria-label="Find a component, session, finding, file or action"
          placeholder="Jump to a component, session, finding, file or action"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
        <Kbd>Esc</Kbd>
      </div>
      <div
        ref={list}
        id="dz-palette-list"
        role="listbox"
        aria-label="Results"
        className="dz-palette-list"
      >
        {options.length === 0 ? (
          <div className="px-[18px] py-3 text-muted">
            Nothing matches “{query}”. Try a file name, a kind (skill, hook) or a vendor.
          </div>
        ) : virtual ? (
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((v) => {
              const row = rows[v.index];
              if (!row) return null;
              return (
                <div
                  key={row.type === "group" ? `g:${row.group}` : row.entry.id}
                  data-index={v.index}
                  ref={virtualizer.measureElement}
                  role="presentation"
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    right: 0,
                    transform: `translateY(${v.start}px)`,
                  }}
                >
                  {render(row)}
                </div>
              );
            })}
          </div>
        ) : (
          rows.map((row) => (
            <div key={row.type === "group" ? `g:${row.group}` : row.entry.id} role="presentation">
              {render(row)}
            </div>
          ))
        )}
      </div>
      <div className="dz-palette-foot">
        <span>
          <Kbd>↑</Kbd> <Kbd>↓</Kbd> move
        </span>
        <span>
          <Kbd>Enter</Kbd> open
        </span>
        <span>
          {counts.components} components · {counts.sessions} sessions · {counts.findings} findings
        </span>
      </div>
    </>
  );
}
