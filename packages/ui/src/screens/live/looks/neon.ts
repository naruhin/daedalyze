/**
 * Neon: signs over a night road. A sign glows while its component works and is switched
 * off otherwise; its shape is its kind. A running call is an electric arc to the sign; a
 * link without a call is a dark wire. The road moves while the session works.
 */

import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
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

const HORIZON = 0.74;
/** Corners and the turn of the first one, by kind; others are round. */
const SIGN: Record<string, [number, number]> = {
  agent: [6, 0],
  mcpServer: [4, Math.PI / 4],
  skill: [4, 0],
  command: [4, 0],
  hook: [5, 0],
  tool: [8, Math.PI / 8],
};

export class Neon implements Look {
  readonly room = HORIZON + 0.05;
  readonly own = {
    bg: "#0c0420",
    fg: "#fdf3ff",
    fg2: "#d9c6f2",
    muted: "#a58cc9",
    dark: true,
  };
  private readonly layers = new Layers();

  link({ ctx, way, key, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    // The wire.
    ctx.strokeStyle = mix(to, "#1a0b38", 0.45);
    ctx.globalAlpha = Math.min(alpha * 1.3, 1);
    ctx.lineWidth = Math.max(width * 0.4, px);
    ctx.stroke();
    if (warm > 0) {
      ctx.strokeStyle = to;
      ctx.globalAlpha = warm * 0.8;
      ctx.stroke();
    }
    if (!open) return;
    ctx.globalCompositeOperation = "lighter";
    ctx.strokeStyle = to;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = width + 11 * px;
    ctx.stroke();
    ctx.globalAlpha = 0.9;
    ctx.lineWidth = 1.6 * px;
    if (still) ctx.stroke();
    else {
      const tick = Math.floor(now / 55);
      const seed = hash01(key) * 100;
      const steps = Math.min(Math.max(Math.round(way.long / (13 * px)), 4), 60);
      for (let arc = 0; arc < 2; arc++) {
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const at = way.at(t);
          const wide = Math.sin(t * Math.PI) * (arc === 0 ? 11 : 6) * px;
          const x = at.x + (dice(i, tick + arc * 7, seed) - 0.5) * wide * 2;
          const y = at.y + (dice(i, tick + arc * 7, seed + 9) - 0.5) * wide * 2;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = arc === 0 ? to : mix(to, "#ffffff", 0.8);
        ctx.globalAlpha = arc === 0 ? 0.75 : 0.95;
        ctx.lineWidth = (arc === 0 ? 2.2 : 1.2) * px;
        ctx.stroke();
      }
      // The charge shows which way it goes.
      for (const v of signals(way, now, 0.3, 170)) {
        const at = way.at(v);
        light(ctx, at, 11 * px, mix(to, "#ffffff", 0.6), Math.min(Math.sin(v * Math.PI) * 3, 1));
      }
    }
    ctx.globalCompositeOperation = "source-over";
  }

  body(b: Body): string {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px } = b;
    const seen = alpha * (0.35 + 0.65 * lit);
    const shape = (far: number) => {
      const [corners, turn] = SIGN[kind] ?? [0, 0];
      ctx.beginPath();
      if (corners === 0) ctx.arc(p.x, p.y, far, 0, TURN);
      else
        for (let i = 0; i <= corners; i++) {
          const at = turn - Math.PI / 2 + (i / corners) * TURN;
          ctx.lineTo(p.x + Math.cos(at) * far * 1.1, p.y + Math.sin(at) * far * 1.1);
        }
      ctx.closePath();
    };
    // The board of the sign.
    const board = ctx.createLinearGradient(p.x, p.y - r, p.x, p.y + r);
    board.addColorStop(0, mix(color, "#0c0420", active ? 0.6 : 0.8));
    board.addColorStop(1, mix(color, "#0c0420", 0.93));
    ctx.globalAlpha = seen;
    ctx.fillStyle = board;
    shape(r);
    ctx.fill();
    // The tube: a switched off one is only dark glass.
    const dark = mix(color, "#1a0b38", 0.35);
    ctx.lineJoin = "round";
    if (active || main) {
      const buzz = active && dice(Math.floor(spin / 70), hash01(key) * 50) < 0.04 ? 0.55 : 1;
      const power = (active ? 1 : 0.35) * buzz;
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = color;
      for (const [wide, much] of [
        [13, 0.14],
        [7, 0.3],
      ] as const) {
        ctx.globalAlpha = seen * much * power;
        ctx.lineWidth = wide * px;
        ctx.stroke();
      }
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = seen;
      ctx.strokeStyle = mix(color, "#ffffff", 0.75 * power);
    } else {
      ctx.globalAlpha = seen;
      ctx.strokeStyle = lit > 0.5 ? dark : mix(color, "#1a0b38", 0.6);
      if (lit < 0.5) ctx.setLineDash([3 * px, 4 * px]);
    }
    ctx.lineWidth = (kind === "agent" ? 2.4 : 1.8) * px;
    ctx.stroke();
    ctx.setLineDash([]);
    // Bulbs count the calls; they run round while it works.
    const count = kind === "agent" ? 0 : marksOfUses(uses);
    ctx.fillStyle = active ? mix(color, "#ffffff", 0.7) : dark;
    for (let i = 0; i < count; i++) {
      const at = -Math.PI / 2 + (i - (count - 1) / 2) * 0.36 + spin / 900;
      ctx.beginPath();
      ctx.arc(
        p.x + Math.cos(at) * (r * 1.1 + 8 * px),
        p.y + Math.sin(at) * (r * 1.1 + 8 * px),
        1.8 * px,
        0,
        TURN,
      );
      ctx.fill();
    }
    return active || main ? mix(color, "#ffffff", 0.75) : mix(color, "#1a0b38", 0.15);
  }

