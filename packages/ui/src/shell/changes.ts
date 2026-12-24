import type { ChangedNotification, WatchState } from "@daedalyze/server/protocol";
import { formatNumber } from "../format.ts";
import { vendorLabel } from "../labels.ts";

/** "CLAUDE.md changed, +320 tokens at start": what the server saw on the disk. */
export function changeNote({ files = [], tokens }: ChangedNotification): string {
  const [first, ...others] = files;
  const verbs = new Set(files.map((f) => f.change));
  const verb = verbs.size === 1 ? first?.change : "changed";
  const what = !first
    ? "The harness changed"
    : `${first.file}${others.length > 0 ? ` and ${others.length} more` : ""} ${verb}`;
  if (!tokens) return what;
  const moved = tokens.filter((t) => t.before !== t.after);
  if (moved.length === 0) return `${what}, same tokens at start`;
  const deltas = moved.map(({ vendor, before, after }) => {
    const delta = (after ?? 0) - (before ?? 0);
    const sign = delta < 0 ? "−" : "+";
    return `${sign}${formatNumber(Math.abs(delta))}${tokens.length > 1 ? ` ${vendorLabel(vendor)}` : ""}`;
  });
  return `${what}, ${deltas.join(", ")} tokens at start`;
}

/** A parser adds the lines around the mistake, which only read well in a terminal. */
const firstLine = (text: string): string => (text.split("\n")[0] ?? "").replace(/[:.\s]+$/, "");

/** What to say while the server cannot watch the files, or cannot read them as they are now. */
export function watchProblem(watch: WatchState | undefined): string | undefined {
  if (watch?.state === "failed")
    return `The harness files cannot be watched (${watch.message}). Press Reload after a change.`;
  if (watch?.state === "on" && watch.message)
    return `The harness cannot be read: ${firstLine(watch.message)}. The last good state is shown.`;
  return undefined;
}
