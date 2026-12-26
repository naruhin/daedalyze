/**
 * Trends (`route: "trends"`): the imported sessions of one vendor week by
 * week, a chart for each value, and the commits that changed its harness. A
 * commit chosen in the list is a line through every chart, and the sessions
 * before and after it stand next to each other. The screen says what differs
 * after a commit, never that the commit is the reason.
 */
import type { TrendCommit, TrendsCompareResult, TrendsResult } from "@daedalyze/server/protocol";
import { TREND_ORDER, TREND_TEXT, trendChange, trendNumber } from "@daedalyze/server/trend-text";
import { visible } from "@daedalyze/server/visible";
import { type PointerEvent, type ReactNode, useMemo, useState } from "react";
import { useImport, useImporting, useRpc } from "../../api.ts";
import { formatNumber, plural } from "../../format.ts";
import { vendorLabel } from "../../labels.ts";
import {
  Button,
  EmptyState,
  ErrorView,
  Loading,
  OriginTag,
  PageHeader,
  SectionHeader,
  Segmented,
} from "../../ui/index.ts";
import {
  axisTicks,
  basisText,
  chartText,
  dayLabel,
  firstCommit,
  linesOf,
  placeInTime,
  pointsOf,
  type TrendMetric,
} from "./model.ts";
import "./trends.css";

type Vendor = TrendsResult["vendors"][number];
type View = "charts" | "table";

const SPANS = [
  { value: "12", label: "12 weeks" },
  { value: "26", label: "26 weeks" },
  { value: "52", label: "1 year" },
] as const;
type Span = (typeof SPANS)[number]["value"];

const VIEWS: { value: View; label: string }[] = [
  { value: "charts", label: "Charts" },
  { value: "table", label: "Table" },
];

/** Commits listed before "Show all". */
const FIRST_COMMITS = 8;
const PLOT_HEIGHT = 112;
const PLOT_TOP = 8;

const HISTORY: Record<TrendsResult["history"], string | undefined> = {
  read: undefined,
  cut: "This is a shallow clone: older commits are not here.",
  none: "There is no git history here, so there are no commits to compare around.",
  failed: "Git could not read the history, so commits are missing here.",
};

const shortSha = (sha: string) => sha.slice(0, 7);

export function TrendsScreen() {
  const [span, setSpan] = useState<Span>("12");
  const [view, setView] = useState<View>("charts");
  const [chosen, setChosen] = useState<string>();
  const trends = useRpc("trends/get", { weeks: Number(span) });

  if (trends.error)
    return (
      <Page>
        <ErrorView error={trends.error} retry={() => void trends.refetch()} />
      </Page>
    );
  if (trends.isPending)
    return (
      <Page>
        <Loading what="the past sessions" />
      </Page>
    );
  const { data } = trends;
  const vendor = data.vendors.find((v) => v.vendor === chosen) ?? data.vendors[0];
  if (!vendor) return <Nothing trends={data} />;
  return (
    <Page>
      <div className="tr-controls">
        {data.vendors.length > 1 && (
          <Segmented
            label="Vendor"
            value={vendor.vendor}
            options={data.vendors.map((v) => ({ value: v.vendor, label: vendorLabel(v.vendor) }))}
            onChange={setChosen}
          />
        )}
        <Segmented<Span> label="Time" value={span} options={SPANS} onChange={setSpan} />
        <Segmented<View> label="View" value={view} options={VIEWS} onChange={setView} />
        <span className="tr-count">
          {data.vendors.length === 1 && `${vendorLabel(vendor.vendor)} · `}
          {plural(vendor.sessions, "session")} <OriginTag origin="logs" />
        </span>
      </div>
      <VendorView key={vendor.vendor} trends={data} vendor={vendor} view={view} />
      {data.withoutLogs.length > 0 && (
        <p className="tr-note">
          Sessions of {data.withoutLogs.map(vendorLabel).join(", ")} are not read.
        </p>
      )}
    </Page>
  );
}

function Page({ children }: { children: ReactNode }) {
  return (
    <div className="dz-page">
      <div className="dz-stage tr-stage">
        <PageHeader
          title="Trends"
          meta="Past sessions by week, and before and after a commit that changed the harness"
        />
        {children}
      </div>
    </div>
  );
}

function Nothing({ trends }: { trends: TrendsResult }) {
  const importing = useImport();
  const busy = useImporting();
  const init = useRpc("initialize");
  const readable = init.data?.vendors.some((v) => v.traces) ?? true;
  return (
    <Page>
      <EmptyState
        icon="trends"
        title="No imported sessions yet"
        hint={
          readable
            ? "Import the session logs of this repository to see how it changes from week to week."
            : `Sessions of ${trends.withoutLogs.map(vendorLabel).join(", ") || "these vendors"} are not read.`
        }
        actions={
          readable && (
            <Button disabled={busy} onClick={() => importing.mutate(undefined)}>
              {busy ? "Importing…" : "Import sessions"}
            </Button>
          )
        }
      />
    </Page>
  );
}

