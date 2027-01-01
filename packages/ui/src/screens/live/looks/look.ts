/**
 * What a look of the Live canvas is made of. A look changes how things are drawn, never
 * what they say. One rule holds for all of them: what moves is happening now. A link
 * without a call stands still and is dim, a node that does nothing stands still, and
 * the scenery stands still while the session waits.
 */
import { along, type Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";

export const TURN = Math.PI * 2;

/** The curve between two nodes: from rim to rim, `c` bends it. */
export interface Curve {
  a: Point;
  b: Point;
  c: Point;
}

/** The way of a link, from the agent (0) to the component (1). */
export interface Way {
  trace(ctx: CanvasRenderingContext2D): void;
  at(t: number): Point;
  long: number;
}

export interface Tones {
  bg: string;
  fg: string;
  fg2: string;
  muted: string;
  dark: boolean;
}

/** A node that works now: where it hangs, in pixels of the screen. */
export interface Drop extends Point {
  color: string;
  key: string;
}

export interface Size {
  w: number;
  h: number;
}

export interface Scene {
  ctx: CanvasRenderingContext2D;
  size: Size;
  view: Point & { k: number };
  tones: Tones;
  /** Colours of the kinds of components. */
  lights: string[];
  drops: readonly Drop[];
  /** The main agent, in pixels of the screen. */
  main: Point;
  /** Where the graph ends at the top, in its own units; only for a look with a `head`. */
  top?: number | undefined;
  /** Milliseconds the session has worked while this canvas was open: stops when it waits. */
  now: number;
  /** 1 while the session works, 0 while it waits; soft in between. */
  busy: number;
  /** How full the context of the main agent is, 0..1; at 1 it is usually compacted. */
  fill: number;
}

export interface Link {
  ctx: CanvasRenderingContext2D;
  way: Way;
  key: string;
  /** Colours of the agent and of the component. */
  from: string;
  to: string;
  /** By the tokens that came back, in pixels of the graph. */
  width: number;
  alpha: number;
  /** A call waits for its answer now: the only state in which anything moves. */
  open: boolean;
  /** 1 right after an answer, 0 a few seconds later. */
  warm: number;
  now: number;
  /** One pixel of the screen, in units of the graph: a line of `2 * px` is as thin at every zoom. */
  px: number;
  /** Reduced motion: nothing may move at all. */
  still: boolean;
}

export interface Body {
  ctx: CanvasRenderingContext2D;
  p: Point;
  r: number;
  key: string;
  kind: string;
  main: boolean;
  uses: number;
  color: string;
  /** 0: has not worked yet, 1: has. */
  lit: number;
  alpha: number;
  /** Works now. */
  active: boolean;
  /** Milliseconds this node has worked while the canvas was open: stops with the work. */
  spin: number;
  /** Its last call failed, and the user has not opened it since. */
  failed: boolean;
  now: number;
  /** One pixel of the screen, in units of the graph. */
  px: number;
  tones: Tones;
  sun: Point;
}

/** A compaction: a part of the context of an agent is gone. */
export interface Squeeze {
  ctx: CanvasRenderingContext2D;
  /** The agent it happens to. */
  key: string;
  p: Point;
  r: number;
  /** Everything else that stands on the graph: keep off it. */
  others: readonly (Point & { r: number })[];
  /** From 0 to 1 once; with reduced motion it stands in the middle. */
  t: number;
  color: string;
  /** One pixel of the screen, in units of the graph. */
  px: number;
}

export interface Look {
  /** The share of the height for the graph; the rest is scenery. */
  room: number;
  /** The same at the top, for what stands above the graph; none without it. */
  head?: number;
  /** Colours of its own, whatever the theme is. */
  own?: Tones;
  /** Another way for the links than a curve. */
  way?(st: Curve, key: string): Way;
  link(link: Link): void;
  /** Draws the node, and returns the colour for its icon, or none when it needs no icon. */
  body(body: Body): string | undefined;
  /** A compaction, over the graph. Without it rings press in on the agent. */
  squeeze?(squeeze: Squeeze): void;
  /** How long that takes, in milliseconds. */
  squeezeMs?: number;
  /** The finished graph, still without words. */
  take?(ctx: CanvasRenderingContext2D, size: Size): void;
  /** Paints the scenery under the finished frame. */
  under(scene: Scene): void;
}

export function curveWay(st: Curve): Way {
  return {
    trace(ctx) {
      ctx.beginPath();
      ctx.moveTo(st.a.x, st.a.y);
      ctx.quadraticCurveTo(st.c.x, st.c.y, st.b.x, st.b.y);
    },
    at: (t) => along(st, t),
    long: Math.hypot(st.b.x - st.a.x, st.b.y - st.a.y),
  };
}

/** A way along straight pieces, at the same pace on all of them. */
export function pieceWay(points: readonly Point[]): Way {
  const steps = points.slice(1).map((p, i) => {
    const from = points[i] as Point;
    return { from, to: p, long: Math.hypot(p.x - from.x, p.y - from.y) };
  });
  const long = steps.reduce((sum, s) => sum + s.long, 0);
  return {
    trace(ctx) {
      ctx.beginPath();
      points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p.x, p.y);
        else ctx.lineTo(p.x, p.y);
      });
    },
    at(t) {
      let left = Math.min(Math.max(t, 0), 1) * long;
      for (const s of steps) {
        if (left <= s.long && s.long > 0) {
          const part = left / s.long;
          return {
            x: s.from.x + (s.to.x - s.from.x) * part,
            y: s.from.y + (s.to.y - s.from.y) * part,
          };
        }
        left -= s.long;
      }
      return points.at(-1) as Point;
    },
    long,
  };
}

