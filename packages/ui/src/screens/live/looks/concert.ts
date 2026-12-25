/**
 * Concert: a poster for a small hall, printed in two inks. Components are instruments,
 * links are strings: a string sounds, and its notes fly, only while a call runs on it. An
 * agent is a record: it turns, with the needle on it, while the agent works. The hall
 * raises its hands with the session and stands still in the pauses. `sound.ts` plays it.
 */
import type { Point } from "../../graph/draw.ts";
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
  putUnder,
  rgba,
  type Scene,
  signals,
  TURN,
} from "./look.ts";

const PAPER = "#f0e6d2";
const NIGHT = "#12100f";
const RED = "#c8412c";

type Ctx = CanvasRenderingContext2D;

/** An instrument: `s` is its size, `t` its own time, which stops with the work. */
interface Part {
  ctx: Ctx;
  x: number;
  y: number;
  s: number;
  t: number;
  /** 0 at rest, 1 just struck. */
  hit: number;
  active: boolean;
}

/** A shape in the dark ink with a light rim. */
function cut(ctx: Ctx, draw: () => void, fill = NIGHT): void {
  ctx.beginPath();
  draw();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();
}

function lines(ctx: Ctx, points: readonly (readonly [number, number, number, number])[]): void {
  ctx.beginPath();
  for (const [x0, y0, x1, y1] of points) {
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
  }
  ctx.stroke();
}

function drum({ ctx, x, y, s, hit }: Part): void {
  const top = y - s * 0.32;
  cut(ctx, () => {
    ctx.moveTo(x - s * 0.8, top);
    ctx.lineTo(x - s * 0.8, y + s * 0.38);
    ctx.ellipse(x, y + s * 0.38, s * 0.8, s * 0.26, 0, Math.PI, 0, true);
    ctx.lineTo(x + s * 0.8, top);
  });
  const zig = Array.from({ length: 6 }, (_, i): [number, number, number, number] => {
    const [a, b] = [-0.8 + i * 0.267, -0.8 + (i + 1) * 0.267];
    const drop = (v: number) => Math.sqrt(Math.max(1 - (v / 0.8) ** 2, 0)) * 0.26;
    const up = i % 2 === 0;
    const at = (v: number, high: boolean) => (high ? top + drop(v) * s : y + (0.38 + drop(v)) * s);
    return [x + a * s, at(a, up), x + b * s, at(b, !up)];
  });
  lines(ctx, zig);
  cut(ctx, () => ctx.ellipse(x, top, s * 0.8, s * 0.26, 0, 0, TURN), PAPER);
  const lift = (1 - hit) * 0.34;
  for (const side of [1, -1]) {
    const own = side > 0 ? lift : 0.34 - lift;
    lines(ctx, [
      [x + side * s * 0.16, top - own * s, x + side * s * 0.95, top - s * (0.42 + own * 1.4)],
    ]);
  }
}

function speaker({ ctx, x, y, s, hit }: Part): void {
  cut(ctx, () => ctx.roundRect(x - s * 0.66, y - s * 0.95, s * 1.32, s * 1.9, s * 0.1));
  for (const [dy, r] of [
    [-0.5, 0.26],
    [0.3, 0.5],
  ] as const) {
    const push = r * (1 + hit * 0.1);
    cut(ctx, () => ctx.arc(x, y + dy * s, push * s, 0, TURN), "#2a2421");
    cut(ctx, () => ctx.arc(x, y + dy * s, push * s * 0.42, 0, TURN), PAPER);
  }
}

function guitar({ ctx, x, y, s, t, active }: Part): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(0.62);
  cut(ctx, () => ctx.rect(-s * 0.09, -s * 1.3, s * 0.18, s * 1.1));
  cut(ctx, () => ctx.rect(-s * 0.15, -s * 1.5, s * 0.3, s * 0.24), PAPER);
  cut(ctx, () => {
    ctx.moveTo(0, -s * 0.36);
    ctx.bezierCurveTo(s * 0.66, -s * 0.46, s * 0.4, s * 0.08, s * 0.5, s * 0.2);
    ctx.bezierCurveTo(s * 0.86, s * 0.94, -s * 0.86, s * 0.94, -s * 0.5, s * 0.2);
    ctx.bezierCurveTo(-s * 0.4, s * 0.08, -s * 0.66, -s * 0.46, 0, -s * 0.36);
  });
  cut(ctx, () => ctx.arc(0, s * 0.12, s * 0.17, 0, TURN), PAPER);
  for (const dx of [-0.045, 0, 0.045]) {
    const sway = active ? Math.sin(t / 24 + dx * 60) * s * 0.03 : 0;
    ctx.beginPath();
    ctx.moveTo(dx * s, -s * 1.3);
    ctx.quadraticCurveTo(dx * s + sway * 2, -s * 0.4, dx * s, s * 0.5);
    ctx.stroke();
  }
  ctx.restore();
}

