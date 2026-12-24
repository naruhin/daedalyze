/**
 * Ink: a brush drawing on paper. Nodes are circles drawn in one stroke, links are strokes
 * of a brush. Birds fly along a link only while a call waits for its answer; the circle of
 * a node is drawn anew only while it works. Petals fall while the session works.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  dice,
  heading,
  Layers,
  type Link,
  type Look,
  light,
  marksOfUses,
  mix,
  onGround,
  putUnder,
  rgba,
  type Scene,
  signals,
  TURN,
  type Way,
} from "./look.ts";

const PAPER = "#f5eddc";
const INK = "#211c19";
const RED = "#c63a22";
/** Three birds in a wedge: how far behind the first, and how far aside. */
const WEDGE = [
  [0, 0],
  [11, -8],
  [11, 8],
] as const;

export class Ink implements Look {
  readonly room = 0.88;
  readonly own = { bg: PAPER, fg: INK, fg2: "#51473d", muted: "#786c5d", dark: false };
  private readonly layers = new Layers();

  link({ ctx, way, key, to, width, alpha, open, warm, now, px, still }: Link): void {
    const wide = Math.max(width * 0.7, (open ? 5 : 2.2) * px);
    ctx.globalAlpha = open ? 0.85 : Math.min(alpha * 1.5 + warm * 0.55, 0.9);
    ctx.fillStyle = open || warm > 0 ? mix(to, INK, 0.25) : mix(to, INK, 0.7);
    stroke(ctx, way, hash01(key), wide);
    if (!open || still) return;
    ctx.globalAlpha = 1;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (const v of signals(way, now, 0.12, 150)) {
      WEDGE.forEach(([behind, aside], i) => {
        const t = v - (behind * px) / Math.max(way.long, 40);
        if (t < 0) return;
        const at = way.at(t);
        const turn = heading(way, t);
        ctx.globalAlpha = Math.min(Math.sin(t * Math.PI) * 4, 1);
        ctx.strokeStyle = i === 0 ? RED : INK;
        ctx.lineWidth = (i === 0 ? 2.4 : 2) * px;
        bird(
          ctx,
          { x: at.x - Math.sin(turn) * aside * px, y: at.y + Math.cos(turn) * aside * px },
          turn,
          (i === 0 ? 7.5 : 6) * px,
          Math.sin(now / 105 + i * 1.3),
        );
      });
    }
  }

  body(b: Body): string {
    const { ctx, p, r, key, kind, main, uses, color, lit, active, spin, px } = b;
    const agent = kind === "agent";
    const tone = mix(color, INK, main ? 0.55 : 0.38);
    const start = hash01(key) * TURN;
    ctx.globalAlpha = 0.3 + 0.6 * lit;
    ctx.fillStyle = PAPER;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TURN);
    ctx.fill();
    // A wash of water colour, not quite in its place.
    ctx.globalAlpha = b.alpha * (active ? 0.5 : 0.28) * (0.3 + 0.7 * lit);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.ellipse(p.x + r * 0.08, p.y + r * 0.06, r * 0.9, r * 0.84, start, 0, TURN);
    ctx.fill();
    // One stroke: it starts wet and thick, and runs dry before it closes.
    ctx.globalAlpha = b.alpha * (0.3 + 0.7 * lit);
    ctx.strokeStyle = tone;
    ctx.lineCap = "round";
    const thick = Math.max(r * (agent ? 0.2 : 0.17), 1.8 * px);
    const from = start + (active ? spin / 520 : 0);
    const parts = 22;
    for (let i = 0; i < parts; i++) {
      const t = i / parts;
      const [a, z] = [from + t * TURN * 0.93, from + (t + 1.25 / parts) * TURN * 0.93];
      const dry = 1 - 0.82 * t ** 1.4;
      ctx.lineWidth = thick * dry * (0.86 + 0.28 * dice(i, start));
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * (0.93 + 0.05 * Math.sin(t * 5 + start)), a, z);
      ctx.stroke();
    }
    if (active) {
      // The brush itself.
      ctx.fillStyle = RED;
      ctx.beginPath();
      ctx.arc(
        p.x + Math.cos(from) * r * 0.93,
        p.y + Math.sin(from) * r * 0.93,
        thick * 0.8,
        0,
        TURN,
      );
      ctx.fill();
    }
    if (!agent && lit > 0.5) {
      // Dots of the brush: one for the first call, one more for every doubling.
      ctx.fillStyle = tone;
      const count = marksOfUses(uses);
      for (let i = 0; i < count; i++) {
        const turn = -1.1 + i * 0.3;
        ctx.beginPath();
        ctx.arc(
          p.x + Math.cos(turn) * (r + 6 * px),
          p.y + Math.sin(turn) * (r + 6 * px),
          (1.4 + dice(i, start) * 0.8) * px,
          0,
          TURN,
        );
        ctx.fill();
      }
    }
    return mix(color, INK, 0.55);
  }

  under({ ctx, size, drops, now }: Scene): void {
    const ground = this.layers.once("ground", size, 1920, "paper", ({ ctx: g, cv }) =>
      drawing(g, cv.width, cv.height),
    );
    const layer = this.layers.get("scene", size, 1920);
    if (!ground || !layer) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 85 * scale, drop.color, 0.26);
    for (let i = 0; i < 20; i++) {
      const fall = dice(i, 31) + now * 0.000028 * (0.6 + dice(i, 32));
      const y = (fall % 1) * h * 1.06 - h * 0.03;
      const x = (dice(i, 33) * w + Math.sin(fall * 17 + i) * w * 0.014 + fall * w * 0.1) % w;
      s.save();
      s.translate(x, y);
      s.rotate(fall * 21 + i);
      s.globalAlpha = 0.7;
      s.fillStyle = mix("#e79aa8", PAPER, dice(i, 34) * 0.4);
      s.beginPath();
      s.ellipse(0, 0, h * 0.0085, h * 0.005, 0, 0, TURN);
      s.fill();
      s.restore();
    }
    s.globalAlpha = 1;
    putUnder(ctx, cv);
  }
}

