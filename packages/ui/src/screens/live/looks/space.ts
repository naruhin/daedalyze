/**
 * Space: the main agent is the star, everything else a planet lit by it. Satellites count
 * the calls. A planet turns its satellites only while it works; a running call is a stream
 * of light from the star to the planet, and a link without a call is a thin still line.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  blend,
  dice,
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
} from "./look.ts";

const TILT = -0.38;
/** Stars that are near enough to sparkle. */
const STARS = 420;
const STAR_COLORS = ["#ffffff", "#ffffff", "#cfdcff", "#9dbbff", "#8ff0ff", "#ffd9a8", "#ffb3d9"];

export class Space implements Look {
  readonly room = 1;
  readonly own = {
    bg: "#05060f",
    fg: "#eef1ff",
    fg2: "#c3cbe8",
    muted: "#8b95ba",
    dark: true,
  };
  private readonly layers = new Layers();
  private clouds?: HTMLCanvasElement;

  link({ ctx, way, from, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    ctx.strokeStyle = blend(ctx, way, from, to);
    ctx.globalAlpha = Math.min(alpha + warm * 0.6, 1);
    ctx.lineWidth = Math.max(width * (open ? 0.6 : 0.35), px * 0.8);
    ctx.stroke();
    if (!open) return;
    ctx.globalAlpha = 0.28;
    ctx.lineWidth = width + 7 * px;
    ctx.stroke();
    if (still) return;
    ctx.globalCompositeOperation = "lighter";
    const tail = Math.min(46 / Math.max(way.long, 1), 0.5) * px;
    for (const v of signals(way, now, 0.22, 90)) {
      const head = way.at(v);
      const end = way.at(Math.max(v - tail, 0));
      const g = ctx.createLinearGradient(end.x, end.y, head.x, head.y);
      g.addColorStop(0, rgba(to, 0));
      g.addColorStop(1, mix(to, "#ffffff", 0.6));
      ctx.globalAlpha = Math.min(Math.sin(v * Math.PI) * 3, 1);
      ctx.strokeStyle = g;
      ctx.lineWidth = 2.6 * px;
      ctx.beginPath();
      ctx.moveTo(end.x, end.y);
      ctx.lineTo(head.x, head.y);
      ctx.stroke();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  body(b: Body): string {
    const { ctx, p, r, key, kind, main, uses, color, lit, active, spin, px } = b;
    const alpha = b.alpha * (0.3 + 0.7 * lit);
    if (main) {
      this.star(b);
      return "#2a1b4d";
    }
    const far = Math.hypot(b.sun.x - p.x, b.sun.y - p.y) || 1;
    const sun = { x: (b.sun.x - p.x) / far, y: (b.sun.y - p.y) / far };
    const belt = kind === "mcpServer" && lit > 0.5;
    ctx.globalAlpha = alpha;
    if (belt) this.belt(b, Math.PI, TURN);
    const ball = ctx.createRadialGradient(
      p.x + sun.x * r * 0.55,
      p.y + sun.y * r * 0.55,
      r * 0.05,
      p.x,
      p.y,
      r * 1.08,
    );
    ball.addColorStop(0, mix(color, "#ffffff", 0.55));
    ball.addColorStop(0.42, mix(color, "#0a0c1c", 0.3));
    ball.addColorStop(1, mix(color, "#03040a", 0.86));
    ctx.fillStyle = ball;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TURN);
    ctx.fill();
    if (kind === "tool" && lit > 0.5) this.craters(b);
    // The air on the side of the star; all around while it works.
    const day = Math.atan2(sun.y, sun.x);
    ctx.strokeStyle = mix(color, "#ffffff", active ? 0.5 : 0.2);
    ctx.lineWidth = (active ? 2.2 : 1.3) * px;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, active ? 0 : day - 1.35, active ? TURN : day + 1.35);
    ctx.stroke();
    ctx.globalAlpha = alpha;
    if (belt) this.belt(b, 0, Math.PI);
    if (kind !== "agent") this.satellites(ctx, p, r, key, marksOfUses(uses), color, spin, px);
    return "rgba(255, 255, 255, 0.92)";
  }

  private star({ ctx, p, r, color, alpha, active, spin, px }: Body): void {
    ctx.globalAlpha = alpha;
    ctx.globalCompositeOperation = "lighter";
    light(ctx, p, r * (active ? 4.6 : 3), color, active ? 0.5 : 0.28);
    if (active) {
      // Flames only while it works.
      ctx.strokeStyle = mix(color, "#ffffff", 0.35);
      for (let i = 0; i < 18; i++) {
        const turn = (i / 18) * TURN + spin / 9000;
        const tall = r * (0.14 + 0.2 * (0.5 + 0.5 * Math.sin(spin / 380 + i * 2.4)));
        ctx.globalAlpha = alpha * 0.4;
        ctx.lineWidth = 2.2 * px;
        ctx.beginPath();
        ctx.moveTo(p.x + Math.cos(turn) * (r + 12 * px), p.y + Math.sin(turn) * (r + 12 * px));
        ctx.lineTo(
          p.x + Math.cos(turn) * (r + 12 * px + tall),
          p.y + Math.sin(turn) * (r + 12 * px + tall),
        );
        ctx.stroke();
      }
    }
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = alpha;
    const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(0.5, mix(color, "#ffffff", 0.72));
    g.addColorStop(0.86, mix(color, "#ffffff", 0.2));
    g.addColorStop(1, color);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TURN);
    ctx.fill();
  }

