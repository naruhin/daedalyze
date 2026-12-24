/**
 * The page of one session (`route: "session"`, `session`, optional `event`):
 * the Workbench session screen in the Loadout look. A scoreboard (outcome,
 * name, vendor and start, branch and models, one factual sentence, the stat
 * plate), key-moment chips, the timeline (context chart and one swimlane per
 * agent with a shared red cursor, or the same events as a table), the event
 * list with filters and search, and what the main agent carried. At the
 * right: the event under the cursor and what the session touched. The cursor
 * is the store's `event` (in the URL); without one it rests on the first
 * compaction or problem.
 */
import type { SessionDetail, SessionRef } from "@daedalyze/server/protocol";
import { type ReactNode, useMemo, useState } from "react";
import { useRpc } from "../../api.ts";
import { FIELD } from "../../components.tsx";
import { compactTokens, formatNumber, plural, shortId, shortTokens } from "../../format.ts";
import {
  automaticName,
  sessionName,
  sessionTitle,
  shortDateTime,
  vendorLabel,
} from "../../labels.ts";
import { useNodeNames } from "../../shell/data.ts";
import { SessionLabelButtons } from "../../shell/SessionName.tsx";
import { useUi } from "../../store.ts";
import { RpcError } from "../../transport.ts";
import {
  Button,
  ErrorView,
  Icon,
  Loading,
  OriginTag,
  Panel,
  SectionHeader,
  Segmented,
  Term,
} from "../../ui/index.ts";
import { NotFoundScreen } from "../notfound/index.tsx";
import { formatDuration } from "../sessions/list.ts";
import {
  EVENT_FAMILIES,
  type EventType,
  flattenAgents,
  pathKey,
  type TimelineEvent,
} from "../sessions/model.ts";
import { sessionKey, useSessionPages, useSessionsList } from "../sessions/state.ts";
import { EventDetail } from "./EventDetail.tsx";
import { EventList } from "./EventList.tsx";
import { markText, useEventsAt } from "./events.ts";
import { CarriedAtStart, Related } from "./Related.tsx";
import { SessionHints } from "./SessionHints.tsx";
import { rel, TimelineChart, TimelineLegend } from "./Timeline.tsx";
import { TimelineTable } from "./TimelineTable.tsx";
import {
  type Axis,
  buildTimeline,
  componentsUsed,
  defaultEvent,
  isProblem,
  type Moment,
  momentsOf,
  type SessionTotals,
  summaryOf,
  totalsOf,
} from "./timeline.ts";
import "./session.css";

type Outcome = "failures" | "denied" | "clean";
const OUTCOME: Record<Outcome, [label: string, hint: string]> = {
  failures: ["Failures", "The log has errors or failed tool calls"],
  denied: ["Denied", "A tool call was denied or a hook blocked one; no errors"],
  clean: ["Clean", "No errors, failed, denied or blocked tool calls in the log"],
};

const outcomeOf = (n: SessionTotals): Outcome =>
  n.errors || n.toolFailures ? "failures" : n.denied || n.blocked ? "denied" : "clean";

const MOMENT_GLYPH: Record<Moment["kind"], string> = {
  error: "✕",
  failure: "✕",
  denied: "⊘",
  blocked: "▲",
  compaction: "✂",
  spawn: "⬡",
};

/** Newer and older sessions of the history (with its vendor filter), for Prev/Next. */
function useNeighbours(session: SessionRef) {
  const vendor = useSessionsList((s) => s.vendor);
  const outcome = useSessionsList((s) => s.outcome);
  const sort = useSessionsList((s) => s.sort);
  const pages = useSessionPages({ vendor, outcome, sort });
  const list = useMemo(() => pages.data?.pages.flatMap((p) => p.sessions) ?? [], [pages.data]);
  const at = list.findIndex((s) => sessionKey(s) === sessionKey(session));
  return {
    item: at >= 0 ? list[at] : undefined,
    newer: at > 0 ? list[at - 1] : undefined,
    older: at >= 0 ? list[at + 1] : undefined,
  };
}

function Stat({
  label,
  value,
  unit,
  sub,
  tone,
  title,
}: {
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  sub?: ReactNode;
  tone?: "error" | "warn" | "accent";
  title?: string;
}) {
  return (
    <div className="ss-stat" data-tone={tone} title={title}>
      <b className="dz-num">
        {value}
        {unit && <small>{unit}</small>}
      </b>
      <span>{label}</span>
      {sub && <span className="ss-stat-sub">{sub}</span>}
    </div>
  );
}