function cymbal({ ctx, x, y, s, t, hit, active }: Part): void {
  lines(ctx, [
    [x, y - s * 0.5, x, y + s * 0.6],
    [x, y + s * 0.6, x - s * 0.5, y + s * 0.95],
    [x, y + s * 0.6, x + s * 0.5, y + s * 0.95],
  ]);
  const tilt = 0.12 + (active ? Math.sin(t / 60) * 0.16 * (0.3 + hit) : 0);
  cut(ctx, () => ctx.ellipse(x, y - s * 0.42, s * 0.92, s * 0.17, tilt, 0, TURN), PAPER);
  cut(ctx, () => ctx.ellipse(x, y - s * 0.52, s * 0.2, s * 0.1, tilt, 0, TURN));
}

function keys({ ctx, x, y, s, t, active }: Part): void {
  cut(ctx, () => ctx.roundRect(x - s, y - s * 0.5, s * 2, s, s * 0.08));
  const pressed = active ? Math.floor(t / 208) % 7 : -1;
  for (let i = 0; i < 7; i++) {
    const down = i === pressed ? 0.06 : 0;
    const left = x + s * (-0.9 + i * 0.257);
    cut(
      ctx,
      () => ctx.rect(left, y - s * (0.2 - down), s * 0.257, s * 0.6),
      i === pressed ? RED : PAPER,
    );
  }
  ctx.fillStyle = NIGHT;
  for (const i of [1, 2, 4, 5, 6])
    ctx.fillRect(x + s * (-0.98 + i * 0.257), y - s * 0.2, s * 0.15, s * 0.34);
}

/** A stand with a sheet. */
function sheet({ ctx, x, y, s }: Part): void {
  lines(ctx, [
    [x, y + s * 0.3, x, y + s * 0.8],
    [x, y + s * 0.8, x - s * 0.4, y + s],
    [x, y + s * 0.8, x + s * 0.4, y + s],
  ]);
  cut(ctx, () => ctx.rect(x - s * 0.72, y - s * 0.85, s * 1.44, s * 1.15), PAPER);
  ctx.save();
  ctx.strokeStyle = NIGHT;
  ctx.fillStyle = NIGHT;
  ctx.lineWidth *= 0.5;
  for (const dy of [-0.62, -0.18])
    lines(
      ctx,
      [0, 1, 2, 3].map((i) => {
        const at = y + s * (dy + i * 0.08);
        return [x - s * 0.6, at, x + s * 0.6, at];
      }),
    );
  for (let i = 0; i < 5; i++)
    note(ctx, { x: x + s * (-0.45 + i * 0.22), y: y - s * (0.42 - (i % 3) * 0.1) }, s * 0.16);
  ctx.restore();
}

function microphone({ ctx, x, y, s }: Part): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.5);
  cut(ctx, () => {
    ctx.moveTo(-s * 0.2, -s * 0.2);
    ctx.lineTo(s * 0.2, -s * 0.2);
    ctx.lineTo(s * 0.11, s);
    ctx.lineTo(-s * 0.11, s);
    ctx.closePath();
  });
  cut(ctx, () => ctx.arc(0, -s * 0.5, s * 0.42, 0, TURN), PAPER);
  ctx.strokeStyle = NIGHT;
  for (const d of [-0.2, 0, 0.2])
    lines(ctx, [
      [-s * 0.36, (-0.5 + d) * s, s * 0.36, (-0.5 + d) * s],
      [d * s, -s * 0.86, d * s, -s * 0.14],
    ]);
  ctx.restore();
}

