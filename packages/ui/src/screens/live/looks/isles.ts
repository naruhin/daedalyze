/**
 * Isles: a warm sky full of small islands. Every kind of component has a building of its own
 * on its island: a windmill, a lighthouse, a temple. Sails and lamps move only while their
 * component works; balloons carry cargo over a bridge only while a call waits for its
 * answer. Without a call the bridge is only two ropes. Trees grow with the uses.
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
  marksOfUses,
  mix,
  putUnder,
  rgba,
  type Scene,
  signals,
  TURN,
  type Way,
} from "./look.ts";
import { bolt, daylight, flash, rain, weatherOf } from "./weather.ts";

const STONE = "#d9cfc0";
const ROCK = "#a98f7d";
const GRASS = "#8fc96a";
const WOOD = "#9a6a45";
const NIGHT = "#27304f";
const LAMP = "#ffd66b";
const GLASS = "#cfeaf2";

const shades = new Map<string, string>();
/** Lighter above 0, darker below. */
function shade(color: string, by: number): string {
  const id = `${color}${by}`;
  let own = shades.get(id);
  if (!own) {
    own = by >= 0 ? mix(color, "#fff6e4", by) : mix(color, "#2c2a4a", -by);
    shades.set(id, own);
  }
  return own;
}

type Ctx = CanvasRenderingContext2D;

function face(ctx: Ctx, color: string, points: readonly (readonly [number, number])[]): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  points.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fill();
}

/** A wall with two sides that are seen, `top` as wide at its upper end. */
function wall(
  ctx: Ctx,
  x: number,
  y: number,
  half: number,
  tall: number,
  color: string,
  top = 1,
): void {
  const [q, h] = [half * 0.42, half * top];
  const t = h * 0.42;
  face(ctx, shade(color, 0.16), [
    [x - half, y],
    [x, y + q],
    [x, y + t - tall],
    [x - h, y - tall],
  ]);
  face(ctx, shade(color, -0.16), [
    [x + half, y],
    [x, y + q],
    [x, y + t - tall],
    [x + h, y - tall],
  ]);
  face(ctx, shade(color, 0.42), [
    [x - h, y - tall],
    [x, y + t - tall],
    [x + h, y - tall],
    [x, y - t - tall],
  ]);
}

function roof(ctx: Ctx, x: number, y: number, half: number, tall: number, color: string): void {
  const q = half * 0.42;
  face(ctx, shade(color, 0.2), [
    [x - half, y],
    [x, y + q],
    [x, y - tall],
  ]);
  face(ctx, shade(color, -0.2), [
    [x + half, y],
    [x, y + q],
    [x, y - tall],
  ]);
}

function dot(ctx: Ctx, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(r, 0), 0, TURN);
  ctx.fill();
}

function pine(ctx: Ctx, x: number, y: number, s: number): void {
  ctx.fillStyle = shade(WOOD, -0.2);
  ctx.fillRect(x - s * 0.09, y - s * 0.3, s * 0.18, s * 0.32);
  for (const [up, half] of [
    [0.2, 0.42],
    [0.55, 0.32],
  ] as const)
    roof(ctx, x, y - s * up, s * half, s * 0.62, "#4e9a63");
}

function flag(ctx: Ctx, x: number, y: number, s: number, color: string, spin: number): void {
  ctx.fillStyle = shade(WOOD, -0.3);
  ctx.fillRect(x - s * 0.04, y - s, s * 0.08, s);
  const wave = Math.sin(spin / 160) * s * 0.14;
  face(ctx, color, [
    [x, y - s],
    [x + s * 0.62, y - s * 0.78 + wave],
    [x, y - s * 0.52],
  ]);
}

/** Puffs that rise from a chimney or a pad. */
function puffs(ctx: Ctx, x: number, y: number, s: number, spin: number, alpha: number): void {
  for (let i = 0; i < 3; i++) {
    const t = (spin / 1600 + i / 3) % 1;
    ctx.globalAlpha = alpha * (1 - t) * 0.85;
    dot(ctx, x + Math.sin(t * 4 + i) * s * 0.18, y - t * s * 1.2, s * (0.1 + t * 0.2), "#ffffff");
  }
  ctx.globalAlpha = alpha;
}

