/**
 * OIIA: the cat of the meme. It stands and looks at you; while a call runs it spins to its
 * words, stops, looks at you again, and spins on. Links are its tails, and the scenery is
 * the same cat, very near and out of focus.
 */
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  Layers,
  type Link,
  type Look,
  light,
  mix,
  onGround,
  putUnder,
  type Scene,
  signals,
  TURN,
} from "./look.ts";
import { type Pose, tabby } from "./tabby.ts";

/** What it says, a step each; a space is a step in which it stands and looks. */
export const WORDS = "OIIAIOOIIIAI    ";
export const WORD_MS = 130;
/** Pictures of one turn, and the steps it takes. */
const SPINS = 12;
const TURN_MS = WORD_MS * 3;
/** At rest it stands a little to the side. */
const REST = 0.085;
const KEY_GREEN = "#19e04a";
const FUR = "#8d8172";
const STRIPE = "#4a413a";

function canvas(w: number, h: number) {
  const cv = document.createElement("canvas");
  cv.width = w;
  cv.height = h;
  return { cv, ctx: cv.getContext("2d") };
}

/** One picture of the cat, cut out as people cut out pictures: with a rim. */
function cut(pose: Pose, turn: number, rim?: string): HTMLCanvasElement {
  const { w, h, data } = tabby(pose, turn);
  const { cv: plain, ctx: p } = canvas(w, h);
  if (!p) return plain;
  const picture = p.createImageData(w, h);
  picture.data.set(data);
  p.putImageData(picture, 0, 0);
  if (!rim) return plain;
  const { cv: flat, ctx: f } = canvas(w, h);
  const { cv, ctx } = canvas(w, h);
  if (!f || !ctx) return plain;
  f.drawImage(plain, 0, 0);
  f.globalCompositeOperation = "source-in";
  f.fillStyle = rim;
  f.fillRect(0, 0, w, h);
  const wide = w / 52;
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TURN;
    ctx.drawImage(flat, Math.cos(a) * wide, Math.sin(a) * wide);
  }
  ctx.drawImage(plain, 0, 0);
  return cv;
}

