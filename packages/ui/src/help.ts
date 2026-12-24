import { create } from "zustand";
import type { GlossaryId } from "./glossary.ts";

export const DOCS_URL = "https://github.com/naruhin/daedalyze/tree/main/docs";

interface HelpState {
  /** The help window open now. */
  open?: "glossary" | "keys";
  /** The entry of the glossary to start at. */
  term?: GlossaryId;
  /** "Getting started" was asked for: it shows on Context even when every step is done. */
  asked: boolean;
  show(what: "glossary" | "keys", term?: GlossaryId): void;
  close(): void;
}

/** The help windows (`shell/Help.tsx`), opened from the help menu, the palette and `Term`. */
export const useHelp = create<HelpState>((set) => ({
  asked: false,
  show: (open, term) => set({ open, term }),
  close: () => set({ open: undefined, term: undefined }),
}));
