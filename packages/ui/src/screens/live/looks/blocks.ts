/**
 * Blocks: a small world of cubes, seen from above at an angle, as in films that show how
 * an engine works. Every kind of component is a machine of its own. A machine pumps and
 * smokes only while it works; cargo rides along a belt only while a call waits for its
 * answer. Without a call the belt is only a path in the grass. The smoke of a machine whose
 * last call failed is red until the user opens it. It gets dark while the context fills up,
 * and a storm comes before a compaction.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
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
  pieceWay,
  putUnder,
  rgba,
  type Scene,
  signals,
  type Way,
} from "./look.ts";
import { bolt, daylight, flash, rain, weatherOf } from "./weather.ts";

/** Side of the piece of ground that repeats; a block of the ground is 32 by 16. */
const TILE = 1280;
const [BLOCK_W, BLOCK_H] = [32, 16];
/** Frames of a machine that works. */
const FRAMES = 4;
const FRAME_MS = 170;
/** Size of a cube of a machine when it is painted for later. */
const CUBE = 10;

const STEEL = "#8f9baa";
const DARK = "#2c3440";
const PAPER = "#fbf7ea";

/** Colour of the cube at a place, or none. `y` grows to the left, `x` to the right, `z` up. */
type Model = (x: number, y: number, z: number) => string | undefined;

interface Machine {
  /** Cubes along both sides, and up. */
  n: number;
  tall: number;
  /** `frame` is -1 for a machine that stands. */
  build(color: string, frame: number): Model;
}

const inside = (v: number, from: number, to: number) => v >= from && v <= to;

const MACHINES: Record<string, Machine> = {
  // A robot: its eyes are lit while it works.
  agent: {
    n: 9,
    tall: 12,
    build: (color, frame) => (x, y, z) => {
      const on = frame >= 0;
      if (x === 4 && y === 4 && z >= 9)
        return z === 11 ? (on && frame % 2 === 0 ? "#ffffff" : mix(color, DARK, 0.2)) : STEEL;
      if (z > 8 || z < 0) return undefined;
      if (z === 0) return inside(x, 1, 7) && inside(y, 1, 7) ? DARK : undefined;
      const eye = z === 5 || z === 6;
      if (y === 8 && eye && (x === 2 || x === 6)) return on ? "#eaffff" : DARK;
      if (y === 8 && z === 5 && x === 4) return undefined;
      if (y === 8 && z === 3 && inside(x, 2, 6))
        return on && (x + frame) % 2 === 0 ? "#eaffff" : mix(color, DARK, 0.6);
      if (x === 8 && inside(z, 4, 6) && inside(y, 3, 5)) return STEEL;
      return z === 8 ? mix(color, "#ffffff", 0.25) : color;
    },
  },
  // A rack: its lamps run while it answers.
  mcpServer: {
    n: 7,
    tall: 11,
    build: (color, frame) => (x, y, z) => {
      if (z > 10) return undefined;
      if (z === 0 || z === 10) return mix(color, DARK, 0.45);
      const shelf = z % 3 === 0;
      if (shelf) return mix(color, "#ffffff", 0.12);
      if (y === 6 && inside(x, 1, 5)) {
        const lamp = z % 3 === 2 && x >= 3;
        if (lamp) return frame >= 0 && (x + z + frame) % 3 !== 0 ? "#c8ffd9" : "#46505e";
        return DARK;
      }
      if (x === 6 && inside(y, 1, 5)) return z % 3 === 1 ? DARK : mix(color, DARK, 0.3);
      return mix(color, DARK, 0.15);
    },
  },
  // An engine: its piston goes up and down.
  tool: {
    n: 8,
    tall: 11,
    build: (_, frame) => (x, y, z) => {
      const up = frame < 0 ? 0 : ([0, 1, 3, 1][frame] ?? 0);
      if (z <= 1) return z === 0 ? DARK : STEEL;
      if (z <= 4) {
        if (!inside(x, 1, 6) || !inside(y, 1, 6)) return undefined;
        return z === 3 ? "#f2b134" : mix(STEEL, "#ffffff", 0.2);
      }
      if (z <= 4 + up) return inside(x, 3, 4) && inside(y, 3, 4) ? "#dfe6ee" : undefined;
      if (z <= 6 + up) return inside(x, 2, 5) && inside(y, 2, 5) ? "#e2583e" : undefined;
      return undefined;
    },
  },
  // A book.
  instruction: {
    n: 8,
    tall: 4,
    build: (color) => (x, y, z) => {
      if (!inside(y, 1, 6)) return undefined;
      if (z === 0 || z === 3) return z === 3 && x > 1 && x < 6 && y === 3 ? PAPER : color;
      return x === 0 ? color : inside(y, 1, 6) ? PAPER : undefined;
    },
  },
  // A crystal that rises a little.
  skill: {
    n: 9,
    tall: 12,
    build: (color, frame) => (x, y, z) => {
      const up = frame < 0 ? 0 : ([0, 1, 2, 1][frame] ?? 0);
      if (z === 0) return inside(x, 2, 6) && inside(y, 2, 6) ? STEEL : undefined;
      const far = Math.abs(x - 4) + Math.abs(y - 4) + Math.abs(z - 5 - up);
      if (far > 4) return undefined;
      return mix(color, "#ffffff", far < 4 ? 0.1 : dice(x, y, z) * 0.5);
    },
  },
  // A screen with a line of text.
  command: {
    n: 8,
    tall: 8,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return inside(y, 1, 6) ? STEEL : undefined;
      if (!inside(y, 3, 4)) return undefined;
      if (y === 4 && inside(x, 1, 6) && inside(z, 2, 6)) {
        if (z === 5 && x < 4) return color;
        return z === 3 && x === 1 && (frame < 0 || frame % 2 === 0) ? "#ffffff" : DARK;
      }
      return mix(color, DARK, 0.35);
    },
  },
  // A gate with a lamp.
  hook: {
    n: 7,
    tall: 8,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return STEEL;
      if (z <= 4) return y === 3 && (x === 1 || x === 5) ? DARK : undefined;
      if (z === 5) return y === 3 && inside(x, 1, 5) ? DARK : undefined;
      if (!inside(x, 2, 4) || !inside(y, 2, 4) || z > 7) return undefined;
      return frame >= 0 && frame % 2 === 0 ? mix(color, "#ffffff", 0.65) : color;
    },
  },
};

