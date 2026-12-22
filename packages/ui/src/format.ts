/** Pure formatting helpers; no DOM. */

const numbers = new Intl.NumberFormat("en-US");

export const formatNumber = (n: number): string => numbers.format(n);

/** `12 345` tokens, `≈12 345` for a local estimate, `?` when unknown. */
export function formatTokens(n: number | null | undefined, approximate = false): string {
  if (n === null || n === undefined) return "?";
  return `${approximate ? "≈" : ""}${formatNumber(n)}`;
}

/**
 * `1 use`, `2 uses`, `1,234 sessions`; `plural(n, "entry", "entries")` for an
 * irregular plural. Instead of `session(s)` and `≥1 uses`.
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${formatNumber(n)} ${n === 1 ? one : many}`;
}

/** `12.3k` for chart axes. */
export function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

/** `2026-12-17 21:10` from an ISO timestamp, in local time. */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** `+12s`, `+3m 05s`, `+1h 02m`, `+2d 04h` relative to the start of a session. */
export function formatOffset(fromIso: string, toIso: string): string {
  const ms = Date.parse(toIso) - Date.parse(fromIso);
  if (!Number.isFinite(ms)) return "";
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `+${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `+${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `+${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `+${Math.floor(h / 24)}d ${String(h % 24).padStart(2, "0")}h`;
}

/** `src/api/CLAUDE.md:12` */
export const formatLocation = (file: string, line?: number): string =>
  line ? `${file}:${line}` : file;

/** Share of a whole as `42%`, or `—` without a whole. */
export function percent(part: number, whole: number): string {
  if (!whole) return "—";
  return `${Math.round((part / whole) * 100)}%`;
}

/** Short form of a long id: the first 8 characters of a UUID-like id. */
export const shortId = (id: string): string => (id.length > 12 ? id.slice(0, 8) : id);

/** `4,120`, `12.3k`, `123k` for tight places (rail, chips); `?` when unknown. */
export function shortTokens(n: number | null | undefined): string {
  if (n === null || n === undefined) return "?";
  if (n >= 100_000) return `${Math.round(n / 1000)}k`;
  if (n >= 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  return formatNumber(n);
}