function metronome({ ctx, x, y, s, t, active }: Part): void {
  cut(ctx, () => {
    ctx.moveTo(x - s * 0.34, y - s * 0.9);
    ctx.lineTo(x + s * 0.34, y - s * 0.9);
    ctx.lineTo(x + s * 0.68, y + s * 0.85);
    ctx.lineTo(x - s * 0.68, y + s * 0.85);
    ctx.closePath();
  });
  const a = active ? Math.sin(t / 265) * 0.5 : 0.36;
  const end = { x: x + Math.sin(a) * s * 1.35, y: y + s * 0.5 - Math.cos(a) * s * 1.35 };
  lines(ctx, [[x, y + s * 0.5, end.x, end.y]]);
  const at = { x: x + (end.x - x) * 0.62, y: y + s * 0.5 + (end.y - y - s * 0.5) * 0.62 };
  cut(ctx, () => ctx.arc(at.x, at.y, s * 0.13, 0, TURN), PAPER);
}

function trumpet({ ctx, x, y, s, hit }: Part): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(-0.32);
  const bell = 0.5 + hit * 0.08;
  cut(ctx, () => ctx.roundRect(-s * 0.55, -s * 0.12, s * 0.85, s * 0.5, s * 0.22));
  cut(
    ctx,
    () => {
      ctx.moveTo(-s, -s * 0.16);
      ctx.lineTo(s * 0.3, -s * 0.16);
      ctx.quadraticCurveTo(s * 0.75, -s * 0.18, s, -s * bell);
      ctx.lineTo(s, s * bell * 0.8);
      ctx.quadraticCurveTo(s * 0.75, s * 0.06, s * 0.3, s * 0.04);
      ctx.lineTo(-s, s * 0.04);
      ctx.closePath();
    },
    PAPER,
  );
  for (const dx of [-0.32, -0.12, 0.08])
    cut(ctx, () => ctx.rect(dx * s, -s * 0.44, s * 0.11, s * 0.72));
  ctx.restore();
}

/** Pipes of an organ. */
function organ({ ctx, x, y, s, t, active }: Part): void {
  const tall = [0.7, 1.05, 1.45, 1.8, 1.45, 1.05, 0.7];
  tall.forEach((h, i) => {
    const left = x + s * (-0.91 + i * 0.26);
    const lit = active && Math.floor(t / 208) % 7 === (i * 3) % 7;
    cut(
      ctx,
      () => ctx.roundRect(left, y + s * 0.62 - h * s, s * 0.24, h * s, s * 0.08),
      lit ? RED : PAPER,
    );
    ctx.fillStyle = NIGHT;
    ctx.fillRect(left + s * 0.06, y + s * 0.36, s * 0.12, s * 0.09);
  });
  cut(ctx, () => ctx.rect(x - s, y + s * 0.6, s * 2, s * 0.34));
}

function accordion({ ctx, x, y, s, t, active }: Part): void {
  const wide = s * (active ? 0.72 + 0.16 * Math.sin(t / 420) : 0.62);
  const folds = 7;
  cut(ctx, () => ctx.rect(x - wide, y - s * 0.6, wide * 2, s * 1.2), PAPER);
  ctx.save();
  ctx.strokeStyle = NIGHT;
  lines(
    ctx,
    Array.from({ length: folds }, (_, i) => {
      const at = x - wide + ((i + 0.5) / folds) * wide * 2;
      return [at, y - s * 0.6, at, y + s * 0.6];
    }),
  );
  ctx.restore();
  for (const side of [1, -1]) {
    const left = side > 0 ? x + wide : x - wide - s * 0.34;
    cut(ctx, () => ctx.roundRect(left, y - s * 0.72, s * 0.34, s * 1.44, s * 0.08));
    ctx.fillStyle = PAPER;
    for (let i = 0; i < 5; i++)
      ctx.fillRect(left + s * 0.1, y + s * (-0.54 + i * 0.25), s * 0.14, s * 0.08);
  }
}

function radio({ ctx, x, y, s, hit, active }: Part): void {
  lines(ctx, [[x + s * 0.5, y - s * 0.5, x + s * 0.85, y - s * 1.15]]);
  cut(ctx, () => ctx.roundRect(x - s, y - s * 0.52, s * 2, s * 1.2, s * 0.16));
  cut(ctx, () => ctx.arc(x - s * 0.42, y + s * 0.08, s * (0.38 + hit * 0.04), 0, TURN), PAPER);
  cut(
    ctx,
    () => ctx.rect(x + s * 0.12, y - s * 0.28, s * 0.66, s * 0.26),
    active ? "#ffcf70" : "#3a312b",
  );
  for (const dx of [0.26, 0.62])
    cut(ctx, () => ctx.arc(x + dx * s, y + s * 0.32, s * 0.12, 0, TURN), PAPER);
}