/** Buildings for what happens around a session; `color` tells the state. */
const BUILDINGS: Record<string, Machine> = {
  // A gate with a bar across it.
  approval: {
    n: 9,
    tall: 9,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return STEEL;
      const post = inside(y, 3, 5) && (x <= 1 || x >= 7);
      if (post && z <= 6) return z % 3 === 0 ? mix(color, DARK, 0.3) : PAPER;
      if (z >= 7 && inside(y, 3, 5)) return z === 8 && !inside(x, 1, 7) ? undefined : color;
      if (z === 3 && y === 4 && inside(x, 2, 6))
        return (x + Math.max(frame, 0)) % 2 === 0 ? "#e2583e" : PAPER;
      return undefined;
    },
  },
  // A ramp with a crate on its way up.
  push: {
    n: 9,
    tall: 11,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return DARK;
      if (z <= 4 && inside(y, 2, 6) && x >= 8 - z * 2) return z % 2 ? STEEL : mix(STEEL, DARK, 0.2);
      const step = Math.max(frame, 0);
      const [cx, cz] = [2 + step, 2 + step];
      if (inside(x, cx, cx + 2) && inside(y, 3, 5) && inside(z, cz + 1, cz + 3)) return "#d9a05b";
      return inside(x, 7, 8) && inside(y, 3, 5) && inside(z, 5, 8) ? color : undefined;
    },
  },
  // A factory with two chimneys and lit windows.
  build: {
    n: 10,
    tall: 13,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return DARK;
      const chimney = y === 1 && (x === 6 || x === 8);
      if (chimney && z <= 11) return z >= 10 ? "#e2583e" : "#c9b8a4";
      if (!inside(x, 1, 8) || !inside(y, 2, 8)) return undefined;
      if (z <= 4) {
        const window = z === 2 || z === 3;
        if (window && y === 8 && x % 3 !== 0)
          return frame >= 0 && (x + frame) % 4 !== 0 ? "#ffe89a" : DARK;
        if (window && x === 8 && y % 3 !== 0) return frame >= 0 ? "#ffd05e" : mix(DARK, STEEL, 0.2);
        return PAPER;
      }
      // The saw teeth of its roof.
      return z <= 5 + ((x - 1) % 4 < 2 ? 1 : 0) + ((x - 1) % 4 === 0 ? 1 : 0) ? color : undefined;
    },
  },
  // A rocket on its pad.
  deploy: {
    n: 9,
    tall: 15,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return inside(x, 1, 7) && inside(y, 1, 7) ? DARK : STEEL;
      const up = frame < 0 ? 2 : 3 + (frame % 2);
      const [far, high] = [Math.max(Math.abs(x - 4), Math.abs(y - 4)), z - up];
      if (high < 0) {
        if (frame < 0) return far === 1 && x !== 4 && y !== 4 ? STEEL : undefined;
        return far <= 1 && (x + y + z + frame) % 2 === 0 ? "#ffb63d" : undefined;
      }
      if (high <= 1 && (x === 4 || y === 4) && far <= 3) return color;
      if (high <= 6 && far <= 1) return high === 5 && y === 5 && x === 4 ? "#7cc4e8" : PAPER;
      return high <= 8 && far === 0 ? color : high === 7 && far <= 1 ? color : undefined;
    },
  },
  // A house with a lit window: somebody lives there.
  pod: {
    n: 10,
    tall: 11,
    build: (color, frame) => (x, y, z) => {
      if (z === 0) return "#7a6a55";
      const home = inside(x, 1, 8) && inside(y, 2, 8);
      if (z <= 4) {
        if (!home) return undefined;
        if (y === 8 && inside(x, 2, 3) && z <= 3) return "#8a5a3a";
        if (y === 8 && inside(x, 5, 7) && inside(z, 2, 3)) return frame === 1 ? PAPER : "#ffe89a";
        return x === 8 && inside(y, 4, 6) && inside(z, 2, 3) ? "#ffd05e" : PAPER;
      }
      const in_ = z - 5;
      return inside(x, in_, 9 - in_) && inside(y, 1, 9) && in_ <= 4 ? color : undefined;
    },
  },
  // A flask on a table; its bubbles rise while the tests run.
  test: {
    n: 9,
    tall: 12,
    build: (color, frame) => (x, y, z) => {
      if (z <= 1) return z === 1 ? PAPER : inside(x, 1, 7) && inside(y, 1, 7) ? STEEL : undefined;
      const far = Math.max(Math.abs(x - 4), Math.abs(y - 4));
      const wide = z <= 3 ? 3 : z <= 5 ? 2 : z <= 9 ? 1 : z === 10 ? 2 : -1;
      if (far > wide) return undefined;
      if (z === 10) return PAPER;
      if (frame >= 0 && (x * 3 + y * 5 + z + frame) % 7 === 0) return "#ffffff";
      return z <= 5 ? color : mix(color, "#ffffff", 0.7);
    },
  },
};

