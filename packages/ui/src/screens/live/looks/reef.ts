/**
 * Reef: the bottom of a warm sea. Agents are jellyfish, components are bubbles. Fish swim
 * along a link only while a call waits for its answer; bubbles rise only from a component
 * that works. The sea grass and the light move while the session works.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  blend,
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
} from "./look.ts";

/** Fish of one school: how far behind the first, and how far aside. */
const SCHOOL = [
  [0, 0],
  [12, 8],
  [15, -8],
  [27, 1],
  [30, 13],
] as const;

export class Reef implements Look {
  readonly room = 0.9;
  readonly own = { bg: "#03202f", fg: "#f0fbff", fg2: "#c3e3ee", muted: "#86b3c4", dark: true };
  private readonly layers = new Layers();

  link({ ctx, way, key, from, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    ctx.strokeStyle = blend(ctx, way, from, to);
    if (open || warm > 0) {
      ctx.globalAlpha = open ? 0.22 : 0.2 * warm;
      ctx.lineWidth = width * 2 + 10 * px;
      ctx.stroke();
    }
    ctx.globalAlpha = Math.min(alpha * 1.2 + warm * 0.5, 1) * (open ? 0.5 : 1);
    ctx.lineWidth = Math.max(width * 0.35, px);
    ctx.stroke();
    if (!open || still) return;
    const shade = hash01(key);
    for (const [school, v] of signals(way, now, 0.11, 170).entries()) {
      SCHOOL.forEach(([behind, aside], i) => {
        const t = v - (behind * px) / Math.max(way.long, 40);
        if (t < 0) return;
        const at = way.at(t);
        const turn = heading(way, t);
        const sway = aside * px + Math.sin(now / 260 + i * 2 + school + shade * 6) * 1.6 * px;
        // They come out of the agent and go into the component.
        ctx.globalAlpha = Math.min(Math.sin(t * Math.PI) * 4, 1);
        fish(
          ctx,
          { x: at.x - Math.sin(turn) * sway, y: at.y + Math.cos(turn) * sway },
          turn,
          (i === 0 ? 8.6 : 6.6) * px,
          i % 2 ? mix(to, "#ffffff", 0.55) : mix(to, "#ffe3a3", 0.35),
          Math.sin(now / 80 + i * 1.7),
        );
      });
    }
  }

  body(b: Body): string {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px, tones } = b;
    const seen = alpha * (0.3 + 0.7 * lit);
    if (kind === "agent") tentacles(ctx, p, r, key, color, spin, seen, main);
    const circle = () => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, TURN);
    };
    ctx.globalAlpha = 0.25 + 0.6 * lit;
    ctx.fillStyle = tones.bg;
    circle();
    ctx.fill();
    // Clear in the middle, its own colour at the edge.
    ctx.globalAlpha = seen;
    const wall = ctx.createRadialGradient(p.x, p.y, r * 0.2, p.x, p.y, r);
    wall.addColorStop(0, rgba(color, main ? 0.42 : 0.12));
    wall.addColorStop(0.7, rgba(color, main ? 0.5 : 0.3));
    wall.addColorStop(1, rgba(color, 0.85));
    ctx.fillStyle = wall;
    circle();
    ctx.fill();
    ctx.strokeStyle = mix(color, "#ffffff", active ? 0.6 : 0.25);
    ctx.lineWidth = (kind === "agent" ? 2 : 1.3) * px;
    if (lit < 0.5) ctx.setLineDash([3 * px, 4 * px]);
    circle();
    ctx.stroke();
    ctx.setLineDash([]);
    // The light of the surface.
    ctx.strokeStyle = "rgba(255, 255, 255, 0.75)";
    ctx.lineCap = "round";
    ctx.lineWidth = Math.max(r * 0.1, px);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r * 0.74, TURN * 0.54, TURN * 0.68);
    ctx.stroke();
    if (kind !== "agent" && lit > 0.5) {
      // Small bubbles at its side: one for the first call, one more for every doubling.
      ctx.lineWidth = px;
      ctx.strokeStyle = mix(color, "#ffffff", 0.4);
      const count = marksOfUses(uses);
      for (let i = 0; i < count; i++) {
        const turn = -0.9 + i * 0.36;
        const far = r + (5 + (i % 2) * 2.4) * px;
        ctx.beginPath();
        ctx.arc(
          p.x + Math.cos(turn) * far,
          p.y + Math.sin(turn) * far,
          (1.6 + (i % 3) * 0.5) * px,
          0,
          TURN,
        );
        ctx.stroke();
      }
    }
    if (active) {
      ctx.strokeStyle = "rgba(235, 252, 255, 0.95)";
      ctx.lineWidth = 1.1 * px;
      for (let i = 0; i < 6; i++) {
        const t = (spin / 1900 + i / 6) % 1;
        const side = (dice(i, 4) - 0.5) * r * 1.3 + Math.sin(t * 9 + i) * 3 * px;
        ctx.globalAlpha = Math.min(t * 6, 1) * (1 - t);
        ctx.beginPath();
        ctx.arc(p.x + side, p.y - r * 0.7 - t * (r * 0.6 + 34 * px), (1.6 + t * 2.4) * px, 0, TURN);
        ctx.stroke();
      }
      ctx.globalAlpha = seen;
    }
    return mix(color, "#ffffff", active ? 0.75 : 0.45);
  }

  under({ ctx, size, drops, now }: Scene): void {
    const ground = this.layers.once("ground", size, 1920, "sea", ({ ctx: g, cv }) =>
      sea(g, cv.width, cv.height),
    );
    const layer = this.layers.get("scene", size, 1920);
    if (!ground || !layer) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    // Light falls from the surface.
    s.globalCompositeOperation = "lighter";
    for (let i = 0; i < 8; i++) {
      const x = w * ((i + dice(i, 1)) / 8) + Math.sin(now / 3800 + i * 2) * w * 0.012;
      const wide = w * (0.02 + dice(i, 2) * 0.05);
      const g = s.createLinearGradient(0, 0, 0, h * (0.55 + dice(i, 3) * 0.35));
      g.addColorStop(0, `rgba(150, 235, 240, ${0.1 + 0.07 * dice(i, 4)})`);
      g.addColorStop(1, "rgba(150, 235, 240, 0)");
      s.fillStyle = g;
      s.beginPath();
      s.moveTo(x - wide * 0.4, 0);
      s.lineTo(x + wide * 0.4, 0);
      s.lineTo(x + wide * 1.5 - w * 0.07, h * 0.9);
      s.lineTo(x - wide * 1.5 - w * 0.07, h * 0.9);
      s.fill();
    }
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 120 * scale, drop.color, 0.3);
    s.globalCompositeOperation = "source-over";
    s.fillStyle = "#cdf5f5";
    for (let i = 0; i < 90; i++) {
      const x = (dice(i, 6) * w + now * 0.004 * (dice(i, 7) - 0.3) * scale + w * 4) % w;
      s.globalAlpha = 0.1 + 0.3 * dice(i, 8);
      s.fillRect(x, dice(i, 9) * h * 0.9, 1.6 * scale, 1.6 * scale);
    }
    s.globalAlpha = 1;
    for (let i = 0; i < 46; i++) grass(s, i, w, h, now);
    putUnder(ctx, cv);
  }
}

