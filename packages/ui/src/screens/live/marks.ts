/** Marks that every look has in common: the lamp of an alert, the sign of a link. */
import { icon, type Point } from "../graph/draw.ts";

const TURN = Math.PI * 2;

/** Size of the lamp, in units of the words. */
export const LAMP = { w: 28, h: 30 };

export interface Signal {
  ctx: CanvasRenderingContext2D;
  tone: string;
  /** One pixel of the words. */
  u: number;
  now: number;
  still: boolean;
}

/** A beacon: its dome blinks and two beams go round. `at` is the middle of its upper edge. */
export function lamp({ ctx, tone, u, now, still }: Signal, at: Point, dark: string): void {
  const [x, foot] = [at.x, at.y + LAMP.h * u];
  const light = { x, y: foot - 12 * u };
  const on = still || (now / 1100) % 1 < 0.62;
  if (on) {
    const turn = still ? 1 : Math.cos(now / 260);
    ctx.fillStyle = tone;
    for (const side of [1, -1]) {
      ctx.globalAlpha = 0.34;
      ctx.beginPath();
      ctx.moveTo(light.x, light.y);
      ctx.lineTo(light.x + side * turn * 40 * u, light.y - 13 * u);
      ctx.lineTo(light.x + side * turn * 40 * u, light.y + 7 * u);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 0.3;
    ctx.beginPath();
    ctx.arc(light.x, light.y, 15 * u, 0, TURN);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = dark;
  ctx.beginPath();
  ctx.roundRect(x - 10 * u, foot - 6 * u, 20 * u, 6 * u, 2 * u);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x - 7.5 * u, foot - 6 * u);
  ctx.lineTo(x - 7.5 * u, foot - 12 * u);
  ctx.arc(x, foot - 12 * u, 7.5 * u, Math.PI, 0);
  ctx.lineTo(x + 7.5 * u, foot - 6 * u);
  ctx.closePath();
  ctx.fillStyle = tone;
  ctx.globalAlpha = on ? 1 : 0.45;
  ctx.fill();
  ctx.globalAlpha = on ? 0.9 : 0.3;
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(x - 2.6 * u, foot - 14 * u, 2 * u, 0, TURN);
  ctx.fill();
  ctx.globalAlpha = 1;
}

/** Rings that run out from what the lamp is about. */
export function rings({ ctx, tone, u, now, still }: Signal, p: Point, r: number): void {
  ctx.strokeStyle = tone;
  for (const late of still ? [0] : [0, 0.5]) {
    const t = still ? 0.2 : (now / 1700 + late) % 1;
    ctx.globalAlpha = still ? 1 : (1 - t) * 0.9;
    ctx.lineWidth = (3.4 - 2 * t) * u;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + (4 + t * 26) * u, 0, TURN);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

/** Size of the sign of a link. */
export const DOOR = 20;

/** An arrow out of a box: a click leaves for another page. `at` is the middle of its upper edge. */
export function door(
  ctx: CanvasRenderingContext2D,
  at: Point,
  u: number,
  { ground, tone, asked }: { ground: string; tone: string; asked: boolean },
): void {
  const middle = { x: at.x, y: at.y + (DOOR / 2) * u };
  ctx.globalAlpha = 1;
  ctx.fillStyle = asked ? tone : ground;
  ctx.strokeStyle = tone;
  ctx.lineWidth = 1.6 * u;
  ctx.beginPath();
  ctx.arc(middle.x, middle.y, (DOOR / 2 - 1) * u, 0, TURN);
  ctx.fill();
  ctx.stroke();
  icon(ctx, "open", middle.x, middle.y, 12 * u, asked ? ground : tone);
}