const CRATE: Machine = {
  n: 7,
  tall: 7,
  build: (color) => (x, y, z) =>
    (x % 6 === 0 ? 1 : 0) + (y % 6 === 0 ? 1 : 0) + (z % 6 === 0 ? 1 : 0) > 1
      ? mix(color, DARK, 0.3)
      : color,
};

interface Picture {
  cv: HTMLCanvasElement;
  /** Where the middle of the ground plate is in it, and how wide the plate is. */
  x: number;
  y: number;
  wide: number;
}

export class Blocks implements Look {
  readonly room = 1;
  readonly own = {
    bg: "#f1f7e8",
    fg: "#17240f",
    fg2: "#2f4124",
    muted: "#52663f",
    dark: false,
  };
  private readonly layers = new Layers();
  private readonly pictures = new Map<string, Picture | undefined>();
  private tile?: HTMLCanvasElement;

  /** Along the edges of the blocks: there and across, with the turn at another place each. */
  way({ a, b }: Curve, key: string): Way {
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    // The two directions of the edges are (2, 1) and (2, -1).
    const [u, v] = [(dx / 2 + dy) / 2, (dx / 2 - dy) / 2];
    const turn = 0.2 + 0.6 * hash01(key);
    const p1 = { x: a.x + u * 2 * turn, y: a.y + u * turn };
    const p2 = { x: p1.x + v * 2, y: p1.y - v };
    return pieceWay([a, p1, p2, b]);
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
    way.trace(ctx);
    if (!open) {
      // A path in the grass; for a while it keeps the colour of the answer.
      ctx.globalAlpha = Math.min(alpha * 1.6, 0.7);
      ctx.strokeStyle = "#5d7a44";
      ctx.lineWidth = Math.max(width * 0.7, 1.4 * px);
      ctx.stroke();
      if (warm > 0) {
        ctx.globalAlpha = warm;
        ctx.strokeStyle = mix(to, DARK, 0.15);
        ctx.lineWidth = 4 * px;
        ctx.stroke();
      }
      return;
    }
    // The belt: its side, its top and its edges.
    const belt = 11 * px;
    ctx.globalAlpha = 1;
    ctx.save();
    ctx.translate(0, 4 * px);
    ctx.strokeStyle = "#39424f";
    ctx.lineWidth = belt;
    way.trace(ctx);
    ctx.stroke();
    ctx.restore();
    way.trace(ctx);
    ctx.strokeStyle = mix(to, "#ffffff", 0.25);
    ctx.lineWidth = belt;
    ctx.stroke();
    ctx.strokeStyle = "#5a6574";
    ctx.lineWidth = belt - 3 * px;
    ctx.stroke();
    ctx.strokeStyle = "#76828f";
    ctx.setLineDash([2 * px, 6 * px]);
    ctx.lineDashOffset = still ? 0 : -((now * 0.05) % 8) * px;
    ctx.stroke();
    ctx.setLineDash([]);
    const cargo = still ? [0.5] : signals(way, now, 0.13, 70);
    for (const at of cargo.map((v) => way.at(v)).sort((a, b) => a.y - b.y))
      cube(ctx, { x: at.x, y: at.y - 1 * px }, 5.4 * px, to);
  }