  /** Half of the belt of a server: one half goes behind the planet, the other before it. */
  private belt({ ctx, p, r, color, px }: Body, from: number, to: number): void {
    for (const [far, wide, tone] of [
      [1.62, 0.2, 0.25],
      [1.95, 0.1, 0.5],
    ] as const) {
      ctx.strokeStyle = rgba(mix(color, "#ffffff", tone), 0.75);
      ctx.lineWidth = Math.max(r * wide, px);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r * far, r * far * 0.27, TILT, from, to);
      ctx.stroke();
    }
  }

  private craters({ ctx, p, r, key }: Body): void {
    ctx.fillStyle = "rgba(8, 10, 22, 0.26)";
    for (let i = 0; i < 5; i++) {
      const turn = hash01(`${key}c${i}`) * TURN;
      const d = r * (0.35 + 0.42 * hash01(`${key}d${i}`));
      ctx.beginPath();
      ctx.arc(
        p.x + Math.cos(turn) * d,
        p.y + Math.sin(turn) * d,
        r * (0.08 + 0.11 * hash01(`${key}r${i}`)),
        0,
        TURN,
      );
      ctx.fill();
    }
  }

  private satellites(
    ctx: CanvasRenderingContext2D,
    p: Point,
    r: number,
    key: string,
    count: number,
    color: string,
    spin: number,
    px: number,
  ): void {
    const alpha = ctx.globalAlpha;
    ctx.fillStyle = mix(color, "#ffffff", 0.5);
    for (let i = 0; i < count; i++) {
      const orbit = i % 3;
      const d = r + (7 + orbit * 4) * px;
      const lean = hash01(`${key}#lean${orbit}`) * Math.PI;
      const turn =
        hash01(`${key}#${i}`) * 0.6 +
        (Math.floor(i / 3) / 3 + orbit / 9) * TURN +
        spin / (700 + orbit * 260);
      const [x, y] = [Math.cos(turn) * d, Math.sin(turn) * d * 0.5];
      const at = {
        x: x * Math.cos(lean) - y * Math.sin(lean),
        y: x * Math.sin(lean) + y * Math.cos(lean),
      };
      // Behind the planet.
      if (Math.sin(turn) < 0 && Math.hypot(at.x, at.y) < r) continue;
      ctx.globalAlpha = alpha * (Math.sin(turn) < 0 ? 0.45 : 0.95);
      ctx.beginPath();
      ctx.arc(p.x + at.x, p.y + at.y, 1.7 * px, 0, TURN);
      ctx.fill();
    }
    ctx.globalAlpha = alpha;
  }

  under({ ctx, size, view, main, now, busy }: Scene): void {
    const ground = this.layers.once("ground", size, 2560, "sky", ({ ctx: g, cv }) => {
      this.clouds ??= nebula();
      sky(g, cv.width, cv.height, this.clouds);
    });
    const layer = this.layers.get("scene", size, 2560);
    if (!ground || !layer) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    // Nearer stars: they sparkle while the session works, and keep their light when it waits.
    s.globalCompositeOperation = "lighter";
    for (let i = 0; i < STARS; i++) {
      const depth = 0.02 + dice(i, 3) ** 2 * 0.14;
      const x = wrap(dice(i, 1) * w + view.x * scale * depth, w);
      const y = wrap(dice(i, 2) * h + view.y * scale * depth, h);
      const big = dice(i, 4) ** 7;
      const wave = Math.sin(now / (260 + dice(i, 5) * 900) + i * 2.4);
      const beat = 0.55 + 0.45 * wave * Math.abs(wave);
      const color = STAR_COLORS[Math.floor(dice(i, 7) * STAR_COLORS.length)] ?? "#ffffff";
      star(s, x, y, (0.55 + big * 2.3) * scale, color, (0.5 + 0.5 * dice(i, 6)) * beat);
    }
    s.globalCompositeOperation = "source-over";
    s.globalAlpha = 1;
    // Orbits around the main agent; they turn while the session works.
    s.lineWidth = scale;
    s.strokeStyle = "#8ea2e8";
    s.setLineDash([2 * scale, 9 * scale]);
    for (let i = 1; i <= 6; i++) {
      s.globalAlpha = 0.17 + 0.1 * busy;
      s.lineDashOffset = ((i % 2 ? -1 : 1) * now * 0.006 * scale) / i;
      s.beginPath();
      s.ellipse(
        main.x * scale,
        main.y * scale,
        i * 125 * view.k * 1.45 * scale,
        i * 125 * view.k * scale,
        0,
        0,
        TURN,
      );
      s.stroke();
    }
    s.setLineDash([]);
    putUnder(ctx, cv);
  }
}

