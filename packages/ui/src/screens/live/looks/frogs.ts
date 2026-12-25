/**
 * Frogs: a set of bad stickers in a chat. Every component is an ugly frog in a hoodie of
 * its colour, with the thing and the face of its kind: a crooked line, one eye larger than
 * the other, heavy lids and the teeth of a man. A frog nobody has called yet sleeps with
 * one eye not quite shut, one that was called looks aside, one that works stares and its
 * line trembles. A call is the tongue of the agent: it is out, with flies on it, only
 * while the call runs.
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
  signals,
  TURN,
} from "./look.ts";

const CHAT = "#17212b";
const INK = "#0d120b";
const SKIN = "#64933f";
const SHADE = "#4b7430";
const LIP = "#c98078";
const GUM = "#a8434f";
const TOOTH = "#efe5b8";
const WHITE = "#f6f2dd";
const WATER = "#8fd3f5";
const TONGUE = "#f0718c";
const PAPER = "#f7f3e6";
const STEEL = "#c3ccd4";
/** The eyes are not a pair: one is larger, and they do not agree on where to look. */
const EYES = [
  { x: -0.36, y: -0.6, r: 0.34, tilt: -0.1 },
  { x: 0.46, y: -0.56, r: 0.27, tilt: 0.14 },
] as const;

type Eye = (typeof EYES)[number];
type Ctx = CanvasRenderingContext2D;
type Mood = "sleeps" | "rests" | "works";

/** What a frog looks like while it waits and while it works. */
interface Face {
  rest: "smirk" | "flat" | "frown";
  work: "teeth" | "scream" | "mumble";
  /** How far the lids hang while it waits, from 0 to 1. */
  lids: readonly [number, number];
  wet?: "tears" | "sweat";
  /** Large wet pupils: it wants something. */
  begs?: true;
}

/** A frog is drawn in units of its own size: its head goes from -1 to 1. */
interface Frog {
  ctx: Ctx;
  mood: Mood;
  works: boolean;
  /** Its own time, which stops with the work. */
  t: number;
  color: string;
}

/** A shape with the thick line of a sticker. */
function cut(ctx: Ctx, fill: string, draw: () => void): void {
  ctx.beginPath();
  draw();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.stroke();
}

function line(ctx: Ctx, wide: number, color: string, points: readonly number[]): void {
  ctx.save();
  ctx.lineWidth = wide;
  ctx.strokeStyle = color;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  ctx.stroke();
  ctx.restore();
}

/** A stick with a dark rim. */
function stick(ctx: Ctx, wide: number, color: string, points: readonly number[]): void {
  line(ctx, wide + 0.12, INK, points);
  line(ctx, wide, color, points);
}

/** A hand with fingers, which no frog should have. */
function paw(ctx: Ctx, x: number, y: number): void {
  const side = x < 0 ? 1 : -1;
  const fingers = [0, 1, 2, 3].map((i) => {
    const a = -0.95 + i * 0.52;
    return [x, y, x + side * Math.cos(a) * 0.25, y + Math.sin(a) * 0.21];
  });
  for (const f of fingers) line(ctx, 0.17, INK, f);
  cut(ctx, SKIN, () => ctx.ellipse(x - side * 0.04, y, 0.13, 0.13, 0, 0, TURN));
  for (const f of fingers) line(ctx, 0.08, SKIN, f);
}

/** From 0 to 1 and back, `ms` for both ways. */
const swing = (t: number, ms: number): number => 0.5 - 0.5 * Math.cos((t / ms) * TURN);

/** Every line is drawn by a bad hand; while a frog works it is drawn again and again. */
const hand = ({ works, t }: Frog): number => (works ? 1 + (Math.floor(t / 130) % 5) : 0);

/** A closed crooked line around the points. */
function lump(ctx: Ctx, points: readonly number[], seed: number): void {
  const at = (i: number): Point => {
    const n = (i * 2) % points.length;
    return {
      x: (points[n] ?? 0) + (dice(n, seed + 11) - 0.5) * 0.075,
      y: (points[n + 1] ?? 0) + (dice(n, seed + 23) - 0.5) * 0.075,
    };
  };
  const count = points.length / 2;
  for (let i = 0; i <= count; i++) {
    const [p, q] = [at(i), at(i + 1)];
    const half = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 };
    if (i === 0) ctx.moveTo(half.x, half.y);
    else ctx.quadraticCurveTo(p.x, p.y, half.x, half.y);
  }
  ctx.closePath();
}

/** Filled past the line, and the line drawn twice because the first one was not good. */
function scrawl(ctx: Ctx, fill: string, points: readonly number[], seed: number): void {
  ctx.save();
  ctx.lineWidth = 0.065;
  cut(ctx, fill, () => lump(ctx, points, seed));
  ctx.lineWidth = 0.05;
  ctx.beginPath();
  lump(ctx, points, seed + 40);
  ctx.stroke();
  ctx.restore();
}

/** An open soft line through the points. */
function soft(ctx: Ctx, points: readonly number[]): void {
  const at = (i: number): [number, number] => [points[i * 2] ?? 0, points[i * 2 + 1] ?? 0];
  const last = points.length / 2 - 1;
  ctx.moveTo(...at(0));
  for (let i = 1; i < last; i++) {
    const [[x, y], [nx, ny]] = [at(i), at(i + 1)];
    if (i === last - 1) ctx.quadraticCurveTo(x, y, nx, ny);
    else ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
  }
}