/** What stands on an island: `s` is its radius, `spin` stops with the work. */
interface Site {
  ctx: Ctx;
  x: number;
  y: number;
  s: number;
  color: string;
  active: boolean;
  spin: number;
  alpha: number;
  main: boolean;
}

function castle({ ctx, x, y, s, color, spin, main, active }: Site): void {
  const side = main ? [-0.52, 0.52] : [];
  for (const dx of side) {
    wall(ctx, x + dx * s, y - s * 0.02, s * 0.17, s * 0.55, STONE);
    roof(ctx, x + dx * s, y - s * 0.55, s * 0.23, s * 0.34, color);
  }
  const wide = main ? 0.36 : 0.32;
  wall(ctx, x, y + s * 0.12, s * wide, s * 0.72, STONE, 0.92);
  roof(ctx, x, y - s * 0.58, s * (wide + 0.07), s * 0.46, color);
  const lamp = active ? LAMP : shade(NIGHT, 0.25);
  ctx.fillStyle = lamp;
  ctx.fillRect(x - s * 0.22, y - s * 0.34, s * 0.1, s * 0.15);
  ctx.fillRect(x + s * 0.12, y - s * 0.34, s * 0.1, s * 0.15);
  face(ctx, shade(WOOD, -0.35), [
    [x - s * 0.24, y + s * 0.02],
    [x - s * 0.1, y + s * 0.08],
    [x - s * 0.1, y - s * 0.14],
    [x - s * 0.17, y - s * 0.21],
    [x - s * 0.24, y - s * 0.18],
  ]);
  flag(ctx, x, y - s * 1, s * 0.34, color, spin);
}

function windmill({ ctx, x, y, s, color, spin }: Site): void {
  wall(ctx, x, y + s * 0.1, s * 0.34, s * 0.78, "#f3ead9", 0.62);
  roof(ctx, x, y - s * 0.66, s * 0.27, s * 0.3, color);
  ctx.fillStyle = shade(WOOD, -0.3);
  ctx.fillRect(x - s * 0.16, y - s * 0.16, s * 0.12, s * 0.22);
  const hub = { x: x + s * 0.02, y: y - s * 0.62 };
  for (let i = 0; i < 4; i++) {
    const a = 0.5 + spin / 420 + (i * TURN) / 4;
    const [cos, sin] = [Math.cos(a), Math.sin(a)];
    const at = (far: number, off: number): [number, number] => [
      hub.x + (cos * far - sin * off) * s,
      hub.y + (sin * far + cos * off) * s,
    ];
    face(ctx, shade(WOOD, -0.1), [at(0, -0.025), at(0.62, -0.025), at(0.62, 0.025), at(0, 0.025)]);
    face(ctx, "#fffaf0", [at(0.14, 0.02), at(0.6, 0.02), at(0.6, 0.17), at(0.14, 0.13)]);
  }
  dot(ctx, hub.x, hub.y, s * 0.07, shade(color, -0.2));
}

function lighthouse({ ctx, x, y, s, color, active, spin, alpha }: Site): void {
  for (let i = 0; i < 4; i++) {
    const half = 0.27 - i * 0.03;
    const stripe = i % 2 === 0 ? "#fbf4e8" : color;
    wall(ctx, x, y + s * (0.12 - i * 0.2), s * half, s * 0.21, stripe, 0.9);
  }
  const lamp = { x, y: y - s * 0.78 };
  if (active) {
    // The beam goes round: wide when it looks at you, thin at the side.
    const turn = Math.cos(spin / 480);
    ctx.globalAlpha = alpha * 0.55;
    for (const side of [1, -1])
      face(ctx, LAMP, [
        [lamp.x, lamp.y],
        [lamp.x + side * turn * s * 1.5, lamp.y - s * 0.24],
        [lamp.x + side * turn * s * 1.5, lamp.y + s * 0.2],
      ]);
    ctx.globalAlpha = alpha;
  }
  wall(ctx, x, y - s * 0.68, s * 0.13, s * 0.2, active ? LAMP : GLASS);
  roof(ctx, x, y - s * 0.87, s * 0.2, s * 0.24, shade(color, -0.1));
}

