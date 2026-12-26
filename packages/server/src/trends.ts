import {
  isOutsideRepo,
  join,
  launchDirOf,
  launchPathOf,
  pathMatcher,
} from "@daedalyze/adapter-kit";
import {
  COMPARED_SESSIONS,
  compareSessions,
  FEW_SESSIONS,
  type TrendSession,
  trendSession,
  trendWeeks,
  weekValues,
} from "@daedalyze/engine";
import type { SessionSummary, TraceStore } from "@daedalyze/store";
import { usedBySource } from "./custom-budget.ts";
import { type HistoryCommit, type HistoryPaths, harnessHistory, historyCommit } from "./history.ts";
import { ADAPTERS, bindSession, type Harness, UsageError } from "./host.ts";
import {
  DEFAULT_WEEKS,
  type HarnessCommit,
  MAX_COMMIT_FILES,
  type TrendsCompareParams,
  type TrendsCompareResult,
  type TrendsParams,
  type TrendsResult,
} from "./protocol.ts";

/** Reduced sessions of one loaded harness; the binding depends on it. */
export type TrendCache = Map<string, TrendSession | undefined>;

const iso = (ms: number): string => new Date(ms).toISOString();

/** Where git finds the harness of a vendor: its own places, what was parsed, and own layouts it uses. */
function pathsOf(harness: Harness, vendor: string): HistoryPaths {
  const usedBy = usedBySource(harness);
  const files = new Set<string>();
  for (const { adapter, ir } of [...harness.parts, ...harness.apart])
    for (const node of ir.nodes) {
      const own =
        adapter.id === vendor ||
        (adapter.id === "custom" && (usedBy[node.vendor]?.includes(vendor) ?? true));
      if (own && !isOutsideRepo(node.source.file)) files.add(node.source.file);
    }
  const places = ADAPTERS.find((a) => a.id === vendor)?.harnessFiles;
  const upward = launchPathOf(launchDirOf(harness.repo)).flatMap((dir) =>
    // A directory may be named like a pattern: `[id]`.
    (places?.upward ?? []).map((glob) => join(dir.replace(/[\\*?[\]{}()!]/g, "\\$&"), glob)),
  );
  return { globs: [...upward, ...(places?.anywhere ?? [])], files: [...files].sort() };
}

const matcherOf = ({ globs, files }: HistoryPaths): ((file: string) => boolean) => {
  const known = new Set(files);
  const matches = pathMatcher(globs);
  return (file) => known.has(file) || matches(file);
};

/** The commit with those of its files that belong to the harness. */
function harnessCommit(commit: HistoryCommit, belongs: (file: string) => boolean): HarnessCommit {
  const depth = (file: string) => file.split("/").length;
  // Files at the top matter most: a repository can have others in its test data.
  const files = commit.files
    .filter(({ file }) => belongs(file))
    .sort((a, b) => depth(a.file) - depth(b.file) || a.file.localeCompare(b.file, "en"));
  return {
    sha: commit.sha,
    at: iso(commit.at),
    title: commit.title,
    files: files.slice(0, MAX_COMMIT_FILES),
    fileCount: files.length,
  };
}

/** Sessions of one vendor, newest first, read only as far as they are asked for. */
class Sessions {
  private readonly list: { summary: SessionSummary; start: number }[];
  constructor(
    private readonly harness: Harness,
    private readonly store: TraceStore,
    vendor: string,
    private readonly cache: TrendCache,
  ) {
    this.list = store
      .sessions({ under: harness.repo.root, vendor })
      .map((summary) => ({ summary, start: Date.parse(summary.startedAt ?? "") }))
      .filter(({ start }) => Number.isFinite(start))
      .sort((a, b) => b.start - a.start);
  }

  private read(summary: SessionSummary, start: number): TrendSession | undefined {
    const { vendor, sessionId, importedAt } = summary;
    const key = `${vendor}\u0000${sessionId}\u0000${importedAt}`;
    if (this.cache.has(key)) return this.cache.get(key);
    const { events, unbound } = bindSession(this.harness, this.store.events(vendor, sessionId));
    const end = Date.parse(summary.endedAt ?? "");
    const session = trendSession(
      { vendor, sessionId, start, ...(Number.isFinite(end) ? { end } : {}) },
      events,
      unbound,
    );
    this.cache.set(key, session);
    return session;
  }

