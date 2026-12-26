import { create } from "zustand";

/** Who hands work on, and the step that is changed or taken away. */
export interface HandOffStart {
  from: { id: string; kind: string; name: string };
  /** Absent for a new one. */
  step?: { to: string; number: number; task?: string };
  remove?: true;
}

interface HandOffState {
  /** Set while the dialog is open. */
  start?: HandOffStart;
  open(start: HandOffStart): void;
  close(): void;
}

/** The dialog that has a component hand work to an agent, opened from Structure. */
export const useHandOff = create<HandOffState>((set) => ({
  open: (start) => set({ start }),
  close: () => set({ start: undefined }),
}));