/** Straight pieces with one slanted one between them, as on a board or on a city map. */
export function slantWay({ a, b }: Curve, key: string): Way {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const slant = Math.min(Math.abs(dx), Math.abs(dy));
  const rest = Math.max(Math.abs(dx), Math.abs(dy)) - slant;
  // Ways to neighbours bend at different places, so that they do not lie on each other.
  const first = rest * (0.15 + 0.7 * hash01(key));
  const flat = Math.abs(dx) > Math.abs(dy);
  const [sx, sy] = [Math.sign(dx), Math.sign(dy)];
  const p1 = flat ? { x: a.x + sx * first, y: a.y } : { x: a.x, y: a.y + sy * first };
  const p2 = { x: p1.x + sx * slant, y: p1.y + sy * slant };
  return pieceWay([a, p1, p2, b]);
}

/** Where a way goes at `t`: an angle. */
export function heading(way: Way, t: number): number {
  const [from, to] = [way.at(Math.max(t - 0.015, 0)), way.at(Math.min(t + 0.015, 1))];
  return Math.atan2(to.y - from.y, to.x - from.x);
}

// ---------- colours ----------

type Rgb = readonly [number, number, number];
const known = new Map<string, Rgb>();
let probe: CanvasRenderingContext2D | null | undefined;

function rgbOf(color: string): Rgb {
  const old = known.get(color);
  if (old) return old;
  if (probe === undefined)
    probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  let rgb: Rgb = [136, 136, 136];
  if (probe) {
    // Painted and read back: a theme may write a colour in any way.
    probe.fillStyle = "#888888";
    probe.fillStyle = color;
    probe.fillRect(0, 0, 1, 1);
    const [r = 136, g = 136, b = 136] = probe.getImageData(0, 0, 1, 1).data;
    rgb = [r, g, b];
  }
  known.set(color, rgb);
  return rgb;
}

