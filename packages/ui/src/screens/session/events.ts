/**
 * Pages of `sessions/events` and the words for an event. The event list, the
 * detail pane and the key moments share the unfiltered pages (one request each).
 */
import type { EventsParams, SessionMark, SessionRef } from "@daedalyze/server/protocol";
import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import { keyOf, useTransport } from "../../api.ts";
import { compactTokens, formatNumber } from "../../format.ts";
import { describe, type EventType, type TimelineEvent } from "../sessions/model.ts";

/** Events per `sessions/events` request: a session of tens of thousands of events pages. */
export const EVENTS_PAGE = 500;

export interface EventFilter {
  agentPath?: string[];
  types?: EventType[];
  /** Words the server looks for in names, details and linked components. */
  text?: string;
}

export function pageParams(
  session: SessionRef,
  page: number,
  filter: EventFilter = {},
): EventsParams {
  const params: EventsParams = {
    vendor: session.vendor,
    sessionId: session.sessionId,
    offset: page * EVENTS_PAGE,
    limit: EVENTS_PAGE,
  };
  if (filter.agentPath) params.agentPath = filter.agentPath;
  if (filter.types && filter.types.length > 0) params.types = filter.types;
  if (filter.text) params.text = filter.text;
  return params;
}

/** Pages of events, fetched on demand in any order. */
export function useEventPages(session: SessionRef, pages: readonly number[], filter?: EventFilter) {
  const transport = useTransport();
  return useQueries({
    queries: pages.map((page) => {
      const params = pageParams(session, page, filter);
      return {
        queryKey: keyOf("sessions/events", params),
        queryFn: ({ signal }: { signal: AbortSignal }) =>
          transport.request("sessions/events", params, signal),
      };
    }),
  });
}

/**
 * The events at some indexes of the unfiltered session, from the pages that
 * hold them (at most `maxPages` of them). Missing ones load.
 */
export function useEventsAt(
  session: SessionRef,
  indexes: readonly number[],
  maxPages = 4,
): Map<number, TimelineEvent> {
  const pages = useMemo(() => {
    const set = new Set<number>();
    for (const i of indexes) {
      set.add(Math.floor(i / EVENTS_PAGE));
      if (set.size >= maxPages) break;
    }
    return [...set].sort((a, b) => a - b);
  }, [indexes, maxPages]);
  const results = useEventPages(session, pages);
  const stamp = results.map((r) => r.dataUpdatedAt).join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `stamp` changes when a page's data does
  return useMemo(() => {
    const map = new Map<number, TimelineEvent>();
    for (const r of results) for (const e of r.data?.events ?? []) map.set(e.index, e);
    return map;
  }, [stamp]);
}

const TYPE_WORD: Record<EventType, string> = {
  "session.start": "Session start",
  "session.end": "Session end",
  "instruction.loaded": "Loaded",
  "prompt.submitted": "Prompt",
  "model.call": "Model call",
  "tool.call": "Tool call",
  "tool.result": "Tool result",
  "skill.invoked": "Skill",
  "agent.spawned": "Spawned",
  "agent.returned": "Returned",
  "hook.fired": "Hook",
  "mcp.call": "MCP",
  "context.compacted": "Compacted",
  "permission.requested": "Permission",
  error: "Error",
};

/**
 * One line for a mark: the event's own words when it is loaded, else what the
 * mark knows (type, component, tokens, status).
 */
export function markText(
  m: SessionMark,
  nameOf: (nodeId: string) => string | undefined,
  event?: TimelineEvent,
): string {
  if (event) return describe(event).text;
  const name = m.nodeId ? (nameOf(m.nodeId) ?? m.nodeId.split(":").pop()) : undefined;
  const parts = [TYPE_WORD[m.type]];
  if (name) parts.push(name);
  let text = parts.join(" ");
  if (m.type === "context.compacted") {
    text = `Compacted → ${m.tokens == null ? "? (not logged)" : formatNumber(m.tokens)}`;
  } else if (m.tokens != null) text += ` · ${compactTokens(m.tokens)} tok`;
  if (m.status && m.status !== "ok") text += ` · ${m.status}`;
  return text;
}

/** A tool's short name for a lane: `tracker · create_issue` for `mcp__tracker__create_issue`. */
export function toolShort(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  return mcp ? `${mcp[1]} · ${mcp[2]}` : tool;
}
