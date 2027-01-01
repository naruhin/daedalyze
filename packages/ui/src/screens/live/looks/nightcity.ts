/**
 * Name: Night city.
 * World: a city at night.
 * A component is: a house with windows, its roof of its colour and of the shape of its kind,
 *   with the icon of its kind on the front.
 * An agent is: a taller house with a tower; the main agent has the tallest, with a beacon.
 * No call on a link: dim tram rails.
 * A running call is: long lit trams that ride on the rails, from the agent to the component.
 * An answer has just come: the rails shine in the colour of the component and fade.
 * Not called yet: a dark house, no window lit.
 * Was called: a few windows stay lit, nothing moves.
 * Works now: all windows are lit and go off and on, smoke rises, a street light lies around it.
 * Ground: dark blocks, parks and streets with lamps, which move with the graph. It rains when
 *   the context fills up, with lightning when a compaction is close.
 * A work with a link is a: house.
 * Sound: none.
 */
import type { Point } from "../../graph/draw.ts";
import {
  type Body,
  dice,
  Layers,
  type Link,
  type Look,
  light,
  mix,
  onGround,
  onMap,
  putUnder,
  type Scene,
  TURN,
  type Way,
} from "./look.ts";
import { bolt, flash, rain, weatherOf } from "./weather.ts";

type Ctx = CanvasRenderingContext2D;

const SKY = "#111a2e";
const WALL = "#202b45";
const EDGE = "#0a0f1c";
const LAMP = "#ffd66b";
const GLASS = "#0d1424";

/**
 * The roof of each kind, in units of the component: the wall ends at -0.6. Under the graph
 * the works are approval, push, build, deploy, pod and test; they and the rest get a gable.
 */
type Roof = readonly (readonly [number, number])[];
const GABLE: Roof = [
  [-1.08, -0.6],
  [0, -1.25],
  [1.08, -0.6],
];
const ROOFS: Record<string, Roof> = {
  // A clock tower in the middle.
  agent: [
    [-1.08, -0.6],
    [-0.42, -0.88],
    [-0.42, -1.3],
    [0, -1.65],
    [0.42, -1.3],
    [0.42, -0.88],
    [1.08, -0.6],
  ],
  // A flat roof with a mast.
  mcpServer: [
    [-1.02, -0.6],
    [-1.02, -0.86],
    [-0.07, -0.86],
    [-0.07, -1.55],
    [0.07, -1.55],
    [0.07, -0.86],
    [1.02, -0.86],
    [1.02, -0.6],
  ],
  // A workshop: saw teeth.
  tool: [
    [-1.05, -0.6],
    [-1.05, -1.15],
    [-0.35, -0.75],
    [-0.35, -1.15],
    [0.35, -0.75],
    [0.35, -1.15],
    [1.05, -0.75],
    [1.05, -0.6],
  ],
  // A spire.
  skill: [
    [-1.05, -0.6],
    [-0.3, -0.85],
    [0, -1.7],
    [0.3, -0.85],
    [1.05, -0.6],
  ],
  // A dome.
  hook: [
    [-1, -0.6],
    [-0.85, -0.95],
    [-0.45, -1.2],
    [0, -1.3],
    [0.45, -1.2],
    [0.85, -0.95],
    [1, -0.6],
  ],
  // Steps.
  command: [
    [-1.02, -0.6],
    [-1.02, -0.85],
    [-0.55, -0.85],
    [-0.55, -1.2],
    [0.55, -1.2],
    [0.55, -0.85],
    [1.02, -0.85],
    [1.02, -0.6],
  ],
  // A mansard: a library.
  instruction: [
    [-1.08, -0.6],
    [-0.75, -1.18],
    [0.75, -1.18],
    [1.08, -0.6],
  ],
  // One slope.
  document: [
    [-1.05, -0.6],
    [-1.05, -0.8],
    [1.05, -1.3],
    [1.05, -0.6],
  ],
};

/** Where the windows are: left and right of the icon. */
const WINDOWS = [
  [-0.68, -0.28],
  [0.68, -0.28],
  [-0.68, 0.22],
  [0.68, 0.22],
  [-0.68, 0.72],
  [0.68, 0.72],
] as const;

