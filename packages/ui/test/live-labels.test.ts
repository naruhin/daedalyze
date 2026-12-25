import { describe, expect, it } from "vitest";
import { MAX_ZOOM } from "../src/screens/graph/draw.ts";
import {
  clearShift,
  columns,
  freeWidth,
  type LabelBox,
  legible,
  SIDE_ROWS,
  textGrowth,
} from "../src/screens/live/labels.ts";

const box = (key: string, x: number, y: number, rank: number, more: Partial<LabelBox> = {}) => ({
  key,
  x,
  y,
  w: 40,
  h: 14,
  rank,
  ...more,
});

describe("size of the words on the Live canvas", () => {
  it("grows with the zoom, and is never smaller than usual", () => {
    expect(textGrowth(0.3)).toBe(1);
    expect(textGrowth(1.5)).toBeGreaterThan(1.3);
    expect(textGrowth(3)).toBeGreaterThan(textGrowth(1.5));
  });

  it("grows slower than the space between the nodes", () => {
    let room = Number.POSITIVE_INFINITY;
    for (let k = 0.2; k <= MAX_ZOOM; k += 0.1) {
      const next = textGrowth(k) / k;
      expect(next).toBeLessThan(room);
      room = next;
    }
  });
});

describe("places of the words on the Live canvas", () => {
  it("moves a label that would lie on another one to its next free place", () => {
    const [first, second] = legible([
      box("main", 0, 0, 2),
      box("tool", 10, 0, 1, {
        spots: [
          { x: 20, y: 5 },
          { x: 10, y: 30 },
        ],
      }),
    ]);
    expect(first).toMatchObject({ key: "main", x: 0, y: 0 });
    expect(second).toMatchObject({ key: "tool", x: 10, y: 30 });
  });

  it("keeps labels off the nodes of others, but not off their own", () => {
    const disc = { key: "tool", x: 0, y: 10, r: 12 };
    expect(legible([box("tool", 0, 0, 1)], [disc])).toHaveLength(1);
    expect(legible([box("skill", 0, 0, 1)], [disc])).toHaveLength(0);
    expect(legible([box("skill", 0, 30, 1)], [disc])).toHaveLength(1);
  });

  it("keeps a label off the edge of the canvas, when it has a place inside", () => {
    const view = { x0: -100, x1: 100, y0: -50, y1: 50 };
    const under = { x: 0, y: 10 };
    const [cut] = legible([box("a", 0, -58, 1, { spots: [{ x: 90, y: 0 }, under] })], [], view);
    expect(cut).toMatchObject(under);
    // Cut is still better than gone.
    expect(legible([box("a", 0, -58, 1)], [], view)).toHaveLength(1);
  });

  it("shows what was asked for in any case", () => {
    const kept = legible([box("a", 0, 0, 3), box("asked", 0, 0, 2, { must: true })]);
    expect(kept.map((l) => l.key)).toEqual(["a", "asked"]);
  });
});

describe("names of the runs around an agent", () => {
  /** Dots on a circle of 50, open at the bottom. */
  const dots = (count: number) =>
    Array.from({ length: count }, (_, i) => {
      const angle = ((i + 0.5) / count - 0.5) * 0.72 * Math.PI * 2 - Math.PI / 2;
      return { x: Math.cos(angle) * 50, y: Math.sin(angle) * 50, rank: i };
    });

  it("stand in straight columns above the name of the agent, in the order of the dots", () => {
    for (const count of [1, 2, 7, 16, 24]) {
      const rows = columns(dots(count), 18, 60);
      expect(rows).toHaveLength(count);
      for (const left of [true, false]) {
        const side = rows.filter((r) => r.left === left);
        for (const [i, row] of side.entries()) {
          expect(row.y + 9).toBeLessThanOrEqual(60);
          const next = side[i + 1];
          if (!next) continue;
          expect(next.y - row.y).toBeCloseTo(18);
          expect(next.dot?.y ?? 0).toBeGreaterThanOrEqual(row.dot?.y ?? 0);
        }
      }
    }
  });

  it("make way for the nodes near the agent, but stay above its name", () => {
    // Four lines from -36 to 36, to the right of 60, each 80 wide.
    const lines = [-36, -18, 0, 18].map((y) => ({ y, w: 80 }));
    const sheet = { edge: 60, side: 1, lines, h: 18, foot: 60 };
    const node = (x: number, y: number) => ({ key: "tool", x, y, r: 10 });
    expect(clearShift(sheet, [])).toBe(0);
    expect(clearShift(sheet, [node(120, 40)])).toBe(-18);
    expect(clearShift(sheet, [node(120, -40)])).toBe(18);
    // No room above its name: it stays, and the line at the node is shorter.
    const low = { ...sheet, foot: 36 };
    expect(clearShift(low, [node(120, -40)])).toBe(0);
    expect(freeWidth(low, -36, [node(120, -40)])).toBe(50);
    expect(freeWidth(low, -18, [node(120, -40)])).toBe(Number.POSITIVE_INFINITY);
    // A node on the other side does not count.
    expect(freeWidth(low, -36, [node(-120, -40)])).toBe(Number.POSITIVE_INFINITY);
  });

  it("names the latest of very many, and counts the others", () => {
    const rows = columns(dots(40), 18, 60);
    for (const left of [true, false]) {
      const side = rows.filter((r) => r.left === left);
      expect(side).toHaveLength(SIDE_ROWS);
      expect(side.at(-1)).toMatchObject({ dot: undefined, more: 9 });
    }
  });
});