function VendorView({
  trends,
  vendor,
  view,
}: {
  trends: TrendsResult;
  vendor: Vendor;
  view: View;
}) {
  const [picked, setPicked] = useState<string>();
  const commit =
    vendor.commits.find((c) => c.sha === picked) ?? firstCommit(vendor.commits, trends.fewSessions);
  return (
    <>
      {vendor.sessions === 0 ? (
        <EmptyState
          icon="trends"
          title="No sessions in these weeks"
          hint="Choose a longer time to see older ones."
        />
      ) : view === "table" ? (
        <WeekTable trends={trends} vendor={vendor} />
      ) : (
        <Charts trends={trends} vendor={vendor} commit={commit} />
      )}
      <Commits trends={trends} vendor={vendor} commit={commit} onPick={setPicked} />
    </>
  );
}

// ---------- charts ----------

function Charts({
  trends,
  vendor,
  commit,
}: {
  trends: TrendsResult;
  vendor: Vendor;
  commit: TrendCommit | undefined;
}) {
  // One week for all charts: the values of a week are read together.
  const [active, setActive] = useState<number>();
  const marks = useMemo(
    () =>
      vendor.commits.flatMap((c) => {
        const x = placeInTime(trends.weeks, c.at);
        return x === undefined ? [] : [{ sha: c.sha, x }];
      }),
    [trends.weeks, vendor.commits],
  );
  const few = vendor.weeks.some((w) => w.few);
  return (
    <section aria-label="Charts by week">
      <div className="tr-charts">
        {TREND_ORDER.map((metric) => (
          <Chart
            key={metric}
            metric={metric}
            trends={trends}
            vendor={vendor}
            marks={marks}
            selected={commit?.sha}
            active={active}
            onActive={setActive}
          />
        ))}
      </div>
      <div className="tr-legend">
        {few && (
          <span>
            <i className="tr-key-few" aria-hidden="true" /> a week with under {trends.fewSessions}{" "}
            sessions: one of them can move the value
          </span>
        )}
        {marks.length > 0 && (
          <span>
            <i className="tr-key-mark" aria-hidden="true" /> a commit that changed the harness
          </span>
        )}
        {commit && marks.some((m) => m.sha === commit.sha) && (
          <span>
            <i className="tr-key-chosen" aria-hidden="true" /> the commit chosen below,{" "}
            <code>{shortSha(commit.sha)}</code>
          </span>
        )}
      </div>
    </section>
  );
}

function Chart({
  metric,
  trends,
  vendor,
  marks,
  selected,
  active,
  onActive,
}: {
  metric: TrendMetric;
  trends: TrendsResult;
  vendor: Vendor;
  marks: readonly { sha: string; x: number }[];
  selected: string | undefined;
  active: number | undefined;
  onActive: (week: number | undefined) => void;
}) {
  const { name, about, unit, digits } = TREND_TEXT[metric];
  const points = pointsOf(vendor.weeks, metric);
  const ticks = axisTicks(Math.max(0, ...points.map((p) => p.value)), digits === 0);
  const top = ticks.at(-1) ?? 1;
  const y = (value: number) => PLOT_TOP + (1 - value / top) * (PLOT_HEIGHT - PLOT_TOP);
  const x = (part: number) => `${(part * 100).toFixed(3)}%`;
  // Without a pointer in a chart: the newest week with a value.
  const shown = active ?? points.at(-1)?.week;
  const week = shown === undefined ? undefined : vendor.weeks[shown];
  const chosen = marks.find((m) => m.sha === selected);
  const follow = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    const at = Math.floor(((e.clientX - box.left) / box.width) * vendor.weeks.length);
    onActive(Math.max(0, Math.min(vendor.weeks.length - 1, at)));
  };
  return (
    <figure className="tr-chart">
      <figcaption>
        <span className="tr-name" title={about}>
          {name}
        </span>
        <span className="tr-value">
          {trendNumber(metric, week?.values[metric].value ?? null)}
          <small>
            {week && shown !== undefined && (
              <>
                week from {dayLabel(trends.weeks[shown]?.from ?? "")} ·{" "}
                {week.sessions === 0 ? "no sessions" : basisText(metric, week)}
                {week.few && " · few"}
              </>
            )}
          </small>
        </span>
      </figcaption>
      <div className="tr-plot">
        <div className="tr-axis" aria-hidden="true">
          {ticks.map((tick) => (
            <span key={tick} style={{ top: y(tick) }}>
              {metric === "context" && tick >= 1000
                ? `${formatNumber(tick / 1000)}K`
                : `${tick}${unit}`}
            </span>
          ))}
        </div>
        <svg
          height={PLOT_HEIGHT + 10}
          role="img"
          aria-label={chartText(metric, trends.weeks, points)}
          onPointerMove={follow}
          onPointerLeave={() => onActive(undefined)}
        >
          {ticks.map((tick) => (
            <line key={tick} className="tr-grid" x1="0" x2="100%" y1={y(tick)} y2={y(tick)} />
          ))}
          {marks.map((m) => (
            <line
              key={m.sha}
              className="tr-mark"
              x1={x(m.x)}
              x2={x(m.x)}
              y1={PLOT_HEIGHT}
              y2={PLOT_HEIGHT + 8}
            />
          ))}
          {active !== undefined && (
            <line
              className="tr-cross"
              x1={x((active + 0.5) / vendor.weeks.length)}
              x2={x((active + 0.5) / vendor.weeks.length)}
              y1={0}
              y2={PLOT_HEIGHT}
            />
          )}
          {chosen && (
            <line
              className="tr-chosen"
              x1={x(chosen.x)}
              x2={x(chosen.x)}
              y1={0}
              y2={PLOT_HEIGHT + 8}
            />
          )}
          {linesOf(points).map(([a, b]) => (
            <line
              key={a.week}
              className="tr-line"
              x1={x(a.x)}
              y1={y(a.value)}
              x2={x(b.x)}
              y2={y(b.value)}
            />
          ))}
          {points.map((p) => (
            <circle
              key={p.week}
              className="tr-dot"
              data-few={p.few || undefined}
              data-active={p.week === active || undefined}
              cx={x(p.x)}
              cy={y(p.value)}
              r={p.few ? 3.5 : 4}
            />
          ))}
        </svg>
        <div className="tr-dates" aria-hidden="true">
          <span>{dayLabel(trends.weeks[0]?.from ?? "")}</span>
          <span>this week</span>
        </div>
      </div>
    </figure>
  );
}