export class NightCity implements Look {
  readonly room = 1;
  readonly own = { bg: SKY, fg: "#ffffff", fg2: "#d4dcf0", muted: "#8f9cbc", dark: true };
  private readonly layers = new Layers();
  private blocks: HTMLCanvasElement | undefined;

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    ctx.lineCap = "round";
    // A running call: the street lamps along its way are on.
    way.trace(ctx);
    if (open) {
      ctx.strokeStyle = LAMP;
      for (const [wide, seen] of [
        [18, 0.16],
        [10, 0.34],
      ] as const) {
        ctx.globalAlpha = seen;
        ctx.lineWidth = wide * px;
        ctx.stroke();
      }
    }
    // The rails: a wide bed with a gap in the middle, so that two lines are left.
    ctx.globalAlpha = open ? 1 : Math.max(alpha, 0.35);
    ctx.strokeStyle = open ? LAMP : "#65759f";
    ctx.lineWidth = Math.max(width, 5 * px);
    ctx.stroke();
    ctx.strokeStyle = SKY;
    ctx.lineWidth = Math.max(width, 5 * px) - 2.6 * px;
    ctx.stroke();
    if (warm > 0) {
      ctx.globalAlpha = warm * 0.8;
      ctx.strokeStyle = to;
      ctx.lineWidth = width;
      ctx.stroke();
    }
    if (!open) return;
    ctx.globalAlpha = 1;
    trams(ctx, way, to, still ? 0 : now, px);
  }

  body({ ctx, p, r, key, kind, main, color, lit, alpha, active, spin, px }: Body): string {
    const seen = active ? 1 : alpha;
    ctx.save();
    // Smaller than the node: its tower stays off the words above it.
    ctx.translate(p.x, p.y);
    ctx.scale(r * 0.86, r * 0.86);
    ctx.lineJoin = "round";
    ctx.globalAlpha = seen;
    if (active) light(ctx, { x: 0, y: 0.1 }, 2, LAMP, 0.55);
    roof(ctx, ROOFS[kind] ?? GABLE, lit > 0 || active ? color : mix(color, SKY, 0.68));
    wall(ctx, active ? mix(color, WALL, 0.55) : mix(color, WALL, 0.8));
    ctx.lineWidth = Math.max(0.09, (1.2 * px) / r);
    ctx.strokeStyle = active ? "#ffffff" : mix(color, SKY, lit > 0 ? 0.25 : 0.55);
    ctx.strokeRect(-0.95, -0.6, 1.9, 1.62);
    windows(ctx, key.length, { active, lit, spin });
    if (main) beacon(ctx, active);
    if (active) {
      chimney(ctx);
      smoke(ctx, spin);
    }
    ctx.restore();
    ctx.globalAlpha = seen;
    return lit > 0 || active ? "#ffffff" : mix(color, "#ffffff", 0.2);
  }

  under(scene: Scene): void {
    const { ctx, size, view, drops, now, busy, fill } = scene;
    const night = this.layers.once("night", size, 600, "night", ({ ctx: s, cv }) => {
      const g = s.createLinearGradient(0, 0, 0, cv.height);
      g.addColorStop(0, mix(SKY, "#000000", 0.2));
      g.addColorStop(1, mix(SKY, "#33406a", 0.3));
      s.fillStyle = g;
      s.fillRect(0, 0, cv.width, cv.height);
    });
    const layer = this.layers.get("scene", size, 1600);
    if (!layer || !night) return;
    onGround(layer, night);
    const { ctx: s, cv } = layer;
    const { x0, x1, y0, y1 } = onMap(layer, scene);
    this.blocks ??= cityBlocks();
    const pattern = s.createPattern(this.blocks, "repeat");
    if (pattern) {
      // Far away the blocks are drawn larger: tiny ones would only flicker under the words.
      const far = 2 ** Math.max(Math.ceil(-Math.log2(view.k * 1.3)), 0);
      s.scale(far, far);
      s.globalAlpha = 0.6 + 0.4 * busy;
      s.fillStyle = pattern;
      s.fillRect(x0 / far, y0 / far, (x1 - x0) / far, (y1 - y0) / far);
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    const scale = cv.width / size.w;
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 140 * scale, LAMP, 0.16);
    const { dusk, storm } = weatherOf(fill);
    const air = { w: cv.width, h: cv.height, scale, view, now, busy };
    // By night only the rain says that the context fills up.
    rain(s, air, 0.45 * dusk + 0.55 * storm);
    const { which, bright } = flash(air, storm);
    bolt(s, air, which, bright);
    putUnder(ctx, cv);
  }
}