function curve(ctx: Ctx, wide: number, color: string, points: readonly number[]): void {
  ctx.save();
  ctx.lineWidth = wide;
  ctx.strokeStyle = color;
  ctx.beginPath();
  soft(ctx, points);
  ctx.stroke();
  ctx.restore();
}

/** It sits badly: one shoulder is higher. */
const BODY = [
  -1.02, 1.12, -1.04, 0.66, -0.8, 0.36, -0.3, 0.26, 0.4, 0.24, 0.86, 0.46, 1, 0.8, 0.98, 1.12,
];
const HEAD = [
  -1.02, 0.1, -0.98, -0.28, -0.8, -0.5, -0.78, -0.86, -0.4, -1.06, -0.04, -0.94, 0.08, -0.72, 0.22,
  -0.88, 0.52, -0.94, 0.8, -0.72, 0.84, -0.4, 1.04, -0.18, 1.1, 0.16, 0.92, 0.44, 0.4, 0.56, -0.24,
  0.54, -0.84, 0.44,
];

/** Where it looks and how large the black of the eye is. */
function pupil({ mood, t }: Frog, face: Face, left: boolean): Point & { r: number } {
  if (face.begs)
    return { x: 0.02, y: -0.02 + (mood === "works" ? Math.sin(t / 90) * 0.012 : 0), r: 0.19 };
  if (mood !== "works") return { x: left ? 0.15 : 0.13, y: 0.06, r: 0.1 };
  // One eye wanders off, the other one shakes.
  return left
    ? { x: Math.sin(t / 640) * 0.15, y: Math.cos(t / 830) * 0.08, r: 0.065 }
    : { x: 0.05 + Math.sin(t / 47) * 0.012, y: 0.02, r: 0.055 };
}

function eye(f: Frog, face: Face, e: Eye): void {
  const { ctx, mood } = f;
  const left = e === EYES[0];
  const tall = e.r * (mood === "works" ? 0.96 : 0.82);
  const shut =
    mood === "works" ? 0.04 : mood === "sleeps" ? (left ? 1 : 0.8) : face.lids[left ? 0 : 1];
  const black = pupil(f, face, left);
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.rotate(e.tilt);
  const ball = () => {
    ctx.beginPath();
    ctx.ellipse(0, 0, e.r, tall, 0, 0, TURN);
  };
  ctx.save();
  ball();
  ctx.fillStyle = WHITE;
  ctx.fill();
  ctx.clip();
  // It has not slept for days.
  for (const [x, y, to, down] of [
    [-1, -0.1, -0.5, 0.05],
    [-0.9, 0.4, -0.48, 0.22],
    [1, 0.1, 0.55, 0],
    [0.8, 0.55, 0.45, 0.3],
  ] as const)
    line(ctx, 0.022, "#d1555a", [
      x * e.r,
      y * tall,
      (x + to) * 0.5 * e.r,
      y * tall - 0.03,
      to * e.r,
      down * tall,
    ]);
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(black.x, black.y, black.r, 0, TURN);
  ctx.fill();
  ctx.fillStyle = "#ffffff";
  ctx.beginPath();
  ctx.arc(black.x + black.r * 0.35, black.y - black.r * 0.4, black.r * 0.34, 0, TURN);
  if (face.begs)
    ctx.arc(black.x - black.r * 0.35, black.y + black.r * 0.45, black.r * 0.2, 0, TURN);
  ctx.fill();
  const edge = -tall + 2 * tall * shut;
  ctx.fillStyle = SKIN;
  ctx.fillRect(-e.r, -tall - 0.1, e.r * 2, tall + 0.1 + edge);
  line(ctx, 0.075, INK, [-e.r, edge, e.r, edge + 0.02]);
  ctx.restore();
  ball();
  ctx.stroke();
  // The folds of the lid and the bags under the eye.
  const w = e.r;
  if (mood !== "works")
    curve(ctx, 0.04, INK, [-w * 0.8, -tall * 0.72, 0, -tall * 1.16, w * 0.85, -tall * 0.62]);
  curve(ctx, 0.05, SHADE, [-w * 0.86, tall * 0.9, 0, tall * 1.6, w * 0.9, tall * 0.86]);
  curve(ctx, 0.035, INK, [-w * 0.5, tall * 1.26, 0.02, tall * 1.5, w * 0.6, tall * 1.2]);
  ctx.restore();
}

const SHUT_MOUTHS = {
  smirk: [-0.7, 0.1, -0.36, 0.24, 0.16, 0.26, 0.62, 0.12, 0.92, -0.14],
  flat: [-0.74, 0.16, -0.3, 0.2, 0.1, 0.13, 0.5, 0.2, 0.9, 0.12],
  frown: [-0.7, 0.34, -0.42, 0.1, 0.12, 0.08, 0.6, 0.1, 0.86, 0.36],
} as const;

/** Two thick lips. */
function lips(ctx: Ctx, points: readonly number[]): void {
  curve(ctx, 0.25, INK, points);
  curve(ctx, 0.15, LIP, points);
  curve(ctx, 0.04, INK, points);
}