export function rgba(color: string, alpha: number): string {
  const [r, g, b] = rgbOf(color);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** `share` of `other` mixed into a colour. */
export function mix(color: string, other: string, share: number): string {
  const [a, b] = [rgbOf(color), rgbOf(other)];
  const hex = a.map((v, i) =>
    Math.round(v + ((b[i] as number) - v) * share)
      .toString(16)
      .padStart(2, "0"),
  );
  return `#${hex.join("")}`;
}

/** A link in the colours of both ends. */
export function blend(ctx: CanvasRenderingContext2D, way: Way, from: string, to: string) {
  const [a, b] = [way.at(0), way.at(1)];
  const g = ctx.createLinearGradient(a.x, a.y, b.x, b.y);
  g.addColorStop(0, from);
  g.addColorStop(1, to);
  return g;
}

/** A soft round light. */
export function light(
  ctx: CanvasRenderingContext2D,
  p: Point,
  r: number,
  color: string,
  alpha: number,
  half = 0.36,
): void {
  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
  g.addColorStop(0, rgba(color, alpha));
  g.addColorStop(0.45, rgba(color, alpha * half));
  g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(p.x - r, p.y - r, r * 2, r * 2);
}

// ---------- small tools ----------

/** A number from 0 to 1 that is always the same for the same three numbers. */
export function dice(a: number, b = 0, c = 0): number {
  const v = Math.sin(a * 12.9898 + b * 78.233 + c * 37.719) * 43758.5453;
  return v - Math.floor(v);
}

/** Marks of a component: one for its first call and one for every doubling. */
export const marksOfUses = (uses: number): number =>
  uses < 1 ? 0 : Math.min(1 + Math.floor(Math.log2(uses)), 9);

/** Where the signals of a running call are, 0 at the agent and 1 at the component. */
export function signals(way: Way, now: number, pace = 0.17, gap = 110): number[] {
  const count = Math.min(Math.max(Math.round(way.long / gap), 1), 6);
  const step = (now * pace) / Math.max(way.long, 40);
  return Array.from({ length: count }, (_, i) => (step + i / count) % 1);
}

export interface Layer {
  cv: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  /** What it was painted for; a layer that never changes is painted once. */
  of: string;
}

/** Canvases of a look that are kept between frames. */
export class Layers {
  private readonly kept = new Map<string, Layer>();

  /** `most`: longest side in pixels; `part`: a share of that size. */
  get(name: string, size: Size, most: number, part = 1): Layer | undefined {
    const dpr = window.devicePixelRatio || 1;
    const scale = Math.min(most / Math.max(size.w, size.h), dpr) * part;
    const w = Math.max(Math.round(size.w * scale), 1);
    const h = Math.max(Math.round(size.h * scale), 1);
    let layer = this.kept.get(name);
    if (!layer) {
      const cv = document.createElement("canvas");
      const ctx = cv.getContext("2d");
      if (!ctx) return undefined;
      layer = { cv, ctx, of: "" };
      this.kept.set(name, layer);
    }
    if (layer.cv.width !== w || layer.cv.height !== h) {
      layer.cv.width = w;
      layer.cv.height = h;
      layer.of = "";
    }
    return layer;
  }

  /** A layer that is painted only when its size or `of` changes. */
  once(
    name: string,
    size: Size,
    most: number,
    of: string,
    paint: (layer: Layer) => void,
  ): Layer | undefined {
    const layer = this.get(name, size, most);
    if (!layer || layer.of === of) return layer;
    layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
    layer.ctx.globalAlpha = 1;
    layer.ctx.globalCompositeOperation = "source-over";
    paint(layer);
    layer.of = of;
    return layer;
  }
}

/** Puts a finished scenery under what the canvas shows already. */
export function putUnder(ctx: CanvasRenderingContext2D, cv: HTMLCanvasElement): void {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalAlpha = 1;
  ctx.globalCompositeOperation = "destination-over";
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(cv, 0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.restore();
}

/** From here on a layer is drawn in the places of the graph. Returns what is in view. */
export function onMap(
  { ctx, cv }: Layer,
  { size, view }: Pick<Scene, "size" | "view">,
): { x0: number; x1: number; y0: number; y1: number } {
  const scale = cv.width / size.w;
  const k = view.k * scale;
  ctx.setTransform(k, 0, 0, k, (size.w / 2 + view.x) * scale, (size.h / 2 + view.y) * scale);
  return {
    x0: (-size.w / 2 - view.x) / view.k,
    x1: (size.w / 2 - view.x) / view.k,
    y0: (-size.h / 2 - view.y) / view.k,
    y1: (size.h / 2 - view.y) / view.k,
  };
}

/** Starts a frame of the scenery on a kept background. */
export function onGround(layer: Layer, ground: Layer): void {
  layer.ctx.setTransform(1, 0, 0, 1, 0, 0);
  layer.ctx.globalAlpha = 1;
  layer.ctx.globalCompositeOperation = "source-over";
  layer.ctx.drawImage(ground.cv, 0, 0, layer.cv.width, layer.cv.height);
}