/** Water that gets dark with the depth, rocks far away, and the bottom with its corals. */
function sea(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const water = ctx.createLinearGradient(0, 0, 0, h);
  water.addColorStop(0, "#0d7390");
  water.addColorStop(0.35, "#07506d");
  water.addColorStop(0.75, "#042f47");
  water.addColorStop(1, "#021a2a");
  ctx.fillStyle = water;
  ctx.fillRect(0, 0, w, h);
  const ridge = (base: number, tall: number, seed: number, color: string) => {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += w / 160) {
      const v =
        Math.sin((x / w) * 9 + seed) +
        0.6 * Math.sin((x / w) * 23 + seed * 3) +
        0.3 * Math.sin((x / w) * 61);
      ctx.lineTo(x, h * base - v * h * tall);
    }
    ctx.lineTo(w, h);
    ctx.fill();
  };
  ridge(0.86, 0.045, 1.4, "rgba(6, 62, 84, 0.75)");
  ridge(0.92, 0.03, 4.1, "rgba(4, 44, 62, 0.95)");
  ridge(0.965, 0.012, 2.2, "#0a3a47");
  // Corals: they branch, each in one colour.
  for (let i = 0; i < 15; i++) {
    const color = ["#e8687a", "#f0a35e", "#b56be0", "#ef8fb4", "#4fc4b0"][i % 5] as string;
    ctx.strokeStyle = mix(color, "#04263a", 0.42);
    ctx.lineCap = "round";
    const root = { x: w * ((i + dice(i, 11)) / 15), y: h * 0.985 };
    branch(ctx, root, -TURN / 4, h * (0.022 + dice(i, 12) * 0.018), h * 0.0075, 4, i);
  }
}