function fork({ ctx, x, y, s, t, active }: Part): void {
  const sway = active ? Math.sin(t / 20) * s * 0.05 : 0;
  ctx.save();
  ctx.lineWidth *= 3.4;
  ctx.beginPath();
  ctx.moveTo(x - s * 0.34 + sway, y - s);
  ctx.lineTo(x - s * 0.34, y - s * 0.1);
  ctx.quadraticCurveTo(x - s * 0.34, y + s * 0.26, x, y + s * 0.26);
  ctx.quadraticCurveTo(x + s * 0.34, y + s * 0.26, x + s * 0.34, y - s * 0.1);
  ctx.lineTo(x + s * 0.34 - sway, y - s);
  ctx.moveTo(x, y + s * 0.26);
  ctx.lineTo(x, y + s);
  ctx.stroke();
  ctx.restore();
}

const BAND: Record<string, (part: Part) => void> = {
  agent: microphone,
  tool: drum,
  mcpServer: speaker,
  skill: guitar,
  hook: cymbal,
  command: keys,
  instruction: sheet,
  document: sheet,
  approval: metronome,
  push: trumpet,
  build: organ,
  deploy: accordion,
  pod: radio,
  test: fork,
};

/** An eighth: a head, a stem and a flag. `s` is its height. */
function note(ctx: Ctx, { x, y }: Point, s: number): void {
  ctx.beginPath();
  ctx.ellipse(x, y, s * 0.24, s * 0.17, -0.4, 0, TURN);
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(x + s * 0.17, y - s * 0.04);
  ctx.lineTo(x + s * 0.17, y - s);
  ctx.lineTo(x + s * 0.25, y - s);
  ctx.quadraticCurveTo(x + s * 0.32, y - s * 0.74, x + s * 0.52, y - s * 0.62);
  ctx.quadraticCurveTo(x + s * 0.42, y - s * 0.66, x + s * 0.25, y - s * 0.68);
  ctx.lineTo(x + s * 0.25, y);
  ctx.fill();
}

/** A record: the light on it goes round, its needle is down while it plays. */
function record({ ctx, x, y, s, t, active }: Part, color: string, main: boolean): void {
  cut(ctx, () => ctx.arc(x, y, s, 0, TURN), "#0b0908");
  ctx.save();
  ctx.lineWidth *= 0.35;
  ctx.globalAlpha *= 0.35;
  for (const far of main ? [0.9, 0.8, 0.7, 0.6, 0.5] : [0.85, 0.68, 0.52]) {
    ctx.beginPath();
    ctx.arc(x, y, s * far, 0, TURN);
    ctx.stroke();
  }
  ctx.restore();
  const turn = t / 420 + 0.6;
  ctx.fillStyle = "rgba(240, 230, 210, 0.2)";
  for (const side of [0, Math.PI]) {
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, s * 0.95, turn + side, turn + side + 0.42);
    ctx.closePath();
    ctx.fill();
  }
  cut(ctx, () => ctx.arc(x, y, s * 0.36, 0, TURN), color);
  // Words on the label show that it turns.
  ctx.save();
  ctx.strokeStyle = NIGHT;
  ctx.beginPath();
  ctx.arc(x, y, s * 0.24, turn, turn + 1.9);
  ctx.stroke();
  ctx.restore();
  cut(ctx, () => ctx.arc(x, y, s * 0.05, 0, TURN), PAPER);
  const from = { x: x + s * 1.12, y: y - s * 0.98 };
  const to = active ? { x: x + s * 0.5, y: y + s * 0.42 } : { x: x + s * 1.24, y: y + s * 0.5 };
  ctx.save();
  ctx.lineWidth *= 1.9;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.quadraticCurveTo(x + s * 1.16, y, to.x, to.y);
  ctx.stroke();
  ctx.restore();
  cut(ctx, () => ctx.arc(from.x, from.y, s * 0.14, 0, TURN), PAPER);
  cut(ctx, () => ctx.arc(to.x, to.y, s * 0.08, 0, TURN), RED);
}