function mouth(f: Frog, face: Face): void {
  const { ctx, mood, t } = f;
  if (mood === "sleeps") {
    lips(ctx, SHUT_MOUTHS.flat);
    curve(ctx, 0.12, INK, [0.7, 0.2, 0.74, 0.34, 0.72, 0.5]);
    curve(ctx, 0.06, WATER, [0.7, 0.2, 0.74, 0.34, 0.72, 0.5]);
    return;
  }
  if (mood === "rests") {
    lips(ctx, SHUT_MOUTHS[face.rest]);
    if (face.rest === "smirk") curve(ctx, 0.045, INK, [0.86, -0.28, 1, -0.16, 0.98, 0.02]);
    return;
  }
  if (face.work === "mumble") {
    const up = swing(t, 260) * 0.1;
    lips(
      ctx,
      SHUT_MOUTHS.flat.map((v, i) => (i % 2 ? v + (i % 4 === 1 ? up : -up) * 0.7 : v)),
    );
    return;
  }
  const scream = face.work === "scream";
  const deep = scream ? 0.62 + swing(t, 340) * 0.3 : 0.42 + swing(t, 300) * 0.08;
  const gap = () => {
    ctx.beginPath();
    ctx.moveTo(-0.72, -0.02);
    ctx.quadraticCurveTo(0.04, 0.1, 0.88, -0.14);
    ctx.bezierCurveTo(0.86, deep, -0.5, deep + 0.12, -0.72, -0.02);
    ctx.closePath();
  };
  ctx.save();
  for (const [wide, color] of [
    [0.24, INK],
    [0.14, LIP],
  ] as const) {
    gap();
    ctx.lineWidth = wide;
    ctx.strokeStyle = color;
    ctx.stroke();
  }
  ctx.fillStyle = scream ? "#4a0f1a" : TOOTH;
  ctx.fill();
  ctx.clip();
  if (scream) {
    ctx.fillStyle = TONGUE;
    ctx.beginPath();
    ctx.ellipse(0.1, deep * 0.72, 0.36, 0.16, -0.1, 0, TURN);
    ctx.fill();
  }
  teeth(ctx, scream);
  ctx.restore();
}

/** The teeth of a man, not brushed. */
function teeth(ctx: Ctx, onlyUpper: boolean): void {
  ctx.lineWidth = 0.035;
  ctx.strokeStyle = INK;
  for (let i = 0; i < 9; i++) {
    const x = -0.76 + i * 0.19;
    const top = 0.05 - 0.09 * (i / 8);
    const long = 0.15 + 0.05 * dice(i, 5);
    if (onlyUpper)
      cut(ctx, dice(i, 9) > 0.8 ? "#d9c77c" : TOOTH, () =>
        ctx.rect(x, top - 0.12, 0.19, long + 0.08),
      );
    else line(ctx, 0.03, INK, [x, -0.2, x + 0.02, 0.7]);
  }
  if (!onlyUpper) curve(ctx, 0.035, INK, [-0.7, 0.16, 0.06, 0.24, 0.86, 0.08]);
  curve(ctx, 0.09, GUM, [-0.74, 0.02, 0.04, 0.14, 0.9, -0.1]);
}

/** Tears run and sweat drips only while it works. */
function wet({ ctx, works, t }: Frog, how: Face["wet"]): void {
  const run = works ? (t / 700) % 1 : 0.4;
  if (how === "tears")
    for (const e of EYES) {
      const [x, y] = [e.x + e.r * 0.1, e.y + e.r * 0.74];
      const low = y + 0.24 + run * 0.34;
      curve(ctx, 0.15, INK, [x, y, x + 0.05, (y + low) / 2, x, low]);
      curve(ctx, 0.09, WATER, [x, y, x + 0.05, (y + low) / 2, x, low]);
    }
  if (how !== "sweat") return;
  for (const [x, y] of [
    [-0.94, -0.52],
    [0.94, -0.62],
    [0.08, -0.98],
  ] as const) {
    const low = y + run * 0.22;
    ctx.lineWidth = 0.05;
    cut(ctx, WATER, () => {
      ctx.moveTo(x, low - 0.17);
      ctx.quadraticCurveTo(x + 0.13, low + 0.05, x, low + 0.07);
      ctx.quadraticCurveTo(x - 0.13, low + 0.05, x, low - 0.17);
    });
  }
  ctx.lineWidth = 0.08;
}

function frog(f: Frog, thing: Thing): void {
  const { ctx, color, mood } = f;
  const seed = hand(f);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.strokeStyle = INK;
  ctx.lineWidth = 0.08;
  thing.behind?.(f);
  scrawl(ctx, color, BODY, seed);
  curve(ctx, 0.05, INK, [-0.72, 0.62, -0.62, 0.8, -0.66, 1.08]);
  curve(ctx, 0.05, INK, [0.7, 0.66, 0.6, 0.84, 0.66, 1.08]);
  scrawl(ctx, SKIN, HEAD, seed);
  // Folds, a wart with its hairs, and what was not shaved.
  curve(ctx, 0.05, SHADE, [-0.9, -0.2, -0.8, -0.06, -0.86, 0.12]);
  curve(ctx, 0.05, SHADE, [-0.3, 0.44, 0.1, 0.5, 0.5, 0.44]);
  cut(ctx, SHADE, () => ctx.arc(-0.86, -0.08, 0.05, 0, TURN));
  line(ctx, 0.022, INK, [-0.88, -0.12, -0.98, -0.24]);
  line(ctx, 0.022, INK, [-0.85, -0.13, -0.87, -0.27]);
  for (let i = 0; i < 9; i++) {
    const x = -0.3 + i * 0.09;
    line(ctx, 0.022, INK, [x, 0.42 + dice(i, 7) * 0.05, x + 0.015, 0.46 + dice(i, 7) * 0.05]);
  }
  line(ctx, 0.06, INK, [0.06, -0.2, 0.1, -0.17]);
  line(ctx, 0.06, INK, [0.24, -0.21, 0.27, -0.18]);
  mouth(f, thing.face);
  for (const e of EYES) eye(f, thing.face, e);
  if (mood !== "sleeps") wet(f, thing.face.wet);
  if (mood === "sleeps") sleep(ctx);
  thing.front(f);
}