function roof(ctx: Ctx, shape: Roof, color: string): void {
  ctx.beginPath();
  for (const [x, y] of shape) ctx.lineTo(x, -0.6 + (y + 0.6) * 0.62);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function wall(ctx: Ctx, color: string): void {
  ctx.fillStyle = color;
  ctx.fillRect(-0.95, -0.6, 1.9, 1.62);
}

function windows(
  ctx: Ctx,
  seed: number,
  { active, lit, spin }: { active: boolean; lit: number; spin: number },
): void {
  const beat = Math.floor(spin / 420);
  WINDOWS.forEach(([x, y], i) => {
    let color = GLASS;
    // One window at a time goes dark while the house works.
    if (active) color = (beat + i * 5) % 6 === 0 && spin > 0 ? "#8a6a2a" : LAMP;
    else if (lit > 0 && (i === (seed % 3) * 2 || i === 3)) color = "#c99a45";
    ctx.fillStyle = color;
    ctx.fillRect(x - 0.16, y - 0.16, 0.32, 0.34);
  });
}

function beacon(ctx: Ctx, active: boolean): void {
  ctx.fillStyle = active ? "#ff6b6b" : "#9a5560";
  ctx.beginPath();
  ctx.arc(0, -1.31, 0.13, 0, TURN);
  ctx.fill();
}

function chimney(ctx: Ctx): void {
  ctx.fillStyle = "#8b95ad";
  ctx.fillRect(0.62, -1.05, 0.22, 0.45);
}

function smoke(ctx: Ctx, spin: number): void {
  const alpha = ctx.globalAlpha;
  ctx.fillStyle = "#c3cbe0";
  for (let i = 0; i < 3; i++) {
    const t = (spin / 1600 + i / 3) % 1;
    ctx.globalAlpha = alpha * 0.7 * (1 - t);
    ctx.beginPath();
    ctx.arc(0.73 + t * 0.4, -1.15 - t * 0.6, 0.12 + t * 0.16, 0, TURN);
    ctx.fill();
  }
  ctx.globalAlpha = alpha;
}

/** Parts of a long tram, in pixels: a window, the wall between two, and the way to the next tram. */
const TRAM = { window: 5, wall: 3.5, windows: 8, gap: 34, pace: 0.07 };

/**
 * Long trams on the rails, one behind the other: the words of a call lie on the middle of its
 * link, and there is always something of a tram to the left and right of them.
 */
function trams(ctx: Ctx, way: Way, color: string, now: number, px: number): void {
  const { window, wall, windows, gap, pace } = TRAM;
  const long = windows * window + (windows + 1) * wall;
  const line = (wide: number, style: string, dash: number[], from: number) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = wide * px;
    ctx.setLineDash(dash.map((v) => v * px));
    ctx.lineDashOffset = -(from + now * pace) * px;
    ctx.stroke();
  };
  way.trace(ctx);
  ctx.lineCap = "butt";
  line(15, EDGE, [long + 3, gap - 3], -1.5);
  line(12, color, [long, gap], 0);
  line(8, LAMP, [long - 3, gap + 3], 1.5);
  const panes = Array.from({ length: windows * 2 }, (_, i) => (i % 2 === 0 ? window : wall));
  panes[panes.length - 1] = gap + wall * 2;
  line(4.4, GLASS, panes, wall);
  ctx.setLineDash([]);
}

/** One tile of the city from above: dim roofs, parks, and lamps along the streets. It fits to itself. */
function cityBlocks(): HTMLCanvasElement {
  const [side, cell, street] = [720, 120, 16];
  const cv = document.createElement("canvas");
  cv.width = side;
  cv.height = side;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  const count = side / cell;
  for (let i = 0; i < count; i++)
    for (let j = 0; j < count; j++) {
      const at = { x: i * cell + street / 2, y: j * cell + street / 2 };
      if (dice(i, j, 1) < 0.14) park(ctx, at, cell - street, i * count + j);
      else roofs(ctx, at, cell - street, i * count + j);
      // Lamps at the corners and halfway: the streets are seen, not bright.
      for (const [x, y] of [
        [i * cell, j * cell],
        [(i + 0.5) * cell, j * cell],
        [i * cell, (j + 0.5) * cell],
      ] as const)
        for (const [dx, dy] of [
          [0, 0],
          [side, 0],
          [0, side],
          [side, side],
        ] as const)
          light(ctx, { x: x + dx, y: y + dy }, 15, LAMP, 0.34);
    }
  return cv;
}

/** A block cut into a few roofs, some with a lit window. */
function roofs(ctx: Ctx, at: Point, side: number, seed: number): void {
  const cut = side * (0.36 + 0.28 * dice(seed, 2));
  const over = side * (0.36 + 0.28 * dice(seed, 3));
  const parts = [
    [0, 0, cut, over],
    [cut, 0, side - cut, over],
    [0, over, cut, side - over],
    [cut, over, side - cut, side - over],
  ] as const;
  parts.forEach(([x, y, w, h], i) => {
    ctx.fillStyle = mix("#18223c", "#25325a", dice(seed, i, 4));
    ctx.fillRect(at.x + x + 1, at.y + y + 1, w - 2, h - 2);
    // The edge that catches the light of the moon.
    ctx.fillStyle = mix("#2a3761", "#3a4a7c", dice(seed, i, 5));
    ctx.fillRect(at.x + x + 1, at.y + y + 1, w - 2, 1.5);
    if (dice(seed, i, 6) > 0.62) return;
    ctx.fillStyle = "#8d7440";
    const [wx, wy] = [0.2 + 0.5 * dice(seed, i, 7), 0.25 + 0.45 * dice(seed, i, 8)];
    ctx.fillRect(at.x + x + w * wx, at.y + y + h * wy, 4, 3);
    if (dice(seed, i, 9) > 0.5) ctx.fillRect(at.x + x + w * wx + 7, at.y + y + h * wy, 4, 3);
  });
}

function park(ctx: Ctx, at: Point, side: number, seed: number): void {
  ctx.fillStyle = "#142c33";
  ctx.beginPath();
  ctx.roundRect(at.x + 1, at.y + 1, side - 2, side - 2, 10);
  ctx.fill();
  ctx.fillStyle = "#1b3d40";
  for (let i = 0; i < 9; i++) {
    const [x, y] = [0.14 + 0.72 * dice(seed, i, 1), 0.14 + 0.72 * dice(seed, i, 2)];
    ctx.beginPath();
    ctx.arc(at.x + x * side, at.y + y * side, 5 + 5 * dice(seed, i, 3), 0, TURN);
    ctx.fill();
  }
}