  body(b: Body): undefined {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px, failed } = b;
    const machine = MACHINES[kind] ?? BUILDINGS[kind] ?? CRATE;
    const frame = active ? Math.floor(spin / FRAME_MS) % FRAMES : -1;
    const wide = r * (main ? 1.75 : 1.9);
    const ground = p.y + r * 0.5;
    const seen = alpha * (0.3 + 0.7 * lit);
    // Its shadow on the grass.
    ctx.globalAlpha = seen * 0.24;
    ctx.fillStyle = "#17300d";
    plate(ctx, { x: p.x + r * 0.16, y: ground + r * 0.1 }, wide * 0.62);
    ctx.fill();
    if (main || active) {
      // The plate it stands on: bright while it works.
      ctx.globalAlpha = seen * (active ? 0.95 : 0.6);
      ctx.fillStyle = active ? mix(color, "#ffffff", 0.45) : "#c9d3bd";
      plate(ctx, { x: p.x, y: ground }, wide * 0.68);
      ctx.fill();
      ctx.strokeStyle = active ? color : "#9aa98a";
      ctx.lineWidth = 1.6 * px;
      ctx.stroke();
    }
    ctx.globalAlpha = seen;
    const picture = this.picture(kind, machine, color, frame);
    if (picture) {
      const k = wide / picture.wide;
      ctx.drawImage(
        picture.cv,
        p.x - picture.x * k,
        ground - picture.y * k,
        picture.cv.width * k,
        picture.cv.height * k,
      );
    } else cube(ctx, { x: p.x, y: ground }, wide / 2, color);
    // Boxes next to it: one for its first call, one for every doubling.
    if (kind !== "agent")
      for (let i = 0; i < marksOfUses(uses); i++) {
        const [row, high] = [i % 3, Math.floor(i / 3)];
        const box = 3.4 * px;
        cube(
          ctx,
          {
            x: p.x + wide * 0.56 + (row - 1) * box * 1.1 + 2 * px,
            y: ground + (1 - row) * box * 0.55 - high * box * 1.15,
          },
          box,
          "#d9a05b",
        );
      }
    if (active || failed) {
      // It rises with the work: after a failed call it hangs there, left of the sign with the count.
      const top = { x: p.x + r * (failed ? -0.1 : 0.35), y: p.y - r * 0.75 };
      const smoke = { seed: hash01(key), time: spin, alpha: seen, px };
      puffs(ctx, top, failed ? { ...smoke, ...FIRE, px: px * 1.5 } : smoke);
    }
    return undefined;
  }

  private picture(kind: string, machine: Machine, color: string, frame: number) {
    const name = `${kind}|${color}|${frame}`;
    if (!this.pictures.has(name)) this.pictures.set(name, paint(machine, color, frame));
    return this.pictures.get(name);
  }

  under({ ctx, size, view, drops, now, busy, fill }: Scene): void {
    const layer = this.layers.get("scene", size, 2560);
    if (!layer) return;
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
    s.fillStyle = "#a5cf86";
    s.fillRect(0, 0, w, h);
    // The ground moves and grows with the graph; beyond a doubling its pattern starts again.
    this.tile ??= meadow();
    const pattern = s.createPattern(this.tile, "repeat");
    if (pattern && typeof DOMMatrix !== "undefined") {
      const k = view.k * 2 ** Math.round(-Math.log2(view.k)) * scale;
      const [x, y] = [(size.w / 2 + view.x) * scale, (size.h / 2 + view.y) * scale];
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, x, y]));
      s.fillStyle = pattern;
      s.fillRect(0, 0, w, h);
    }
    const weather = weatherOf(fill);
    const air = { w, h, scale, view, now, busy };
    daylight(s, air, weather);
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 120 * scale, "#fffbe0", 0.55);
    this.sky(s, scale, { size, view, now }, weather.storm);
    rain(s, air, weather.storm);
    const { which, bright } = flash(air, weather.storm);
    bolt(s, air, which, bright);
    // Paler while nothing runs.
    s.globalAlpha = 0.2 * (1 - busy);
    s.fillStyle = "#33507e";
    s.fillRect(0, 0, w, h);
    s.globalAlpha = 1;
    putUnder(ctx, cv);
  }

  /** Clouds hang over a place of the land: they go with it, and drift while the session works. */
  private sky(
    s: CanvasRenderingContext2D,
    scale: number,
    { size, view, now }: Pick<Scene, "size" | "view" | "now">,
    storm: number,
  ): void {
    const k = view.k * scale;
    const [x0, y0] = [(size.w / 2 + view.x) * scale, (size.h / 2 + view.y) * scale];
    const [w, h] = [size.w * scale, size.h * scale];
    const { x: wide, y: high } = SKY;
    // From far above there are fewer clouds, and they shrink less than the land does.
    const seen = Math.min((view.k / 0.7) ** 2, 1);
    const unit = view.k ** 0.35 * scale;
    // A cloud reaches this far from its middle.
    const edge = 190 * unit;
    for (let j = Math.floor((-y0 - edge) / k / high); j * high * k + y0 < h + edge; j++) {
      const drift = now * (0.008 + dice(j, 5) * 0.008);
      const first = Math.floor(((-x0 - edge) / k - drift) / wide);
      for (let i = first; (i * wide + drift) * k + x0 < w + edge; i++) {
        const seed = i * 31 + j * 7;
        if (dice(seed, 6) > seen) continue;
        const x = (i + 0.7 * dice(seed, 1)) * wide + drift;
        const y = (j + 0.6 * dice(seed, 3)) * high;
        const [at, size] = [{ x: x * k + x0, y: y * k + y0 }, (11 + dice(seed, 4) * 9) * unit];
        cloud(s, at, size, seed, { storm, alpha: 1 });
        // A storm brings a second one for each.
        if (storm > 0)
          cloud(s, { x: at.x + wide * k * 0.45, y: at.y + high * k * 0.5 }, size * 1.2, seed + 3, {
            storm,
            alpha: storm,
          });
      }
    }
  }
}

