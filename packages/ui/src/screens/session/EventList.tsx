/**
 * The session's events as a list: paged by `sessions/events` (server-side
 * filters by type and agent), virtualized, one row per event or, compact,
 * one per action (a tool call with its result, a prompt as a turn divider).
 * A search is one more filter of the server. A row moves the cursor; ↑/↓ in the list step through its rows.
 */
import type { EventsResult, SessionRef } from "@daedalyze/server/protocol";
import { useVirtualizer, type Virtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { formatNumber, formatOffset, plural } from "../../format.ts";
import { ErrorView, Loading } from "../../ui/index.ts";
import {
  type Description,
  describe,
  describeMerged,
  mergeCalls,
  pathKey,
  type TimelineEvent,
} from "../sessions/model.ts";
import { EVENTS_PAGE, type EventFilter, useEventPages } from "./events.ts";

/** A search asks the server when the typing pauses this long, ms. */
const SEARCH_DELAY = 200;
/** The longest text the server takes. */
const SEARCH_MAX = 500;
const ROW = 30;

interface RowLook {
  description: Description;
  /** Compact: a prompt opens a turn. */
  divider?: boolean;
  /** Compact: model calls step back. */
  quiet?: boolean;
  /** Status at the right (`ok`, `denied`, `error`). */
  side?: string;
}

function lookOf(
  event: TimelineEvent,
  compact: boolean,
  results: Map<number, TimelineEvent | null> | undefined,
): RowLook {
  if (compact && event.type === "prompt.submitted" && event.turn !== undefined) {
    return { description: describe(event), divider: true };
  }
  if (event.type === "model.call") return { description: describe(event), quiet: true };
  if (compact && results?.has(event.index)) {
    const result = results.get(event.index);
    return {
      description: describeMerged(event, result),
      ...(result?.type === "tool.result" ? { side: result.status } : {}),
    };
  }
  if (event.type === "tool.result") return { description: describe(event), side: event.status };
  return { description: describe(event) };
}

const GLYPH: Partial<Record<TimelineEvent["type"], string>> = {
  "model.call": "▮",
  "tool.call": "›",
  "tool.result": "‹",
  "skill.invoked": "◆",
  "agent.spawned": "⬡",
  "agent.returned": "⬡",
  "hook.fired": "▲",
  "mcp.call": "●",
  "instruction.loaded": "▤",
  "prompt.submitted": "⚑",
  "context.compacted": "✂",
  error: "✕",
  "permission.requested": "?",
};

function Row({
  event,
  start,
  agent,
  look,
  current,
  onSelect,
}: {
  event: TimelineEvent;
  start: string;
  agent?: string;
  look: RowLook;
  current: boolean;
  onSelect: (i: number) => void;
}) {
  const d = look.description;
  const bad = d.tone === "error" || look.side === "error" || look.side === "denied";
  if (look.divider) {
    return (
      <button
        type="button"
        tabIndex={-1}
        className="ev-row ev-turn"
        aria-current={current ? "true" : undefined}
        onClick={() => onSelect(event.index)}
      >
        <span className="ev-t">{formatOffset(start, event.ts)}</span>
        <span>
          Turn {event.turn} · {d.text}
        </span>
      </button>
    );
  }
  return (
    <button
      type="button"
      tabIndex={-1}
      className="ev-row"
      data-tone={bad ? "error" : d.tone}
      data-type={event.type}
      data-quiet={look.quiet ? "" : undefined}
      aria-current={current ? "true" : undefined}
      title={`#${event.index} ${event.type}${d.detail ? `\n${d.detail}` : ""}`}
      onClick={() => onSelect(event.index)}
    >
      <span className="ev-t">{formatOffset(start, event.ts)}</span>
      <span className="ev-g" aria-hidden="true">
        {GLYPH[event.type] ?? "·"}
      </span>
      <span className="ev-x">
        {d.text}
        {agent && <span className="ev-a"> {agent}</span>}
      </span>
      <span className="ev-s">
        {look.side && look.side !== "ok" ? look.side : (look.side ?? "")}
      </span>
    </button>
  );
}

interface ListProps {
  session: SessionRef;
  start: string;
  filter: EventFilter;
  /** Agent label per `pathKey`, for rows of subagents. */
  agentOf: (path: readonly string[]) => string | undefined;
  selected: number;
  onSelect: (i: number) => void;
}

/**
 * Brings a row into view: nothing when it is already in view, else centred,
 * so the rows before it stay visible (a session opened on event #27 does not
 * look as if the list started there).
 */
function reveal(rows: Virtualizer<HTMLElement, Element>, index: number): void {
  const item = rows.measurementsCache[index];
  const offset = rows.scrollOffset ?? 0;
  const height = rows.scrollRect?.height ?? 0;
  if (item && height > 0 && item.start >= offset && item.end <= offset + height) return;
  rows.scrollToIndex(index, { align: "center" });
}

function rowsKey(e: KeyboardEvent) {
  return e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
}

/** Every event (or one row per action, compact), paged and virtualized. */
function PagedList({
  session,
  start,
  filter,
  agentOf,
  selected,
  onSelect,
  compact,
}: ListProps & { compact: boolean }) {
  const scrollRef = useRef<HTMLElement>(null);
  const first = useEventPages(session, [0], filter)[0];
  const total = first?.data?.total ?? 0;
  const filtered = !!filter.agentPath || !!filter.types?.length || !!filter.text;

  // Every page loaded so far, so a call and its result on two pages still merge.
  const seen = useRef(new Map<number, EventsResult>());
  const [loadedKey, setLoadedKey] = useState("");
  const hiddenRef = useRef<ReadonlySet<number>>(new Set());

  const rows = useVirtualizer({
    count: total,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => (hiddenRef.current.has(i) ? 0 : ROW),
    overscan: 20,
  });
  const items = rows.getVirtualItems();
  const pageNumbers = useMemo(() => {
    const set = new Set<number>();
    for (const item of items) set.add(Math.floor(item.index / EVENTS_PAGE));
    return [...set].sort((a, b) => a - b);
  }, [items]);
  const pages = useEventPages(session, pageNumbers, filter);
  const byPage = new Map<number, EventsResult | undefined>();
  pageNumbers.forEach((p, k) => {
    byPage.set(p, pages[k]?.data);
  });
  const failed = pages.find((p) => p.isError);

  useEffect(() => {
    let changed = false;
    for (const [page, data] of byPage) {
      if (data && seen.current.get(page) !== data) {
        seen.current.set(page, data);
        changed = true;
      }
    }
    if (changed) setLoadedKey([...seen.current.keys()].sort((a, b) => a - b).join(","));
  });

  const merged = useMemo(() => {
    void loadedKey;
    if (!compact) return undefined;
    return mergeCalls([...seen.current.values()].flatMap((p) => p.events));
  }, [compact, loadedKey]);

  // Rows folded into another take no height (unfiltered, positions are event indexes).
  useEffect(() => {
    hiddenRef.current = merged?.hidden ?? new Set();
    rows.measure();
  }, [rows, merged]);

  // The cursor moved elsewhere: bring its row into view (positions are indexes when unfiltered).
  useEffect(() => {
    if (filtered || selected >= total) return;
    reveal(rows, selected);
  }, [selected, filtered, total, rows]);

  /** Position of an event among the rows, from the loaded pages. */
  const positionOf = (index: number): number | undefined => {
    if (!filtered) return index;
    for (const [page, data] of seen.current) {
      const k = data.events.findIndex((e) => e.index === index);
      if (k >= 0) return page * EVENTS_PAGE + k;
    }
    return undefined;
  };
  const eventAt = (pos: number): TimelineEvent | undefined =>
    seen.current.get(Math.floor(pos / EVENTS_PAGE))?.events[pos % EVENTS_PAGE];

  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const dir = rowsKey(e);
    if (!dir) return;
    e.preventDefault();
    let pos = positionOf(selected);
    if (pos === undefined) {
      const firstItem = items[0];
      if (firstItem) {
        const ev = eventAt(firstItem.index);
        if (ev) onSelect(ev.index);
      }
      return;
    }
    for (let k = 0; k < 50; k++) {
      pos += dir;
      if (pos < 0 || pos >= total) return;
      const ev = eventAt(pos);
      if (!ev) return;
      if (merged?.hidden.has(ev.index)) continue;
      onSelect(ev.index);
      rows.scrollToIndex(pos, { align: "auto" });
      return;
    }
  };

  if (!first || first.isPending) return <Loading what="events" />;
  if (first.isError) return <ErrorView error={first.error} retry={() => void first.refetch()} />;
  if (total === 0) {
    return (
      <div className="ev-empty">
        {filter.text
          ? "Nothing matches. The search looks at event names, details and linked components; prompts and tool output are not stored."
          : filtered
            ? "No events match the filter."
            : "This session has no events."}
      </div>
    );
  }
  return (
    <>
      {failed?.error && <ErrorView error={failed.error} retry={() => void failed.refetch()} />}
      <section
        ref={scrollRef}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the list scrolls and steps with the arrow keys
        tabIndex={0}
        className="ev-scroll"
        aria-label={`Events, ${formatNumber(total)} in time order. Up and down arrows move the cursor.`}
        onKeyDown={onKeyDown}
      >
        <ol className="ev-list" style={{ height: rows.getTotalSize() }}>
          {items.map((item) => {
            const page = byPage.get(Math.floor(item.index / EVENTS_PAGE));
            const event = page?.events[item.index % EVENTS_PAGE];
            if (event && merged?.hidden.has(event.index) && event.index !== selected) return null;
            return (
              <li
                key={item.key}
                aria-setsize={total}
                aria-posinset={item.index + 1}
                className="ev-item"
                style={{ height: item.size || ROW, transform: `translateY(${item.start}px)` }}
              >
                {event ? (
                  <Row
                    event={event}
                    start={start}
                    agent={event.agentPath.length > 1 ? agentOf(event.agentPath) : undefined}
                    look={lookOf(event, compact, merged?.results)}
                    current={event.index === selected}
                    onSelect={onSelect}
                  />
                ) : (
                  <div className="ev-row ev-loading">Loading…</div>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </>
  );
}

/** How many events a search found, of those the other filters leave. */
function SearchStatus({ session, filter }: { session: SessionRef; filter: EventFilter }) {
  const { text = "", ...rest } = filter;
  const found = useEventPages(session, [0], filter)[0]?.data?.total;
  const total = useEventPages(session, [0], rest)[0]?.data?.total;
  return (
    <div role="status" className="ev-status">
      {found === undefined
        ? "Searching…"
        : `${plural(found, "event")} match “${text}”${total === undefined ? "" : ` of ${formatNumber(total)}`}`}
    </div>
  );
}

/** The text to search for, once the typing pauses; an emptied field counts at once. */
function useSearchText(search: string): string {
  const text = search.trim().slice(0, SEARCH_MAX);
  const [settled, setSettled] = useState(text);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(text), text ? SEARCH_DELAY : 0);
    return () => clearTimeout(timer);
  }, [text]);
  return text ? settled : "";
}

export function EventList({
  compact,
  search,
  filter,
  ...props
}: ListProps & { compact: boolean; search: string }) {
  const text = useSearchText(search);
  const asked = useMemo(() => (text ? { ...filter, text } : filter), [filter, text]);
  const key = `${filter.agentPath ? pathKey(filter.agentPath) : ""}|${filter.types?.join(",") ?? ""}|${text}`;
  return (
    <>
      {text && <SearchStatus session={props.session} filter={asked} />}
      <PagedList key={key} {...props} filter={asked} compact={compact && !text} />
    </>
  );
}
