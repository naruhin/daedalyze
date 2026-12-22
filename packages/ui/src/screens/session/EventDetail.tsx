/**
 * The event under the cursor: what it was, when and in which agent, its
 * logged fields, the paired call or result, the config items it refers to
 * (to their pages) and the log line it came from (as text: logs live outside
 * the repository). Prev/Next step through the events.
 */
import type { SessionRef } from "@daedalyze/server/protocol";
import { formatNumber, formatOffset } from "../../format.ts";
import { kindLabel } from "../../labels.ts";
import { useUi } from "../../store.ts";
import { Button, KindChip, Loading, OriginTag } from "../../ui/index.ts";
import { baseName, describe, type TimelineEvent } from "../sessions/model.ts";
import { EVENTS_PAGE, useEventPages } from "./events.ts";

/** `10:00:19` in local time. */
const clock = (iso: string): string => {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (v: number) => String(v).padStart(2, "0");
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
};

/** Fields every event has, or that the header already shows. */
const SKIP = new Set([
  "ts",
  "sessionId",
  "agentPath",
  "vendor",
  "origin",
  "refs",
  "source",
  "type",
  "index",
  "turn",
  "callId",
]);

const value = (k: string, v: unknown): string => {
  if (typeof v === "number") return k.endsWith("Ms") ? `${formatNumber(v)} ms` : formatNumber(v);
  if (Array.isArray(v)) return v.join(", ");
  if (typeof v === "object" && v !== null) return JSON.stringify(v);
  if (k === "inputDigest" && typeof v === "string") return `${v.slice(0, 19)}…`;
  return String(v);
};

/** The other half of a tool call: its result, or the call of a result or action. */
function pairOf(event: TimelineEvent, events: readonly TimelineEvent[]): TimelineEvent | undefined {
  const callId = (event as { callId?: string }).callId;
  if (!callId) return undefined;
  const same = (e: TimelineEvent) =>
    (e as { callId?: string }).callId === callId &&
    e.agentPath.join("/") === event.agentPath.join("/") &&
    e.index !== event.index;
  if (event.type === "tool.result") return events.find((e) => same(e) && e.type === "tool.call");
  return events.find((e) => same(e) && e.type === "tool.result");
}

export function EventDetail({
  session,
  index,
  start,
  total,
  agentName,
  nameOf,
  onSelect,
}: {
  session: SessionRef;
  index: number;
  start: string;
  total: number;
  agentName: (path: readonly string[]) => string;
  nameOf: (nodeId: string) => string | undefined;
  onSelect: (i: number) => void;
}) {
  const page = Math.floor(index / EVENTS_PAGE);
  const query = useEventPages(session, [page])[0];
  const showNode = useUi((s) => s.showNode);
  const events = query?.data?.events ?? [];
  const event = events.find((e) => e.index === index);

  const nav = (
    <div className="ed-nav">
      <Button
        kind="secondary"
        size="sm"
        disabled={index <= 0}
        onClick={() => onSelect(index - 1)}
        aria-label="Previous event"
      >
        ← Prev
      </Button>
      <Button
        kind="secondary"
        size="sm"
        disabled={index >= total - 1}
        onClick={() => onSelect(index + 1)}
        aria-label="Next event"
      >
        Next →
      </Button>
      <span className="ed-pos">
        #{formatNumber(index)} of {formatNumber(total)}
      </span>
    </div>
  );

  if (!query || query.isPending) return <Loading what="event" />;
  if (!event) {
    return (
      <section className="ed" aria-label="Event">
        <p className="ed-note">Event #{index} is not in this session.</p>
        {nav}
      </section>
    );
  }
  const d = describe(event);
  const pair = pairOf(event, events);
  const fields = Object.entries(event).filter(([k, v]) => !SKIP.has(k) && v !== undefined);
  const ghost =
    event.refs.length === 0 &&
    (event.type === "skill.invoked" ||
      event.type === "hook.fired" ||
      event.type === "instruction.loaded");
  const where = event.source;
  return (
    <section className="ed" aria-label="Event" aria-live="polite">
      <div className="ed-when">
        {[
          formatOffset(start, event.ts),
          clock(event.ts),
          agentName(event.agentPath),
          event.turn !== undefined ? `turn ${event.turn}` : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </div>
      <h2 className="ed-title" data-tone={d.tone}>
        {d.tone === "error" ? "✕ " : d.tone === "warn" ? "▲ " : ""}
        {d.text}
      </h2>
      <div className="ed-tags">
        <OriginTag
          origin={event.origin === "computed" ? "derived" : "logs"}
          title={
            event.origin === "computed"
              ? "Computed by the importer from the log"
              : "Read from the session log"
          }
        />
        <span className="dz-chip dz-mono">{event.type}</span>
      </div>
      <dl className="ed-kv">
        {fields.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd className={typeof v === "number" ? "dz-num" : undefined}>{value(k, v)}</dd>
          </div>
        ))}
        {pair && (
          <div>
            <dt>{pair.type === "tool.result" ? "result" : "call"}</dt>
            <dd>
              <button
                type="button"
                className="dz-link dz-textbtn"
                onClick={() => onSelect(pair.index)}
              >
                {describe(pair).text}
              </button>{" "}
              <span className="ed-dim">{formatOffset(start, pair.ts)}</span>
            </dd>
          </div>
        )}
        {where && (
          <div>
            <dt>log line</dt>
            <dd className="dz-mono" title={`${where.file}:${where.line}`}>
              {baseName(where.file)}:{where.line}
            </dd>
          </div>
        )}
      </dl>
      {event.refs.length > 0 && (
        <div className="ed-refs">
          <h3 className="ed-h">From your config</h3>
          {event.refs.map((ref) => {
            const kind = ref.split(":")[1] ?? "";
            return (
              <KindChip
                key={ref}
                kind={kind}
                name={nameOf(ref) ?? ref.split(":").slice(3).join(":")}
                detail={kindLabel(kind)}
                title={`Open the page of ${ref}`}
                onClick={() => showNode(ref)}
              />
            );
          })}
        </div>
      )}
      {ghost && (
        <p className="ed-ghost">
          Not in the config: it was renamed or removed since, or lives in a layer that was not read.
        </p>
      )}
      {nav}
      <p className="ed-note">Prompts and tool output are not stored: sizes and digests only.</p>
    </section>
  );
}
