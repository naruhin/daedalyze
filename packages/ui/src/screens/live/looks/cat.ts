/**
 * Cat: a joke with a rule. Every component is a cat; one that works spins around itself and
 * sings (`sound.ts`), the others sit. A call rolls its syllables along a thread of yarn; a
 * thread without a call only lies there. The dance floor is lit under those who dance.
 * A cat is made of balls in space, turned and painted once for every angle.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  type Curve,
  curveWay,
  dice,
  Layers,
  type Link,
  type Look,
  light,
  mix,
  putUnder,
  rgba,
  type Scene,
  signals,
  TURN,
  type Way,
} from "./look.ts";

/** What it sings, a syllable a beat; one turn is one line of the song. */
export const SONG = ["U", "I", "I", "A"] as const;
export const BEAT_MS = 200;
const TURN_MS = SONG.length * BEAT_MS;
const ANGLES = 16;
/** Pixels of a painted cat, and how many times its size the picture is. */
const SIZE = 192;
const WIDE = 2.9;

const COATS: readonly { fur: string; mark: string; belly: string }[] = [
  { fur: "#9aa0a8", mark: "#5d636c", belly: "#f3f1ec" },
  { fur: "#f0a24a", mark: "#c8702a", belly: "#fff1dc" },
  { fur: "#4a4653", mark: "#2f2c38", belly: "#8d8798" },
  { fur: "#f5efe4", mark: "#d9a066", belly: "#ffffff" },
  { fur: "#c9a27c", mark: "#6e4d3a", belly: "#f6e7d3" },
];
const LINE = "#2a1f38";

interface Ball {
  x: number;
  y: number;
  z: number;
  r: number;
  color: string;
}
type Corner = readonly [number, number, number];
interface Flap {
  at: readonly [Corner, Corner, Corner];
  color: string;
}

/** What a kind wears: balls and flaps on its head, and nothing for a tool. */
function hat(kind: string, main: boolean, color: string): { balls: Ball[]; flaps: Flap[] } {
  const ring = (y: number, r: number, size: number, count: number): Ball[] =>
    Array.from({ length: count }, (_, i) => {
      const a = (i / count) * TURN;
      return { x: Math.cos(a) * r, y, z: 0.1 + Math.sin(a) * r, r: size, color };
    });
  const cone = (y: number, r: number, tall: number): Ball[] =>
    Array.from({ length: 7 }, (_, i) => ({
      x: 0,
      y: y + (i / 6) * tall,
      z: 0.1,
      r: r * (1 - i / 7.5),
      color: i % 2 ? mix(color, "#ffffff", 0.45) : color,
    }));
  if (main) {
    const gold = "#ffd24a";
    const points = ring(1.62, 0.2, 0.06, 6).map((b) => ({ ...b, color: "#ff6f91" }));
    return {
      balls: [...ring(1.48, 0.21, 0.08, 12).map((b) => ({ ...b, color: gold })), ...points],
      flaps: [],
    };
  }
  if (kind === "agent") {
    const top = { x: 0, y: 1.98, z: 0.1, r: 0.09, color: "#ffffff" };
    return { balls: [...cone(1.44, 0.22, 0.46), top], flaps: [] };
  }
  if (kind === "skill")
    return { balls: [...ring(1.44, 0.3, 0.07, 14), ...cone(1.5, 0.2, 0.56)], flaps: [] };
  if (kind === "mcpServer") {
    const rod = [0, 1, 2, 3].map((i) => ({
      x: 0,
      y: 1.5 + i * 0.1,
      z: 0.1,
      r: 0.035,
      color: LINE,
    }));
    return { balls: [...rod, { x: 0, y: 1.94, z: 0.1, r: 0.12, color }], flaps: [] };
  }
  if (kind === "hook" || kind === "command") {
    const side = (s: number): Flap => ({
      at: [
        [0, 1.5, 0.3],
        [s * 0.3, 1.66, 0.3],
        [s * 0.3, 1.36, 0.3],
      ],
      color,
    });
    const knot = { x: 0, y: 1.5, z: 0.32, r: 0.08, color: mix(color, "#ffffff", 0.3) };
    return { balls: [knot], flaps: [side(1), side(-1)] };
  }
  if (kind === "tool") return { balls: [], flaps: [] };
  return { balls: ring(1.46, 0.2, 0.11, 10), flaps: [] };
}

