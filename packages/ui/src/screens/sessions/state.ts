/**
 * The Sessions history's filters and place. They outlive the screen: going to
 * a session and back finds the list as it was left, and the session page's
 * Prev/Next follow the same vendor filter.
 */
import type { SessionsParams } from "@daedalyze/server/protocol";
import { useInfiniteQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { keyOf, useTransport } from "../../api.ts";
import type { OutcomeFilter, SessionSort } from "./list.ts";

export interface SessionsListState {
  /** Only this vendor's sessions (server side); `undefined`: all. */
  vendor?: string;
  outcome: OutcomeFilter;
  sort: SessionSort;
  /** Scroll offset of the page, restored on return. */
  scrollTop: number;
  /** `vendor/sessionId` of the session opened last: its row takes the focus on return. */
  opened?: string;
  set(patch: Partial<Omit<SessionsListState, "set">>): void;
}

export const useSessionsList = create<SessionsListState>((set) => ({
  outcome: "all",
  sort: "newest",
  scrollTop: 0,
  set: (patch) => set(patch),
}));

/** Sessions per `sessions/list` request. */
export const LIST_PAGE = 100;

/** The list's filters as `sessions/list` takes them. */
export type ListFilter = Pick<SessionsListState, "vendor" | "outcome" | "sort"> & {
  /** Pinned sessions before the others: the list itself, not Prev/Next in time. */
  pinnedFirst?: boolean;
};

/**
 * `sessions/list` page by page; the server filters by vendor and outcome and
 * sorts. The session page shares it for Prev/Next.
 */
export function useSessionPages({ vendor, outcome, sort, pinnedFirst = false }: ListFilter) {
  const transport = useTransport();
  return useInfiniteQuery({
    queryKey: [
      ...keyOf("sessions/list", { vendor, outcome, sort, pinnedFirst, limit: LIST_PAGE }),
      "pages",
    ],
    initialPageParam: 0,
    queryFn: async ({ pageParam, signal }) => {
      const params: SessionsParams = { limit: LIST_PAGE, offset: pageParam };
      if (vendor) params.vendor = vendor;
      if (outcome !== "all") params.outcome = outcome;
      if (sort !== "newest") params.sort = sort;
      if (pinnedFirst) params.pinnedFirst = true;
      const page = await transport.request("sessions/list", params, signal);
      // The server filters by vendor; keep the rows honest if an answer does not.
      const sessions = vendor ? page.sessions.filter((s) => s.vendor === vendor) : page.sessions;
      return { total: page.total, sessions, fetched: page.sessions.length };
    },
    getNextPageParam: (last, pages) => {
      const loaded = pages.reduce((n, p) => n + p.fetched, 0);
      return loaded < last.total && last.fetched > 0 ? loaded : undefined;
    },
  });
}

export const sessionKey = (s: { vendor: string; sessionId: string }) =>
  `${s.vendor}/${s.sessionId}`;