  since(from: number): TrendSession[] {
    return this.list
      .filter(({ start }) => start >= from)
      .flatMap(({ summary, start }) => this.read(summary, start) ?? []);
  }

  /** The nearest sessions on both sides of a moment, and how many ran through it. */
  around(at: number): { before: TrendSession[]; after: TrendSession[]; across: number } {
    const before: TrendSession[] = [];
    const after: TrendSession[] = [];
    let across = 0;
    for (const { summary, start } of this.list) {
      if (before.length === COMPARED_SESSIONS) break;
      if (start >= at) continue;
      const session = this.read(summary, start);
      if (!session) continue;
      if (session.end >= at) across += 1;
      else before.push(session);
    }
    for (const { summary, start } of [...this.list].reverse()) {
      if (after.length === COMPARED_SESSIONS) break;
      const session = start >= at ? this.read(summary, start) : undefined;
      if (session) after.push(session);
    }
    return { before, after, across };
  }
}

/** Weeks of every vendor with imported sessions, and the commits that changed its harness. */
export async function trendsOf(
  harness: Harness,
  store: TraceStore,
  params: TrendsParams = {},
  { now = Date.now(), cache = new Map() }: { now?: number; cache?: TrendCache } = {},
): Promise<TrendsResult> {
  const weeks = trendWeeks(now, params.weeks ?? DEFAULT_WEEKS);
  const from = weeks[0]?.from ?? now;
  const counts = new Map<string, number>();
  for (const { vendor } of store.sessions({ under: harness.repo.root }))
    counts.set(vendor, (counts.get(vendor) ?? 0) + 1);
  const vendors = [...counts]
    .filter(([vendor]) => !params.vendor || vendor === params.vendor)
    .sort(([a, m], [b, n]) => n - m || a.localeCompare(b))
    .map(([vendor]) => ({ vendor, paths: pathsOf(harness, vendor) }));

  const history = await harnessHistory(
    harness.repo.root,
    {
      globs: [...new Set(vendors.flatMap((v) => v.paths.globs))],
      files: [...new Set(vendors.flatMap((v) => v.paths.files))],
    },
    from,
  );
  return {
    weeks: weeks.map((week) => ({ from: iso(week.from), to: iso(week.to) })),
    fewSessions: FEW_SESSIONS,
    vendors: vendors.map(({ vendor, paths }) => {
      const sessions = new Sessions(harness, store, vendor, cache);
      const shown = sessions.since(from);
      const belongs = matcherOf(paths);
      return {
        vendor,
        sessions: shown.length,
        weeks: weekValues(weeks, shown),
        commits: history.commits.flatMap((commit) => {
          const own = harnessCommit(commit, belongs);
          if (own.fileCount === 0) return [];
          const { before, after } = sessions.around(commit.at);
          return [{ ...own, before: before.length, after: after.length }];
        }),
      };
    }),
    withoutLogs: harness.parts
      .filter(({ adapter }) => adapter.id !== "custom" && !adapter.importTrace)
      .map(({ adapter }) => adapter.id)
      .filter((vendor) => !params.vendor || vendor === params.vendor),
    history: history.state,
  };
}

/** The sessions nearest to a commit on both sides of it. Throws when there is no such commit. */
export async function compareCommit(
  harness: Harness,
  store: TraceStore,
  { vendor, commit: id }: TrendsCompareParams,
  { cache = new Map() }: { cache?: TrendCache } = {},
): Promise<TrendsCompareResult> {
  const { root } = harness.repo;
  const commit = await historyCommit(root, id);
  if (!commit) throw new UsageError(`no commit ${id} in the git repository of ${root}`);
  const paths = pathsOf(harness, vendor);
  const belongs = matcherOf(paths);
  const { before, after, across } = new Sessions(harness, store, vendor, cache).around(commit.at);
  const starts = [...before, ...after].map((session) => session.start);
  const others =
    starts.length > 0 ? (await harnessHistory(root, paths, Math.min(...starts))).commits : [];
  const last = Math.max(...starts);
  return {
    vendor,
    commit: harnessCommit(commit, belongs),
    limit: COMPARED_SESSIONS,
    ...compareSessions(before, after),
    across,
    others: others
      .filter(({ sha, at }) => sha !== commit.sha && at <= last)
      .map(({ sha, at, title }) => ({ sha, at: iso(at), title })),
  };
}