/** Two letters over a head that sleeps. */
function sleep(ctx: Ctx): void {
  for (const [x, y, s] of [
    [0.86, -0.92, 0.2],
    [1.12, -1.2, 0.13],
  ] as const) {
    const z = [x, y, x + s, y, x, y + s, x + s, y + s];
    line(ctx, 0.15, INK, z);
    line(ctx, 0.07, "#ffffff", z);
  }
}

// ---------- the things ----------

interface Thing {
  face: Face;
  /** Under the hoodie and the head. */
  behind?(f: Frog): void;
  front(f: Frog): void;
}

/** The main agent: headphones and a laptop. */
const laptop: Thing = {
  face: { rest: "smirk", work: "teeth", lids: [0.46, 0.52] },
  behind: ({ ctx }) => {
    for (const [wide, color] of [
      [0.26, INK],
      [0.12, "#7d8c9b"],
    ] as const) {
      ctx.lineWidth = wide;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.ellipse(0.02, -0.34, 1.02, 0.98, 0, Math.PI * 1.04, Math.PI * 1.96);
      ctx.stroke();
    }
    ctx.lineWidth = 0.08;
    ctx.strokeStyle = INK;
  },
  front: ({ ctx, t, works, color }) => {
    for (const x of [-1.16, 0.94])
      cut(ctx, "#7d8c9b", () => ctx.roundRect(x, -0.42, 0.26, 0.54, 0.1));
    cut(ctx, "#39434f", () => ctx.roundRect(-0.6, 0.46, 1.2, 0.66, 0.08));
    cut(ctx, mix(color, "#ffffff", 0.35), () => ctx.arc(0, 0.78, 0.11, 0, TURN));
    const tap = works ? swing(t, 240) * 0.14 : 0.07;
    paw(ctx, -0.68, 0.52 - tap);
    paw(ctx, 0.68, 0.38 + tap);
  },
};

/** Dark glasses; signs run down in them while it thinks. */
const glasses: Thing = {
  face: { rest: "flat", work: "teeth", lids: [0.4, 0.4] },
  front: ({ ctx, t, works, mood }) => {
    if (mood === "sleeps") return;
    line(ctx, 0.12, INK, [-0.86, -0.74, 0.86, -0.62]);
    for (const { x, y, r } of EYES) {
      const [w, h] = [r + 0.1, 0.5];
      cut(ctx, "#12171d", () => ctx.roundRect(x - w, y - 0.22, w * 2, h, [0.04, 0.04, 0.22, 0.22]));
      if (!works) {
        line(ctx, 0.06, "#8fa3b5", [x - 0.14, y - 0.1, x - 0.24, y + 0.1]);
        continue;
      }
      ctx.fillStyle = "#5df08a";
      for (let i = 0; i < 9; i++) {
        const down = (dice(i, 3) + t / 900) % 1;
        ctx.fillRect(x - w + 0.08 + (i % 5) * 0.13, y - 0.17 + down * 0.34, 0.05, 0.07);
      }
    }
  },
};

const wrench: Thing = {
  face: { rest: "flat", work: "teeth", lids: [0.5, 0.3], wet: "sweat" },
  front: ({ ctx, t, works }) => {
    ctx.save();
    ctx.translate(0.72, 0.66);
    ctx.rotate(works ? -0.5 + swing(t, 520) * 0.9 : 0.25);
    stick(ctx, 0.14, STEEL, [0, 0.14, 0, -0.62]);
    cut(ctx, STEEL, () => {
      ctx.arc(0, -0.78, 0.24, -Math.PI / 2 + 0.55, 1.5 * Math.PI - 0.55);
      ctx.lineTo(-0.1, -0.76);
      ctx.lineTo(0.1, -0.76);
      ctx.closePath();
    });
    paw(ctx, 0, 0);
    ctx.restore();
  },
};

/** A server: a plug that goes into its socket. */
const plug: Thing = {
  face: { rest: "frown", work: "scream", lids: [0.34, 0.5] },
  front: ({ ctx, t, works }) => {
    const near = works ? swing(t, 760) : 0;
    const gap = 0.3 - near * 0.28;
    line(ctx, 0.09, INK, [-0.95, 1.02, -0.8, 0.72, -0.5, 0.68]);
    line(ctx, 0.09, INK, [0.95, 1.02, 0.8, 0.72, 0.5, 0.68]);
    for (const y of [0.6, 0.76])
      stick(ctx, 0.05, "#ffd34d", [-0.2 - gap / 2, y, 0.02 - gap / 2, y]);
    cut(ctx, PAPER, () => ctx.roundRect(-0.55 - gap / 2, 0.48, 0.36, 0.4, 0.08));
    cut(ctx, PAPER, () => ctx.roundRect(0.03 + gap / 2, 0.46, 0.44, 0.44, 0.08));
    paw(ctx, -0.6 - gap / 2, 0.7);
    paw(ctx, 0.56 + gap / 2, 0.7);
    if (near < 0.8) return;
    for (const [x, y] of [
      [-0.12, 0.36],
      [0.06, 0.3],
      [0.22, 0.38],
    ] as const)
      stick(ctx, 0.05, "#ffd34d", [0.04 + (x - 0.04) * 0.4, 0.46, x, y]);
  },
};