function catOf(kind: string, main: boolean, color: string, coat: number) {
  const { fur, mark, belly } = COATS[coat % COATS.length] as (typeof COATS)[number];
  const both = (b: Ball): Ball[] => [b, { ...b, x: -b.x }];
  const tail = Array.from({ length: 9 }, (_, i): Ball => {
    const t = i / 8;
    const at = { x: 0.12 + Math.sin(t * 2.2) * 0.42, y: 0.12 + t * t * 0.78, z: -0.42 - t * 0.12 };
    return { ...at, r: 0.1 - t * 0.02, color: i % 3 === 2 ? mark : fur };
  });
  const collar = Array.from({ length: 16 }, (_, i): Ball => {
    const a = (i / 16) * TURN;
    return { x: Math.cos(a) * 0.27, y: 0.83, z: 0.07 + Math.sin(a) * 0.27, r: 0.065, color };
  });
  const wear = hat(kind, main, color);
  const ear = (s: number, size: number, z: number, own: string): Flap => ({
    at: [
      [s * (0.33 - size * 0.03), 1.26, z],
      [s * (0.08 + size * 0.03), 1.4, z],
      [s * 0.31, 1.72 - size * 0.12, z - 0.02],
    ],
    color: own,
  });
  return {
    balls: [
      { x: 0, y: 0.4, z: 0, r: 0.43, color: fur },
      { x: 0, y: 0.62, z: 0.04, r: 0.34, color: fur },
      { x: 0, y: 0.48, z: 0.17, r: 0.31, color: belly },
      { x: 0, y: 1.12, z: 0.1, r: 0.37, color: fur },
      // Stripes on the back and on the head: they show that it turns.
      { x: 0, y: 0.62, z: -0.24, r: 0.17, color: mark },
      { x: 0, y: 0.32, z: -0.33, r: 0.17, color: mark },
      { x: 0, y: 1.24, z: -0.15, r: 0.17, color: mark },
      { x: 0, y: 1.42, z: 0.22, r: 0.08, color: mark },
      ...both({ x: 0.34, y: 0.4, z: -0.06, r: 0.15, color: mark }),
      ...both({ x: 0.17, y: 0.09, z: 0.34, r: 0.125, color: belly }),
      ...both({ x: 0.12, y: 1.0, z: 0.38, r: 0.12, color: belly }),
      { x: 0, y: 1.08, z: 0.49, r: 0.045, color: "#ff8fa3" },
      ...both({ x: 0.15, y: 1.19, z: 0.4, r: 0.085, color: "#1d1626" }),
      ...both({ x: 0.135, y: 1.225, z: 0.475, r: 0.03, color: "#ffffff" }),
      { x: 0, y: 0.78, z: 0.37, r: 0.075, color: "#ffd24a" },
      ...tail,
      ...collar,
      ...wear.balls,
    ],
    flaps: [
      ...[1, -1].map((s) => ear(s, 0, 0.1, fur)),
      ...[1, -1].map((s) => ear(s, 1, 0.13, "#ffb3c0")),
      ...wear.flaps,
    ],
  };
}

/** One cat at one angle: the lines first, then everything from the back to the front. */
function paint(kind: string, main: boolean, color: string, coat: number, angle: number) {
  const cv = document.createElement("canvas");
  cv.width = SIZE;
  cv.height = SIZE;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  const { balls, flaps } = catOf(kind, main, color, coat);
  const unit = SIZE / WIDE;
  const [cos, sin] = [Math.cos((angle / ANGLES) * TURN), Math.sin((angle / ANGLES) * TURN)];
  const seen = (x: number, y: number, z: number) => {
    const [tx, tz] = [x * cos + z * sin, z * cos - x * sin];
    return { x: SIZE / 2 + tx * unit, y: SIZE * 0.86 - (y * 0.97 - tz * 0.2) * unit, z: tz };
  };
  const shapes = [
    ...balls.map((b) => {
      const p = seen(b.x, b.y, b.z);
      const r = b.r * unit;
      const path = () => {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, TURN);
      };
      const fill = () => {
        const g = ctx.createRadialGradient(
          p.x - r * 0.4,
          p.y - r * 0.5,
          r * 0.1,
          p.x,
          p.y,
          r * 1.1,
        );
        g.addColorStop(0, mix(b.color, "#ffffff", 0.34));
        g.addColorStop(0.55, b.color);
        g.addColorStop(1, mix(b.color, LINE, 0.3));
        return g;
      };
      return { z: p.z + b.r, path, fill };
    }),
    ...flaps.map((f) => {
      const at = f.at.map(([x, y, z]) => seen(x, y, z));
      const path = () => {
        ctx.beginPath();
        for (const p of at) ctx.lineTo(p.x, p.y);
        ctx.closePath();
      };
      const far = at.reduce((sum, p) => sum + p.z, 0) / at.length;
      return { z: far + 0.1, path, fill: () => f.color };
    }),
  ].sort((a, b) => a.z - b.z);
  ctx.lineJoin = "round";
  ctx.strokeStyle = LINE;
  ctx.lineWidth = 5;
  for (const s of shapes) {
    s.path();
    ctx.stroke();
  }
  for (const s of shapes) {
    s.path();
    ctx.fillStyle = s.fill();
    ctx.fill();
  }
  return cv;
}