  under({ ctx, size, view, drops, now, busy }: Scene): void {
    const ground = this.layers.once("ground", size, 2560, "night", ({ ctx: g, cv }) =>
      night(g, cv.width, cv.height),
    );
    const layer = this.layers.get("scene", size, 2560);
    if (!ground || !layer) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    const far = h * HORIZON;
    const depth = h - far;
    s.save();
    s.beginPath();
    s.rect(0, far, w, depth);
    s.clip();
    // The road: lines to the vanishing point, and lines that come nearer.
    const middle = w / 2 + view.x * scale * 0.04;
    s.lineWidth = 1.3 * scale;
    s.strokeStyle = "#ff4fd8";
    for (let i = -26; i <= 26; i++) {
      s.globalAlpha = 0.34 + 0.2 * busy;
      s.beginPath();
      s.moveTo(middle + i * w * 0.012, far);
      s.lineTo(middle + i * w * 0.115, h);
      s.stroke();
    }
    for (let i = 0; i < 13; i++) {
      const t = (i + ((now / 900) % 1)) / 13;
      const y = far + depth * t ** 2.3;
      s.globalAlpha = Math.min(t * 2.4, 1) * (0.36 + 0.4 * busy);
      s.lineWidth = (0.6 + t * 1.8) * scale;
      s.beginPath();
      s.moveTo(0, y);
      s.lineTo(w, y);
      s.stroke();
    }
    // A sign that is on shines on the road.
    s.globalCompositeOperation = "lighter";
    for (const drop of drops) {
      s.save();
      s.translate(drop.x * scale, far + depth * 0.45);
      s.scale(1, 0.34);
      light(s, { x: 0, y: 0 }, depth * 1.25, drop.color, 0.6);
      s.restore();
    }
    s.restore();
    s.globalCompositeOperation = "source-over";
    s.globalAlpha = 1;
    // Mist over the horizon.
    const mist = s.createLinearGradient(0, far - depth * 0.12, 0, far + depth * 0.35);
    mist.addColorStop(0, rgba("#ff6ad5", 0));
    mist.addColorStop(0.35, rgba("#ff6ad5", 0.32));
    mist.addColorStop(1, rgba("#7b2ff7", 0));
    s.fillStyle = mist;
    s.fillRect(0, far - depth * 0.12, w, depth * 0.47);
    putUnder(ctx, cv);
  }
}

/** The sky, the low sun with its stripes and the hills: painted once. */
function night(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const far = h * HORIZON;
  const sky = ctx.createLinearGradient(0, 0, 0, far);
  sky.addColorStop(0, "#07021a");
  sky.addColorStop(0.55, "#180736");
  sky.addColorStop(1, "#3d0d57");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, far);
  ctx.fillStyle = "#0a0320";
  ctx.fillRect(0, far, w, h - far);
  for (let i = 0; i < 260; i++) {
    ctx.globalAlpha = 0.1 + 0.4 * dice(i, 1) ** 2;
    ctx.fillStyle = "#f4dcff";
    const r = (0.6 + dice(i, 2)) * (w / 1600);
    ctx.fillRect(dice(i, 3) * w, dice(i, 4) * far * 0.8, r, r);
  }
  const r = h * 0.3;
  const sun = { x: w / 2, y: far - r * 0.3 };
  ctx.globalAlpha = 1;
  light(ctx, sun, r * 2.4, "#ff3fa4", 0.3);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, w, far);
  ctx.clip();
  const disc = ctx.createLinearGradient(0, sun.y - r, 0, sun.y + r * 0.4);
  disc.addColorStop(0, "#ffb14e");
  disc.addColorStop(0.55, "#ff4f8b");
  disc.addColorStop(1, "#9b2bd8");
  ctx.globalAlpha = 0.22;
  ctx.fillStyle = disc;
  // Stripes are left out, wider towards the horizon.
  for (let y = -r; y < r * 0.4; ) {
    const cut = y < -r * 0.35 ? 0 : (0.012 + (y / r + 0.35) * 0.05) * r * 1.4;
    const tall = r * 0.085;
    const half = Math.sqrt(Math.max(r * r - y * y, 0));
    const low = Math.sqrt(Math.max(r * r - (y + tall) ** 2, 0));
    ctx.beginPath();
    ctx.moveTo(sun.x - half, sun.y + y);
    ctx.lineTo(sun.x + half, sun.y + y);
    ctx.lineTo(sun.x + low, sun.y + y + tall);
    ctx.lineTo(sun.x - low, sun.y + y + tall);
    ctx.fill();
    y += tall + cut;
  }
  ctx.restore();
  // Hills on both sides, open in the middle.
  for (const [seed, tall, color] of [
    [1, 0.15, "#7b2ff7"],
    [2, 0.085, "#22d3ee"],
  ] as const) {
    ctx.beginPath();
    ctx.moveTo(0, far);
    for (let i = 0; i <= 44; i++) {
      const t = i / 44;
      const side = Math.min(Math.abs(t - 0.5) * 2.6, 1) ** 1.6;
      ctx.lineTo(t * w, far - h * tall * side * (0.35 + 0.65 * dice(i, seed, 5)));
    }
    ctx.lineTo(w, far);
    ctx.closePath();
    ctx.globalAlpha = 1;
    ctx.fillStyle = "#0d0425";
    ctx.fill();
    ctx.globalAlpha = 0.55;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4 * (w / 1600);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}
