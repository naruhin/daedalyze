/**
 * Circuit: a printed board. Components are chips with a lamp that is on only while they
 * work; pins count the calls. Links are copper traces; packets run along a trace only
 * while a call waits for its answer.
 */
import type { Point } from "../../graph/draw.ts";
import {
  type Body,
  type Curve,
  dice,
  Layers,
  type Link,
  type Look,
  light,
  marksOfUses,
  mix,
  onGround,
  putUnder,
  type Scene,
  signals,
  slantWay,
  TURN,
  type Way,
} from "./look.ts";

const TILE = 640;
const COPPER = "#c98a4b";

export class Circuit implements Look {
  readonly room = 1;
  readonly own = {
    bg: "#04150f",
    fg: "#effff7",
    fg2: "#bfe0d0",
    muted: "#7fae99",
    dark: true,
  };
  private readonly layers = new Layers();
  private tile?: HTMLCanvasElement;

  way(st: Curve, key: string): Way {
    return slantWay(st, key);
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    const wide = Math.max(width * 0.55, 1.2 * px);
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    way.trace(ctx);
    ctx.globalAlpha = Math.min(alpha * 2, 1);
    ctx.strokeStyle = "#02100b";
    ctx.lineWidth = wide + 3 * px;
    ctx.stroke();
    ctx.globalAlpha = Math.min(alpha * 1.9, 1);
    ctx.strokeStyle = mix(COPPER, "#04150f", 0.3);
    ctx.lineWidth = wide;
    ctx.stroke();
    if (warm > 0 || open) {
      ctx.globalAlpha = open ? 0.9 : warm * 0.85;
      ctx.strokeStyle = to;
      ctx.stroke();
    }
    ctx.lineCap = "round";
    // Where the trace meets the chip.
    const end = way.at(1);
    ctx.globalAlpha = open ? 1 : Math.min(alpha * 2.2, 1);
    ctx.fillStyle = open ? to : COPPER;
    ctx.beginPath();
    ctx.arc(end.x, end.y, Math.max(wide * 0.8, 2.2 * px), 0, TURN);
    ctx.fill();
    if (!open || still) return;
    ctx.globalCompositeOperation = "lighter";
    const step = (9 * px) / Math.max(way.long, 40);
    for (const v of signals(way, now, 0.2, 150)) {
      // A packet: four bits, in steps, as a clock moves them.
      for (let bit = 0; bit < 4; bit++) {
        const t = Math.floor((v - bit * step) / step) * step;
        if (t < 0) continue;
        const at = way.at(t);
        const half = (bit === 0 ? 3.6 : 2.8) * px;
        ctx.globalAlpha = bit === 0 ? 1 : 0.75 - bit * 0.14;
        ctx.fillStyle = bit === 0 ? "#ffffff" : mix(to, "#ffffff", 0.35);
        ctx.fillRect(at.x - half, at.y - half, half * 2, half * 2);
      }
    }
    ctx.globalCompositeOperation = "source-over";
  }

  body(b: Body): string {
    const { ctx, p, r, kind, main, uses, color, lit, active, spin, px } = b;
    const alpha = b.alpha * (0.35 + 0.65 * lit);
    const half = r * 0.84;
    const pins = main ? 9 : kind === "agent" ? 7 : Math.max(marksOfUses(uses), 1);
    ctx.globalAlpha = alpha;
    // Legs on the two sides: one for the first call, one more for every doubling.
    if (lit > 0.5) {
      ctx.fillStyle = mix("#d9c9a6", "#04150f", 0.25);
      const gap = (half * 2) / (pins + 1);
      const thick = Math.min(gap * 0.5, 3 * px);
      for (let i = 1; i <= pins; i++) {
        const y = p.y - half + gap * i - thick / 2;
        ctx.fillRect(p.x - half - 4.5 * px, y, 4.5 * px, thick);
        ctx.fillRect(p.x + half, y, 4.5 * px, thick);
      }
    }
    const box = () => {
      ctx.beginPath();
      ctx.roundRect(p.x - half, p.y - half, half * 2, half * 2, Math.min(half * 0.22, 6 * px));
    };
    const face = ctx.createLinearGradient(p.x, p.y - half, p.x, p.y + half);
    face.addColorStop(0, mix(color, "#0b1613", active ? 0.62 : 0.82));
    face.addColorStop(1, mix(color, "#060c0a", 0.93));
    ctx.fillStyle = face;
    box();
    ctx.fill();
    ctx.strokeStyle = active ? mix(color, "#ffffff", 0.35) : mix(color, "#04150f", 0.35);
    ctx.lineWidth = (kind === "agent" ? 2 : 1.4) * px;
    if (lit < 0.5) ctx.setLineDash([3 * px, 4 * px]);
    ctx.stroke();
    ctx.setLineDash([]);
    if (lit > 0.5 && half > 7 * px) {
      // The lamp.
      const at = { x: p.x + half - 5 * px, y: p.y - half + 5 * px };
      const on = active && Math.floor(spin / 260) % 2 === 0;
      if (active) light(ctx, at, 12 * px, color, on ? 0.95 : 0.35);
      ctx.fillStyle = active ? (on ? "#ffffff" : color) : mix(color, "#04150f", 0.75);
      ctx.beginPath();
      ctx.arc(at.x, at.y, 2 * px, 0, TURN);
      ctx.fill();
    }
    return active ? mix(color, "#ffffff", 0.55) : mix(color, "#04150f", 0.1);
  }

