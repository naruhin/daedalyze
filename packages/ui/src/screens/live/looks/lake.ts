/**
 * Lake: the graph hangs over water that shows it upside down. The water is a mirror while
 * the session waits, and moves while it works; rings spread under a node that works.
 * Nodes are glass balls with a moon for every doubling of their calls. Beads of light run
 * along a link only while a call waits for its answer.
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  blend,
  type Drop,
  Layers,
  type Link,
  type Look,
  light,
  marksOfUses,
  mix,
  putUnder,
  rgba,
  type Scene,
  type Size,
  signals,
  type Tones,
  TURN,
} from "./look.ts";

/** The share of the height above the water. */
const SHORE = 0.76;
/** The water shows everything this much flatter. */
const FLAT = 0.52;
/** Longest side of the scenery, in pixels: it is soft, so more would not be seen. */
const SCENERY = 1280;

export class Lake implements Look {
  readonly room = SHORE;
  private readonly layers = new Layers();
  private grain?: HTMLCanvasElement;

  link({ ctx, way, from, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    ctx.strokeStyle = blend(ctx, way, from, to);
    if (open || warm > 0) {
      ctx.globalAlpha = open ? 0.26 : 0.22 * warm;
      ctx.lineWidth = width * 2.2 + 5 * px;
      ctx.stroke();
    }
    ctx.globalAlpha = Math.min(alpha + warm * 0.6, 1);
    ctx.lineWidth = Math.max(width * (open ? 0.6 : 0.4), px);
    ctx.stroke();
    if (!open || still) return;
    ctx.fillStyle = mix(to, "#ffffff", 0.35);
    for (const v of signals(way, now)) {
      for (let tail = 0; tail < 6; tail++) {
        const t = v - (tail * 5 * px) / Math.max(way.long, 40);
        if (t < 0) break;
        const p = way.at(t);
        // They come up out of the agent and go down into the component.
        ctx.globalAlpha = Math.min(Math.sin(t * Math.PI) * 3, 1) * (1 - tail / 6) ** 1.5;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 3.2 * (1 - tail * 0.12) * px, 0, TURN);
        ctx.fill();
      }
    }
  }