/** A skill is learned: round glasses and a book. */
const book: Thing = {
  face: { rest: "smirk", work: "mumble", lids: [0.52, 0.52] },
  front: ({ ctx, t, works, mood }) => {
    if (mood !== "sleeps") {
      // A bent frame of wire, held by nothing.
      for (const [wide, color] of [
        [0.13, INK],
        [0.055, "#f2c14e"],
      ] as const) {
        ctx.lineWidth = wide;
        ctx.strokeStyle = color;
        ctx.beginPath();
        for (const { x, y, r } of EYES) {
          ctx.moveTo(x + r + 0.08, y + 0.06);
          ctx.ellipse(x, y + 0.06, r + 0.08, r + 0.04, 0, 0, TURN);
        }
        ctx.stroke();
      }
      ctx.lineWidth = 0.08;
      ctx.strokeStyle = INK;
    }
    const page = (side: number, lift: number) =>
      cut(ctx, PAPER, () => {
        ctx.moveTo(0, 0.56);
        ctx.quadraticCurveTo(side * 0.3, 0.42 - lift, side * 0.62, 0.52 - lift);
        ctx.lineTo(side * 0.62, 0.92 - lift);
        ctx.quadraticCurveTo(side * 0.3, 0.84 - lift, 0, 0.98);
        ctx.closePath();
      });
    page(-1, 0);
    page(1, 0);
    // One page after another goes over.
    if (works) page(Math.cos(((t / 700) % 1) * Math.PI), 0.1 * Math.sin(((t / 700) % 1) * Math.PI));
    paw(ctx, -0.66, 0.78);
    paw(ctx, 0.66, 0.78);
  },
};

/** A hook goes fishing. */
const rod: Thing = {
  face: { rest: "frown", work: "scream", lids: [0.44, 0.5], wet: "tears" },
  front: ({ ctx, t, works }) => {
    const pull = works ? swing(t, 640) * 0.2 : 0;
    const tip = { x: 1.24, y: -1.02 + pull };
    stick(ctx, 0.07, "#c98d4b", [0.52, 0.9, 0.98, -0.2, tip.x, tip.y]);
    const low = 0.16 + pull * 1.6;
    line(ctx, 0.04, "#ffffff", [tip.x, tip.y, tip.x, low]);
    ctx.save();
    for (const [wide, color] of [
      [0.16, INK],
      [0.07, STEEL],
    ] as const) {
      ctx.lineWidth = wide;
      ctx.strokeStyle = color;
      ctx.beginPath();
      ctx.moveTo(tip.x, low);
      ctx.lineTo(tip.x, low + 0.16);
      ctx.arc(tip.x - 0.12, low + 0.16, 0.12, 0, Math.PI);
      ctx.stroke();
    }
    ctx.restore();
    paw(ctx, 0.6, 0.72);
  },
};

/** A command is called out. */
const megaphone: Thing = {
  face: { rest: "smirk", work: "scream", lids: [0.3, 0.56] },
  front: ({ ctx, t, works }) => {
    ctx.save();
    ctx.translate(0.56, 0.36);
    ctx.rotate(-0.22);
    cut(ctx, "#e8503a", () => {
      ctx.moveTo(-0.24, -0.1);
      ctx.lineTo(0.42, -0.34);
      ctx.lineTo(0.42, 0.34);
      ctx.lineTo(-0.24, 0.1);
      ctx.closePath();
    });
    cut(ctx, PAPER, () => ctx.ellipse(0.42, 0, 0.1, 0.34, 0, 0, TURN));
    if (works)
      for (const i of [0, 1]) {
        const far = (t / 620 + i / 2) % 1;
        ctx.globalAlpha *= 1 - far * 0.8;
        ctx.lineWidth = 0.08;
        ctx.strokeStyle = "#ffffff";
        ctx.beginPath();
        ctx.arc(0.36, 0, 0.3 + far * 0.4, -0.6, 0.6);
        ctx.stroke();
      }
    ctx.restore();
    paw(ctx, 0.5, 0.56);
  },
};

const sheet: Thing = {
  face: { rest: "flat", work: "mumble", lids: [0.56, 0.44] },
  front: ({ ctx, t, works }) => {
    cut(ctx, PAPER, () => ctx.roundRect(-0.48, 0.38, 0.96, 0.72, 0.05));
    const read = works ? Math.floor(t / 380) % 4 : -1;
    for (let i = 0; i < 4; i++)
      line(ctx, 0.06, i === read ? "#e8503a" : "#9aa08f", [
        -0.34,
        0.52 + i * 0.13,
        i === 3 ? 0.08 : 0.34,
        0.52 + i * 0.13,
      ]);
    paw(ctx, -0.52, 0.76);
    paw(ctx, 0.52, 0.76);
  },
};