  under({ ctx, size, view, drops, now: _, tones }: Scene): void {
    const ground = this.layers.once("ground", size, 1280, "board", ({ ctx: g, cv }) => {
      const { width: w, height: h } = cv;
      g.fillStyle = tones.bg;
      g.fillRect(0, 0, w, h);
      light(g, { x: w * 0.42, y: h * 0.36 }, w * 0.62, "#0f5a41", 0.62);
      light(g, { x: w * 0.96, y: h * 0.95 }, w * 0.4, "#0b4a55", 0.45);
    });
    const layer = this.layers.get("scene", size, 2560);
    if (!ground || !layer) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const scale = cv.width / size.w;
    // The board belongs to the graph: it moves and grows with it. Beyond a doubling
    // the pattern starts again, so that its lines never get thick or vanish.
    this.tile ??= board();
    const pattern = s.createPattern(this.tile, "repeat");
    if (pattern && typeof DOMMatrix !== "undefined") {
      const k = view.k * 2 ** Math.round(-Math.log2(view.k)) * 0.8 * scale;
      pattern.setTransform(
        new DOMMatrix([k, 0, 0, k, (size.w / 2 + view.x) * scale, (size.h / 2 + view.y) * scale]),
      );
      s.fillStyle = pattern;
      s.fillRect(0, 0, cv.width, cv.height);
    }
    // A chip that works lights the board around it.
    s.globalCompositeOperation = "lighter";
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 130 * scale, drop.color, 0.26);
    s.globalCompositeOperation = "source-over";
    putUnder(ctx, cv);
  }
}

/** A piece of the board that fits to itself on all sides. */
function board(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = TILE;
  cv.height = TILE;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.fillStyle = "rgba(140, 220, 190, 0.1)";
  for (let x = 10; x < TILE; x += 20)
    for (let y = 10; y < TILE; y += 20) ctx.fillRect(x - 0.6, y - 0.6, 1.2, 1.2);
  const everywhere = (paint: () => void) => {
    for (const dx of [-TILE, 0, TILE])
      for (const dy of [-TILE, 0, TILE]) {
        ctx.save();
        ctx.translate(dx, dy);
        paint();
        ctx.restore();
      }
  };
  const snap = (v: number) => Math.round(v / 20) * 20;
  for (let i = 0; i < 20; i++) {
    const at: Point = { x: snap(dice(i, 1) * TILE), y: snap(dice(i, 2) * TILE) };
    const points = [at];
    let turn = Math.floor(dice(i, 3) * 8);
    for (let n = 0; n < 4; n++) {
      const last = points.at(-1) as Point;
      const far = snap(40 + dice(i, 4, n) * 120);
      const angle = (turn / 8) * TURN;
      points.push({
        x: last.x + Math.round(Math.cos(angle)) * far,
        y: last.y + Math.round(Math.sin(angle)) * far,
      });
      turn += dice(i, 5, n) > 0.5 ? 1 : -1;
    }
    everywhere(() => {
      for (let lane = 0; lane < 1 + Math.floor(dice(i, 6) * 3); lane++) {
        ctx.strokeStyle = "rgba(96, 190, 150, 0.13)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        for (const p of points) ctx.lineTo(p.x + lane * 7, p.y + lane * 7);
        ctx.stroke();
        for (const p of [points[0] as Point, points.at(-1) as Point]) {
          ctx.beginPath();
          ctx.arc(p.x + lane * 7, p.y + lane * 7, 3.4, 0, TURN);
          ctx.stroke();
        }
      }
    });
  }
  return cv;
}