function temple({ ctx, x, y, s, color, active, spin, alpha }: Site): void {
  wall(ctx, x, y + s * 0.14, s * 0.5, s * 0.13, STONE);
  for (const dx of [-0.34, 0.34]) wall(ctx, x + dx * s, y, s * 0.08, s * 0.42, "#f6efe2");
  const lift = Math.sin(spin / 380) * s * 0.06;
  const [cx, cy] = [x, y - s * 0.52 + lift];
  if (active) {
    ctx.globalAlpha = alpha * 0.4;
    dot(ctx, cx, cy, s * 0.5, shade(color, 0.6));
    ctx.globalAlpha = alpha;
  }
  const [w, h] = [s * 0.26, s * 0.5];
  face(ctx, shade(color, 0.45), [
    [cx, cy - h],
    [cx - w, cy],
    [cx - w * 0.2, cy + w * 0.2],
  ]);
  face(ctx, color, [
    [cx, cy - h],
    [cx - w * 0.2, cy + w * 0.2],
    [cx + w, cy],
  ]);
  face(ctx, shade(color, 0.15), [
    [cx - w, cy],
    [cx - w * 0.2, cy + w * 0.2],
    [cx, cy + h * 0.8],
  ]);
  face(ctx, shade(color, -0.25), [
    [cx - w * 0.2, cy + w * 0.2],
    [cx + w, cy],
    [cx, cy + h * 0.8],
  ]);
}

function belfry({ ctx, x, y, s, color, active, spin }: Site): void {
  for (const dx of [-0.3, 0.3]) wall(ctx, x + dx * s, y + s * 0.06, s * 0.07, s * 0.72, WOOD);
  roof(ctx, x, y - s * 0.62, s * 0.48, s * 0.38, color);
  const swing = Math.sin(spin / 130) * s * 0.1;
  face(ctx, active ? LAMP : shade(LAMP, -0.35), [
    [x + swing * 0.2 - s * 0.06, y - s * 0.52],
    [x + swing * 0.2 + s * 0.06, y - s * 0.52],
    [x + swing + s * 0.17, y - s * 0.18],
    [x + swing - s * 0.17, y - s * 0.18],
  ]);
  dot(ctx, x + swing * 1.4, y - s * 0.16, s * 0.05, shade(WOOD, -0.4));
}

function tent({ ctx, x, y, s, color, active, spin }: Site): void {
  face(ctx, shade(color, 0.25), [
    [x - s * 0.62, y + s * 0.06],
    [x + s * 0.02, y + s * 0.24],
    [x, y - s * 0.66],
  ]);
  face(ctx, shade(color, -0.18), [
    [x + s * 0.62, y + s * 0.02],
    [x + s * 0.02, y + s * 0.24],
    [x, y - s * 0.66],
  ]);
  face(ctx, active ? LAMP : shade(NIGHT, 0.1), [
    [x - s * 0.36, y + s * 0.14],
    [x - s * 0.14, y + s * 0.2],
    [x - s * 0.16, y - s * 0.26],
  ]);
  flag(ctx, x, y - s * 0.62, s * 0.32, shade(color, -0.2), spin);
}

/** A stone with writing between trees. */
function tablet({ ctx, x, y, s, color, active }: Site): void {
  pine(ctx, x - s * 0.5, y + s * 0.02, s * 0.7);
  pine(ctx, x + s * 0.52, y + s * 0.08, s * 0.6);
  wall(ctx, x, y + s * 0.16, s * 0.28, s * 0.7, color, 0.92);
  ctx.fillStyle = active ? LAMP : "#fffaf0";
  for (let i = 0; i < 3; i++) {
    const top = y - s * (0.34 - i * 0.14);
    face(ctx, active ? LAMP : "#fffaf0", [
      [x - s * 0.21, top],
      [x - s * 0.05, top + s * 0.066],
      [x - s * 0.05, top + s * 0.11],
      [x - s * 0.21, top + s * 0.044],
    ]);
  }
}

// ---------- the works around a session ----------

/** A gate with a bar: open once it is allowed through. */
function gate({ ctx, x, y, s, color, active }: Site): void {
  for (const dx of [-0.42, 0.42]) {
    wall(ctx, x + dx * s, y + s * 0.06, s * 0.13, s * 0.7, STONE);
    roof(ctx, x + dx * s, y - s * 0.62, s * 0.19, s * 0.26, color);
  }
  wall(ctx, x, y - s * 0.42, s * 0.34, s * 0.16, shade(STONE, -0.1));
  dot(ctx, x, y - s * 0.44, s * 0.13, active ? LAMP : color);
}