/** A stroke along a way: thin at its ends, uneven as a brush leaves it. */
function stroke(ctx: CanvasRenderingContext2D, way: Way, seed: number, wide: number): void {
  const parts = 16;
  const edge: Point[] = [];
  const back: Point[] = [];
  for (let i = 0; i <= parts; i++) {
    const t = i / parts;
    const at = way.at(t);
    const turn = heading(way, t);
    const half =
      (wide / 2) * (0.25 + 0.75 * Math.sin(t * Math.PI) ** 0.5) * (0.75 + 0.5 * dice(i, seed));
    edge.push({ x: at.x - Math.sin(turn) * half, y: at.y + Math.cos(turn) * half });
    back.unshift({ x: at.x + Math.sin(turn) * half, y: at.y - Math.cos(turn) * half });
  }
  ctx.beginPath();
  for (const q of [...edge, ...back]) ctx.lineTo(q.x, q.y);
  ctx.closePath();
  ctx.fill();
}

/** Two wings; `flap` from -1 to 1. */
function bird(
  ctx: CanvasRenderingContext2D,
  at: Point,
  turn: number,
  long: number,
  flap: number,
): void {
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(turn);
  const back = long * (0.55 + 0.3 * flap);
  ctx.beginPath();
  ctx.moveTo(-back, -long);
  ctx.quadraticCurveTo(long * 0.15, -long * 0.62, long * 0.45, 0);
  ctx.quadraticCurveTo(long * 0.15, long * 0.62, -back, long);
  ctx.stroke();
  ctx.restore();
}

/** Paper, the sun, hills in mist and a branch in flower. */
function drawing(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, w, h);
  light(ctx, { x: w * 0.4, y: h * 0.3 }, w * 0.6, "#fffaf0", 0.9, 0.5);
  // Fibres of the paper.
  ctx.lineWidth = Math.max(h * 0.001, 0.6);
  for (let i = 0; i < 420; i++) {
    const [x, y] = [dice(i, 41) * w, dice(i, 42) * h];
    const turn = dice(i, 43) * TURN;
    const long = h * (0.008 + dice(i, 44) * 0.02);
    ctx.strokeStyle = dice(i, 45) > 0.5 ? "rgba(150, 120, 80, 0.13)" : "rgba(255, 255, 255, 0.5)";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(
      x + Math.cos(turn) * long,
      y + Math.sin(turn) * long,
      x + Math.cos(turn + 0.6) * long * 1.6,
      y + Math.sin(turn + 0.6) * long * 1.6,
    );
    ctx.stroke();
  }
  ctx.fillStyle = rgba("#d8442a", 0.82);
  ctx.beginPath();
  ctx.arc(w * 0.86, h * 0.36, h * 0.13, 0, TURN);
  ctx.fill();
  const hills = (base: number, tall: number, seed: number, alpha: number) => {
    const g = ctx.createLinearGradient(0, h * (base - tall * 1.6), 0, h * (base + 0.13));
    g.addColorStop(0, rgba("#3a4650", alpha));
    g.addColorStop(1, rgba("#3a4650", 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let i = 0; i <= 220; i++) {
      const u = i / 220;
      const v =
        Math.max(Math.sin(u * 7 + seed), -0.4) +
        0.45 * Math.sin(u * 19 + seed * 2) +
        0.14 * Math.sin(u * 53 + seed * 5) +
        0.05 * dice(i, seed);
      ctx.lineTo(u * w, h * (base - v * tall));
    }
    ctx.lineTo(w, h);
    ctx.fill();
  };
  hills(0.8, 0.12, 0.7, 0.2);
  hills(0.88, 0.09, 3.3, 0.34);
  hills(0.97, 0.05, 5.2, 0.6);
  twig(ctx, { x: -w * 0.005, y: h * 0.3 }, -0.35, h * 0.1, h * 0.016, 5, 1);
}

/** A branch that grows from the edge, with flowers at its ends. */
function twig(
  ctx: CanvasRenderingContext2D,
  from: Point,
  turn: number,
  long: number,
  thick: number,
  left: number,
  seed: number,
): void {
  const to = { x: from.x + Math.cos(turn) * long, y: from.y + Math.sin(turn) * long };
  ctx.globalAlpha = 0.85;
  ctx.strokeStyle = INK;
  ctx.lineCap = "round";
  ctx.lineWidth = thick;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  if (left < 3) {
    const size = long * 0.17;
    ctx.globalAlpha = 0.9;
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * TURN + seed;
      ctx.fillStyle = i % 2 ? "#e9a0ad" : "#f0bcc4";
      ctx.beginPath();
      ctx.arc(to.x + Math.cos(a) * size, to.y + Math.sin(a) * size, size * 0.85, 0, TURN);
      ctx.fill();
    }
    ctx.fillStyle = RED;
    ctx.beginPath();
    ctx.arc(to.x, to.y, size * 0.4, 0, TURN);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  if (left === 0) return;
  twig(
    ctx,
    to,
    turn + (dice(seed, 51) - 0.45) * 0.6,
    long * 0.86,
    thick * 0.72,
    left - 1,
    seed + 1,
  );
  if (dice(seed, 52) > 0.3)
    twig(
      ctx,
      to,
      turn + (dice(seed, 53) > 0.5 ? 0.8 : -0.8),
      long * 0.6,
      thick * 0.5,
      Math.max(left - 2, 0),
      seed + 7,
    );
}
