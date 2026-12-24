/**
 * Where the words on the Live canvas stand and how large they are, so that all of
 * them can be read and nothing lies on anything else. Pure; the canvas draws them.
 */
import type { Point } from "../graph/draw.ts";

/** A label on the canvas: its middle at the top, and its size. */
export interface LabelBox {
  x: number;
  y: number;
  w: number;
  h: number;
  /** The higher one stays where two lie on each other. */
  rank: number;
  /** What it belongs to: it may touch that node. */
  key?: string;
  /** Other places for it, the best one first. */
  spots?: readonly Point[];
  /** It is shown in any case, and the others give way. */
  must?: boolean;
}

/** A node that no label may cover. */
export interface Disc extends Point {
  key: string;
  r: number;
}

/** What is in view, in the places of the graph. */
export interface View {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/**
 * The labels that can be read together, as on a map: one that would lie on a more
 * important label or on a node takes its next place, or gives way. A place that the edge
 * of the canvas does not cut comes first.
 */
export function legible<T extends LabelBox>(
  labels: readonly T[],
  discs: readonly Disc[] = [],
  view?: View,
): T[] {
  const kept: T[] = [];
  for (const l of [...labels].sort((a, b) => b.rank - a.rank)) {
    const free = (at: Point) =>
      kept.every(
        (o) =>
          Math.abs(o.x - at.x) * 2 >= o.w + l.w ||
          Math.abs(o.y + o.h / 2 - at.y - l.h / 2) * 2 >= o.h + l.h,
      ) && discs.every((d) => d.key === l.key || !covers(at, l, d));
    const whole = (at: Point) =>
      !view ||
      (at.x - l.w / 2 >= view.x0 &&
        at.x + l.w / 2 <= view.x1 &&
        at.y >= view.y0 &&
        at.y + l.h <= view.y1);
    const places = [l, ...(l.spots ?? [])].filter(free);
    const at = places.find(whole) ?? places[0] ?? (l.must ? l : undefined);
    if (at) kept.push({ ...l, x: at.x, y: at.y });
  }
  return kept;
}

function covers(at: Point, size: { w: number; h: number }, d: Disc): boolean {
  const dx = Math.max(Math.abs(d.x - at.x) - size.w / 2, 0);
  const dy = Math.max(at.y - d.y, d.y - at.y - size.h, 0);
  return dx * dx + dy * dy < d.r * d.r;
}

/** Lines of names beside an agent: from this edge outwards, `side` -1 to the left or 1. */
export interface Sheet {
  edge: number;
  side: number;
  /** Per line: its top, and the width of its name. */
  lines: readonly { y: number; w: number }[];
  /** The height of a line. */
  h: number;
  /** It ends above this. */
  foot: number;
}

/** How wide a line can be before it reaches a node. */
export function freeWidth(s: Sheet, y: number, discs: readonly Disc[]): number {
  let free = Number.POSITIVE_INFINITY;
  for (const d of discs) {
    if (d.y + d.r <= y || d.y - d.r >= y + s.h) continue;
    const far = s.side * (d.x - s.edge);
    if (far > -d.r) free = Math.min(free, Math.max(far - d.r, 0));
  }
  return free;
}

/** How far to move the lines up (below zero) or down to show the most of the names. */
export function clearShift(s: Sheet, discs: readonly Disc[]): number {
  const end = Math.max(...s.lines.map((l) => l.y)) + s.h;
  let best = { shift: 0, shown: -1 };
  for (const steps of [0, -1, 1, -2, 2, -3, 3, -4, 4]) {
    const shift = steps * s.h;
    if (steps > 0 && end + shift > s.foot) continue;
    const shown = s.lines.reduce(
      (sum, l) => sum + Math.min(l.w, freeWidth(s, l.y + shift, discs)),
      0,
    );
    if (shown > best.shown + 1e-6) best = { shift, shown };
  }
  return best.shift;
}

/** From here on words grow with the zoom. */
const GROW_FROM = 0.8;
const MAX_GROWTH = 2.4;

/**
 * How much larger than usual the words are on the screen. They grow with the zoom, but
 * slower than the space between the nodes: a label that is free stays free.
 */
export const textGrowth = (zoom: number): number =>
  Math.min(Math.max(zoom / GROW_FROM, 1) ** 0.6, MAX_GROWTH);

/** Names on one side of an agent; the last line counts the others. */
export const SIDE_ROWS = 12;

export interface Row<T> {
  left: boolean;
  /** The middle of the line, from the centre of the agent. */
  y: number;
  /** The run it names, or how many more there are on this side. */
  dot: T | undefined;
  more: number;
}

/**
 * The names of the runs around an agent as two straight columns beside it, in the
 * order of their dots, so that the lines to the dots do not cross. `foot` is where
 * the name of the agent begins: the columns end above it.
 */
export function columns<T extends Point & { rank: number }>(
  dots: readonly T[],
  row: number,
  foot: number,
): Row<T>[] {
  return [true, false].flatMap((left) => {
    const all = dots.filter((d) => d.x < 0 === left);
    const room = all.length > SIDE_ROWS ? SIDE_ROWS - 1 : all.length;
    const named = [...all]
      .sort((a, b) => b.rank - a.rank)
      .slice(0, room)
      .sort((a, b) => a.y - b.y);
    const more = all.length - named.length;
    const rows: (T | undefined)[] = more > 0 ? [...named, undefined] : named;
    const top = Math.min((-rows.length * row) / 2, foot - rows.length * row);
    return rows.map((dot, i) => ({
      left,
      y: top + (i + 0.5) * row,
      dot,
      more: dot ? 0 : more,
    }));
  });
}