/** A crane that lifts a crate. */
function crane({ ctx, x, y, s, color, spin }: Site): void {
  wall(ctx, x - s * 0.24, y + s * 0.08, s * 0.12, s * 0.95, color);
  face(ctx, shade(color, -0.1), [
    [x - s * 0.5, y - s * 0.76],
    [x + s * 0.62, y - s * 0.9],
    [x + s * 0.62, y - s * 0.82],
    [x - s * 0.5, y - s * 0.62],
  ]);
  const drop = s * (0.42 + 0.22 * Math.sin(spin / 500));
  ctx.fillStyle = shade(NIGHT, 0.2);
  ctx.fillRect(x + s * 0.43, y - s * 0.86, s * 0.03, drop);
  wall(ctx, x + s * 0.445, y - s * 0.86 + drop + s * 0.22, s * 0.14, s * 0.2, WOOD);
}

function factory({ ctx, x, y, s, color, active, spin, alpha }: Site): void {
  wall(ctx, x + s * 0.34, y - s * 0.04, s * 0.09, s * 0.95, shade(color, -0.12), 0.8);
  wall(ctx, x - s * 0.08, y + s * 0.14, s * 0.46, s * 0.4, "#f3ead9");
  for (const dx of [-0.32, -0.02]) roof(ctx, x + dx * s, y - s * 0.24, s * 0.24, s * 0.3, color);
  ctx.fillStyle = active ? LAMP : shade(NIGHT, 0.3);
  for (const dx of [-0.42, -0.26]) ctx.fillRect(x + dx * s, y - s * 0.1, s * 0.09, s * 0.12);
  if (active) puffs(ctx, x + s * 0.34, y - s * 1.02, s, spin, alpha);
}

function rocket({ ctx, x, y, s, color, active, spin, alpha }: Site): void {
  wall(ctx, x, y + s * 0.16, s * 0.46, s * 0.1, STONE);
  const up = active ? s * (0.1 + 0.04 * Math.sin(spin / 90)) : 0;
  const foot = y + s * 0.02 - up;
  if (active) {
    puffs(ctx, x - s * 0.3, y + s * 0.12, s * 0.7, spin, alpha);
    puffs(ctx, x + s * 0.3, y + s * 0.12, s * 0.7, spin + 500, alpha);
    face(ctx, LAMP, [
      [x - s * 0.1, foot],
      [x + s * 0.1, foot],
      [x, foot + s * (0.24 + 0.06 * Math.sin(spin / 60))],
    ]);
  }
  for (const side of [-1, 1])
    face(ctx, shade(color, side > 0 ? -0.25 : 0.05), [
      [x + side * s * 0.14, foot - s * 0.36],
      [x + side * s * 0.36, foot + s * 0.04],
      [x + side * s * 0.12, foot],
    ]);
  wall(ctx, x, foot, s * 0.18, s * 0.66, "#fbf4e8");
  roof(ctx, x, foot - s * 0.66, s * 0.18, s * 0.42, color);
  dot(ctx, x, foot - s * 0.42, s * 0.08, active ? LAMP : shade(NIGHT, 0.3));
}

function house({ ctx, x, y, s, color, active }: Site): void {
  wall(ctx, x, y + s * 0.14, s * 0.44, s * 0.48, "#f3ead9");
  roof(ctx, x, y - s * 0.3, s * 0.56, s * 0.5, color);
  ctx.fillStyle = active ? LAMP : shade(NIGHT, 0.3);
  ctx.fillRect(x + s * 0.12, y - s * 0.16, s * 0.14, s * 0.15);
  ctx.fillRect(x - s * 0.28, y - s * 0.12, s * 0.13, s * 0.28);
}

