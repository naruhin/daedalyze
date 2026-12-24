/**
 * Pure helpers of the Sessions history: outcome of a session, its badges,
 * filters and sort. Everything comes from `sessions/list` (`SessionStats`);
 * the store keeps no prompt text, so names come from files, tools and times.
 */
import type {
  SessionListItem,
  SessionStats,
  SessionsParams,
  SessionsResult,
} from "@daedalyze/server/protocol";
import { plural } from "../../format.ts";

/** How a session went, by its counts (logs). */
export type Outcome = "failures" | "denied" | "clean" | "unknown";

export const OUTCOME_LABEL: Record<Outcome, string> = {
  failures: "Failures",
  denied: "Denied",
  clean: "Clean",
  unknown: "No totals",
};

/** What each outcome means, for tooltips and screen readers. */
export const OUTCOME_HINT: Record<Outcome, string> = {
  failures: "The log has errors or failed tool calls",
  denied: "A tool call was denied; no errors",
  clean: "No errors, failed tool calls or denials in the log",
  unknown: "The server sent no totals for this session",
};

export function outcomeOf(stats: SessionStats | undefined): Outcome {
  if (!stats) return "unknown";
  if (stats.errors > 0 || stats.toolFailures > 0) return "failures";
  if (stats.denied > 0) return "denied";
  return "clean";
}

export type BadgeTone = "error" | "warn" | "accent";

export interface Badge {
  text: string;
  tone: BadgeTone;
  title: string;
}

/** The facts worth a badge: errors, failed and denied tool calls, compactions. */
export function badgesOf(stats: SessionStats | undefined): Badge[] {
  if (!stats) return [];
  const badges: Badge[] = [];
  if (stats.errors > 0) {
    badges.push({
      text: plural(stats.errors, "error"),
      tone: "error",
      title: "Error events in the log",
    });
  }
  if (stats.toolFailures > 0) {
    badges.push({
      text: plural(stats.toolFailures, "tool failure"),
      tone: "error",
      title: "Tool results with status error",
    });
  }
  if (stats.denied > 0) {
    badges.push({
      text: `${stats.denied} denied`,
      tone: "warn",
      title: "Tool results with status denied",
    });
  }
  if (stats.compactions > 0) {
    badges.push({
      text: stats.compactions === 1 ? "compacted" : `compacted ${stats.compactions}×`,
      tone: "accent",
      title: "The context was compacted",
    });
  }
  return badges;
}

export type OutcomeFilter = "all" | "issues" | "compacted";
export type SessionSort = "newest" | "peak";

export function filterSessions(
  sessions: readonly SessionListItem[],
  filter: OutcomeFilter,
): SessionListItem[] {
  if (filter === "issues") {
    return sessions.filter((s) => {
      const o = outcomeOf(s.summary);
      return o === "failures" || o === "denied";
    });
  }
  if (filter === "compacted") return sessions.filter((s) => (s.summary?.compactions ?? 0) > 0);
  return [...sessions];
}

/**
 * A `sessions/list` answer over rows already in memory, filtered, sorted and
 * paged as the server does it: for the demo and the tests.
 */
export function listPage(
  sessions: readonly SessionListItem[],
  params: SessionsParams | undefined,
): SessionsResult {
  const p = params ?? {};
  const byVendor = sessions.filter((s) => !p.vendor || s.vendor === p.vendor);
  const all = sortSessions(filterSessions(byVendor, p.outcome ?? "all"), p.sort ?? "newest");
  const rows = p.pinnedFirst
    ? [...all.filter((s) => s.label?.pinned), ...all.filter((s) => !s.label?.pinned)]
    : all;
  const offset = p.offset ?? 0;
  return { total: all.length, sessions: rows.slice(offset, offset + (p.limit ?? 50)) };
}

/** Newest first (the server's order), or the biggest main-agent context first. */
export function sortSessions(
  sessions: readonly SessionListItem[],
  sort: SessionSort,
): SessionListItem[] {
  if (sort === "newest") return [...sessions];
  return [...sessions].sort(
    (a, b) => (b.summary?.peakContext ?? -1) - (a.summary?.peakContext ?? -1),
  );
}

/** `33s`, `4m 05s`, `2h 10m`, `3d 04h` from milliseconds. */
export function formatDuration(ms: number | undefined): string | undefined {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return undefined;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${String(s % 60).padStart(2, "0")}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${String(m % 60).padStart(2, "0")}m`;
  return `${Math.floor(h / 24)}d ${String(h % 24).padStart(2, "0")}h`;
}

/** Time with work in a listed session, as in its name; else from its start to its end. */
export function durationOf(s: SessionListItem): number | undefined {
  if (s.summary?.activeMs !== undefined) return s.summary.activeMs;
  if (s.summary?.durationMs !== undefined) return s.summary.durationMs;
  if (!s.startedAt || !s.endedAt) return undefined;
  const ms = Date.parse(s.endedAt) - Date.parse(s.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** Models of a session for a line: `claude-opus-5-5 +1`. */
export function modelsText(s: SessionListItem): string | undefined {
  const models = s.summary?.models.length ? s.summary.models : s.model ? [s.model] : [];
  const [first, ...rest] = models;
  if (!first) return undefined;
  return rest.length ? `${first} +${rest.length}` : first;
}

/** `Nov 1 – Dec 2` of the listed sessions (newest first), in local time. */
export function rangeText(
  sessions: readonly SessionListItem[],
  day: (iso: string) => string,
): string | undefined {
  const times = sessions
    .map((s) => s.startedAt)
    .filter((t): t is string => !!t)
    .sort();
  const first = times[0];
  const last = times.at(-1);
  if (!first || !last) return undefined;
  const a = day(first);
  const b = day(last);
  return a === b ? a : `${a} – ${b}`;
}
