/**
 * The session's timeline as one SVG: the context of every model call on top
 * (one line per agent), one swimlane per agent under it, compaction cuts
 * through both, and a shared red cursor on the selected event. Click or drag
 * to move the cursor; with the focus on it, ←/→ step through the events and
 * Shift+←/→ jump between the moments that need a look. The page offers the
 * same marks as a table (TimelineTable). Colours come from the theme tokens
 * through the tl-* classes of session.css.
 */
import type { SessionMark } from "@daedalyze/server/protocol";
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useThemeKey } from "../../components.tsx";
import { compactTokens, formatNumber, plural } from "../../format.ts";
import { formatDuration } from "../sessions/list.ts";
import type { TimelineEvent } from "../sessions/model.ts";
import { markText, toolShort } from "./events.ts";
import {
  type Axis,
  cursorFigure,
  isProblem,
  type Moment,
  nearestMark,
  niceStep,
  shareOf,
  type TimelineModel,
} from "./timeline.ts";

export const rel = (ms: number) => `+${formatDuration(ms) ?? "0s"}`;

const LANE_H = 56;
const GAP = 24;
const AXIS_H = 26;
/**
 * The narrowest drawing: in a narrower pane the chart keeps this width and
 * scrolls sideways in its own box (the page does not), the cursor kept in view.
 */
const MIN_DRAW_W = 520;
/** A window at most this tall (an editor bottom panel) gets a lower context chart. */
const SHORT_QUERY = "(max-height: 560px)";

/** True while the window matches `query` (false where matchMedia is missing). */
function useMedia(query: string): boolean {
  const get = () => typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  const [on, setOn] = useState(get);
  useEffect(() => {
    const list = typeof window === "undefined" ? undefined : window.matchMedia?.(query);
    if (!list) return;
    const onChange = () => setOn(list.matches);
    onChange();
    list.addEventListener?.("change", onChange);
    return () => list.removeEventListener?.("change", onChange);
  }, [query]);
  return on;
}

interface Geometry {
  width: number;
  left: number;
  right: number;
  top: number;
  chartH: number;
  lanesTop: number;
  height: number;
  x: (m: { i: number; t: number }) => number;
  y: (tokens: number) => number;
  yMax: number;
  step: number;
  share: (m: { i: number; t: number }) => number;
}

/** Placed compaction labels: one or two rows above the chart, never overlapping. */
interface CutLabel {
  i: number;
  x: number;
  lx: number;
  w: number;
  row: number;
  text: string;
  offScale: boolean;
}

function cutText(c: TimelineModel["compactions"][number]): string {
  const after = c.after === null ? "?" : compactTokens(c.after);
  const sizes = c.before !== undefined ? `log ${compactTokens(c.before)} → ${after}` : `→ ${after}`;
  return c.offScale ? `▲ Compacted · ${sizes} · off-scale` : `Compacted · ${sizes}`;
}

function placeCuts(
  model: TimelineModel,
  x: (m: { i: number; t: number }) => number,
  width: number,
  right: number,
  charW: number,
) {
  const rows: number[] = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  const labels: CutLabel[] = [];
  for (const c of model.compactions) {
    const text = cutText(c);
    const w = text.length * charW + 14;
    const cx = x(c);
    const lx = cx + w + 6 > width - right ? cx - 4 - w : cx + 4;
    const row = rows.findIndex((end) => lx > end + 6);
    if (row < 0) continue;
    rows[row] = lx + w;
    labels.push({ i: c.i, x: cx, lx, w, row, text, offScale: c.offScale });
  }
  return labels;
}