/** A house of glass with a flask in it. */
function laboratory({ ctx, x, y, s, color, active, spin, alpha }: Site): void {
  wall(ctx, x, y + s * 0.16, s * 0.46, s * 0.14, STONE);
  face(ctx, shade(color, 0.1), [
    [x - s * 0.1, y - s * 0.8],
    [x + s * 0.1, y - s * 0.8],
    [x + s * 0.1, y - s * 0.42],
    [x + s * 0.36, y + s * 0.06],
    [x - s * 0.36, y + s * 0.06],
    [x - s * 0.1, y - s * 0.42],
  ]);
  face(ctx, shade(color, 0.62), [
    [x - s * 0.07, y - s * 0.74],
    [x + s * 0.02, y - s * 0.74],
    [x + s * 0.02, y - s * 0.4],
    [x - s * 0.02, y - s * 0.18],
    [x - s * 0.21, y - s * 0.18],
    [x - s * 0.07, y - s * 0.42],
  ]);
  wall(ctx, x, y - s * 0.78, s * 0.13, s * 0.05, shade(WOOD, -0.1));
  if (active) puffs(ctx, x, y - s * 0.86, s * 0.7, spin, alpha);
}

const SITES: Record<string, (site: Site) => void> = {
  agent: castle,
  tool: windmill,
  mcpServer: lighthouse,
  skill: temple,
  hook: belfry,
  command: tent,
  instruction: tablet,
  document: tablet,
  approval: gate,
  push: crane,
  build: factory,
  deploy: rocket,
  pod: house,
  test: laboratory,
};

/** Points of the rim of an island, not quite round, the same every time. */
function rim(p: Point, rx: number, ry: number, seed: number): [number, number][] {
  return Array.from({ length: 12 }, (_, i) => {
    const a = (i / 12) * TURN;
    const far = 0.9 + 0.16 * dice(seed * 50, i, 7);
    return [p.x + Math.cos(a) * rx * far, p.y + Math.sin(a) * ry * far];
  });
}

/** The island itself: rock below, grass above. */
function island(ctx: Ctx, p: Point, s: number, seed: number, grass: string): void {
  const [rx, ry] = [s * 1.16, s * 0.46];
  const edge = rim(p, rx, ry, seed);
  const tip: [number, number] = [p.x + (dice(seed * 90, 3) - 0.5) * s * 0.4, p.y + s * 0.92];
  // The front half of the rim, from the right to the left.
  const front = edge.slice(0, 7);
  const low = front.map(([x, y], i): [number, number] => [
    p.x + (x - p.x) * (0.52 + 0.14 * dice(seed * 70, i)),
    y + s * (0.3 + 0.16 * dice(seed * 30, i, 2)),
  ]);
  for (let i = 0; i < front.length - 1; i++) {
    const [a, b, c, d] = [front[i], front[i + 1], low[i + 1], low[i]] as [number, number][];
    if (!a || !b || !c || !d) continue;
    // Light comes from the left.
    const tone = -0.34 + (i / 6) * 0.42 + dice(seed * 20, i) * 0.08;
    face(ctx, shade(ROCK, Math.round(tone * 20) / 20), [a, b, c, d]);
    face(ctx, shade(ROCK, Math.round((tone - 0.12) * 20) / 20), [d, c, tip]);
  }
  face(
    ctx,
    shade(grass, -0.22),
    edge.map(([x, y]) => [x, y + s * 0.07]),
  );
  edge.forEach((a, i) => {
    const b = edge[(i + 1) % edge.length] as [number, number];
    face(ctx, shade(grass, Math.round(dice(seed * 40, i) * 6) / 20), [a, b, [p.x, p.y]]);
  });
}

function balloon(ctx: Ctx, at: Point, s: number, color: string): void {
  const y = at.y - s * 2.5;
  ctx.strokeStyle = shade(WOOD, -0.3);
  ctx.lineWidth = s * 0.12;
  ctx.beginPath();
  ctx.moveTo(at.x - s * 0.7, y + s * 0.6);
  ctx.lineTo(at.x - s * 0.35, at.y - s * 0.7);
  ctx.moveTo(at.x + s * 0.7, y + s * 0.6);
  ctx.lineTo(at.x + s * 0.35, at.y - s * 0.7);
  ctx.stroke();
  face(ctx, shade(color, -0.12), [
    [at.x - s, y],
    [at.x + s, y],
    [at.x + s * 0.4, y + s * 1.15],
    [at.x - s * 0.4, y + s * 1.15],
  ]);
  dot(ctx, at.x, y - s * 0.12, s * 1.02, color);
  ctx.fillStyle = "#fffaf0";
  ctx.beginPath();
  ctx.ellipse(at.x, y - s * 0.12, s * 0.38, s * 1.02, 0, 0, TURN);
  ctx.fill();
  wall(ctx, at.x, at.y, s * 0.46, s * 0.62, WOOD);
}