/** One cloud for a piece of the land of this size. */
const SKY: Point = { x: 620, y: 330 };

/** A flat square on the ground, seen at the angle of the blocks. */
export function plate(ctx: CanvasRenderingContext2D, p: Point, half: number): void {
  ctx.beginPath();
  ctx.moveTo(p.x, p.y - half / 2);
  ctx.lineTo(p.x + half, p.y);
  ctx.lineTo(p.x, p.y + half / 2);
  ctx.lineTo(p.x - half, p.y);
  ctx.closePath();
}

/** A cube that stands with the middle of its bottom on a place. */
export function cube(
  ctx: CanvasRenderingContext2D,
  { x, y }: Point,
  half: number,
  color: string,
  tall = half,
): void {
  const q = half / 2;
  const face = (style: string, points: readonly [number, number][]) => {
    ctx.fillStyle = style;
    ctx.beginPath();
    for (const [px, py] of points) ctx.lineTo(px, py);
    ctx.closePath();
    ctx.fill();
  };
  face(mix(color, "#ffffff", 0.32), [
    [x, y - q - tall],
    [x + half, y - tall],
    [x, y + q - tall],
    [x - half, y - tall],
  ]);
  face(color, [
    [x - half, y - tall],
    [x, y + q - tall],
    [x, y + q],
    [x - half, y],
  ]);
  face(mix(color, "#10151c", 0.28), [
    [x + half, y - tall],
    [x, y + q - tall],
    [x, y + q],
    [x + half, y],
  ]);
}