const wrap = (v: number, by: number) => ((v % by) + by) % by;

/** A star: the larger ones have a halo and rays. */
function star(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  r: number,
  color: string,
  alpha: number,
): void {
  ctx.globalAlpha = alpha;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TURN);
  ctx.fill();
  if (r < 1.5) return;
  light(ctx, { x, y }, r * 7, color, 0.5, 0.16);
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(x, y, r * 0.7, 0, TURN);
  ctx.fill();
  if (r < 2.4) return;
  for (const [far, wide] of [
    [r * 13 * (0.5 + 0.5 * alpha), r * 0.24],
    [r * 6, r * 0.5],
  ] as const) {
    ctx.globalAlpha = alpha * 0.65;
    ctx.beginPath();
    for (let i = 0; i < 8; i++) {
      const turn = (i / 8) * TURN;
      const d = i % 2 ? wide : far;
      ctx.lineTo(x + Math.cos(turn) * d, y + Math.sin(turn) * d);
    }
    ctx.fill();
  }
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Soft noise from 0 to 1, in several sizes on top of each other. */
function noise(x: number, y: number, sizes: number): number {
  let [sum, part, all] = [0, 1, 0];
  for (let n = 0; n < sizes; n++) {
    const [ix, iy] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [smooth(x - ix), smooth(y - iy)];
    const top = dice(ix, iy, n) * (1 - fx) + dice(ix + 1, iy, n) * fx;
    const low = dice(ix, iy + 1, n) * (1 - fx) + dice(ix + 1, iy + 1, n) * fx;
    sum += (top * (1 - fy) + low * fy) * part;
    all += part;
    part *= 0.52;
    x *= 2.03;
    y *= 2.03;
  }
  return sum / all;
}

const CLOUDS = { w: 640, h: 300 };

/**
 * Clouds of gas, point by point: blue and violet with bright veins and black gaps, along
 * a band from the lower left to the upper right. Painted once and then only stretched.
 */
