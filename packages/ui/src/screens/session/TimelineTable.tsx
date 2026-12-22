/**
 * The timeline as a table: every mark with its time, agent, event, component,
 * tokens and status, for screen readers and exact values. Virtualized with
 * spacer rows; the time of a row moves the cursor to it.
 */
import { useVirtualizer } from "@tanstack/react-virtual";
import { useEffect, useRef } from "react";
import { formatNumber } from "../../format.ts";
import type { TimelineEvent } from "../sessions/model.ts";
import { markText } from "./events.ts";
import { rel } from "./Timeline.tsx";
import type { TimelineModel } from "./timeline.ts";

const ROW = 28;

export function TimelineTable({
  model,
  selected,
  onSelect,
  nameOf,
  events,
  laneLabel,
}: {
  model: TimelineModel;
  selected: number;
  onSelect: (i: number) => void;
  nameOf: (nodeId: string) => string | undefined;
  events: ReadonlyMap<number, TimelineEvent>;
  laneLabel: (lane: number) => string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({
    count: model.marks.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW,
    overscan: 12,
  });
  const items = rows.getVirtualItems();
  const before = items[0]?.start ?? 0;
  const after = rows.getTotalSize() - (items.at(-1)?.end ?? 0);

  // Keep the selected row in view when the cursor moves elsewhere.
  useEffect(() => {
    const pos = model.marks.findIndex((m) => m.i === selected);
    if (pos >= 0) rows.scrollToIndex(pos, { align: "auto" });
  }, [selected, model, rows]);

  return (
    <div ref={scrollRef} className="ss-table-wrap">
      <table className="ss-table" aria-rowcount={model.marks.length + 1}>
        <caption className="sr-only">
          Events of the session in time order, with their agent, component, tokens and status (logs)
        </caption>
        <thead>
          <tr aria-rowindex={1}>
            <th scope="col">Time</th>
            <th scope="col">Agent</th>
            <th scope="col">Event</th>
            <th scope="col">Component</th>
            <th scope="col" className="num">
              Tokens
            </th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {before > 0 && (
            <tr style={{ height: before }}>
              <td colSpan={6} aria-hidden="true" />
            </tr>
          )}
          {items.map((item) => {
            const m = model.marks[item.index];
            if (!m) return null;
            const lane = model.laneOfMark.get(m.i) ?? 0;
            const on = m.i === selected;
            return (
              <tr
                key={m.i}
                aria-rowindex={item.index + 2}
                aria-current={on ? "true" : undefined}
                style={{ height: ROW }}
              >
                <td>
                  <button
                    type="button"
                    className="dz-link dz-textbtn dz-mono"
                    aria-label={`Show event ${m.i} at ${rel(m.t)} on the timeline`}
                    onClick={() => onSelect(m.i)}
                  >
                    {rel(m.t)}
                  </button>
                </td>
                <td>{laneLabel(lane)}</td>
                <td>{markText({ ...m, nodeId: undefined }, nameOf, events.get(m.i))}</td>
                <td>{m.nodeId ? (nameOf(m.nodeId) ?? m.nodeId) : ""}</td>
                <td className="num">
                  {m.tokens === undefined ? "" : m.tokens === null ? "?" : formatNumber(m.tokens)}
                </td>
                <td data-status={m.status}>{m.status && m.status !== "ok" ? m.status : ""}</td>
              </tr>
            );
          })}
          {after > 0 && (
            <tr style={{ height: after }}>
              <td colSpan={6} aria-hidden="true" />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