export class Concert implements Look {
  readonly room = 0.93;
  readonly own = { bg: "#1b1715", fg: "#fbf3e2", fg2: "#dccfb8", muted: "#a3967f", dark: true };
  private readonly layers = new Layers();

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    if (!open) {
      ctx.globalAlpha = Math.min(alpha * 1.3, 0.8);
      ctx.strokeStyle = PAPER;
      ctx.lineWidth = Math.max(width * 0.35, 0.9 * px);
      way.trace(ctx);
      ctx.stroke();
      if (warm > 0) {
        ctx.globalAlpha = warm;
        ctx.strokeStyle = to;
        ctx.lineWidth = 3.2 * px;
        ctx.stroke();
      }
      return;
    }
    const [a, b] = [way.at(0), way.at(1)];
    const side = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
    // The string swings between its two ends; the paler lines are where it just was.
    const waves = Math.max(Math.round(way.long / 130), 2);
    for (const [late, share] of [
      [0, 1],
      [55, 0.5],
      [110, 0.28],
    ] as const) {
      const swing = still ? 1 : Math.cos((now - late) / 46);
      ctx.globalAlpha = share;
      ctx.strokeStyle = late === 0 ? mix(to, PAPER, 0.35) : to;
      ctx.lineWidth = (late === 0 ? 2.4 : 1.6) * px;
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const t = i / 48;
        const p = way.at(t);
        const off = Math.sin(t * Math.PI * waves) * Math.sin(t * Math.PI) * swing * 8 * px;
        ctx.lineTo(p.x + Math.cos(side) * off, p.y + Math.sin(side) * off);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    const fly = still ? [0.35, 0.65] : signals(way, now, 0.13, 78);
    fly.forEach((t, i) => {
      const p = way.at(t);
      const up = 11 * px * (i % 2 ? 1 : -0.6) + 4 * px;
      ctx.fillStyle = i % 2 ? PAPER : mix(to, PAPER, 0.15);
      note(ctx, { x: p.x + Math.cos(side) * up, y: p.y - Math.abs(up) }, 17 * px);
    });
  }

  body(b: Body): undefined {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px } = b;
    const seen = alpha * (0.42 + 0.58 * lit);
    const seed = hash01(key);
    // The second ink is a little off, as on a cheap poster.
    const off = { x: p.x - r * 0.14, y: p.y + r * 0.12 };
    ctx.globalAlpha = seen * (active ? 0.95 : 0.55);
    ctx.fillStyle = mix(color, NIGHT, active ? 0.05 : 0.35);
    ctx.beginPath();
    for (let i = 0; i < 14; i++) {
      const a = (i / 14) * TURN;
      const far = r * (1.12 + 0.12 * dice(seed * 90, i));
      ctx.lineTo(off.x + Math.cos(a) * far, off.y + Math.sin(a) * far);
    }
    ctx.closePath();
    ctx.fill();
    const beat = (spin / 416) % 1;
    const hit = active ? (1 - beat) ** 3 : 0;
    if (active) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 2 * px;
      ctx.globalAlpha = seen * (1 - beat);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * (1.2 + beat * 0.7), 0, TURN);
      ctx.stroke();
    }
    ctx.globalAlpha = seen;
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = Math.max(r * 0.055, 1.1 * px);
    ctx.lineJoin = "round";
    const part = { ctx, x: p.x, y: p.y, s: r * 0.82, t: spin, hit, active };
    if (main) record({ ...part, s: r * 0.95 }, color, true);
    else (BAND[kind] ?? radio)(part);
    // Uses are counted as on a wall: strokes under it.
    const strokes = main ? 0 : marksOfUses(uses);
    ctx.lineWidth = 1.5 * px;
    for (let i = 0; i < strokes; i++) {
      const x = p.x + (i - (strokes - 1) / 2) * 5 * px;
      lines(ctx, [[x, p.y + r * 1.02, x + 1.4 * px, p.y + r * 1.02 + 6 * px]]);
    }
    return undefined;
  }

  under({ ctx, size, view, drops, main, now, busy }: Scene): void {
    const layer = this.layers.get("scene", size, 1600);
    const wall = this.layers.once("wall", size, 1600, "wall", paintWall);
    if (!layer || !wall) return;
    const { ctx: s, cv } = layer;
    const { width: w, height: h } = cv;
    const scale = w / size.w;
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    s.globalCompositeOperation = "source-over";
    s.drawImage(wall.cv, 0, 0, w, h);
    // One big red disc behind the record.
    const sun = { x: main.x * scale, y: main.y * scale };
    const r = Math.max(150 * view.k * scale, 70 * scale);
    s.globalAlpha = 0.3 + 0.38 * busy;
    s.fillStyle = RED;
    s.beginPath();
    s.arc(sun.x - r * 0.1, sun.y + r * 0.06, r, 0, TURN);
    s.fill();
    // Five lines of a stave run through the hall and wave with the music.
    s.strokeStyle = PAPER;
    s.lineWidth = 1.2 * scale;
    s.globalAlpha = 0.1 + 0.14 * busy;
    for (let i = 0; i < 5; i++) {
      s.beginPath();
      for (let x = 0; x <= w + 24; x += 24) {
        const wave = Math.sin(x / (170 * scale) + now / 1500 + i * 0.16) * 26 * scale;
        const slow = Math.sin(x / (430 * scale) - now / 3300) * 40 * scale;
        s.lineTo(x, h * 0.46 + (i - 2) * 17 * scale + (wave + slow) * (0.35 + 0.65 * busy));
      }
      s.stroke();
    }
    s.globalAlpha = 1;
    // A lamp under the ceiling for everyone who plays.
    for (const drop of drops) {
      const at = { x: drop.x * scale, y: drop.y * scale };
      const from = { x: w * (0.2 + 0.6 * hash01(drop.key)), y: -20 };
      const g = s.createLinearGradient(from.x, from.y, at.x, at.y);
      g.addColorStop(0, rgba(drop.color, 0.42));
      g.addColorStop(1, rgba(drop.color, 0.03));
      s.fillStyle = g;
      s.beginPath();
      s.moveTo(from.x - 5, from.y);
      s.lineTo(from.x + 5, from.y);
      s.lineTo(at.x + 64 * scale, at.y + 14 * scale);
      s.lineTo(at.x - 64 * scale, at.y + 14 * scale);
      s.fill();
      light(s, at, 130 * scale, drop.color, 0.4);
    }
    crowd(s, w, h, scale * Math.max(size.w / 1300, 1), now, busy);
    putUnder(ctx, cv);
  }
}