function branch(
  ctx: CanvasRenderingContext2D,
  from: Point,
  turn: number,
  long: number,
  thick: number,
  left: number,
  seed: number,
): void {
  const to = { x: from.x + Math.cos(turn) * long, y: from.y + Math.sin(turn) * long };
  ctx.lineWidth = thick;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();
  if (left === 0) return;
  for (const side of [-1, 1])
    branch(
      ctx,
      to,
      turn + side * (0.3 + dice(seed, left, side) * 0.35),
      long * 0.82,
      thick * 0.74,
      left - 1,
      seed + side * left,
    );
}

/** One blade: its foot stands, its tip sways. */
function grass(ctx: CanvasRenderingContext2D, i: number, w: number, h: number, now: number): void {
  // In bunches, as grass grows.
  const x = w * (Math.floor(i / 6) / 7.6 + dice(i, 21) * 0.045 + 0.03);
  const tall = h * (0.06 + dice(i, 22) * 0.11);
  const sway = Math.sin(now / 1100 + i * 0.6) * tall * 0.2 + (dice(i, 23) - 0.5) * tall * 0.3;
  ctx.strokeStyle = mix("#2fae83", "#04283a", 0.25 + dice(i, 24) * 0.45);
  ctx.lineWidth = h * 0.006;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(x, h);
  ctx.bezierCurveTo(x, h - tall * 0.4, x - sway * 0.6, h - tall * 0.6, x + sway, h - tall);
  ctx.stroke();
}

function tentacles(
  ctx: CanvasRenderingContext2D,
  p: Point,
  r: number,
  key: string,
  color: string,
  spin: number,
  alpha: number,
  main: boolean,
): void {
  const count = main ? 9 : 6;
  ctx.strokeStyle = mix(color, "#ffffff", 0.25);
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(r * 0.06, 0.8);
  ctx.globalAlpha = alpha * 0.55;
  const start = hash01(key) * 6;
  for (let i = 0; i < count; i++) {
    const x = p.x + ((i + 0.5) / count - 0.5) * r * 1.5;
    const y = p.y + r * 0.7;
    const long = r * (0.9 + 0.5 * dice(i, start));
    const sway = Math.sin(spin / 420 + start + i * 0.8) * r * 0.2;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.bezierCurveTo(
      x + sway,
      y + long * 0.35,
      x - sway,
      y + long * 0.7,
      x + sway * 0.8,
      y + long,
    );
    ctx.stroke();
  }
}

function fish(
  ctx: CanvasRenderingContext2D,
  at: Point,
  turn: number,
  long: number,
  color: string,
  flap: number,
): void {
  ctx.save();
  ctx.translate(at.x, at.y);
  ctx.rotate(turn);
  // Never on its back.
  if (Math.cos(turn) < 0) ctx.scale(1, -1);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(long, 0);
  ctx.quadraticCurveTo(long * 0.2, -long * 0.62, -long * 0.6, 0);
  ctx.quadraticCurveTo(long * 0.2, long * 0.62, long, 0);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-long * 0.45, 0);
  ctx.lineTo(-long * 1.15, (-0.42 + flap * 0.22) * long);
  ctx.lineTo(-long * 1.15, (0.42 + flap * 0.22) * long);
  ctx.fill();
  ctx.fillStyle = "#04202c";
  ctx.beginPath();
  ctx.arc(long * 0.5, -long * 0.1, long * 0.11, 0, TURN);
  ctx.fill();
  ctx.restore();
}