export class Isles implements Look {
  readonly room = 1;
  readonly own = {
    bg: "#f8fcfe",
    fg: "#1b2a3d",
    fg2: "#30435b",
    muted: "#566a82",
    dark: false,
  };
  private readonly layers = new Layers();
  private puff?: HTMLCanvasElement;

  /** A bridge hangs. */
  way({ a, b, c }: Curve): Way {
    const long = Math.hypot(b.x - a.x, b.y - a.y);
    return curveWay({ a, b, c: { x: (a.x + b.x + c.x) / 3, y: (a.y + b.y) / 2 + long * 0.16 } });
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    ctx.lineCap = "butt";
    if (!open) {
      ctx.globalAlpha = Math.min(alpha * 1.5, 0.75);
      ctx.strokeStyle = shade(WOOD, -0.1);
      ctx.lineWidth = Math.max(width * 0.45, 1.1 * px);
      way.trace(ctx);
      ctx.stroke();
      // Its planks, thin.
      ctx.globalAlpha *= 0.6;
      ctx.lineWidth = Math.max(width, 3 * px) + 1.5 * px;
      ctx.setLineDash([1.1 * px, 6 * px]);
      ctx.stroke();
      ctx.setLineDash([]);
      if (warm > 0) {
        ctx.globalAlpha = warm;
        ctx.strokeStyle = shade(to, -0.05);
        ctx.lineWidth = 3.6 * px;
        ctx.stroke();
      }
      return;
    }
    const deck = 9 * px;
    ctx.globalAlpha = 1;
    way.trace(ctx);
    ctx.strokeStyle = shade(WOOD, -0.35);
    ctx.lineWidth = deck;
    ctx.stroke();
    ctx.strokeStyle = shade(WOOD, 0.35);
    ctx.lineWidth = deck - 2 * px;
    ctx.setLineDash([4 * px, 1.6 * px]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = to;
    ctx.lineWidth = 1.6 * px;
    ctx.save();
    ctx.translate(0, -deck * 0.8);
    way.trace(ctx);
    ctx.stroke();
    ctx.restore();
    const cargo = still ? [0.5] : signals(way, now, 0.11, 105);
    for (const at of cargo) {
      const p = way.at(at);
      const sway = still ? 0 : Math.sin(now / 300 + at * 9) * 2 * px;
      balloon(ctx, { x: p.x, y: p.y - 3 * px + sway }, 6.4 * px, to);
    }
  }

  body(b: Body): undefined {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px } = b;
    const seen = alpha * (0.34 + 0.66 * lit);
    const seed = hash01(key);
    // It floats a little higher and lower while it works.
    const at = { x: p.x, y: p.y + r * 0.2 + (active ? Math.sin(spin / 520) * r * 0.05 : 0) };
    if (active) {
      ctx.globalAlpha = seen * 0.5;
      ctx.strokeStyle = shade(color, 0.3);
      ctx.lineWidth = 3 * px;
      ctx.beginPath();
      ctx.ellipse(at.x, at.y + r * 0.1, r * 1.42, r * 0.62, 0, 0, TURN);
      ctx.stroke();
    }
    ctx.globalAlpha = seen;
    island(ctx, at, r, seed, main ? "#a8d873" : GRASS);
    // Trees at the rim: one for its first call, one for every doubling.
    const trees = kind === "agent" ? 0 : marksOfUses(uses);
    const tree = (i: number) => {
      const a = (0.52 + ((i * 0.38 + seed) % 1) * 0.96) * TURN;
      return { x: at.x + Math.cos(a) * r * 0.92, y: at.y + Math.sin(a) * r * 0.34 };
    };
    const places = Array.from({ length: trees }, (_, i) => tree(i)).sort((q, w) => q.y - w.y);
    for (const t of places) if (t.y < at.y) pine(ctx, t.x, t.y, r * 0.46);
    (SITES[kind] ?? house)({
      ctx,
      x: at.x,
      y: at.y,
      s: r,
      color,
      active,
      spin,
      alpha: seen,
      main,
    });
    ctx.globalAlpha = seen;
    for (const t of places) if (t.y >= at.y) pine(ctx, t.x, t.y, r * 0.46);
    return undefined;
  }

