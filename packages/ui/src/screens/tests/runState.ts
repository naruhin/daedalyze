import type { RunBatch } from "@daedalyze/server/protocol";
import { type UseQueryResult, useQuery } from "@tanstack/react-query";
import { create } from "zustand";
import { keyOf, useTransport } from "../../api.ts";

interface RunsState {
  /** Scenarios (`dataset/name`) of the open dialog. */
  asked?: string[];
  /** The ended batch whose result was put away. */
  hidden?: string;
  ask(scenarios: string[]): void;
  close(): void;
  hide(batchId: string): void;
}

export const useRuns = create<RunsState>((set) => ({
  ask: (asked) => set({ asked }),
  close: () => set({ asked: undefined }),
  hide: (hidden) => set({ hidden }),
}));

export const isActive = (batch: RunBatch | null | undefined): boolean =>
  batch != null && batch.phase !== "ended";

const POLL_MS = 1500;

/**
 * The batch the server runs, or the last one. The server holds it, so a page
 * that was reloaded, or lost its connection, finds it again by asking.
 */
export function useRunBatch(): UseQueryResult<{ batch: RunBatch | null }, Error> {
  const transport = useTransport();
  return useQuery({
    queryKey: keyOf("runs/state"),
    queryFn: ({ signal }) => transport.request("runs/state", undefined, signal),
    refetchInterval: ({ state: { data } }) => (isActive(data?.batch) ? POLL_MS : false),
  });
}