/** The drawing that does not move with the cursor. */
function StaticLayer({
  model,
  axis,
  g,
  cuts,
  toolName,
}: {
  model: TimelineModel;
  axis: Axis;
  g: Geometry;
  cuts: CutLabel[];
  toolName: (i: number) => string | undefined;
}) {
  const parts: ReactNode[] = [];
  const { left, right, width, top, lanesTop } = g;
  const bottom = lanesTop + model.lanes.length * LANE_H;

  // chart grid and y labels
  for (let k = 0; k <= 4; k++) {
    const v = g.step * k;
    if (v > g.yMax) break;
    const y = g.y(v);
    parts.push(
      <line key={`gl${k}`} className="tl-grid" x1={left} x2={width - right} y1={y} y2={y} />,
      <text key={`gt${k}`} className="tl-tick" x={left - 8} y={y + 4} textAnchor="end">
        {compactTokens(v)}
      </text>,
    );
  }
  parts.push(
    <text key="ct" className="tl-title" x={12} y={top + 10}>
      Context
    </text>,
    <text key="cs" className="tl-tick" x={12} y={top + 25}>
      tokens per call
    </text>,
    <text key="co" className="tl-origin" x={12} y={top + 41}>
      ● logs
    </text>,
  );

  // lanes
  model.lanes.forEach((lane, k) => {
    const y = lanesTop + k * LANE_H;
    const indent = 12 + Math.min(lane.depth, 3) * 10;
    parts.push(
      <rect
        key={`lr${lane.key}`}
        className={k % 2 ? "tl-lane tl-lane-alt" : "tl-lane"}
        x={0}
        y={y}
        width={width}
        height={LANE_H - 4}
      />,
      <rect
        key={`ls${lane.key}`}
        className={lane.depth ? "tl-stripe tl-stripe-sub" : "tl-stripe"}
        x={0}
        y={y}
        width={3}
        height={LANE_H - 4}
      />,
      <text key={`ln${lane.key}`} className="tl-lname" x={indent} y={y + 21}>
        {lane.depth ? "↳ " : ""}
        {lane.name.length > 18 && left < 120 ? `${lane.name.slice(0, 11)}…` : lane.name}
      </text>,
      <text key={`lm${lane.key}`} className="tl-tick" x={indent} y={y + 37}>
        {[
          lane.runId && left >= 120 ? `#${lane.runId}` : undefined,
          plural(lane.calls, "call"),
          lane.calls ? `peak ${compactTokens(lane.peak)}` : undefined,
        ]
          .filter(Boolean)
          .join(" · ")}
      </text>,
    );
  });

  // context lines, one per lane
  model.series.forEach((points, k) => {
    const laneKey = model.lanes[k]?.key;
    if (!points.length || laneKey === undefined) return;
    const sub = (model.lanes[k]?.depth ?? 0) > 0;
    let d = "";
    let pen = false;
    let dots = "";
    for (const p of points) {
      if (p.tokens === null) {
        pen = false;
        continue;
      }
      const x = g.x(p).toFixed(1);
      const y = g.y(p.tokens).toFixed(1);
      d += `${pen ? "L" : "M"}${x},${y}`;
      pen = true;
      dots += `M${Number(x) - 3},${y}a3 3 0 1 0 6 0a3 3 0 1 0-6 0`;
    }
    parts.push(
      <path key={`sl${laneKey}`} className={sub ? "tl-line tl-line-sub" : "tl-line"} d={d} />,
      <path key={`sd${laneKey}`} className={sub ? "tl-dot tl-dot-sub" : "tl-dot"} d={dots} />,
    );
  });

  // glyphs, batched by class: a session of thousands of events stays a few dozen elements
  const paths: Record<string, string> = {};
  const add = (cls: string, d: string) => {
    paths[cls] = (paths[cls] ?? "") + d;
  };
  const marksText: ReactNode[] = [];
  const laneTop = (lane: number) => lanesTop + lane * LANE_H;
  for (const m of model.marks) {
    const lane = model.laneOfMark.get(m.i) ?? 0;
    const y = laneTop(lane);
    const mid = y + 26;
    const x = g.x(m);
    switch (m.type) {
      case "model.call":
        add("tl-call", `M${x - 1.5} ${y + 4}h3v10h-3z`);
        break;
      case "prompt.submitted":
        add("tl-prompt-pole", `M${x} ${y + 2}V${y + 20}`);
        add("tl-prompt", `M${x} ${y + 2}h9l-3 4 3 4h-9z`);
        break;
      case "skill.invoked":
        add(m.nodeId ? "tl-skill" : "tl-ghost", `M${x} ${y + 38}l6 7-6 7-6-7z`);
        break;
      case "hook.fired":
        add(
          m.status === "blocked" ? "tl-hook-blocked" : m.nodeId ? "tl-hook" : "tl-ghost-hook",
          `M${x} ${y + 39}l6 11h-12z`,
        );
        break;
      case "mcp.call":
        add("tl-mcp", `M${x - 5} ${y + 45}a5 5 0 1 0 10 0a5 5 0 1 0-10 0`);
        break;
      case "instruction.loaded":
        add(m.nodeId ? "tl-load" : "tl-ghost-load", `M${x - 4} ${y + 40}h8v10h-8z`);
        break;
      case "agent.spawned":
        add("tl-spawn", `M${x} ${mid - 6}l6 6-6 6-6-6z`);
        break;
      case "agent.returned":
        add("tl-return", `M${x - 5} ${mid + 10}l5-5 5 5`);
        break;
      case "error":
        add("tl-error", `M${x - 5} ${mid - 5}l10 10M${x + 5} ${mid - 5}l-10 10`);
        break;
      case "permission.requested":
        add(m.status === "denied" ? "tl-hook-blocked" : "tl-perm", `M${x - 4} ${mid - 4}h8v8h-8z`);
        break;
      default:
        break;
    }
  }
  let labels = 0;
  for (const s of model.spans) {
    const y = laneTop(s.lane);
    const mid = y + 26;
    const x0 = g.x(s.from);
    const x1 = s.to ? g.x(s.to) : x0 + 6;
    const w = Math.max(x1 - x0, 6);
    const status = s.to?.status ?? "open";
    const cls =
      status === "denied"
        ? "tl-tool-denied"
        : status === "error"
          ? "tl-tool-failed"
          : status === "open"
            ? "tl-tool-open"
            : "tl-tool";
    add(cls, `M${x0} ${mid - 7}h${w}v14h${-w}z`);
    if (s.to && (status === "denied" || status === "error")) {
      marksText.push(
        <text
          key={`st${s.from.i}`}
          className={status === "denied" ? "tl-st tl-st-denied" : "tl-st tl-st-failed"}
          x={g.x(s.to)}
          y={mid - 10}
          textAnchor="middle"
        >
          {status === "denied" ? "⊘" : "✕"}
        </text>,
      );
    }
    const name = w > 46 && labels < 400 ? toolName(s.from.i) : undefined;
    if (name) {
      labels++;
      const fit = Math.floor((w - 8) / 6.2);
      marksText.push(
        <text key={`tn${s.from.i}`} className="tl-tname" x={x0 + 4} y={mid + 4}>
          {name.length > fit ? `${name.slice(0, Math.max(1, fit - 1))}…` : name}
        </text>,
      );
    }
  }
  for (const s of model.spawns) {
    if (s.child === undefined) continue;
    const x = g.x(s.mark);
    add("tl-link", `M${x} ${laneTop(s.lane) + 32}V${laneTop(s.child) + 26}`);
  }
  for (const [cls, d] of Object.entries(paths))
    parts.push(<path key={cls} className={cls} d={d} />);
  parts.push(...marksText);

  // compaction cuts through the chart and every lane
  for (const c of model.compactions) {
    const x = g.x(c);
    parts.push(<path key={`cut${c.i}`} className="tl-cut" d={`M${x} ${top - 6}V${bottom}`} />);
  }
  for (const l of cuts) {
    const y = 4 + l.row * 19;
    parts.push(
      <g key={`cl${l.i}`} className={l.offScale ? "tl-cutlabel tl-cutlabel-off" : "tl-cutlabel"}>
        <rect x={l.lx} y={y} width={l.w} height={16} />
        <text x={l.lx + 7} y={y + 12}>
          {l.text}
        </text>
      </g>,
    );
  }

  // time axis
  for (let k = 0; k <= 4; k++) {
    const share = k / 4;
    const x = left + share * (width - left - right);
    const label =
      axis === "time"
        ? rel(share * model.duration)
        : `#${Math.round(share * Math.max(0, model.total - 1))}`;
    parts.push(
      <text
        key={`ax${k}`}
        className="tl-tick"
        x={x}
        y={g.height - 8}
        textAnchor={k === 0 ? "start" : k === 4 ? "end" : "middle"}
      >
        {label}
      </text>,
    );
  }
  return <>{parts}</>;
}

