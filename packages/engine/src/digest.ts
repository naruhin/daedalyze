import { createHash } from "node:crypto";

/** Tells texts apart without holding them. */
export const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 16);

export const lf = (text: string): string => text.replace(/\r\n?/g, "\n");