  body(b: Body): string {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, spin, px, tones } = b;
    const disc = (style: string | CanvasGradient, far = r) => {
      ctx.fillStyle = style;
      ctx.beginPath();
      ctx.arc(p.x, p.y, far, 0, TURN);
      ctx.fill();
    };
    // What has not worked yet is only a hint, without a ground of its own.
    ctx.globalAlpha = 0.15 + 0.7 * lit;
    disc(tones.bg, r + 1.5 * px);
    ctx.globalAlpha = alpha * (main ? 0.24 : 0.06 + 0.16 * lit);
    disc(color);
    // Glass: its own colour from below, light from above.
    ctx.globalAlpha = alpha * (0.25 + 0.75 * lit);
    const own = ctx.createRadialGradient(
      p.x,
      p.y + r * 1.05,
      r * 0.05,
      p.x,
      p.y + r * 0.7,
      r * 1.25,
    );
    own.addColorStop(0, rgba(color, 0.62));
    own.addColorStop(1, rgba(color, 0));
    disc(own);
    const [lx, ly] = [p.x - r * 0.32, p.y - r * 0.45];
    const shine = ctx.createRadialGradient(lx, ly, 0, lx, ly, r * 0.78);
    shine.addColorStop(0, "rgba(255, 255, 255, 0.5)");
    shine.addColorStop(0.35, "rgba(255, 255, 255, 0.12)");
    shine.addColorStop(1, "rgba(255, 255, 255, 0)");
    disc(shine);
    if (kind !== "agent") moons(ctx, p, r, key, marksOfUses(uses), color, spin, px, alpha * lit);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = (kind === "agent" ? 2 : 1.4) * px;
    if (lit < 0.5) ctx.setLineDash([3 * px, 4 * px]);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, TURN);
    ctx.stroke();
    ctx.setLineDash([]);
    return color;
  }

  /** Keeps the graph without its words for the water and for the light behind the graph. */
  take(ctx: CanvasRenderingContext2D, size: Size): void {
    const mirror = this.layers.get("mirror", size, SCENERY);
    const haze = this.layers.get("haze", size, SCENERY, 1 / 6);
    if (!mirror || !haze) return;
    const { width: w, height: h } = mirror.cv;
    mirror.ctx.globalCompositeOperation = "source-over";
    mirror.ctx.clearRect(0, 0, w, h);
    mirror.ctx.imageSmoothingQuality = "high";
    mirror.ctx.drawImage(ctx.canvas, 0, 0, w, h);
    haze.ctx.clearRect(0, 0, haze.cv.width, haze.cv.height);
    haze.ctx.filter = "blur(7px) saturate(1.5)";
    haze.ctx.drawImage(mirror.cv, 0, 0, haze.cv.width, haze.cv.height);
    haze.ctx.filter = "none";
  }

  under({ ctx, size, view, tones, lights, drops, now, busy }: Scene): void {
    const { dark } = tones;
    const mirror = this.layers.get("mirror", size, SCENERY);
    const haze = this.layers.get("haze", size, SCENERY, 1 / 6);
    const ground = this.layers.once("ground", size, SCENERY, [tones.bg, ...lights].join(), (g) =>
      sky(g.ctx, g.cv.width, g.cv.height, tones, lights),
    );
    const layer = this.layers.get("scene", size, SCENERY);
    if (!mirror || !haze || !ground || !layer) return;
    const { ctx: scene, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    const shore = h * SHORE;
    scene.globalCompositeOperation = "source-over";
    scene.globalAlpha = 1;
    scene.drawImage(ground.cv, 0, 0);
    this.drift(scene, w, shore, view, scale, { dark, lights }, now);
    // The light of the graph behind it, larger than the graph: it lies further back.
    scene.globalCompositeOperation = dark ? "lighter" : "multiply";
    scene.globalAlpha = dark ? 0.8 : 0.35;
    scene.drawImage(haze.cv, -w * 0.09, -h * 0.1, w * 1.18, h * 1.18);
    scene.globalCompositeOperation = "source-over";
    // All of it stands on its head in the water.
    mirror.ctx.globalCompositeOperation = "destination-over";
    mirror.ctx.drawImage(cv, 0, 0);
    water(scene, mirror.cv, w, h, tones, now, busy);
    for (const drop of drops) this.rings(scene, drop, scale, shore, h, now);
    this.film(scene, w, h, tones);
    putUnder(ctx, cv);
  }

  /** Large soft lights, far behind: they drift slowly and follow the view only a little. */
  private drift(
    ctx: CanvasRenderingContext2D,
    w: number,
    shore: number,
    view: Point,
    scale: number,
    { dark, lights }: { dark: boolean; lights: string[] },
    now: number,
  ): void {
    if (lights.length === 0) return;
    ctx.globalCompositeOperation = dark ? "lighter" : "source-over";
    ctx.globalAlpha = 1;
    const wide = w * 1.2;
    for (let i = 0; i < 26; i++) {
      const at = (salt: string) => hash01(`light${i}${salt}`);
      const depth = 0.03 + at("z") * 0.1;
      const along = at("x") * wide + now * 0.006 * (at("v") - 0.5) + view.x * scale * depth;
      const x = (((along % wide) + wide) % wide) - w * 0.1;
      const y =
        shore * (0.06 + at("y") * 0.86) +
        Math.sin(now / 5200 + at("s") * TURN) * shore * 0.03 +
        view.y * scale * depth;
      const r = w * (0.004 + at("r") ** 2.4 * 0.034);
      const color = lights[i % lights.length] as string;
      // Small ones are sharper and brighter, as if they were nearer to the focus.
      const alpha = (dark ? 0.1 : 0.09) * (0.5 + 0.5 * at("a")) * (1 + 1.6 * (1 - at("r")));
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, rgba(color, alpha * 0.6));
      g.addColorStop(0.78, rgba(color, alpha));
      g.addColorStop(1, rgba(color, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TURN);
      ctx.fill();
    }
    ctx.globalCompositeOperation = "source-over";
  }

  /** Rings spread on the water around the reflection of a node that works. */
  private rings(
    ctx: CanvasRenderingContext2D,
    { x, y, color, key }: Drop,
    scale: number,
    shore: number,
    h: number,
    now: number,
  ): void {
    const depth = h - shore;
    const at = shore + Math.min(Math.max((shore - y * scale) * FLAT, depth * 0.12), depth * 0.85);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, shore, ctx.canvas.width, depth);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.3;
    for (let i = 0; i < 3; i++) {
      const t = (now / 2800 + i / 3 + hash01(key)) % 1;
      const r = 8 + t * depth * 0.9;
      ctx.globalAlpha = Math.min(t * 6, 1) * (1 - t) ** 1.5 * 0.7;
      ctx.beginPath();
      ctx.ellipse(x * scale, at, r, r * 0.24, 0, 0, TURN);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Darker corners and a fine grain: without it soft light shows steps on a dark ground. */
  private film(ctx: CanvasRenderingContext2D, w: number, h: number, { bg, dark }: Tones): void {
    const g = ctx.createRadialGradient(w / 2, h * 0.46, w * 0.25, w / 2, h * 0.46, w * 0.68);
    g.addColorStop(0, rgba(bg, 0));
    g.addColorStop(1, rgba(bg, dark ? 0.72 : 0.5));
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    const pattern = ctx.createPattern(this.noise(), "repeat");
    if (!pattern) return;
    ctx.globalAlpha = dark ? 0.016 : 0.02;
    ctx.fillStyle = pattern;
    ctx.fillRect(0, 0, w, h);
    ctx.globalAlpha = 1;
  }

  private noise(): HTMLCanvasElement {
    if (this.grain) return this.grain;
    const cv = document.createElement("canvas");
    cv.width = 192;
    cv.height = 192;
    const ctx = cv.getContext("2d");
    if (ctx) {
      const data = ctx.createImageData(cv.width, cv.height);
      for (let i = 0; i < data.data.length; i += 4) {
        const v = Math.random() * 255;
        data.data.set([v, v, v, 255], i);
      }
      ctx.putImageData(data, 0, 0);
    }
    this.grain = cv;
    return cv;
  }
}

/** The colours of the sky, painted once. */
function sky(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  { bg, dark }: Tones,
  lights: string[],
): void {
  const shore = h * SHORE;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  // The colours of the kinds are made for thin lines: deeper ones suit a large ground.
  ctx.filter = dark ? "saturate(2.4) brightness(0.62)" : "saturate(1.6)";
  const wash = (color: string | undefined, x: number, y: number, r: number, alpha: number) =>
    light(ctx, { x, y }, r, color ?? bg, dark ? alpha : alpha / 2, 0.45);
  wash(lights[2], w * 0.14, shore * 0.05, w * 0.62, 0.34);
  wash(lights[0], w * 0.6, -shore * 0.15, w * 0.5, 0.26);
  wash(lights[4], w * 0.97, shore * 0.95, w * 0.48, 0.3);
  wash(lights[1], w * 0.34, shore * 1.05, w * 0.36, 0.17);
  ctx.filter = "none";
}

/** The picture upside down, line by line: the lines sway while the session works. */
function water(
  ctx: CanvasRenderingContext2D,
  picture: HTMLCanvasElement,
  w: number,
  h: number,
  { bg, fg, dark }: Tones,
  now: number,
  busy: number,
): void {
  const shore = h * SHORE;
  const depth = h - shore;
  ctx.globalAlpha = 1;
  ctx.fillStyle = bg;
  ctx.fillRect(0, shore, w, depth);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, shore, w, depth);
  ctx.clip();
  const line = 2;
  for (let y = 0; y < depth; y += line) {
    const near = y / depth;
    const from = shore - (y + line) / FLAT;
    if (from < 0) break;
    const sway =
      busy *
      (Math.sin(y * 0.21 - now / 700) * (0.4 + near * 3.2) +
        Math.sin(y * 0.07 + now / 1300) * near * 4);
    ctx.globalAlpha = (dark ? 0.78 : 0.5) * (1 - near * 0.72);
    // Wider than the canvas, so that no edge shows when a line sways.
    ctx.drawImage(picture, 0, from, w, line / FLAT, sway - 8, shore + y, w + 16, line);
  }
  ctx.restore();
  // The shore: a thin line of light, brighter in the middle, with a soft gleam under it.
  for (const [alpha, y, tall] of [
    [0.4, shore - 0.5, 1],
    [0.06, shore, 3],
    [0.03, shore, 8],
  ] as const) {
    const g = ctx.createLinearGradient(0, 0, w, 0);
    g.addColorStop(0, rgba(fg, 0));
    g.addColorStop(0.5, rgba(fg, dark ? alpha : alpha * 0.6));
    g.addColorStop(1, rgba(fg, 0));
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.fillRect(0, y, w, tall);
  }
}

/** The moons on their orbit: they go round while the component works. */
function moons(
  ctx: CanvasRenderingContext2D,
  p: Point,
  r: number,
  key: string,
  count: number,
  color: string,
  spin: number,
  px: number,
  alpha: number,
): void {
  if (count === 0) return;
  const d = r + 9 * px;
  ctx.globalAlpha = alpha * 0.22;
  ctx.strokeStyle = color;
  ctx.lineWidth = px;
  ctx.beginPath();
  ctx.arc(p.x, p.y, d, 0, TURN);
  ctx.stroke();
  const start = hash01(key) * TURN + spin / 700;
  ctx.fillStyle = color;
  for (let i = 0; i < count; i++) {
    // Close together, as a short string of beads: a full circle would read as a ring.
    const turn = start + i * (0.34 + 5 / Math.max(r / px, 12) / 4);
    ctx.globalAlpha = alpha * (1 - i / (count + 3));
    ctx.beginPath();
    ctx.arc(p.x + Math.cos(turn) * d, p.y + Math.sin(turn) * d, 2.1 * px, 0, TURN);
    ctx.fill();
  }
}
