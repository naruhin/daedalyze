import { create } from "zustand";

/** The component that is carried over, and to whom. */
export interface TransferStart {
  id: string;
  name: string;
  from: string;
  to: string;
}

interface TransferState {
  /** Set while the dialog is open. */
  start?: TransferStart;
  open(start: TransferStart): void;
  close(): void;
}

/** The dialog that carries a component over to another vendor, opened from Vendors. */
export const useTransfer = create<TransferState>((set) => ({
  open: (start) => set({ start }),
  close: () => set({ start: undefined }),
}));