// ---------- table ----------

function WeekTable({ trends, vendor }: { trends: TrendsResult; vendor: Vendor }) {
  const first = vendor.weeks.findIndex((w) => w.sessions > 0);
  return (
    <div className="tr-scroll">
      <table className="tr-table">
        <caption className="sr-only">Values by week, the newest first</caption>
        <thead>
          <tr>
            <th scope="col">Week from</th>
            <th scope="col">Sessions</th>
            {TREND_ORDER.map((metric) => (
              <th key={metric} scope="col" title={TREND_TEXT[metric].about}>
                {TREND_TEXT[metric].name}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {vendor.weeks
            .map((week, i) => ({ week, from: trends.weeks[i]?.from ?? "" }))
            .slice(Math.max(first, 0))
            .reverse()
            .map(({ week, from }) => (
              <tr key={from} data-few={week.few || undefined}>
                <th scope="row">{dayLabel(from)}</th>
                <td>
                  {week.sessions}
                  {week.few && <small> few</small>}
                </td>
                {TREND_ORDER.map((metric) => (
                  <td key={metric}>{trendNumber(metric, week.values[metric].value)}</td>
                ))}
              </tr>
            ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- commits ----------

function Commits({
  trends,
  vendor,
  commit,
  onPick,
}: {
  trends: TrendsResult;
  vendor: Vendor;
  commit: TrendCommit | undefined;
  onPick: (sha: string) => void;
}) {
  const [all, setAll] = useState(false);
  const { commits } = vendor;
  const shown = all ? commits : commits.slice(0, FIRST_COMMITS);
  const note = HISTORY[trends.history];
  return (
    <section className="tr-commits" aria-labelledby="tr-commits-h">
      <SectionHeader
        id="tr-commits-h"
        title="Before and after a commit"
        aside={commits.length > 0 ? "Commits that changed the harness, newest first" : undefined}
      />
      {note && <p className="tr-note">{note}</p>}
      {commits.length === 0 ? (
        !note && (
          <p className="tr-note">
            No commit changed the harness of {vendorLabel(vendor.vendor)} in these weeks.
          </p>
        )
      ) : (
        <div className="tr-pair">
          <div>
            <ul className="tr-list">
              {shown.map((c) => (
                <li key={c.sha}>
                  <button
                    type="button"
                    className="tr-commit"
                    aria-pressed={c.sha === commit?.sha}
                    onClick={() => onPick(c.sha)}
                  >
                    <span className="tr-title">{visible(c.title) || shortSha(c.sha)}</span>
                    <span className="tr-meta">
                      {dayLabel(c.at)} · <code>{shortSha(c.sha)}</code> ·{" "}
                      {plural(c.fileCount, "file")} · {c.before} before, {c.after} after
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            {!all && commits.length > shown.length && (
              <Button kind="text" onClick={() => setAll(true)}>
                Show all {commits.length}
              </Button>
            )}
          </div>
          {commit ? (
            <Comparison vendor={vendor.vendor} commit={commit} />
          ) : (
            <p className="tr-note">
              None of these commits has sessions on both sides yet. Import new sessions later, or
              choose a commit to see what is there.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function Comparison({ vendor, commit }: { vendor: string; commit: TrendCommit }) {
  const compared = useRpc("trends/compare", { vendor, commit: commit.sha });
  if (compared.error)
    return <ErrorView error={compared.error} retry={() => void compared.refetch()} />;
  if (compared.isPending) return <Loading what="the sessions around it" />;
  return <Compared result={compared.data} files={commit} />;
}

function Compared({
  result,
  files: { files, fileCount },
}: {
  result: TrendsCompareResult;
  files: Pick<TrendCommit, "files" | "fileCount">;
}) {
  const { before, after, commit } = result;
  const missing = before.sessions === 0 ? "before" : after.sessions === 0 ? "after" : undefined;
  return (
    <div className="tr-compared">
      <h3>{visible(commit.title) || shortSha(commit.sha)}</h3>
      {missing ? (
        <p className="tr-note">Nothing to compare yet: no imported sessions {missing} it.</p>
      ) : (
        <>
          <table className="tr-table">
            <caption className="sr-only">
              Sessions before and after commit {shortSha(commit.sha)}
            </caption>
            <thead>
              <tr>
                <td />
                <th scope="col">Before</th>
                <th scope="col">After</th>
                <th scope="col">Change</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Sessions</th>
                {[before, after].map((side, i) => (
                  <td key={i === 0 ? "before" : "after"}>
                    {side.sessions}
                    {side.few && <small> few</small>}
                  </td>
                ))}
                <td />
              </tr>
              {TREND_ORDER.map((metric) => (
                <tr key={metric}>
                  <th scope="row" title={TREND_TEXT[metric].about}>
                    {TREND_TEXT[metric].name}
                  </th>
                  <td>{trendNumber(metric, before.values[metric].value)}</td>
                  <td>{trendNumber(metric, after.values[metric].value)}</td>
                  <td className="tr-change">
                    {trendChange(metric, before.values[metric], after.values[metric])}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <Caveats result={result} />
        </>
      )}
      <p className="tr-files">
        <b>Changed:</b>{" "}
        {files.slice(0, 5).map(({ file, change }, i) => (
          <span key={file}>
            {i > 0 && ", "}
            <code>{visible(file)}</code>
            {change !== "changed" && ` (${change})`}
          </span>
        ))}
        {fileCount > 5 && ` and ${fileCount - 5} more`}
      </p>
    </div>
  );
}

const sharesText = (shares: TrendsCompareResult["before"]["models"]) =>
  shares.map((s) => `${s.name} (${s.sessions})`).join(", ") || "not known";

/** What else differs between the two groups: a change after a commit is not yet a change by it. */
function Caveats({ result }: { result: TrendsCompareResult }) {
  const { before, after, alsoChanged, others, across, vendor } = result;
  const half = ({ values: { context } }: typeof before) =>
    context.low === undefined || context.high === undefined
      ? "not known"
      : `${formatNumber(context.low)}–${formatNumber(context.high)}`;
  return (
    <>
      <p className="tr-note">
        Half of the sessions started with {half(before)} tokens before and {half(after)} after.
      </p>
      <p className="tr-why">This is what differs after the commit, not why. Look also at:</p>
      <ul className="tr-caveats">
        {alsoChanged.includes("model") && (
          <li>
            <b>The model:</b> {sharesText(before.models)} before, {sharesText(after.models)} after
          </li>
        )}
        {alsoChanged.includes("version") && (
          <li>
            <b>The version of {vendorLabel(vendor)}:</b> {sharesText(before.versions)} before,{" "}
            {sharesText(after.versions)} after
          </li>
        )}
        {others.length > 0 && (
          <li>
            <b>{plural(others.length, "other harness commit")}</b> between these sessions:{" "}
            {others.slice(0, 5).map((c, i) => (
              <span key={c.sha}>
                {i > 0 && ", "}
                <code title={visible(c.title)}>{shortSha(c.sha)}</code>
              </span>
            ))}
            {others.length > 5 && ` and ${others.length - 5} more`}
          </li>
        )}
        {(before.few || after.few) && (
          <li>
            <b>Few sessions:</b> one of them can move the values
          </li>
        )}
        {across > 0 && (
          <li>
            <b>{plural(across, "session")}</b> ran while the commit was made and{" "}
            {across === 1 ? "is" : "are"} left out
          </li>
        )}
        <li>
          <b>The tasks:</b> other work gives other numbers
        </li>
      </ul>
    </>
  );
}