export function TimelineChart({
  model,
  axis,
  selected,
  onSelect,
  moments,
  nameOf,
  events,
  laneLabel,
}: {
  model: TimelineModel;
  axis: Axis;
  /** Index of the event under the cursor. */
  selected: number;
  onSelect: (i: number) => void;
  moments: readonly Moment[];
  nameOf: (nodeId: string) => string | undefined;
  /** Loaded events by index: their words for labels and the tooltip. */
  events: ReadonlyMap<number, TimelineEvent>;
  laneLabel: (lane: number) => string;
}) {
  const wrap = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(960);
  const short = useMedia(SHORT_QUERY);
  // Labels are measured by an average glyph: the condensed display face of Redline is narrower.
  const themeKey = useThemeKey();
  const charW = useMemo(() => {
    void themeKey;
    return typeof document !== "undefined" && document.documentElement.dataset.theme === "redline"
      ? 5.9
      : 6.9;
  }, [themeKey]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const update = () => {
      const w = Math.floor(el.clientWidth);
      if (w > 0) setWidth(Math.max(w, MIN_DRAW_W));
    };
    update();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(update);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);

  const g = useMemo<Geometry>(() => {
    const left = width < 640 ? 96 : 150;
    const right = 18;
    const share = shareOf(model, axis);
    const x = (m: { i: number; t: number }) => left + share(m) * (width - left - right);
    const probe = placeCuts(model, x, width, right, charW);
    const top = model.compactions.length ? (probe.some((l) => l.row > 0) ? 46 : 28) : 14;
    const chartH = short ? 84 : width < 640 ? 120 : 150;
    const lanesTop = top + chartH + GAP;
    const step = niceStep(model.maxCall || 1);
    const yMax = Math.max(step * 4, model.maxCall) * 1.04;
    return {
      width,
      left,
      right,
      top,
      chartH,
      lanesTop,
      height: lanesTop + model.lanes.length * LANE_H + AXIS_H,
      x,
      y: (v: number) => top + chartH - (v / yMax) * chartH,
      yMax,
      step,
      share,
    };
  }, [model, axis, width, charW, short]);
  const cuts = useMemo(() => placeCuts(model, g.x, g.width, g.right, charW), [model, g, charW]);

  const toolName = useMemo(() => {
    return (i: number) => {
      const e = events.get(i);
      return e && e.type === "tool.call" ? toolShort(e.tool) : undefined;
    };
  }, [events]);

  const byIndex = useMemo(() => {
    const map = new Map<number, { mark: SessionMark; pos: number }>();
    model.marks.forEach((mark, pos) => {
      map.set(mark.i, { mark, pos });
    });
    return map;
  }, [model]);

  const [hover, setHover] = useState<{ mark: SessionMark; y: number } | undefined>();
  const dragging = useRef(false);

  const pick = (clientX: number, clientY: number): SessionMark | undefined => {
    const el = wrap.current;
    if (!el) return undefined;
    const rect = el.getBoundingClientRect();
    const px = clientX - rect.left;
    const py = clientY - rect.top;
    if (px < g.left - 6) return undefined;
    const at = (px - g.left) / Math.max(1, g.width - g.left - g.right);
    const lane = Math.floor((py - g.lanesTop) / LANE_H);
    const pool = lane >= 0 && lane < model.lanes.length ? model.byLane[lane] : undefined;
    return nearestMark(pool?.length ? pool : model.marks, g.share, at);
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    const m = pick(e.clientX, e.clientY);
    if (!m) return;
    dragging.current = true;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    onSelect(m.i);
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const m = pick(e.clientX, e.clientY);
    const rect = e.currentTarget.getBoundingClientRect();
    setHover(m ? { mark: m, y: e.clientY - rect.top } : undefined);
    if (dragging.current && m && m.i !== selected) onSelect(m.i);
  };
  const stopDrag = () => {
    dragging.current = false;
  };

  const problems = useMemo(() => moments.filter(isProblem), [moments]);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const here = byIndex.get(selected)?.pos ?? 0;
    let next: number | undefined;
    if (e.key === "ArrowRight" && e.shiftKey) next = problems.find((m) => m.i > selected)?.i;
    else if (e.key === "ArrowLeft" && e.shiftKey)
      next = [...problems].reverse().find((m) => m.i < selected)?.i;
    else if (e.key === "ArrowRight")
      next = model.marks[Math.min(model.marks.length - 1, here + 1)]?.i;
    else if (e.key === "ArrowLeft") next = model.marks[Math.max(0, here - 1)]?.i;
    else if (e.key === "Home") next = model.marks[0]?.i;
    else if (e.key === "End") next = model.marks.at(-1)?.i;
    else return;
    e.preventDefault();
    if (next !== undefined) onSelect(next);
  };

  // the cursor
  const cur = byIndex.get(selected)?.mark;
  const curX = cur ? g.x(cur) : undefined;

  // A chart wider than its box: the cursor stays in view as it moves.
  useEffect(() => {
    const el = box.current;
    if (!el || curX === undefined || el.scrollWidth <= el.clientWidth) return;
    // Not before the box is measured: the first drawing has a guessed width.
    if (g.width !== Math.max(Math.floor(el.clientWidth), MIN_DRAW_W)) return;
    // The least scroll that shows it, so the lane names stay while they can.
    const margin = 40;
    if (curX > el.scrollLeft + el.clientWidth - margin) {
      el.scrollLeft = curX - el.clientWidth + margin;
    } else if (curX < el.scrollLeft + g.left) {
      el.scrollLeft = Math.max(0, curX - g.left - margin);
    }
  }, [curX, g.left, g.width]);
  const bottom = g.lanesTop + model.lanes.length * LANE_H;
  let cursor: ReactNode = null;
  let announce = "";
  if (cur) {
    const x = g.x(cur);
    const lane = model.laneOfMark.get(cur.i) ?? 0;
    const fig = cursorFigure(model, cur);
    // Above the scale (a compaction's size after it can be): the tag sits at the top, marked ▲.
    const over = fig?.at !== undefined && fig.at > g.yMax;
    const figY = fig?.at !== undefined && !over ? g.y(fig.at) : g.top + 22;
    const figText = fig ? `${over ? "▲ " : ""}${fig.text}` : "";
    const figW = figText.length * 6.6 + 14;
    const figX = Math.min(x + 8, g.width - g.right - figW);
    const tag = rel(cur.t);
    const tagW = tag.length * 6.6 + 12;
    const tagX = Math.min(Math.max(x - tagW / 2, g.left), g.width - g.right - tagW);
    const mid = g.lanesTop + lane * LANE_H + 26;
    announce = `${tag} · ${laneLabel(lane)} · ${markText(cur, nameOf, events.get(cur.i))}${figText ? ` · ${figText}` : ""}`;
    cursor = (
      <g className="tl-cursorg">
        <path className="tl-cursor-glow" d={`M${x} ${g.top - 8}V${bottom}`} />
        <path className="tl-cursor" d={`M${x} ${g.top - 8}V${bottom}`} />
        <circle className="tl-ring" cx={x} cy={mid} r={10} />
        {fig && (
          <>
            {fig.point && fig.at !== undefined && !over && (
              <circle className="tl-cdot" cx={g.x(fig.point)} cy={figY} r={4.5} />
            )}
            <g
              className="tl-ctag"
              data-near={fig.near ? "true" : undefined}
              data-testid="cursor-figure"
            >
              <title>
                {fig.near
                  ? "No size of its own: the context of the agent's last model call before it"
                  : "The selected event's own figure, from the log"}
              </title>
              <rect x={figX} y={Math.max(0, figY - 22)} width={figW} height={17} />
              <text x={figX + 7} y={Math.max(0, figY - 22) + 13}>
                {figText}
              </text>
            </g>
          </>
        )}
        <g className="tl-ttag">
          <rect x={tagX} y={bottom + 4} width={tagW} height={17} />
          <text x={tagX + 6} y={bottom + 16}>
            {tag}
          </text>
        </g>
      </g>
    );
  }

  const hx = hover ? g.x(hover.mark) : 0;
  const hoverLane = hover ? (model.laneOfMark.get(hover.mark.i) ?? 0) : 0;

  return (
    <div ref={box} className="tl-box">
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would be wrong for a chart; the group only names it */}
      <div
        ref={wrap}
        className="tl"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the timeline is operated with the arrow keys
        tabIndex={0}
        role="group"
        aria-roledescription="timeline"
        aria-label={`Timeline, ${plural(model.total, "event")}. Left and right arrows step through events; Shift jumps between moments that need a look. The table view lists the same events.`}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={stopDrag}
        onPointerCancel={stopDrag}
        onPointerLeave={() => setHover(undefined)}
      >
        <svg
          width={g.width}
          height={g.height}
          viewBox={`0 0 ${g.width} ${g.height}`}
          aria-hidden="true"
          className="tl-svg"
        >
          <StaticLayer model={model} axis={axis} g={g} cuts={cuts} toolName={toolName} />
          {hover && hover.mark.i !== selected && (
            <path className="tl-hover" d={`M${hx} ${g.top - 8}V${bottom}`} />
          )}
          {cursor}
        </svg>
        {hover && (
          <div
            className="tl-tip"
            style={{
              left: Math.min(hx + 12, g.width - 260),
              top: Math.max(4, Math.min(hover.y + 12, g.height - 60)),
            }}
          >
            <span className="tl-tip-t">
              {rel(hover.mark.t)} · #{formatNumber(hover.mark.i)} · {laneLabel(hoverLane)}
            </span>
            <span>{markText(hover.mark, nameOf, events.get(hover.mark.i))}</span>
          </div>
        )}
        <span className="sr-only" aria-live="polite">
          {announce}
        </span>
      </div>
    </div>
  );
}