/** Please approve: folded paws, and light around the head. */
const please: Thing = {
  face: { rest: "frown", work: "mumble", lids: [0.12, 0.12], begs: true },
  behind: ({ ctx, t, works }) => {
    for (let i = 0; i < 11; i++) {
      const a = Math.PI * (1.02 + i * 0.096);
      const far = 1.42 + (works ? 0.16 * Math.sin(t / 160 + i * 2) : 0);
      const [x, y] = [Math.cos(a), Math.sin(a)];
      stick(ctx, 0.07, "#ffd34d", [x * 1.12, -0.2 + y * 1.02, x * far, -0.2 + y * far * 0.92]);
    }
  },
  front: ({ ctx, t, works }) => {
    const up = works ? swing(t, 380) * 0.08 : 0;
    for (const side of [-1, 1])
      cut(ctx, "#ffce54", () => {
        ctx.moveTo(0, 0.28 - up);
        ctx.quadraticCurveTo(side * 0.24, 0.5 - up, side * 0.24, 0.98);
        ctx.lineTo(0, 0.98);
        ctx.closePath();
      });
  },
};

/** What is pushed flies off. */
const plane: Thing = {
  face: { rest: "smirk", work: "teeth", lids: [0.56, 0.3] },
  front: ({ ctx, t, works }) => {
    const go = works ? (t / 900) % 1 : 0;
    ctx.save();
    ctx.globalAlpha *= 1 - go * 0.85;
    ctx.translate(0.72 + go * 0.7, 0.34 - go * 1.3);
    cut(ctx, "#ffffff", () => {
      ctx.moveTo(0.44, -0.36);
      ctx.lineTo(-0.36, -0.06);
      ctx.lineTo(-0.06, 0.06);
      ctx.lineTo(0.08, 0.36);
      ctx.closePath();
    });
    line(ctx, 0.05, INK, [0.44, -0.36, -0.06, 0.06]);
    ctx.restore();
    paw(ctx, 0.56, 0.58);
  },
};

/** A build: a helmet and a hammer. */
const hammer: Thing = {
  face: { rest: "smirk", work: "teeth", lids: [0.2, 0.5] },
  front: ({ ctx, t, works }) => {
    cut(ctx, "#ffc83a", () => {
      ctx.moveTo(-0.7, -0.74);
      ctx.bezierCurveTo(-0.6, -1.42, 0.6, -1.42, 0.7, -0.74);
      ctx.closePath();
    });
    cut(ctx, "#ffc83a", () => ctx.roundRect(-0.86, -0.82, 1.72, 0.14, 0.07));
    line(ctx, 0.07, INK, [0, -1.2, 0, -0.9]);
    ctx.save();
    ctx.translate(0.74, 0.74);
    // Slowly up and quickly down.
    const beat = (t / 560) % 1;
    ctx.rotate(works ? 0.75 - 1.1 * (beat < 0.75 ? beat / 0.75 : (1 - beat) * 4) : 0.15);
    stick(ctx, 0.11, "#c98d4b", [0, 0.1, 0, -0.7]);
    cut(ctx, STEEL, () => ctx.roundRect(-0.28, -0.92, 0.56, 0.26, 0.05));
    paw(ctx, 0, 0);
    ctx.restore();
  },
};

const rocket: Thing = {
  face: { rest: "smirk", work: "scream", lids: [0.36, 0.5] },
  front: ({ ctx, t, works }) => {
    ctx.save();
    ctx.translate(0.66, 0.36);
    ctx.rotate(0.3);
    if (works) {
      const long = 0.34 + 0.16 * swing(t, 130);
      cut(ctx, "#ff9b3d", () => {
        ctx.moveTo(-0.14, 0.32);
        ctx.quadraticCurveTo(0, 0.4 + long * 1.7, 0.14, 0.32);
      });
    }
    for (const side of [-1, 1])
      cut(ctx, "#e8503a", () => {
        ctx.moveTo(side * 0.16, 0.02);
        ctx.lineTo(side * 0.36, 0.38);
        ctx.lineTo(side * 0.14, 0.32);
        ctx.closePath();
      });
    cut(ctx, PAPER, () => {
      ctx.moveTo(0, -0.62);
      ctx.bezierCurveTo(0.3, -0.3, 0.24, 0.1, 0.16, 0.34);
      ctx.lineTo(-0.16, 0.34);
      ctx.bezierCurveTo(-0.24, 0.1, -0.3, -0.3, 0, -0.62);
    });
    cut(ctx, "#59b8e8", () => ctx.arc(0, -0.14, 0.1, 0, TURN));
    ctx.restore();
    paw(ctx, 0.46, 0.66);
  },
};

/** A pod keeps above water. */
const ring: Thing = {
  face: { rest: "frown", work: "scream", lids: [0.2, 0.3], wet: "sweat" },
  front: ({ ctx, t, works }) => {
    const y = 0.76 + (works ? Math.sin(t / 260) * 0.05 : 0);
    ctx.save();
    for (const [wide, color, gaps] of [
      [0.42, INK, []],
      [0.29, PAPER, []],
      [0.29, "#e8503a", [0.36, 0.36]],
    ] as const) {
      ctx.lineWidth = wide;
      ctx.lineCap = "butt";
      ctx.strokeStyle = color;
      ctx.setLineDash(gaps as unknown as number[]);
      ctx.beginPath();
      ctx.ellipse(0, y, 0.92, 0.2, 0, -0.35, Math.PI + 0.35);
      ctx.stroke();
    }
    ctx.restore();
    paw(ctx, -0.6, y);
    paw(ctx, 0.6, y);
  },
};