/** A letter as captions of memes have it, of a face whose O stays open when it is small. */
function letter(ctx: CanvasRenderingContext2D, x: number, y: number, high: number, word: string) {
  ctx.font = `900 ${high}px "Arial Black", system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.lineJoin = "round";
  ctx.lineWidth = high * 0.24;
  ctx.strokeStyle = "#000000";
  ctx.strokeText(word, x, y + high * 0.36);
  ctx.fillStyle = "#ffffff";
  ctx.fillText(word, x, y + high * 0.36);
}

export class Oiia implements Look {
  readonly room = 1;
  readonly own = { bg: "#10130f", fg: "#ffffff", fg2: "#d8ddd4", muted: "#9aa396", dark: true };
  private readonly layers = new Layers();
  private readonly cats = new Map<string, HTMLCanvasElement>();

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    const wide = Math.max(width, 2.6 * px);
    // A tail with its stripes. It lies still until somebody calls.
    ctx.lineCap = "round";
    ctx.globalAlpha = open ? 1 : Math.min(alpha * 1.6, 0.85);
    ctx.strokeStyle = FUR;
    ctx.lineWidth = wide;
    ctx.stroke();
    ctx.lineCap = "butt";
    ctx.setLineDash([wide * 1.1, wide * 2.2]);
    ctx.strokeStyle = STRIPE;
    ctx.stroke();
    ctx.setLineDash([]);
    if (warm > 0 && !open) {
      ctx.globalAlpha = warm;
      ctx.strokeStyle = to;
      ctx.lineWidth = wide + 2 * px;
      ctx.stroke();
    }
    if (!open) return;
    ctx.globalAlpha = 0.5;
    ctx.strokeStyle = KEY_GREEN;
    ctx.lineWidth = wide + 5 * px;
    ctx.stroke();
    ctx.globalAlpha = 1;
    const words = still ? [0.2, 0.4, 0.6, 0.8] : signals(way, now, 0.17, 38);
    words.forEach((at, i) => {
      const p = way.at(at);
      // The first in a row is the first that is said.
      letter(ctx, p.x, p.y, 15 * px, WORDS[words.length - 1 - i] as string);
    });
  }

  body({ ctx, p, r, key, color, lit, alpha, active, spin, px }: Body): undefined {
    const seen = alpha * (0.35 + 0.65 * lit);
    const step = Math.floor(spin / WORD_MS);
    const word = WORDS[step % WORDS.length] as string;
    const spins = active && word !== " ";
    ctx.globalAlpha = seen * 0.5;
    ctx.fillStyle = "#000000";
    ctx.beginPath();
    ctx.ellipse(p.x, p.y + r * 1.02, r * 1.05, r * 0.26, 0, 0, TURN);
    ctx.fill();
    const turn = spins ? Math.floor(((spin % TURN_MS) / TURN_MS) * SPINS) / SPINS : REST;
    // Not two cats look the same way.
    const mirror = !spins && hash01(`${key}~`) > 0.5;
    const picture = this.cat(spins ? "spins" : "stands", turn, color);
    const side = r * 3.5;
    ctx.globalAlpha = seen;
    ctx.save();
    ctx.translate(p.x, p.y);
    if (mirror) ctx.scale(-1, 1);
    ctx.drawImage(picture, -side / 2, -side / 2, side, side);
    ctx.restore();
    if (!spins) return undefined;
    // Its words fly up, the last four of them.
    for (let i = 0; i < 4 && i <= step % WORDS.length; i++) {
      const t = (i + (spin % WORD_MS) / WORD_MS) / 4;
      const said = step - i;
      const to = said % 2 ? 1 : -1;
      ctx.globalAlpha = seen * Math.min((1 - t) * 2, 1);
      const at = { x: p.x + to * r * (1 + t * 0.6), y: p.y - r * (0.5 + t * 1.1) };
      letter(ctx, at.x, at.y, (13 + 5 * t) * px + r * 0.2, WORDS[said % WORDS.length] as string);
    }
    ctx.globalAlpha = seen;
    return undefined;
  }

  private cat(pose: Pose, turn: number, rim?: string): HTMLCanvasElement {
    const name = `${pose}|${turn}|${rim}`;
    const old = this.cats.get(name);
    if (old) return old;
    const made = cut(pose, turn, rim);
    this.cats.set(name, made);
    return made;
  }

  under({ ctx, size, drops, busy }: Scene): void {
    const ground = this.layers.once("near", size, 1200, "cat", ({ ctx: s, cv }) => {
      const { width: w, height: h } = cv;
      s.fillStyle = mix(KEY_GREEN, "#0c100b", 0.72);
      s.fillRect(0, 0, w, h);
      // Made small and then large again, a picture is out of focus.
      const side = 40;
      const { cv: small, ctx: t } = canvas(side, side);
      const { cv: soft, ctx: u } = canvas(side * 4, side * 4);
      if (!t || !u) return;
      for (const c of [t, u, s]) c.imageSmoothingQuality = "high";
      t.drawImage(this.cat("stands", REST), 0, 0, side, side);
      u.drawImage(small, 0, 0, side * 4, side * 4);
      const big = Math.min(h * 1.7, w * 1.1);
      s.drawImage(soft, w * 0.2 - big / 2, h * 0.52 - big / 2, big, big);
      s.fillStyle = "#0c100b";
      s.globalAlpha = 0.5;
      s.fillRect(0, 0, w, h);
      s.globalAlpha = 1;
    });
    const layer = this.layers.get("scene", size, 1200);
    if (!layer || !ground) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const scale = cv.width / size.w;
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 150 * scale, KEY_GREEN, 0.4);
    // Darker while it waits.
    s.globalAlpha = 0.35 * (1 - busy);
    s.fillStyle = "#000000";
    s.fillRect(0, 0, cv.width, cv.height);
    s.globalAlpha = 1;
    putUnder(ctx, cv);
  }
}