/** The legend of the lane glyphs. */
export function TimelineLegend() {
  const item = (svg: ReactNode, text: string) => (
    <span key={text}>
      <svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">
        {svg}
      </svg>
      {text}
    </span>
  );
  return (
    <div className="tl-legend">
      {item(
        <>
          <path className="tl-prompt-pole" d="M3 1V13" />
          <path className="tl-prompt" d="M3 1h9l-3 4 3 4H3z" />
        </>,
        "prompt",
      )}
      {item(<path className="tl-call" d="M6.5 2h3v10h-3z" />, "model call")}
      {item(<path className="tl-tool" d="M1 2h14v10H1z" />, "tool (call → result)")}
      {item(<path className="tl-tool-denied" d="M1 2h14v10H1z" />, "denied")}
      {item(<path className="tl-tool-failed" d="M1 2h14v10H1z" />, "failed")}
      {item(<path className="tl-skill" d="M8 1l6 6-6 6-6-6z" />, "skill")}
      {item(<path className="tl-hook" d="M8 2l6 11H2z" />, "hook")}
      {item(<path className="tl-hook-blocked" d="M8 2l6 11H2z" />, "hook blocked")}
      {item(<path className="tl-mcp" d="M3 7a5 5 0 1 0 10 0a5 5 0 1 0-10 0" />, "MCP")}
      {item(<path className="tl-load" d="M4 2h8v10H4z" />, "file loaded")}
      {item(<path className="tl-spawn" d="M8 1l6 6-6 6-6-6z" />, "subagent")}
      {item(<path className="tl-error" d="M3 2l10 10M13 2L3 12" />, "error")}
      {item(<path className="tl-ghost" d="M8 1l6 6-6 6-6-6z" />, "dashed = not in config")}
      {item(<path className="tl-cut" d="M8 0V14" />, "compaction")}
    </div>
  );
}
