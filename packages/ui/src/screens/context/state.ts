/**
 * State of the Context screen that outlives one agent: the items switched off
 * in a what-if (shared with the item page), the view of the items and the
 * scale of the capacity bar. Nothing here touches the disk or the config.
 */
import { create } from "zustand";

export type ItemsView = "cards" | "list" | "treemap";
export type BarMode = "items" | "first";

export interface LoadoutState {
  /** Node ids switched off in the what-if. */
  off: ReadonlySet<string>;
  view: ItemsView;
  bar: BarMode;
  toggleOff(nodeId: string): void;
  setOff(nodeIds: Iterable<string>, off: boolean): void;
  resetOff(): void;
  setView(view: ItemsView): void;
  setBar(bar: BarMode): void;
  /** The snippet that sets a token limit is unfolded. */
  limitOpen: boolean;
  setLimitOpen(open: boolean): void;
}

/** `?view=list|treemap` and `?bar=first` of the address, as in the concept (links, screenshots). */
function fromAddress(): { view: ItemsView; bar: BarMode } {
  const query = new URLSearchParams(globalThis.location?.search ?? "");
  const view = query.get("view");
  return {
    view: view === "list" || view === "treemap" ? view : "cards",
    bar: query.get("bar") === "first" ? "first" : "items",
  };
}

export const useLoadout = create<LoadoutState>((set) => ({
  off: new Set(),
  ...fromAddress(),
  toggleOff: (nodeId) =>
    set((s) => {
      const off = new Set(s.off);
      if (off.has(nodeId)) off.delete(nodeId);
      else off.add(nodeId);
      return { off };
    }),
  setOff: (nodeIds, value) =>
    set((s) => {
      const off = new Set(s.off);
      for (const id of nodeIds) {
        if (value) off.add(id);
        else off.delete(id);
      }
      return { off };
    }),
  resetOff: () => set({ off: new Set() }),
  setView: (view) => set({ view }),
  setBar: (bar) => set({ bar }),
  limitOpen: false,
  setLimitOpen: (limitOpen) => set({ limitOpen }),
}));

/** Id of the unfolded snippet. */
export const LIMIT_ID = "ld-limit";

/** Unfolds the snippet that sets a token limit and takes the reader there. */
export function openLimit(): void {
  useLoadout.getState().setLimitOpen(true);
  requestAnimationFrame(() => document.getElementById(LIMIT_ID)?.focus());
}

/** Puts the state back to its start (tests). */
export function resetLoadout(): void {
  useLoadout.setState({ off: new Set(), view: "cards", bar: "items", limitOpen: false });
}
