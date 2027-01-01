/**
 * The weather of a look that has a sky: how full the context of the main agent is. It gets
 * dark while the context fills up, and a storm comes when a compaction is close; after the
 * compaction it is morning again. Rain falls and clouds drift only while the session works.
 */
import type { Point } from "../../graph/draw.ts";
import { CLOSE } from "../model.ts";
import { dice, mix, type Scene } from "./look.ts";

type Ctx = CanvasRenderingContext2D;

/** From this share of the limit on it gets dark. */
const EVENING = 0.55;
/** So much before a compaction is close the first clouds come. */
const GATHER = 0.06;
/** A flash of lightning comes once in this time, and lasts so long. */
const FLASH = { every: 11_000, ms: 260 };

export interface Weather {
  /** 0 by day, 1 when it is dark. */
  dusk: number;
  /** 0 without a storm, 1 in the middle of it. */
  storm: number;
}

const soft = (from: number, to: number, v: number): number => {
  const t = Math.min(Math.max((v - from) / (to - from), 0), 1);
  return t * t * (3 - 2 * t);
};

export const weatherOf = (fill: number): Weather => ({
  dusk: soft(EVENING, CLOSE, fill),
  storm: soft(CLOSE - GATHER, CLOSE + GATHER / 2, fill),
});

/** What the painters need of a scene, with the size of the canvas they paint on. */
export interface Air extends Pick<Scene, "now" | "busy"> {
  w: number;
  h: number;
  /** Pixels of the canvas for one of the screen. */
  scale: number;
  /** Where the graph has been moved to: the rain does not come along with the window. */
  view: Point;
}

/** Evening light from one side, then the dark of a storm over all of it. The colours below stay. */
export function daylight(ctx: Ctx, { w, h }: Air, { dusk, storm }: Weather): void {
  if (dusk > 0) {
    const g = ctx.createLinearGradient(0, 0, w * 0.75, h);
    for (const [at, color] of [
      [0, "#ffd27c"],
      [0.28, "#f3c2ae"],
      [0.6, "#9a9ade"],
      [1, "#4f5cb4"],
    ] as const)
      g.addColorStop(at, mix("#ffffff", color, dusk));
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 1 - storm * 0.65;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = "source-over";
  }
  if (storm > 0) {
    ctx.globalAlpha = 0.6 * storm;
    ctx.fillStyle = "#1a2433";
    ctx.fillRect(0, 0, w, h);
  }
  ctx.globalAlpha = 1;
}

const wrap = (v: number, by: number): number => ((v % by) + by) % by;

/** Rain, and lightning now and then. Without work it stops: only the dark stays. */
export function rain(ctx: Ctx, air: Air, storm: number, color = "#cfe4ff"): void {
  const seen = storm * air.busy;
  if (seen <= 0.01) return;
  const { w, h, scale, now, view } = air;
  const count = Math.min(Math.round((w * h) / (scale * scale) / 5200), 420);
  ctx.strokeStyle = color;
  ctx.lineCap = "round";
  for (const near of [0, 1]) {
    // What is near falls faster, and is longer and brighter.
    const [long, pace] = [(13 + near * 12) * scale, 0.62 + near * 0.4];
    ctx.globalAlpha = seen * (0.32 + near * 0.26);
    ctx.lineWidth = (1 + near * 0.7) * scale;
    ctx.beginPath();
    for (let i = near; i < count; i += 2) {
      const speed = pace * (0.85 + dice(i, 3) * 0.3) * scale;
      const y = wrap(dice(i, 2) * (h + long) + now * speed + view.y * scale, h + long) - long;
      const x = wrap(dice(i, 1) * w + view.x * scale - (y / h) * 60 * scale, w);
      ctx.moveTo(x, y);
      ctx.lineTo(x - long * 0.16, y + long);
    }
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** How bright the lightning is at a moment, 0..1, and which one it is. */
export function flash({ now, busy }: Pick<Air, "now" | "busy">, storm: number) {
  const which = Math.floor(now / FLASH.every);
  // Not the first thing one sees, and never in step with a clock.
  const at = now - which * FLASH.every - (0.35 + 0.5 * dice(which, 9)) * FLASH.every;
  const bright = at < 0 || at > FLASH.ms ? 0 : 1 - at / FLASH.ms;
  return { which, bright: bright * storm * busy };
}

/** One bolt from the top of the canvas to a place, in pieces with corners. */
export function bolt(ctx: Ctx, { w, h, scale }: Air, which: number, bright: number): void {
  if (bright <= 0) return;
  const foot = { x: (0.12 + 0.76 * dice(which, 1)) * w, y: (0.35 + 0.4 * dice(which, 2)) * h };
  ctx.globalAlpha = 0.22 * bright;
  ctx.fillStyle = "#eaf2ff";
  ctx.fillRect(0, 0, w, h);
  ctx.beginPath();
  const steps = 9;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const off = i === steps ? 0 : (dice(which, i, 4) - 0.5) * 90 * scale;
    ctx.lineTo(foot.x + (1 - t) * 60 * scale + off, foot.y * t);
  }
  ctx.lineJoin = "miter";
  for (const [wide, seen] of [
    [11, 0.35],
    [3.4, 1],
  ] as const) {
    ctx.globalAlpha = seen * bright;
    ctx.strokeStyle = wide > 5 ? "#9ec4ff" : "#ffffff";
    ctx.lineWidth = wide * scale;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