function Page({ session, detail }: { session: SessionRef; detail: SessionDetail }) {
  const marksQuery = useRpc("sessions/marks", session);
  const nameOf = useNodeNames();
  const stored = useUi((s) => s.event);
  const selectEvent = useUi((s) => s.selectEvent);
  const showScreen = useUi((s) => s.showScreen);
  const showSession = useUi((s) => s.showSession);
  const showLive = useUi((s) => s.showLive);
  const { item, newer, older } = useNeighbours(session);

  const marks = marksQuery.data;
  const model = useMemo(
    () => buildTimeline(detail, marks?.marks ?? [], marks?.total ?? detail.session.events),
    [detail, marks],
  );
  const moments = useMemo(() => momentsOf(model), [model]);
  const selected = stored ?? defaultEvent(model, moments);
  const agents = useMemo(() => flattenAgents(detail.agents), [detail.agents]);
  const labels = useMemo(
    () => new Map(agents.map((a) => [pathKey(a.run.path), a.label])),
    [agents],
  );
  const agentName = (path: readonly string[]) => labels.get(pathKey(path)) ?? pathKey(path);
  const laneLabel = (k: number) => model.lanes[k]?.label ?? "";

  const wanted = useMemo(
    () => [0, selected, ...moments.slice(0, 40).map((m) => m.i)],
    [selected, moments],
  );
  const events = useEventsAt(session, wanted);
  const startEvent = [...events.values()].find((e) => e.type === "session.start") as
    | Extract<TimelineEvent, { type: "session.start" }>
    | undefined;

  const [view, setView] = useState<"chart" | "table">("chart");
  const [axis, setAxis] = useState<Axis>("time");
  const [family, setFamily] = useState<string | undefined>(undefined);
  const [agentKey, setAgentKey] = useState("");
  const [search, setSearch] = useState("");
  const [compact, setCompact] = useState(true);
  const [allMoments, setAllMoments] = useState(false);

  const totals = totalsOf(detail, model);
  const outcome = outcomeOf(totals);
  const s = detail.session;
  const start = s.startedAt ?? detail.agents.firstTs ?? "";
  const took = formatDuration(totals.durationMs);
  const stats = detail.summary ?? item?.summary;
  const label = detail.label;
  const named = { ...s, ...(stats ? { summary: stats } : {}), ...(label ? { label } : {}) };
  const active = formatDuration(stats?.activeMs);
  const branch = stats?.branch ?? startEvent?.gitBranch;
  const models = stats?.models.length ? stats.models : s.model ? [s.model] : [];
  const subNames = [...new Set(agents.slice(1).map((a) => a.run.name))];
  const peakLane = model.peak ? model.lanes[model.peak.lane] : undefined;
  const sentence = summaryOf({
    model: models[0] ?? s.model,
    ...(took ? { duration: took } : {}),
    totals,
    subagentNames: subNames,
    compactions: model.compactions,
    ...(model.peak && peakLane
      ? { peak: { tokens: model.peak.tokens, lane: peakLane.label } }
      : {}),
  });
  const used = useMemo(() => componentsUsed(model.marks), [model]);
  const usedMap = useMemo(() => new Map(used.map((u) => [u.nodeId, u.uses])), [used]);

  const problems = moments.filter(isProblem);
  const MAX_CHIPS = 6;
  const chips = allMoments ? moments : moments.slice(0, MAX_CHIPS);
  const hidden = moments.length - chips.length;
  const momentText = (m: Moment): string => {
    const mark = model.marks.find((x) => x.i === m.i);
    if (!mark) return m.kind;
    const ev = events.get(m.i);
    if (m.kind === "spawn") {
      const child =
        ev?.type === "agent.spawned" ? ev.agent : mark.nodeId ? nameOf(mark.nodeId) : undefined;
      return `Spawned ${child ?? "a subagent"}`;
    }
    if (m.kind === "compaction") {
      const c = model.compactions.find((x) => x.i === m.i);
      return c?.before !== undefined
        ? `Compacted ${compactTokens(c.before)} → ${c.after === null ? "?" : compactTokens(c.after)}`
        : "Compacted";
    }
    return markText(mark, nameOf, ev);
  };
  const stepMoment = (dir: 1 | -1) => {
    const next =
      dir > 0
        ? problems.find((m) => m.i > selected)
        : [...problems].reverse().find((m) => m.i < selected);
    if (next) selectEvent(next.i);
  };

  const famTypes = EVENT_FAMILIES.find((f) => f.id === family)?.types;
  const agentPath = agents.find((a) => pathKey(a.run.path) === agentKey)?.run.path;
  const filter = {
    ...(agentPath ? { agentPath } : {}),
    ...(famTypes ? { types: [...famTypes] } : {}),
  };
  const count = (types: readonly EventType[]) =>
    types.reduce((n, t) => n + (detail.counts[t] ?? 0), 0);

  const back = (
    <div className="ss-topline">
      <button type="button" className="ss-back" onClick={() => showScreen("sessions")}>
        <Icon name="back" size={14} /> Sessions
      </button>
      <span className="ss-neigh">
        <Button
          kind="secondary"
          size="sm"
          disabled={!newer}
          title={newer ? `Newer: ${sessionTitle(newer)}` : "No newer session in the list"}
          onClick={() => newer && showSession({ vendor: newer.vendor, sessionId: newer.sessionId })}
        >
          ‹ Newer
        </Button>
        <Button
          kind="secondary"
          size="sm"
          disabled={!older}
          title={older ? `Older: ${sessionTitle(older)}` : "No older session in the list"}
          onClick={() => older && showSession({ vendor: older.vendor, sessionId: older.sessionId })}
        >
          Older ›
        </Button>
        <Button
          size="sm"
          title="Play the session from its start on the graph of the harness"
          onClick={() => showLive({ vendor: s.vendor, sessionId: s.sessionId })}
        >
          Replay
        </Button>
      </span>
    </div>
  );

  return (
    <div className="ss">
      <section className="ss-main" aria-label="Session">
        {back}
        <Panel className="ss-board" data-outcome={outcome}>
          <div className="ss-line1">
            <span className="ss-outcome" title={OUTCOME[outcome][1]}>
              {OUTCOME[outcome][0]}
            </span>
            <h1 tabIndex={-1}>{sessionName(named)}</h1>
            <span className="ss-chips">
              <span className="dz-chip" title="Vendor and start">
                {vendorLabel(s.vendor)} · {shortDateTime(s.startedAt)}
              </span>
              {branch && (
                <span className="dz-chip dz-mono" title="Git branch at the start">
                  {branch}
                </span>
              )}
              {models.map((m) => (
                <span key={m} className="dz-chip" title="Model">
                  {m}
                </span>
              ))}
              {s.cwd && (
                <span className="dz-chip dz-mono" title="Working directory">
                  {s.cwd}
                </span>
              )}
              <span className="dz-chip dz-mono" title={`Session ${s.sessionId}`}>
                #{shortId(s.sessionId)}
              </span>
              <OriginTag
                origin="logs"
                title="Every number of this page comes from the session log"
              />
            </span>
            <span className="ss-label">
              <SessionLabelButtons
                session={{
                  vendor: s.vendor,
                  sessionId: s.sessionId,
                  own: label?.name,
                  automatic: automaticName(named),
                }}
                pinned={label?.pinned ?? false}
              />
            </span>
          </div>
          <p className="ss-story">
            {sentence.map((p, k) =>
              p.strong ? (
                // biome-ignore lint/suspicious/noArrayIndexKey: phrases of a fixed sentence
                <b key={k} data-tone={p.tone}>
                  {p.text}
                </b>
              ) : (
                // biome-ignore lint/suspicious/noArrayIndexKey: phrases of a fixed sentence
                <span key={k}>{p.text}</span>
              ),
            )}
          </p>
          <div className="ss-stats">
            <Stat
              label="Duration"
              value={took ?? "—"}
              {...(active && active !== took ? { sub: `${active} active` } : {})}
              title="From the first to the last event; active: without pauses of more than 10 minutes"
            />
            <Stat label="Prompts" value={formatNumber(totals.prompts)} />
            <Stat label="Model calls" value={formatNumber(totals.modelCalls)} />
            <Stat
              label="Tool calls"
              value={formatNumber(totals.toolCalls)}
              sub={
                totals.toolFailures || totals.denied
                  ? [
                      totals.toolFailures ? `${totals.toolFailures} failed` : "",
                      totals.denied ? `${totals.denied} denied` : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")
                  : undefined
              }
              {...(totals.toolFailures
                ? { tone: "error" as const }
                : totals.denied
                  ? { tone: "warn" as const }
                  : {})}
            />
            <Stat
              label="Subagents"
              value={formatNumber(totals.subagents)}
              {...(subNames.length ? { sub: subNames.join(", ") } : {})}
            />
            <Stat
              label="Peak context"
              value={model.peak ? shortTokens(model.peak.tokens) : "—"}
              {...(model.peak ? { unit: "tk" } : {})}
              {...(peakLane ? { sub: `in ${peakLane.name}` } : {})}
              title={`Largest context of one model call, any agent${peakLane ? ` (in ${peakLane.label})` : ""}`}
            />
            <Stat
              label={<Term id="compaction">Compactions</Term>}
              value={formatNumber(totals.compactions)}
              {...(totals.compactions ? { tone: "accent" as const } : {})}
              {...(model.compactions.some((c) => c.offScale)
                ? {
                    sub: "▲ off-scale",
                    title:
                      "The log's context size before a compaction is above every model call: drawn off the chart's scale",
                  }
                : {})}
            />
            <Stat
              label="Errors"
              value={formatNumber(totals.errors)}
              {...(totals.errors ? { tone: "error" as const } : {})}
            />
          </div>
        </Panel>

        {moments.length > 0 && (
          <div className="ss-moments">
            <div className="ss-moments-head">
              <span className="ss-moments-h">Key moments</span>
              {problems.length > 0 && (
                <span className="ss-step">
                  <Button
                    kind="secondary"
                    size="sm"
                    aria-label="Previous moment to check"
                    title="Previous moment to check (Shift+← on the timeline)"
                    onClick={() => stepMoment(-1)}
                  >
                    ◂
                  </Button>
                  <Button
                    kind="secondary"
                    size="sm"
                    title="Next moment to check (Shift+→ on the timeline)"
                    onClick={() => stepMoment(1)}
                  >
                    {problems.length} to check ▸
                  </Button>
                </span>
              )}
            </div>
            <ul aria-label="Key moments">
              {chips.map((m) => (
                <li key={m.i}>
                  <button
                    type="button"
                    className="ss-moment"
                    data-kind={m.kind}
                    aria-current={m.i === selected ? "true" : undefined}
                    onClick={() => selectEvent(m.i)}
                  >
                    <span className="ss-moment-t">{rel(m.t)}</span>
                    <span className="ss-moment-g" aria-hidden="true">
                      {MOMENT_GLYPH[m.kind]}
                    </span>
                    <span className="ss-moment-x">{momentText(m)}</span>
                  </button>
                </li>
              ))}
              {(hidden > 0 || allMoments) && (
                <li>
                  <button
                    type="button"
                    className="ss-moment ss-more"
                    aria-expanded={allMoments}
                    onClick={() => setAllMoments((v) => !v)}
                  >
                    {allMoments ? "Fewer" : `+${hidden} more`}
                  </button>
                </li>
              )}
            </ul>
          </div>
        )}

        <SessionHints
          session={session}
          start={start}
          selected={selected}
          onSelect={selectEvent}
          agentName={agentName}
        />

        <section className="ss-section" aria-labelledby="ss-tl">
          <SectionHeader
            id="ss-tl"
            title="Timeline"
            aside="context per model call on top, one lane per agent · click, drag or ←/→"
            actions={
              <span className="ss-actions">
                {view === "chart" && (
                  <Segmented<Axis>
                    label="X axis"
                    size="sm"
                    value={axis}
                    onChange={setAxis}
                    options={[
                      { value: "time", label: "Time", title: "Time since the session started" },
                      {
                        value: "sequence",
                        label: "Sequence",
                        title: "Events evenly spaced in order: long pauses take no room",
                      },
                    ]}
                  />
                )}
                <Segmented<"chart" | "table">
                  label="View"
                  size="sm"
                  value={view}
                  onChange={setView}
                  options={[
                    { value: "chart", label: "Chart" },
                    { value: "table", label: "Table", title: "The same events as a table" },
                  ]}
                />
              </span>
            }
          />
          {marksQuery.isPending ? (
            <Loading what="timeline" />
          ) : marksQuery.isError ? (
            <ErrorView error={marksQuery.error} retry={() => void marksQuery.refetch()} />
          ) : model.marks.length === 0 ? (
            <p className="ss-empty">This session has no events to draw.</p>
          ) : view === "chart" ? (
            <>
              <TimelineChart
                model={model}
                axis={axis}
                selected={selected}
                onSelect={selectEvent}
                moments={moments}
                nameOf={nameOf}
                events={events}
                laneLabel={laneLabel}
              />
              <TimelineLegend />
            </>
          ) : (
            <TimelineTable
              model={model}
              selected={selected}
              onSelect={selectEvent}
              nameOf={nameOf}
              events={events}
              laneLabel={laneLabel}
            />
          )}
          {marks && marks.marks.length < marks.total && (
            <p className="ss-note">
              ▲ The timeline draws the first {formatNumber(marks.marks.length)} of{" "}
              {formatNumber(marks.total)} events; the list below has all of them.
            </p>
          )}
        </section>

        <section className="ss-section" aria-labelledby="ss-ev">
          <SectionHeader
            id="ss-ev"
            title="Events"
            aside={`${plural(s.events, "event")} · a row moves the cursor`}
          />
          <div className="ss-filters">
            {/* biome-ignore lint/a11y/useSemanticElements: a group of toggle buttons, not a form */}
            <div role="group" aria-label="Event kinds" className="ss-fams">
              <button
                type="button"
                className="dz-chip"
                aria-pressed={family === undefined}
                onClick={() => setFamily(undefined)}
              >
                All <span className="dz-num">{formatNumber(s.events)}</span>
              </button>
              {EVENT_FAMILIES.filter((f) => count(f.types) > 0).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  className="dz-chip"
                  aria-pressed={family === f.id}
                  title={f.types.join(", ")}
                  onClick={() => setFamily(family === f.id ? undefined : f.id)}
                >
                  {f.label} <span className="dz-num">{formatNumber(count(f.types))}</span>
                </button>
              ))}
            </div>
            {agents.length > 1 && (
              <select
                className={`${FIELD} ss-select`}
                aria-label="Agent"
                value={agentKey}
                onChange={(e) => setAgentKey(e.target.value)}
              >
                <option value="">All agents</option>
                {agents.map((a) => (
                  <option key={pathKey(a.run.path)} value={pathKey(a.run.path)}>
                    {"  ".repeat(a.depth)}
                    {a.label}
                  </option>
                ))}
              </select>
            )}
            <input
              type="search"
              className={`${FIELD} ss-search`}
              aria-label="Search events by name"
              placeholder="Search names: tool, skill, file…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <Segmented<"compact" | "all">
              label="Rows"
              size="sm"
              value={compact ? "compact" : "all"}
              onChange={(v) => setCompact(v === "compact")}
              options={[
                {
                  value: "compact",
                  label: "Actions",
                  title: "One row per action: a tool call with its result, prompts as turns",
                },
                { value: "all", label: "Every event" },
              ]}
            />
          </div>
          <div className="ss-events">
            <EventList
              session={session}
              start={start}
              filter={filter}
              agentOf={agentName}
              selected={selected}
              onSelect={selectEvent}
              compact={compact}
              search={search}
            />
          </div>
        </section>

        <CarriedAtStart vendor={s.vendor} used={usedMap} />
      </section>

      <aside className="ss-aside" aria-label="Event and related">
        <EventDetail
          session={session}
          index={selected}
          start={start}
          total={Math.max(s.events, model.total)}
          agentName={agentName}
          nameOf={nameOf}
          onSelect={selectEvent}
        />
        <Related
          detail={detail}
          agents={agents}
          used={used}
          nameOf={nameOf}
          onSearch={(text) => {
            setFamily(undefined);
            setSearch(text);
          }}
        />
      </aside>
    </div>
  );
}

function SessionPage({ session }: { session: SessionRef }) {
  const detail = useRpc("sessions/get", session);
  if (detail.isPending) return <Loading what="session" />;
  if (detail.isError) {
    if (detail.error instanceof RpcError && detail.error.code === -32002) {
      return <NotFoundScreen what="Session" id={`${session.vendor}/${session.sessionId}`} />;
    }
    return (
      <div className="dz-page">
        <ErrorView error={detail.error} retry={() => void detail.refetch()} />
      </div>
    );
  }
  return <Page session={session} detail={detail.data} />;
}

export function SessionScreen() {
  const session = useUi((s) => s.session);
  if (!session) return <NotFoundScreen what="Session" />;
  return <SessionPage key={sessionKey(session)} session={session} />;
}