/** A test looks closely. */
const lens: Thing = {
  face: { rest: "flat", work: "mumble", lids: [0.6, 0.2] },
  front: ({ ctx, t, works, mood }) => {
    const x = 0.44 + (works ? Math.sin(t / 420) * 0.16 : 0);
    const y = mood === "sleeps" ? 0.42 : -0.46;
    stick(ctx, 0.13, "#c98d4b", [x + 0.28, y + 0.34, x + 0.42, 0.86]);
    ctx.lineWidth = 0.1;
    cut(ctx, "#d9f2ff", () => ctx.arc(x, y, 0.42, 0, TURN));
    ctx.lineWidth = 0.08;
    if (mood !== "sleeps") {
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(x + 0.02, y + 0.03, 0.22, 0, TURN);
      ctx.fill();
    }
    line(ctx, 0.07, "#ffffff", [x - 0.24, y - 0.08, x - 0.12, y - 0.24]);
    paw(ctx, 0.8, 0.72);
  },
};

const THINGS: Record<string, Thing> = {
  agent: glasses,
  tool: wrench,
  mcpServer: plug,
  skill: book,
  hook: rod,
  command: megaphone,
  instruction: sheet,
  document: sheet,
  approval: please,
  push: plane,
  build: hammer,
  deploy: rocket,
  pod: ring,
  test: lens,
};

/** A fly, `beat` is where its wings are. */
function fly(ctx: Ctx, { x, y }: Point, s: number, beat: number): void {
  ctx.fillStyle = "rgba(255, 255, 255, 0.85)";
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.ellipse(x + side * s * 0.5, y - s * 0.55, s * 0.62, s * 0.32, side * beat, 0, TURN);
    ctx.fill();
  }
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.ellipse(x, y, s * 0.42, s * 0.56, 0, 0, TURN);
  ctx.fill();
}

/** How far a kept picture of a frog reaches, in units of the frog. */
const REACH = 1.7;
const SIDE = 288;

export class Frogs implements Look {
  readonly room = 0.94;
  readonly own = { bg: CHAT, fg: "#ffffff", fg2: "#d6e1ea", muted: "#93a6b7", dark: true };
  private readonly layers = new Layers();
  private readonly pictures = new Map<string, HTMLCanvasElement>();
  private paper: HTMLCanvasElement | undefined;

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    way.trace(ctx);
    ctx.lineCap = "round";
    if (!open) {
      ctx.globalAlpha = Math.min(alpha * 1.4, 0.8);
      ctx.strokeStyle = mix(SHADE, "#c9d8e4", 0.35);
      ctx.lineWidth = Math.max(width * 0.45, 1.1 * px);
      ctx.stroke();
      if (warm > 0) {
        ctx.globalAlpha = warm;
        ctx.strokeStyle = to;
        ctx.lineWidth = 3.4 * px;
        ctx.stroke();
      }
      return;
    }
    const wide = Math.max(width, 6 * px);
    const tip = way.at(1);
    ctx.globalAlpha = 1;
    for (const [more, color] of [
      [3 * px, INK],
      [0, TONGUE],
    ] as const) {
      ctx.strokeStyle = color;
      ctx.lineWidth = wide + more;
      way.trace(ctx);
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(tip.x, tip.y, wide * 0.95 + more / 2, 0, TURN);
      ctx.fill();
    }
    way.trace(ctx);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.4)";
    ctx.lineWidth = wide * 0.22;
    ctx.stroke();
    const beat = still ? 0.5 : 0.5 + 0.45 * Math.sin(now / 26);
    for (const t of still ? [0.3, 0.6] : signals(way, now, 0.15, 74))
      fly(ctx, way.at(t), 9 * px, beat);
  }

  body({ ctx, p, r, kind, color, main, lit, alpha, active, spin }: Body): undefined {
    const mood: Mood = active ? "works" : lit > 0.5 || main ? "rests" : "sleeps";
    // The ring of the context goes around an agent, not over its face.
    const s = r * (main || kind === "agent" ? 0.76 : 0.98);
    ctx.save();
    ctx.globalAlpha = alpha * (active ? 1 : 0.5 + 0.5 * lit);
    if (active) {
      // It hops with every word.
      ctx.translate(p.x, p.y - s * 0.09 * Math.abs(Math.sin(spin / 210)));
      ctx.scale(s, s);
      frog({ ctx, mood, works: true, t: spin, color }, thingOf(kind, main));
    } else {
      const far = s * REACH;
      ctx.drawImage(this.picture(kind, main, color, mood), p.x - far, p.y - far, far * 2, far * 2);
    }
    ctx.restore();
    return undefined;
  }

  /** A frog that does not move is drawn once. */
  private picture(kind: string, main: boolean, color: string, mood: Mood): HTMLCanvasElement {
    const name = `${main || kind}|${color}|${mood}`;
    const old = this.pictures.get(name);
    if (old) return old;
    const cv = document.createElement("canvas");
    cv.width = SIDE;
    cv.height = SIDE;
    const ctx = cv.getContext("2d");
    if (ctx) {
      ctx.translate(SIDE / 2, SIDE / 2);
      ctx.scale(SIDE / 2 / REACH, SIDE / 2 / REACH);
      frog({ ctx, mood, works: false, t: 0, color }, thingOf(kind, main));
    }
    this.pictures.set(name, cv);
    return cv;
  }

  under(scene: Scene): void {
    const { ctx, size, drops, now, busy } = scene;
    const layer = this.layers.get("scene", size, 1600);
    const wall = this.layers.once("wall", size, 400, "wall", ({ ctx: s, cv }) => {
      const g = s.createLinearGradient(0, 0, cv.width * 0.4, cv.height);
      g.addColorStop(0, "#1d2c39");
      g.addColorStop(1, "#121a22");
      s.fillStyle = g;
      s.fillRect(0, 0, cv.width, cv.height);
    });
    if (!layer || !wall) return;
    onGround(layer, wall);
    const { ctx: s, cv } = layer;
    // The paper of the chat lies under the graph and moves with it.
    this.paper ??= doodles();
    const paper = s.createPattern(this.paper, "repeat");
    const { x0, x1, y0, y1 } = onMap(layer, scene);
    if (paper) {
      s.globalAlpha = 0.5 + 0.25 * busy;
      s.fillStyle = paper;
      s.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    const scale = cv.width / size.w;
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 170 * scale, "#8fe06a", 0.34);
    fireflies(s, cv, scale, now, busy);
    putUnder(ctx, cv);
  }
}