/** The smoke of a machine whose last call failed. */
const FIRE = { alpha: 1, color: "#ff3b2b", count: 6, fade: 0.45 };

interface Smoke {
  seed: number;
  time: number;
  alpha: number;
  px: number;
  color?: string;
  count?: number;
  /** Below 1 it stays thick for longer. */
  fade?: number;
}

/** Small cubes that rise from a machine and get thinner. */
function puffs(
  ctx: CanvasRenderingContext2D,
  p: Point,
  { seed, time, alpha, px, color = "#ffffff", count = 4, fade = 1 }: Smoke,
): void {
  for (let i = 0; i < count; i++) {
    const t = (time / 1500 + i / count + seed) % 1;
    ctx.globalAlpha = alpha * 0.85 * (1 - t) ** fade * Math.min(t * 6, 1);
    const sway = Math.sin(t * 5 + i * 2) * 4 * px;
    cube(ctx, { x: p.x + sway, y: p.y - t * 30 * px }, (2.2 + t * 3.6) * px, color);
  }
  ctx.globalAlpha = alpha;
}

function cloud(
  ctx: CanvasRenderingContext2D,
  p: Point,
  unit: number,
  seed: number,
  { storm, alpha }: { storm: number; alpha: number },
): void {
  const puffs = Array.from({ length: 7 }, (_, i) => ({
    x: Math.round((dice(seed, i, 1) - 0.5) * 7),
    y: Math.round((dice(seed, i, 2) - 0.5) * 3),
    half: 1 + Math.round(dice(seed, i, 3) * 2) / 2,
  })).sort((a, b) => a.y - b.y);
  const color = storm > 0 ? mix("#e6eef5", "#46505f", Math.round(storm * 20) / 20) : "#e6eef5";
  ctx.globalAlpha = 0.1 * alpha;
  ctx.fillStyle = "#17300d";
  for (const c of puffs) {
    plate(ctx, { x: p.x + c.x * unit + unit * 2, y: p.y + (c.y / 2 + 6) * unit }, c.half * unit);
    ctx.fill();
  }
  ctx.globalAlpha = (0.5 + 0.25 * storm) * alpha;
  for (const c of puffs)
    cube(ctx, { x: p.x + c.x * unit, y: p.y + (c.y / 2) * unit }, c.half * unit, color, unit * 0.8);
  ctx.globalAlpha = 1;
}