  under({ ctx, size, view, drops, now, busy, fill }: Scene): void {
    const layer = this.layers.get("scene", size, 1920);
    if (!layer) return;
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
    const sky = s.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, "#7cc4ea");
    sky.addColorStop(0.55, "#cfeaf3");
    sky.addColorStop(1, "#ffe6c9");
    s.fillStyle = sky;
    s.fillRect(0, 0, w, h);
    light(s, { x: w * 0.82, y: h * 0.16 }, Math.min(w, h) * 0.55, "#fff3cf", 0.9, 0.3);
    // Far isles and clouds: the farther, the less they follow the graph.
    for (let i = 0; i < 7; i++) {
      const far = 0.12 + dice(i, 8) * 0.14;
      const x = wrap(dice(i, 5) * (w + 200) + view.x * far * scale, w + 200) - 100;
      const y = (0.1 + 0.8 * dice(i, 6)) * h + view.y * far * 0.4 * scale;
      this.farIsle(s, { x, y }, (10 + dice(i, 7) * 16) * scale, i);
    }
    this.puff ??= cloudPicture();
    for (let i = 0; i < 13; i++) {
      const near = i / 13;
      const wide = (150 + near * 260 + dice(i, 1) * 90) * scale;
      const span = w + wide * 2;
      const x = wrap(
        dice(i, 2) * span + (now * (0.004 + near * 0.012) + view.x * (0.1 + near * 0.3)) * scale,
        span,
      );
      const y = (0.05 + 0.95 * dice(i, 3)) * h + view.y * (0.04 + near * 0.12) * scale;
      s.globalAlpha = 0.32 + 0.4 * dice(i, 4);
      s.drawImage(this.puff, x - wide, y - wide * 0.25, wide, wide * 0.5);
    }
    s.globalAlpha = 1;
    // It gets dark while the context fills up, and a storm comes before a compaction.
    const weather = weatherOf(fill);
    const air = { w, h, scale, view, now, busy };
    daylight(s, air, weather);
    rain(s, air, weather.storm);
    const { which, bright } = flash(air, weather.storm);
    bolt(s, air, which, bright);
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 130 * scale, "#fff6d6", 0.75);
    // Paler while nothing runs.
    if (busy < 1) {
      s.globalAlpha = 0.34 * (1 - busy);
      s.fillStyle = "#4a4d86";
      s.fillRect(0, 0, w, h);
      s.globalAlpha = 1;
    }
    putUnder(ctx, cv);
  }

  private farIsle(ctx: Ctx, p: Point, s: number, i: number): void {
    ctx.globalAlpha = 0.5;
    face(ctx, "#9fb9cf", [
      [p.x - s, p.y],
      [p.x + s, p.y],
      [p.x + s * (dice(i, 1) - 0.3) * 0.6, p.y + s * 0.95],
    ]);
    ctx.fillStyle = "#b5d3c0";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y, s, s * 0.26, 0, 0, TURN);
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

const wrap = (v: number, by: number): number => ((v % by) + by) % by;

/** A cloud with a flat foot, painted once. */
function cloudPicture(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = 480;
  cv.height = 240;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  for (const [x, y, r] of [
    [90, 150, 46],
    [160, 118, 66],
    [240, 92, 80],
    [320, 118, 64],
    [390, 150, 46],
  ] as const) {
    const g = ctx.createLinearGradient(0, y - r, 0, 196);
    g.addColorStop(0, "#ffffff");
    g.addColorStop(1, rgba("#e9f2fa", 0.75));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, Math.PI, 0);
    ctx.lineTo(x + r, 186);
    ctx.quadraticCurveTo(x + r, 196, x + r - 10, 196);
    ctx.lineTo(x - r + 10, 196);
    ctx.quadraticCurveTo(x - r, 196, x - r, 186);
    ctx.closePath();
    ctx.fill();
  }
  return cv;
}