/** A syllable on a ball of its own colour. */
function syllable(ctx: CanvasRenderingContext2D, p: Point, r: number, i: number): void {
  const color = ["#ff5fa2", "#ffd24a", "#58d7ff", "#8dff7a"][i % SONG.length] as string;
  ctx.fillStyle = color;
  ctx.strokeStyle = LINE;
  ctx.lineWidth = r * 0.22;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TURN);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = LINE;
  ctx.font = `900 ${r * 1.45}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.fillText(SONG[i % SONG.length] as string, p.x, p.y + r * 0.52);
}

export class Cat implements Look {
  readonly room = 1;
  readonly own = {
    bg: "#1c1030",
    fg: "#fff7ff",
    fg2: "#dccdf0",
    muted: "#a594bd",
    dark: true,
  };
  private readonly layers = new Layers();
  private readonly cats = new Map<string, HTMLCanvasElement>();

  /** A thread lies in a wave. */
  way(st: Curve, key: string): Way {
    const way = curveWay(st);
    const turn = Math.atan2(st.b.y - st.a.y, st.b.x - st.a.x) + Math.PI / 2;
    const high = Math.min(way.long * 0.045, 9) * (hash01(key) > 0.5 ? 1 : -1);
    const at = (t: number): Point => {
      const p = way.at(t);
      const off = Math.sin(t * TURN * 1.5) * high * Math.sin(t * Math.PI);
      return { x: p.x + Math.cos(turn) * off, y: p.y + Math.sin(turn) * off };
    };
    return {
      long: way.long,
      at,
      trace(ctx) {
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const p = at(i / 24);
          if (i === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        }
      },
    };
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    if (!open) {
      ctx.globalAlpha = Math.min(alpha * 1.3, 0.8);
      ctx.strokeStyle = mix(to, "#ffffff", 0.2);
      ctx.lineWidth = Math.max(width * 0.6, 1.5 * px);
      ctx.stroke();
      if (warm > 0) {
        ctx.globalAlpha = warm;
        ctx.strokeStyle = to;
        ctx.lineWidth = 4 * px;
        ctx.stroke();
      }
      return;
    }
    ctx.globalAlpha = 0.35;
    ctx.strokeStyle = to;
    ctx.lineWidth = 11 * px;
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4 * px;
    ctx.stroke();
    const rolls = still ? [0.2, 0.4, 0.6, 0.8] : signals(way, now, 0.15, 44);
    // The first in a row is the first of the song.
    rolls.forEach((at, i) => {
      syllable(ctx, way.at(at), 8.5 * px, SONG.length - 1 - (i % SONG.length));
    });
  }

  body(b: Body): undefined {
    const { ctx, p, r, key, kind, main, color, lit, alpha, active, spin, px } = b;
    const seen = alpha * (0.4 + 0.6 * lit);
    const half = (r * WIDE) / 2;
    const beat = (spin / BEAT_MS) % 1;
    const hop = active ? Math.abs(Math.sin(beat * Math.PI)) * r * 0.12 : 0;
    ctx.globalAlpha = seen * 0.45;
    ctx.fillStyle = "#0a0416";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + r * 0.95, r * (0.95 - hop / r), r * 0.3, 0, 0, TURN);
    ctx.fill();
    if (active) {
      // Rings on the floor under the one that dances.
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4 * px;
      ctx.globalAlpha = seen * (1 - beat);
      ctx.beginPath();
      ctx.ellipse(p.x, p.y + r * 0.95, r * (0.9 + beat * 0.8), r * (0.3 + beat * 0.27), 0, 0, TURN);
      ctx.stroke();
    }
    // It sits a little to the side, each in its own way; the work turns it.
    const rest = [0, 1, ANGLES - 1][Math.floor(hash01(`${key}~`) * 3)] as number;
    const angle = active ? Math.floor(((spin % TURN_MS) / TURN_MS) * ANGLES) : rest;
    const picture = this.cat(kind, main, color, Math.floor(hash01(key) * COATS.length), angle);
    ctx.globalAlpha = seen;
    if (picture)
      ctx.drawImage(picture, p.x - half, p.y + r * 0.98 - half * 1.72 - hop, half * 2, half * 2);
    if (active)
      for (let i = 0; i < SONG.length; i++) {
        // Every syllable leaves its mouth on its beat.
        const t = ((spin - i * BEAT_MS) / TURN_MS + 1) % 1;
        if (spin < i * BEAT_MS) continue;
        const side = i % 2 ? 1 : -1;
        ctx.globalAlpha = seen * Math.min((1 - t) * 1.6, 1);
        const at = { x: p.x + side * r * (0.75 + t * 0.7), y: p.y - r * (0.35 + t * 1.1) };
        syllable(ctx, at, (5.5 + 3 * t) * px + r * 0.08, i);
      }
    ctx.globalAlpha = seen;
    return undefined;
  }

  private cat(kind: string, main: boolean, color: string, coat: number, angle: number) {
    const name = `${kind}|${main}|${color}|${coat}|${angle}`;
    if (!this.cats.has(name)) this.cats.set(name, paint(kind, main, color, coat, angle));
    return this.cats.get(name);
  }

  under({ ctx, size, view, lights, drops, now, busy }: Scene): void {
    const layer = this.layers.get("scene", size, 1600);
    if (!layer) return;
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
    s.fillStyle = "#160b28";
    s.fillRect(0, 0, w, h);
    // The tiles of the floor belong to the graph. They keep quiet: a lit one is under a dancer.
    const tile = 74 * view.k * 2 ** Math.round(-Math.log2(view.k)) * scale;
    const [ox, oy] = [(size.w / 2 + view.x) * scale, (size.h / 2 + view.y) * scale];
    s.fillStyle = "#1c1030";
    for (let i = Math.floor(-ox / tile); i * tile + ox < w; i++)
      for (let j = Math.floor(-oy / tile); j * tile + oy < h; j++)
        s.fillRect(i * tile + ox + 1, j * tile + oy + 1, tile - 2, tile - 2);
    for (const drop of drops) {
      const [i, j] = [
        Math.floor((drop.x * scale - ox) / tile),
        Math.floor((drop.y * scale - oy) / tile),
      ];
      for (const [di, dj] of [
        [0, 0],
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ] as const) {
        s.fillStyle = rgba(drop.color, di || dj ? 0.12 : 0.26);
        s.fillRect((i + di) * tile + ox + 1, (j + dj) * tile + oy + 1, tile - 2, tile - 2);
      }
    }
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 170 * scale, drop.color, 0.5);
    this.ball(s, { x: w / 2, y: 0 }, 30 * scale, { w, h, now, busy, lights });
    putUnder(ctx, cv);
  }

  /** The mirror ball under the ceiling: its beams go round while there is a party. */
  private ball(
    s: CanvasRenderingContext2D,
    p: Point,
    r: number,
    {
      w,
      h,
      now,
      busy,
      lights,
    }: { w: number; h: number; now: number; busy: number; lights: string[] },
  ): void {
    const y = p.y + r * 1.5;
    if (busy > 0)
      for (let i = 0; i < 9; i++) {
        const a = Math.PI * (0.08 + 0.84 * ((i / 9 + now / 40_000) % 1));
        const far = Math.hypot(w, h);
        s.globalAlpha = 0.09 * busy;
        s.fillStyle = lights[i % lights.length] ?? "#ffffff";
        s.beginPath();
        s.moveTo(p.x, y);
        s.lineTo(p.x + Math.cos(a - 0.035) * far, y + Math.sin(a - 0.035) * far);
        s.lineTo(p.x + Math.cos(a + 0.035) * far, y + Math.sin(a + 0.035) * far);
        s.fill();
      }
    s.globalAlpha = 1;
    s.fillStyle = "#cfc6e6";
    s.fillRect(p.x - 1, 0, 2, y - r);
    s.save();
    s.beginPath();
    s.arc(p.x, y, r, 0, TURN);
    s.clip();
    const cells = 8;
    for (let i = -1; i <= cells; i++)
      for (let j = 0; j < cells; j++) {
        const shine = dice(i - Math.floor(now / 900), j) * (0.35 + 0.65 * busy);
        s.fillStyle = mix("#4c3f6e", "#ffffff", shine);
        const cell = (r * 2) / cells;
        s.fillRect(p.x - r + i * cell, y - r + j * cell, cell - 1, cell - 1);
      }
    s.restore();
  }
}