const thingOf = (kind: string, main: boolean): Thing =>
  main ? laptop : (THINGS[kind] ?? { face: sheet.face, front: () => undefined });

/** They fly only while the session works, and are dim while it waits. */
function fireflies(s: Ctx, cv: HTMLCanvasElement, scale: number, now: number, busy: number): void {
  for (let i = 0; i < 26; i++) {
    const x = (dice(i, 1) + Math.sin(now / 5200 + i) * 0.03) * cv.width;
    const y = (dice(i, 2) + Math.cos(now / 4300 + i * 2) * 0.04) * cv.height;
    const glow = 0.12 + busy * (0.2 + 0.3 * Math.abs(Math.sin(now / 900 + i * 1.7)));
    light(s, { x, y }, (9 + 9 * dice(i, 3)) * scale, "#e9f78a", glow);
  }
}

/** Small drawings, as on the paper behind a chat. */
const DOODLES: readonly ((ctx: Ctx) => void)[] = [
  // a leaf of a water lily
  (ctx) => {
    ctx.arc(0, 0, 17, 0.35, TURN - 0.35);
    ctx.lineTo(0, 0);
    ctx.closePath();
  },
  // a fly
  (ctx) => {
    ctx.ellipse(0, 4, 5, 8, 0, 0, TURN);
    ctx.moveTo(-3, -3);
    ctx.ellipse(-9, -6, 9, 5, 0.6, 0.2, TURN);
    ctx.moveTo(3, -3);
    ctx.ellipse(9, -6, 9, 5, -0.6, Math.PI - 0.2, 3 * Math.PI - 0.4);
  },
  // a heart
  (ctx) => {
    ctx.moveTo(0, 14);
    ctx.bezierCurveTo(-24, -2, -12, -18, 0, -6);
    ctx.bezierCurveTo(12, -18, 24, -2, 0, 14);
  },
  // a cup
  (ctx) => {
    ctx.roundRect(-13, -8, 22, 20, 5);
    ctx.moveTo(9, -3);
    ctx.arc(9, 2, 6, -Math.PI / 2, Math.PI / 2);
    ctx.moveTo(-6, -13);
    ctx.quadraticCurveTo(-2, -17, -6, -21);
    ctx.moveTo(2, -13);
    ctx.quadraticCurveTo(6, -17, 2, -21);
  },
  // a crown
  (ctx) => {
    ctx.moveTo(-15, 10);
    ctx.lineTo(-17, -9);
    ctx.lineTo(-7, 0);
    ctx.lineTo(0, -13);
    ctx.lineTo(7, 0);
    ctx.lineTo(17, -9);
    ctx.lineTo(15, 10);
    ctx.closePath();
  },
  // two waves
  (ctx) => {
    for (const y of [-5, 5]) {
      ctx.moveTo(-18, y);
      ctx.bezierCurveTo(-12, y - 9, -6, y - 9, 0, y);
      ctx.bezierCurveTo(6, y + 9, 12, y + 9, 18, y);
    }
  },
  // the face of a frog
  (ctx) => {
    ctx.ellipse(0, 3, 17, 11, 0, 0, TURN);
    ctx.moveTo(-2, -8);
    ctx.arc(-8, -9, 6, 0, TURN);
    ctx.moveTo(14, -9);
    ctx.arc(8, -9, 6, 0, TURN);
    ctx.moveTo(-9, 5);
    ctx.quadraticCurveTo(0, 11, 9, 5);
  },
];

function doodles(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  const [cells, cell] = [7, 84];
  cv.width = cells * cell;
  cv.height = cells * cell;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.strokeStyle = "rgba(160, 200, 190, 0.2)";
  ctx.lineWidth = 2;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (let i = 0; i < cells * cells; i++) {
    const [col, row] = [i % cells, Math.floor(i / cells)];
    ctx.save();
    ctx.translate((col + 0.4 + 0.2 * dice(i, 1)) * cell, (row + 0.4 + 0.2 * dice(i, 2)) * cell);
    ctx.rotate((dice(i, 3) - 0.5) * 1.1);
    ctx.beginPath();
    // Neighbours are never the same drawing.
    DOODLES[(col * 2 + row * 3) % DOODLES.length]?.(ctx);
    ctx.stroke();
    ctx.restore();
  }
  return cv;
}