function nebula(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = CLOUDS.w;
  cv.height = CLOUDS.h;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  const picture = ctx.createImageData(CLOUDS.w, CLOUDS.h);
  const step = (v: number, from: number, to: number) =>
    smooth(Math.min(Math.max((v - from) / (to - from), 0), 1));
  for (let py = 0; py < CLOUDS.h; py++)
    for (let px = 0; px < CLOUDS.w; px++) {
      const [x, y] = [px / 78, py / 78];
      const [u, v] = [px / CLOUDS.w, py / CLOUDS.h];
      // The noise is bent by another one: that makes threads and swirls out of spots.
      const bend = noise(x + 7, y + 3, 3);
      const cloud = noise(x + bend * 2.6, y + bend * 1.9, 5);
      const other = noise(x * 0.8 - bend * 1.7 + 31, y * 0.8 + 17, 4);
      const vein = 1 - Math.abs(noise(x * 1.5 + bend * 2.2 + 50, y * 1.5 + 9, 4) - 0.5) * 9;
      const off = v - (0.88 - 0.74 * u + (bend - 0.5) * 0.24);
      const band = Math.exp(-(off * off) / 0.05);
      const gas = step(cloud, 0.36, 0.74) * (0.2 + 0.95 * band);
      const violet = step(other, 0.42, 0.72) * (0.25 + 0.85 * band);
      const hot = Math.max(vein, 0) ** 3 * step(cloud, 0.42, 0.66) * band;
      const core = Math.exp(-(off * off) / 0.007) * step(cloud, 0.45, 0.75);
      const dust = 1 - 0.85 * step(noise(x * 2.1 + 80, y * 2.1 - bend * 2, 4), 0.52, 0.7) * band;
      const at = (py * CLOUDS.w + px) * 4;
      picture.data[at] = (3 + 26 * gas + 138 * violet + 120 * hot + 150 * core) * dust;
      picture.data[at + 1] = (4 + 74 * gas + 24 * violet + 150 * hot + 96 * core) * dust;
      picture.data[at + 2] = (12 + 178 * gas + 168 * violet + 190 * hot + 150 * core) * dust;
      picture.data[at + 3] = 255;
    }
  ctx.putImageData(picture, 0, 0);
  return cv;
}

/** The far sky: the clouds, a galaxy, and stars that are too far to sparkle. */
function sky(ctx: CanvasRenderingContext2D, w: number, h: number, clouds: HTMLCanvasElement): void {
  ctx.fillStyle = "#02030a";
  ctx.fillRect(0, 0, w, h);
  const k = Math.max(w / CLOUDS.w, h / CLOUDS.h);
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(clouds, 0, h - CLOUDS.h * k, CLOUDS.w * k, CLOUDS.h * k);
  // Behind the graph the sky is quiet, so that its words can be read.
  const quiet = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w * 0.36);
  quiet.addColorStop(0, "rgba(2, 3, 10, 0.7)");
  quiet.addColorStop(0.6, "rgba(2, 3, 10, 0.46)");
  quiet.addColorStop(1, "rgba(2, 3, 10, 0)");
  ctx.fillStyle = quiet;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = "lighter";
  galaxy(ctx, { x: w * 0.12, y: h * 0.2 }, h * 0.15);
  const unit = w / 1600;
  for (let i = 0; i < 3800; i++) {
    const t = dice(i, 32);
    const near = dice(i, 31) < 0.62;
    const off = (dice(i, 33) + dice(i, 34) + dice(i, 38) - 1.5) * 0.42;
    const y = near ? 0.88 - 0.74 * t + off : dice(i, 33);
    const bright = dice(i, 35) ** 4;
    ctx.globalAlpha = 0.2 + 0.8 * bright;
    ctx.fillStyle = STAR_COLORS[Math.floor(dice(i, 36) * STAR_COLORS.length)] ?? "#ffffff";
    const r = (0.45 + bright * 0.75) * unit;
    ctx.fillRect(t * w, y * h, r * 1.7, r * 1.7);
  }
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
}

/** A small galaxy with two arms, seen from the side. */
function galaxy(ctx: CanvasRenderingContext2D, p: Point, r: number): void {
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(-0.5);
  ctx.scale(1, 0.42);
  light(ctx, { x: 0, y: 0 }, r * 1.2, "#7c8cff", 0.34);
  light(ctx, { x: 0, y: 0 }, r * 0.34, "#fff0d8", 0.95, 0.5);
  for (let i = 0; i < 900; i++) {
    const far = dice(i, 41) ** 0.7;
    const turn = far * 5.2 + (i % 2 ? Math.PI : 0) + (dice(i, 42) - 0.5) * 0.9;
    const d = far * r;
    ctx.globalAlpha = (1 - far) * 0.85 + 0.08;
    ctx.fillStyle = far < 0.3 ? "#ffe9c9" : dice(i, 43) > 0.8 ? "#ff9ad5" : "#a9bcff";
    const s = (0.5 + dice(i, 44)) * (r / 110);
    ctx.fillRect(Math.cos(turn) * d, Math.sin(turn) * d, s, s * 1.6);
  }
  ctx.restore();
}
