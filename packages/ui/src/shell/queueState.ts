import { create } from "zustand";
import type { QueueOrder } from "./queueModel.ts";

/**
 * What a dismissal is kept by: the id of the row without the counts in its
 * message, which change with every import (`in any of 24 sessions`). Numbers
 * inside names and the line of the file stay.
 */
export const dismissalKey = (rowId: string): string =>
  rowId
    .replace(/(?<![\w.:/#-])\d[\d,]*(?:\.\d+)?(?![\w/-]|\.\w)/g, "#")
    .replace(/# ([a-z]+)s\b/g, "# $1");

/** localStorage key of the dismissed Fix queue rows (browser and demo only). */
export const DISMISSED_KEY = "daedalyze.dismissed";

export type QueueScope = "all" | "agent";

interface QueueState {
  /** `dismissalKey` of the rows dismissed with D: hidden until restored. */
  dismissed: ReadonlySet<string>;
  /** The last dismissed row, for Undo (U). */
  last?: string;
  scope: QueueScope;
  order: QueueOrder;
  /** The notes are unfolded; they always are when there is nothing to fix. */
  notes: boolean;
  /** The row to focus next: the first with one of these finding codes, of this level if any. */
  wanted?: { codes: readonly string[]; level: string };
  /** Keep dismissals across reloads (browser); in VS Code they last for the panel. */
  persist: boolean;
  dismiss(id: string): void;
  undo(): void;
  restoreAll(): void;
  setScope(scope: QueueScope): void;
  setOrder(order: QueueOrder): void;
  setNotes(notes: boolean): void;
  setPersist(persist: boolean): void;
}

function load(): Set<string> {
  try {
    const raw = globalThis.localStorage?.getItem(DISMISSED_KEY);
    const list: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(list) ? list.filter((x) => typeof x === "string").map(dismissalKey) : [],
    );
  } catch {
    return new Set();
  }
}

function save(ids: ReadonlySet<string>, persist: boolean): void {
  if (!persist) return;
  try {
    globalThis.localStorage?.setItem(DISMISSED_KEY, JSON.stringify([...ids]));
  } catch {
    // Storage blocked: the dismissals last until the page reloads.
  }
}

/** State of the Fix queue shared by every place it is shown (rail, drawer, previews). */
export const useQueueState = create<QueueState>((set, get) => ({
  dismissed: load(),
  scope: "all",
  order: "tiers",
  notes: false,
  persist: true,
  dismiss: (id) => {
    const key = dismissalKey(id);
    const dismissed = new Set(get().dismissed).add(key);
    save(dismissed, get().persist);
    set({ dismissed, last: key });
  },
  undo: () => {
    const { last } = get();
    if (!last) return;
    const dismissed = new Set(get().dismissed);
    dismissed.delete(last);
    save(dismissed, get().persist);
    set({ dismissed, last: undefined });
  },
  restoreAll: () => {
    save(new Set(), get().persist);
    set({ dismissed: new Set(), last: undefined });
  },
  setScope: (scope) => set({ scope }),
  setOrder: (order) => set({ order }),
  setNotes: (notes) => set({ notes }),
  setPersist: (persist) => set(persist ? { persist } : { persist, dismissed: new Set() }),
}));
