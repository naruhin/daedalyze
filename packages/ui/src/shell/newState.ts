import type { NewKind } from "@daedalyze/server/protocol";
import { create } from "zustand";

/** What the form starts with. */
export interface NewStart {
  kind: NewKind | "workflow";
  name: string;
}

interface NewState {
  /** Set while the form is open. */
  start?: NewStart;
  open(start?: Partial<NewStart>): void;
  close(): void;
}

/** The form for a new component, opened from the top bar, the palette and the empty repository. */
export const useNew = create<NewState>((set) => ({
  open: (start) => set({ start: { kind: "skill", name: "", ...start } }),
  close: () => set({ start: undefined }),
}));