/** Paints a machine cube by cube, once for a colour and a frame. */
function paint(machine: Machine, color: string, frame: number): Picture | undefined {
  const cv = document.createElement("canvas");
  const ctx = cv.getContext("2d");
  if (!ctx) return undefined;
  const { n, tall } = machine;
  const up = CUBE * 1.12;
  cv.width = n * 2 * CUBE + 4;
  cv.height = Math.ceil(n * CUBE + tall * up + 4);
  const at = machine.build(color, frame);
  const base = { x: cv.width / 2, y: tall * up + 2 };
  for (let z = 0; z < tall; z++)
    for (let x = 0; x < n; x++)
      for (let y = 0; y < n; y++) {
        const own = at(x, y, z);
        if (!own) continue;
        const hidden = [at(x + 1, y, z), at(x, y + 1, z), at(x, y, z + 1)].map(
          (c, i) => c !== undefined && [x + 1, y + 1, z + 1][i] !== [n, n, tall][i],
        );
        if (hidden.every(Boolean)) continue;
        // Not two cubes have quite the same colour.
        const tone = mix(own, dice(x, y, z) > 0.5 ? "#ffffff" : "#10151c", dice(z, x, y) * 0.09);
        const middle = {
          x: base.x + (x - y) * CUBE,
          y: base.y + (x + y + 1) * (CUBE / 2) - z * up,
        };
        cube(ctx, middle, CUBE + 0.35, tone, up);
      }
  return { cv, x: base.x, y: base.y + (n * CUBE) / 2, wide: n * 2 * CUBE };
}

/** A piece of land made of blocks that fits to itself on all sides. */
function meadow(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = TILE;
  cv.height = TILE;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  const [cols, rows] = [TILE / BLOCK_W, (TILE / BLOCK_H) * 2];
  const wrap = (v: number, by: number) => ((v % by) + by) % by;
  const turn = Math.PI * 2;
  /** Hills and ponds: waves that end where they start. */
  const height = (i: number, j: number) => {
    const [u, v] = [wrap(i + (wrap(j, 2) ? 0.5 : 0), cols) / cols, wrap(j, rows) / rows];
    return (
      Math.sin(turn * (2 * u + v) + 1) +
      Math.sin(turn * (u - 3 * v) + 2.3) +
      0.7 * Math.sin(turn * (4 * u + 3 * v) + 0.6) +
      0.5 * Math.sin(turn * (5 * u - 6 * v) + 4)
    );
  };
  for (let j = -4; j < rows + 6; j++)
    for (let i = -1; i <= cols; i++) {
      const [a, b] = [wrap(i, cols), wrap(j, rows)];
      const level = height(i, j);
      const water = level < -1.75;
      const sand = !water && level < -1.4;
      const step = level > 1.9 ? 12 : level > 1.35 ? 6 : 0;
      const luck = dice(a, b, 1);
      const color = water
        ? mix("#7cc4e8", "#ffffff", luck * 0.14)
        : sand
          ? mix("#ecdca4", "#c9b273", luck * 0.3)
          : mix("#a9d48a", luck > 0.5 ? "#8fc06d" : "#bfe0a0", dice(a, b, 2) * 0.55);
      const x = i * BLOCK_W + (wrap(j, 2) ? BLOCK_W / 2 : 0);
      const y = (j * BLOCK_H) / 2 + (water ? 4 : 0) - step;
      const half = BLOCK_W / 2 + 0.4;
      const down = 14 + step;
      const side = (dir: 1 | -1, shade: string) => {
        ctx.fillStyle = shade;
        ctx.beginPath();
        ctx.moveTo(x + dir * half, y);
        ctx.lineTo(x, y + BLOCK_H / 2);
        ctx.lineTo(x, y + BLOCK_H / 2 + down);
        ctx.lineTo(x + dir * half, y + down);
        ctx.fill();
      };
      const earth = water ? "#5ba6cf" : sand ? "#d3bd80" : "#a88a5c";
      side(-1, earth);
      side(1, mix(earth, "#2c2413", 0.22));
      ctx.fillStyle = color;
      plate(ctx, { x, y }, half);
      ctx.fill();
      ctx.strokeStyle = rgba("#ffffff", water ? 0.18 : 0.1);
      ctx.lineWidth = 0.7;
      ctx.stroke();
      if (water || sand || luck < 0.965) continue;
      ctx.fillStyle = dice(a, b, 3) > 0.5 ? "#fff3b8" : "#ffd3e2";
      ctx.fillRect(x - 1.6, y - 3.2, 3.2, 3.2);
    }
  return cv;
}