/** The dark wall of the hall with the grain of a print. */
function paintWall({ ctx, cv }: { ctx: Ctx; cv: HTMLCanvasElement }): void {
  const { width: w, height: h } = cv;
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, "#1f1714");
  g.addColorStop(0.7, "#15110f");
  g.addColorStop(1, "#0c0a09");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 5200; i++) {
    ctx.fillStyle = dice(i, 1) > 0.5 ? "rgba(240, 230, 210, 0.05)" : "rgba(0, 0, 0, 0.22)";
    const size = 1 + dice(i, 4) * 1.6;
    ctx.fillRect(dice(i, 2) * w, dice(i, 3) * h, size, size);
  }
}

/** Heads in front of the stage; hands go up and swing while the band plays. */
function crowd(s: Ctx, w: number, h: number, scale: number, now: number, busy: number): void {
  const step = 34 * scale;
  s.fillStyle = "#050404";
  s.strokeStyle = "#050404";
  s.lineCap = "round";
  for (let i = -1; i * step < w + step; i++) {
    const x = (i + 0.35 * dice(i, 1)) * step;
    const bob = Math.sin(now / 208 + i * 0.7) * 2.4 * scale * busy;
    const r = (10 + 5 * dice(i, 2)) * scale;
    const y = h - (13 + 13 * dice(i, 3)) * scale + bob;
    s.beginPath();
    s.arc(x, y, r, 0, TURN);
    s.fill();
    s.beginPath();
    s.ellipse(x, y + r * 2.3, r * 1.9, r * 1.6, 0, 0, TURN);
    s.fill();
    if (dice(i, 4) < 0.55) continue;
    const up = busy * (24 + 16 * dice(i, 5)) * scale;
    const swing = Math.sin(now / 620 + i) * 7 * scale;
    s.lineWidth = 6 * scale;
    s.beginPath();
    s.moveTo(x + r, y + r * 1.4);
    s.quadraticCurveTo(x + r * 1.7, y - up * 0.3, x + r * 1.4 + swing, y - up);
    s.stroke();
    if (dice(i, 6) > 0.72) {
      s.fillStyle = rgba("#fff1cf", 0.25 + 0.6 * busy);
      s.fillRect(x + r * 1.4 + swing - 2.4 * scale, y - up - 9 * scale, 5 * scale, 8 * scale);
      s.fillStyle = "#050404";
    }
  }
}
