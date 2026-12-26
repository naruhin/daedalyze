/** Shares of the tokens at start in words, the same in the CLI and in the UI. Pure and without Node imports. */

/** `28%`. A small part is not `0%`, and the largest of several is not all. */
export function shareText(share: number): string {
  if (share <= 0) return "0%";
  if (share >= 1) return "100%";
  if (share < 0.01) return "<1%";
  if (share > 0.99) return ">99%";
  return `${Math.round(share * 100)}%`;
}

/** What a share is of; it is never the window of the model, whose size the harness does not tell. */
export const SHARE_OF =
  "of the tokens your harness puts into the context at start, not of the window of the model";
