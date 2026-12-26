/**
 * Bunker: a shelter deep under a dead land, cut open from the side.
 *
 * A component is: a room with the machine of its kind: a workshop for a tool, a radio room
 * for a server, a class for a skill, a gate for a hook. An agent is a foreman in a helmet;
 * the main one is the keeper of the bunker in a round command post.
 * No call on a link: a dark tunnel. A running call: the tunnel is lit, and couriers run
 * through it to the component; up and down they take a lift.
 * An answer has just come: the lamps of the tunnel glow and go out.
 * Not called yet, called, works: dark and empty; lit, and somebody stands there; bright, and
 * that one works at the machine.
 * Tools have rooms of their own by what they do: a terminal with its engine, a library, a radar,
 * a periscope, a board with plans, and a workshop for all others.
 * A compaction: raiders break through the rock and carry the context away in crates.
 * Ground: layers of rock with stones, bones and old pipes in them, and above the graph the dead
 * land with its ruins, a moon and the hatch. All of it moves with the graph.
 * Sound: a slow band on the radio of the house over the hum of the generator, every kind of room
 * with a noise of its own, and a siren at a compaction (`sound/score.ts`).
 */
import type { Point } from "../../graph/draw.ts";
import { hash01 } from "../../graph/sim.ts";
import {
  type Body,
  type Curve,
  dice,
  heading,
  Layers,
  type Link,
  type Look,
  light,
  marksOfUses,
  mix,
  onGround,
  onMap,
  pieceWay,
  putUnder,
  rgba,
  type Scene,
  type Squeeze,
  signals,
  TURN,
  type Way,
} from "./look.ts";

type Ctx = CanvasRenderingContext2D;

const ROCK = "#2b231e";
const DARK = "#0e0b0a";
const STEEL = "#8b8f8a";
const IRON = "#4a4d4b";
const CREAM = "#f3e3bd";
const LAMP = "#ffd98a";
const PHOSPHOR = "#7dffa0";
const RED = "#ff4d3a";
const WOOD = "#8a5a34";
const LOOT = "#ffe27a";
const SKINS = ["#f0c39a", "#d99e6e", "#a86c43", "#7a4a2e"] as const;
const HAIRS = ["#3a2418", "#8c4a20", "#d8b04c", "#1d1a1a", "#b9b2a6"] as const;

/** Half of a room, in units of the component. */
const W = 0.98;
const H = 0.78;
const FLOOR = 0.54;
/** Smaller than this on the screen, a room shows its icon in place of its machine. */
const TINY = 15;
/** From this size on a room is furnished. */
const FINE = 19;
/** The size of a tile of the rock. */
const TILE = 768;

/** What is needed to draw the inside of a room, in units of it. */
interface Room {
  ctx: Ctx;
  color: string;
  works: boolean;
  /** Was called: before that nobody is in. */
  lived: boolean;
  /** Its own time: stops with the work. */
  t: number;
  /** Large enough on the screen for small things. */
  fine: boolean;
  /** A number of its own, so that not everybody who lives here looks the same. */
  seed: number;
}

// ---------- small shapes ----------

function box(ctx: Ctx, fill: string, x: number, y: number, w: number, h: number, round = 0): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, round);
  ctx.fill();
}

function disc(ctx: Ctx, fill: string, x: number, y: number, r: number): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  ctx.arc(x, y, Math.max(r, 0), 0, TURN);
  ctx.fill();
}

function shape(ctx: Ctx, fill: string, points: readonly number[]): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  ctx.closePath();
  ctx.fill();
}

function line(ctx: Ctx, color: string, wide: number, points: readonly number[]): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i] ?? 0, points[i + 1] ?? 0);
  ctx.stroke();
}

function arc(
  ctx: Ctx,
  color: string,
  wide: number,
  [x, y, r]: readonly [number, number, number],
  from: number,
  to: number,
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = wide;
  ctx.beginPath();
  ctx.arc(x, y, r, from, to);
  ctx.stroke();
}

/** From 0 to 1 and back, `ms` for both ways. */
const swing = (t: number, ms: number): number => 0.5 - 0.5 * Math.cos((t / ms) * TURN);
const part = (t: number, from: number, to: number): number =>
  Math.min(Math.max((t - from) / (to - from), 0), 1);
const soft = (t: number): number => t * t * (3 - 2 * t);
const pick = <T>(list: readonly [T, ...T[]], luck: number): T =>
  list[Math.floor(luck * list.length)] ?? list[0];

/** Waves of a sound or a signal: they run out while the room works. */
function waves(
  { ctx, works, t }: Room,
  color: string,
  [x, y]: readonly [number, number],
  [from, to]: readonly [number, number],
): void {
  if (!works) return;
  const before = ctx.globalAlpha;
  for (let i = 0; i < 3; i++) {
    const far = (t / 900 + i / 3) % 1;
    ctx.globalAlpha = before * (1 - far);
    arc(ctx, color, 0.045, [x, y, 0.1 + far * 0.34], from, to);
  }
  ctx.globalAlpha = before;
}

function cog(ctx: Ctx, fill: string, x: number, y: number, r: number, turn: number): void {
  ctx.fillStyle = fill;
  ctx.beginPath();
  const teeth = 9;
  for (let i = 0; i < teeth * 4; i++) {
    const a = turn + (i / (teeth * 4)) * TURN;
    const far = i % 4 < 2 ? r : r * 0.78;
    ctx.lineTo(x + Math.cos(a) * far, y + Math.sin(a) * far);
  }
  ctx.closePath();
  ctx.fill();
  disc(ctx, DARK, x, y, r * 0.3);
  for (let i = 0; i < 5; i++) {
    const a = turn + (i / 5) * TURN;
    disc(ctx, DARK, x + Math.cos(a) * r * 0.54, y + Math.sin(a) * r * 0.54, r * 0.11);
  }
}

/** Somebody who lives here, `x` and the floor in the middle of the feet. */
function dweller(room: Room, x: number, face: 1 | -1, reach: number): void {
  const { ctx, color, seed } = room;
  if (!room.lived) return;
  const skin = pick(SKINS, dice(seed, 1));
  const suit = mix(color, "#26363a", 0.42);
  ctx.save();
  ctx.translate(x, FLOOR);
  ctx.scale(face, 1);
  ctx.lineCap = "round";
  line(ctx, mix(suit, DARK, 0.35), 0.1, [-0.05, 0, -0.05, -0.2]);
  line(ctx, mix(suit, DARK, 0.2), 0.1, [0.07, 0, 0.06, -0.2]);
  box(ctx, suit, -0.12, -0.46, 0.25, 0.3, 0.07);
  line(ctx, CREAM, 0.035, [-0.11, -0.21, 0.12, -0.21]);
  // The arm at the machine goes up and down with the work.
  const hand = [0.27, -0.34 - reach * 0.2] as const;
  line(ctx, mix(suit, "#ffffff", 0.14), 0.085, [0.02, -0.39, ...hand]);
  disc(ctx, skin, hand[0], hand[1], 0.05);
  disc(ctx, skin, 0.02, -0.59, 0.135);
  const hair = pick(HAIRS, dice(seed, 2));
  ctx.fillStyle = hair;
  ctx.beginPath();
  ctx.arc(0, -0.62, 0.145, Math.PI * 0.85, Math.PI * 1.95);
  ctx.closePath();
  ctx.fill();
  if (dice(seed, 3) > 0.5) disc(ctx, hair, -0.15, -0.64, 0.065);
  disc(ctx, DARK, 0.085, -0.58, 0.022);
  ctx.restore();
}

/** The arm of who works here: still while nothing runs. */
const reach = ({ works, t }: Room, ms = 520): number => (works ? swing(t, ms) : 0.15);

function sparks(room: Room, x: number, y: number): void {
  const { ctx, works, t } = room;
  if (!works) return;
  const beat = Math.floor(t / 260);
  const fly = (t % 260) / 260;
  for (let i = 0; i < 6; i++) {
    const a = -Math.PI * (0.15 + 0.7 * dice(i, beat));
    const far = fly * (0.2 + 0.22 * dice(i, beat, 1));
    disc(ctx, i % 2 ? LAMP : "#ffffff", x + Math.cos(a) * far, y + Math.sin(a) * far, 0.03);
  }
}

// ---------- the rooms ----------

/** The machine of each kind and who works at it; the floor is at `FLOOR`. */
const ROOMS: Record<string, (room: Room) => void> = {
  // A workshop: a large cog, and a bench with a vice.
  tool(room) {
    const { ctx, color, works, t } = room;
    cog(ctx, mix(color, IRON, 0.35), -0.42, -0.14, 0.36, works ? t / 700 : 0.2);
    cog(ctx, mix(color, IRON, 0.6), 0.06, -0.36, 0.2, works ? -t / 390 : 0);
    box(ctx, WOOD, -0.8, 0.2, 0.98, 0.09, 0.02);
    box(ctx, mix(WOOD, DARK, 0.4), -0.72, 0.29, 0.09, 0.25);
    box(ctx, mix(WOOD, DARK, 0.4), 0.02, 0.29, 0.09, 0.25);
    box(ctx, STEEL, -0.12, 0.06, 0.22, 0.14, 0.03);
    dweller(room, 0.5, -1, reach(room, 260));
    sparks(room, 0.12, 0.08);
  },
  // A radio room: a scope with a wave, and a mast to the world above.
  mcpServer(room) {
    const { ctx, color, works, t } = room;
    line(ctx, STEEL, 0.045, [-0.62, -0.1, -0.62, -0.56]);
    line(ctx, STEEL, 0.035, [-0.74, -0.42, -0.5, -0.42]);
    disc(ctx, works ? "#ffffff" : STEEL, -0.62, -0.56, 0.055);
    waves(room, "#ffffff", [-0.62, -0.5], [-0.9, 0.9]);
    box(ctx, mix(color, IRON, 0.45), -0.82, -0.12, 1.02, 0.66, 0.06);
    disc(ctx, "#0b2414", -0.5, 0.17, 0.23);
    ctx.save();
    ctx.beginPath();
    ctx.arc(-0.5, 0.17, 0.21, 0, TURN);
    ctx.clip();
    const wave: number[] = [];
    for (let i = 0; i <= 14; i++) {
      const x = -0.71 + i * 0.03;
      wave.push(x, 0.17 + Math.sin(i * 0.9 + (works ? t / 110 : 0)) * (works ? 0.12 : 0.03));
    }
    line(ctx, PHOSPHOR, 0.045, wave);
    ctx.restore();
    arc(ctx, CREAM, 0.035, [-0.5, 0.17, 0.23], 0, TURN);
    for (let i = 0; i < 3; i++) {
      const on = works && Math.floor(t / 220 + i) % 3 === 0;
      disc(ctx, on ? RED : mix(RED, DARK, 0.55), -0.14 + i * 0.12, 0.04, 0.04);
      disc(ctx, CREAM, -0.1 + i * 0.14, 0.26, 0.05);
    }
    dweller(room, 0.54, -1, reach(room, 900));
  },
  // A class: somebody writes on the board.
  skill(room) {
    const { ctx, color, works, t } = room;
    box(ctx, WOOD, -0.82, -0.52, 1.12, 0.72, 0.03);
    box(ctx, "#1f4a3c", -0.76, -0.46, 1, 0.6);
    const chalk = works ? (t / 1700 + 1) % 1.2 : 1;
    [0.78, 0.5, 0.66].forEach((long, i) => {
      const done = part(chalk, i / 3, (i + 1) / 3);
      if (done > 0)
        line(ctx, CREAM, 0.055, [-0.66, -0.32 + i * 0.17, -0.66 + long * done, -0.32 + i * 0.17]);
    });
    shape(ctx, mix(color, "#ffffff", 0.2), [-0.62, 0.36, -0.36, 0.42, -0.36, 0.52, -0.62, 0.46]);
    shape(ctx, mix(color, "#ffffff", 0.5), [-0.1, 0.36, -0.36, 0.42, -0.36, 0.52, -0.1, 0.46]);
    dweller(room, 0.54, -1, works ? 0.5 + swing(t, 480) * 0.5 : 0.15);
  },
  // A gate: two leaves with stripes, a lamp over them, and a guard.
  hook(room) {
    const { ctx, color, works, t } = room;
    box(ctx, DARK, -0.76, -0.42, 0.98, 0.96);
    const gap = works ? swing(t, 1100) * 0.3 : 0;
    ctx.save();
    ctx.beginPath();
    ctx.rect(-0.76, -0.42, 0.98, 0.96);
    ctx.clip();
    if (works) box(ctx, LAMP, -0.27 - gap, -0.42, gap * 2, 0.96);
    for (const side of [-1, 1]) {
      const x = side < 0 ? -0.76 - gap : -0.27 + gap;
      box(ctx, mix(color, IRON, 0.4), x, -0.42, 0.49, 0.96);
      ctx.save();
      ctx.beginPath();
      ctx.rect(x, -0.02, 0.49, 0.2);
      ctx.clip();
      box(ctx, "#f2b632", x, -0.02, 0.49, 0.2);
      for (let i = 0; i < 5; i++) {
        const at = x - 0.1 + i * 0.15;
        shape(ctx, DARK, [at, 0.18, at + 0.07, 0.18, at + 0.19, -0.02, at + 0.12, -0.02]);
      }
      ctx.restore();
    }
    ctx.restore();
    ctx.strokeStyle = STEEL;
    ctx.lineWidth = 0.06;
    ctx.strokeRect(-0.76, -0.42, 0.98, 0.96);
    disc(ctx, works && Math.floor(t / 280) % 2 === 0 ? RED : "#7a2a22", -0.27, -0.52, 0.08);
    dweller(room, 0.54, -1, 0.1);
    // Its helmet.
    if (room.lived) box(ctx, IRON, 0.37, -0.23, 0.32, 0.1, 0.05);
  },
  // A control desk with one large lever.
  command(room) {
    const { ctx, color, works, t } = room;
    box(ctx, mix(color, IRON, 0.5), -0.8, -0.5, 0.92, 0.46, 0.04);
    for (let i = 0; i < 8; i++) {
      const on = works ? dice(i, Math.floor(t / 240)) > 0.45 : i % 3 === 0;
      const [x, y] = [-0.68 + (i % 4) * 0.22, -0.38 + Math.floor(i / 4) * 0.2];
      box(ctx, on ? LAMP : DARK, x, y, 0.13, 0.11, 0.02);
    }
    shape(ctx, mix(color, DARK, 0.25), [-0.84, 0.54, -0.76, 0.16, 0.1, 0.16, 0.2, 0.54]);
    const lean = works ? -0.75 + swing(t, 900) * 1.5 : -0.6;
    const [x, y] = [-0.33 + Math.sin(lean) * 0.36, 0.2 - Math.cos(lean) * 0.36];
    line(ctx, CREAM, 0.08, [-0.33, 0.2, x, y]);
    disc(ctx, RED, x, y, 0.1);
    dweller(room, 0.54, -1, works ? swing(t, 900) : 0.15);
  },
  // The voice of the house: a horn on the wall and the rules under it.
  instruction(room) {
    const { ctx, color, works, t } = room;
    box(ctx, IRON, -0.8, -0.36, 0.14, 0.24, 0.03);
    shape(
      ctx,
      mix(color, "#ffffff", 0.15),
      [-0.68, -0.29, -0.26, -0.54, -0.26, 0.06, -0.68, -0.19],
    );
    ctx.fillStyle = mix(color, DARK, 0.45);
    ctx.beginPath();
    ctx.ellipse(-0.26, -0.24, 0.08, 0.3, 0, 0, TURN);
    ctx.fill();
    waves(room, "#ffffff", [-0.24, -0.24], [-0.7, 0.7]);
    box(ctx, CREAM, -0.74, 0.12, 0.62, 0.38, 0.02);
    box(ctx, RED, -0.68, 0.17, 0.5, 0.08);
    line(ctx, "#6b5a40", 0.04, [-0.67, 0.33, -0.2, 0.33]);
    line(ctx, "#6b5a40", 0.04, [-0.67, 0.42, -0.34, 0.42]);
    dweller(room, 0.46, -1, works ? 0.6 + swing(t, 1200) * 0.4 : 0.1);
  },
  // An archive: a drawer comes out and goes in again.
  document(room) {
    const { ctx, color, works, t } = room;
    const beat = Math.floor(t / 1000);
    const open = works ? Math.floor(dice(beat, 3) * 6) : -1;
    const out = works ? Math.sin(((t % 1000) / 1000) * Math.PI) : 0;
    for (let i = 0; i < 6; i++) {
      const pull = i === open ? out * 0.06 : 0;
      const [x, y] = [-0.8 + (i % 2) * 0.5 - pull, -0.46 + Math.floor(i / 2) * 0.335 - pull];
      const [w, h] = [0.47 + pull * 2, 0.31 + pull * 2];
      if (pull > 0) box(ctx, CREAM, x + 0.06, y - pull * 2.2, w - 0.12, 0.2);
      box(ctx, mix(color, pull > 0 ? CREAM : IRON, 0.35), x, y, w, h, 0.02);
      box(ctx, CREAM, x + w / 2 - 0.11, y + 0.06, 0.22, 0.07);
      box(ctx, DARK, x + w / 2 - 0.07, y + 0.19, 0.14, 0.045);
    }
    dweller(room, 0.54, -1, reach(room, 1000));
  },

  // What happens around the session.
  // A stamp comes down on a paper.
  approval(room) {
    const { ctx, color, works, t } = room;
    box(ctx, WOOD, -0.7, 0.26, 1.4, 0.1, 0.02);
    box(ctx, mix(WOOD, DARK, 0.4), -0.6, 0.36, 0.1, 0.18);
    box(ctx, mix(WOOD, DARK, 0.4), 0.5, 0.36, 0.1, 0.18);
    box(ctx, CREAM, -0.42, 0.18, 0.84, 0.09);
    const up = works ? swing(t, 800) * 0.26 : 0.2;
    box(ctx, color, -0.25, 0.04 - up, 0.5, 0.13, 0.03);
    box(ctx, mix(color, DARK, 0.3), -0.07, -0.18 - up, 0.14, 0.24);
    disc(ctx, mix(color, "#ffffff", 0.25), 0, -0.22 - up, 0.13);
  },
  // A lift takes a crate up.
  push({ ctx, color, works, t }) {
    box(ctx, DARK, -0.4, -0.66, 0.8, 1.2);
    line(ctx, STEEL, 0.05, [-0.4, -0.66, -0.4, 0.54]);
    line(ctx, STEEL, 0.05, [0.4, -0.66, 0.4, 0.54]);
    const y = works ? 0.42 - ((t / 1600) % 1) * 0.7 : 0.42;
    line(ctx, STEEL, 0.03, [0, -0.66, 0, y - 0.4]);
    box(ctx, IRON, -0.4, y, 0.8, 0.08);
    box(ctx, WOOD, -0.24, y - 0.4, 0.48, 0.4, 0.02);
    shape(ctx, color, [0, y - 0.36, 0.16, y - 0.2, 0.06, y - 0.2, 0.06, y - 0.06]);
    shape(ctx, color, [0, y - 0.36, -0.16, y - 0.2, -0.06, y - 0.2, -0.06, y - 0.06]);
    box(ctx, color, -0.065, y - 0.22, 0.13, 0.16);
  },
  // A furnace.
  build({ ctx, color, works, t }) {
    box(ctx, IRON, 0.22, -0.66, 0.2, 0.4);
    box(ctx, mix(color, IRON, 0.5), -0.6, -0.36, 1.2, 0.9, 0.12);
    box(ctx, DARK, -0.38, -0.08, 0.76, 0.5, 0.2);
    for (let i = 0; i < 4; i++) {
      const high = works ? 0.2 + 0.16 * swing(t + i * 170, 380 + i * 60) : 0.08;
      const x = -0.24 + i * 0.16;
      shape(ctx, i % 2 ? LAMP : "#ff8a3c", [x - 0.1, 0.4, x, 0.4 - high * 1.2, x + 0.1, 0.4]);
    }
    for (const x of [-0.48, 0.48]) disc(ctx, CREAM, x, -0.24, 0.045);
  },
  // A rocket in its silo.
  deploy({ ctx, color, works, t }) {
    box(ctx, DARK, -0.44, -0.66, 0.88, 1.2);
    const up = works ? 0.06 + swing(t, 500) * 0.06 : 0;
    if (works)
      for (const [w, c] of [
        [0.16, "#ff8a3c"],
        [0.08, LAMP],
      ] as const)
        shape(ctx, c, [-w, 0.32 - up, 0, 0.5 + swing(t, 170) * 0.04, w, 0.32 - up]);
    shape(ctx, color, [-0.32, 0.38 - up, -0.14, 0.02 - up, 0.14, 0.02 - up, 0.32, 0.38 - up]);
    box(ctx, CREAM, -0.16, -0.3 - up, 0.32, 0.64, 0.05);
    shape(ctx, color, [-0.16, -0.28 - up, 0, -0.56 - up, 0.16, -0.28 - up]);
    disc(ctx, "#2f5d6b", 0, -0.1 - up, 0.08);
  },
  // A capsule with somebody in it.
  pod(room) {
    const { ctx, color, works, t } = room;
    box(ctx, mix(color, IRON, 0.4), -0.42, -0.58, 0.84, 1.12, 0.36);
    box(ctx, works ? "#bfeee6" : "#4f7a78", -0.32, -0.48, 0.64, 0.92, 0.3);
    dweller(room, 0, 1, 0);
    if (!works) return;
    for (let i = 0; i < 5; i++) {
      const up = (t / 1500 + i / 5) % 1;
      disc(ctx, "#ffffff", -0.22 + dice(i, 4) * 0.44, 0.4 - up * 0.8, 0.03);
    }
  },
  // A flask over a flame.
  test({ ctx, color, works, t }) {
    box(ctx, IRON, -0.56, 0.44, 1.12, 0.1, 0.02);
    const glass = [-0.13, -0.56, -0.13, -0.2, -0.46, 0.34, 0.46, 0.34, 0.13, -0.2, 0.13, -0.56];
    shape(ctx, "#d6ecec", glass);
    shape(ctx, color, [-0.27, 0.04, -0.4, 0.29, 0.4, 0.29, 0.27, 0.04]);
    box(ctx, CREAM, -0.19, -0.6, 0.38, 0.09, 0.03);
    for (let i = 0; i < 5; i++) {
      const up = works ? (t / 900 + i / 5) % 1 : 0.1 + i * 0.03;
      disc(ctx, "#ffffff", (dice(i, 2) - 0.5) * (0.5 - up * 0.36), 0.26 - up * 0.6, 0.04);
    }
  },
};

/** Rooms for tools everybody has, by the beginning of their name with any vendor. */
const TOOL_ROOMS: readonly (readonly [RegExp, (room: Room) => void])[] = [
  // A terminal, and the engine that runs under it.
  [
    /^(bash|powershell|shell|local_shell|exec|terminal|write_stdin|kill)/i,
    (room) => {
      const { ctx, color, works, t } = room;
      box(ctx, mix(color, IRON, 0.5), -0.82, -0.52, 0.86, 0.6, 0.07);
      box(ctx, "#0b2414", -0.75, -0.45, 0.72, 0.46, 0.05);
      const first = works ? Math.floor(t / 230) : 0;
      for (let i = 0; i < 4; i++) {
        const long = 0.12 + 0.48 * dice(first + i, 6);
        line(ctx, PHOSPHOR, 0.04, [-0.7, -0.37 + i * 0.095, -0.7 + long, -0.37 + i * 0.095]);
      }
      if (!works || t % 700 < 350) box(ctx, PHOSPHOR, -0.7, -0.04, 0.05, 0.035);
      shape(ctx, IRON, [-0.78, 0.08, 0, 0.08, 0.08, 0.18, -0.86, 0.18]);
      // Pistons go up and down in turns.
      box(ctx, mix(IRON, DARK, 0.4), -0.84, 0.32, 0.92, 0.22, 0.03);
      for (let i = 0; i < 4; i++) {
        const up = works ? swing(t + i * 110, 440) * 0.09 : 0.03 + (i % 2) * 0.03;
        box(ctx, STEEL, -0.76 + i * 0.21, 0.24 - up, 0.12, 0.14 + up, 0.02);
      }
      dweller(room, 0.52, -1, reach(room, 230));
    },
  ],
  // A library: one book after the other comes off the shelf.
  [
    /^(read|view|cat|open|ls$|list|notebookread)/i,
    (room) => {
      const { ctx, color, works, t, seed } = room;
      box(ctx, mix(WOOD, DARK, 0.45), -0.84, -0.54, 0.98, 1.08, 0.02);
      const out = works ? Math.floor(dice(Math.floor(t / 900), 4) * 21) : -1;
      for (let i = 0; i < 21; i++) {
        const [row, at] = [Math.floor(i / 7), i % 7];
        const tall = 0.2 + 0.07 * dice(i, seed);
        const pull = i === out ? Math.sin(((t % 900) / 900) * Math.PI) * 0.09 : 0;
        const tone = pick([color, "#a8483a", "#3f7468", "#b8862f", "#5d6d8c"], dice(i, seed, 2));
        const y = -0.2 + row * 0.35 - tall + pull;
        box(ctx, tone, -0.78 + at * 0.127, y, 0.1, tall, 0.01);
        box(ctx, CREAM, -0.765 + at * 0.127, y + 0.05, 0.07, 0.025);
      }
      for (let row = 0; row < 3; row++) box(ctx, WOOD, -0.84, -0.2 + row * 0.35, 0.98, 0.045);
      dweller(room, 0.52, -1, works ? 0.3 + swing(t, 1800) * 0.3 : 0.1);
      if (!room.lived) return;
      shape(ctx, CREAM, [0.16, 0.12, 0.27, 0.18, 0.27, 0.3, 0.16, 0.24]);
      shape(ctx, "#ffffff", [0.38, 0.12, 0.27, 0.18, 0.27, 0.3, 0.38, 0.24]);
    },
  ],
  // A radar: its ray goes round and finds something.
  [
    /^(grep|glob|find|search|rg$|toolsearch|codebase|semantic)/i,
    (room) => {
      const { ctx, color, works, t } = room;
      shape(ctx, mix(color, IRON, 0.55), [-0.62, 0.54, -0.5, 0.2, -0.18, 0.2, -0.06, 0.54]);
      disc(ctx, mix(color, IRON, 0.35), -0.34, -0.08, 0.47);
      disc(ctx, "#0b2414", -0.34, -0.08, 0.4);
      const dim = mix(PHOSPHOR, "#0b2414", 0.62);
      for (const r of [0.14, 0.27]) arc(ctx, dim, 0.02, [-0.34, -0.08, r], 0, TURN);
      line(ctx, dim, 0.02, [-0.74, -0.08, 0.06, -0.08]);
      line(ctx, dim, 0.02, [-0.34, -0.48, -0.34, 0.32]);
      const turn = works ? t / 420 : -0.9;
      const before = ctx.globalAlpha;
      for (let i = 0; i < 5; i++) {
        ctx.globalAlpha = before * (0.55 - i * 0.1);
        ctx.fillStyle = PHOSPHOR;
        ctx.beginPath();
        ctx.moveTo(-0.34, -0.08);
        ctx.arc(-0.34, -0.08, 0.39, turn - (i + 1) * 0.16, turn - i * 0.16);
        ctx.closePath();
        ctx.fill();
      }
      for (let i = 0; i < 4; i++) {
        const at = dice(i, 5) * TURN;
        // A find is bright when the ray has just passed it.
        const past = (((turn - at) % TURN) + TURN) % TURN;
        ctx.globalAlpha = before * Math.max(1 - past / 4, 0.12);
        const far = 0.12 + 0.22 * dice(i, 6);
        disc(ctx, "#ffffff", -0.34 + Math.cos(at) * far, -0.08 + Math.sin(at) * far, 0.032);
      }
      ctx.globalAlpha = before;
      dweller(room, 0.55, -1, reach(room, 1300));
    },
  ],
  // A periscope to the land above, and what it shows.
  [
    /^(web|fetch|browser|http|url)/i,
    (room) => {
      const { ctx, color, works, t } = room;
      box(ctx, IRON, -0.84, -0.5, 0.72, 0.62, 0.08);
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(-0.78, -0.44, 0.6, 0.5, 0.05);
      ctx.clip();
      box(ctx, "#25423f", -0.78, -0.44, 0.6, 0.5);
      const pan = works ? Math.sin(t / 1300) * 0.14 : 0;
      disc(ctx, CREAM, -0.36 + pan * 0.4, -0.3, 0.06);
      for (let i = -2; i < 8; i++) {
        const high = 0.08 + 0.2 * dice(i, 9);
        box(ctx, "#0f1f1d", -0.78 + i * 0.12 + pan, 0.02 - high, 0.09, high + 0.1);
      }
      ctx.restore();
      const down = works ? swing(t, 2600) * 0.07 : 0;
      box(ctx, STEEL, 0.02, -0.8, 0.13, 0.72 + down);
      box(ctx, mix(color, IRON, 0.35), -0.04, -0.14 + down, 0.25, 0.2, 0.05);
      line(ctx, CREAM, 0.05, [-0.12, 0.02 + down, 0.29, 0.02 + down]);
      box(ctx, mix(color, IRON, 0.6), -0.7, 0.26, 0.5, 0.28, 0.03);
      for (let i = 0; i < 3; i++)
        disc(
          ctx,
          works && Math.floor(t / 300) % 3 === i ? RED : CREAM,
          -0.6 + i * 0.15,
          0.38,
          0.04,
        );
      dweller(room, 0.46, -1, 0.75);
    },
  ],
  // A board with plans, tied to each other with a red thread.
  [
    /^(todo|task|plan|update_plan|exitplan|enterplan|workflow|agent|cron|schedule)/i,
    (room) => {
      const { ctx, color, works, t } = room;
      box(ctx, WOOD, -0.84, -0.54, 1.06, 0.84, 0.03);
      box(ctx, "#b98a55", -0.79, -0.49, 0.96, 0.74);
      const cards = [-0.6, -0.3, -0.2, 0.02, 0, -0.32, -0.56, 0.08] as const;
      line(ctx, RED, 0.03, cards);
      const now = works ? Math.floor(t / 500) % 4 : -1;
      for (let i = 0; i < 4; i++) {
        const [x, y] = [cards[i * 2] ?? 0, cards[i * 2 + 1] ?? 0];
        box(
          ctx,
          i === now ? "#ffffff" : mix(color, CREAM, 0.5),
          x - 0.13,
          y - 0.1,
          0.26,
          0.2,
          0.01,
        );
        line(ctx, "#6b5a40", 0.025, [x - 0.08, y, x + 0.08, y]);
        line(ctx, "#6b5a40", 0.025, [x - 0.08, y + 0.05, x + 0.03, y + 0.05]);
        disc(ctx, RED, x, y - 0.08, 0.03);
      }
      box(ctx, WOOD, -0.72, 0.4, 0.8, 0.07);
      dweller(room, 0.52, -1, works ? 0.5 + swing(t, 1000) * 0.5 : 0.15);
    },
  ],
];

const known = new Map<string, (room: Room) => void>();

/** The room of a component: of a tool by its name, of all others by their kind. */
function roomOf(kind: string, key: string): (room: Room) => void {
  const own = ROOMS[kind] ?? store;
  if (kind !== "tool") return own;
  let found = known.get(key);
  if (!found) {
    const name = key.replace(/^t:/, "");
    found = TOOL_ROOMS.find(([names]) => names.test(name))?.[1] ?? own;
    known.set(key, found);
  }
  return found;
}

/** What hangs in the corner over who works there: another thing in every room. */
const DECOR: readonly [(room: Room) => void, ...((room: Room) => void)[]] = [
  // A clock.
  ({ ctx, works, t, seed }) => {
    disc(ctx, IRON, 0.62, -0.44, 0.15);
    disc(ctx, CREAM, 0.62, -0.44, 0.115);
    const turn = dice(seed, 5) * TURN + (works ? t / 1500 : 0);
    line(ctx, DARK, 0.025, [
      0.62,
      -0.44,
      0.62 + Math.cos(turn) * 0.09,
      -0.44 + Math.sin(turn) * 0.09,
    ]);
    const slow = dice(seed, 6) * TURN;
    line(ctx, DARK, 0.03, [
      0.62,
      -0.44,
      0.62 + Math.cos(slow) * 0.06,
      -0.44 + Math.sin(slow) * 0.06,
    ]);
  },
  // A poster: a sun over the hills nobody has seen for years.
  ({ ctx }) => {
    box(ctx, CREAM, 0.46, -0.6, 0.32, 0.34, 0.01);
    box(ctx, "#3f8a80", 0.485, -0.575, 0.27, 0.21);
    disc(ctx, "#ffb347", 0.62, -0.44, 0.07);
    shape(ctx, "#b5472f", [0.485, -0.365, 0.57, -0.45, 0.65, -0.39, 0.72, -0.44, 0.755, -0.365]);
    line(ctx, "#6b5a40", 0.025, [0.52, -0.31, 0.72, -0.31]);
  },
  // A shelf with jars.
  ({ ctx, seed }) => {
    box(ctx, WOOD, 0.36, -0.32, 0.5, 0.04);
    for (let i = 0; i < 4; i++) {
      const tone = pick(["#c8553d", "#7fa650", "#d8a13a", "#5f8f96"], dice(i, seed));
      box(ctx, tone, 0.39 + i * 0.115, -0.45, 0.085, 0.13, 0.02);
      box(ctx, STEEL, 0.395 + i * 0.115, -0.48, 0.075, 0.03);
    }
  },
  // A fan.
  ({ ctx, works, t }) => {
    box(ctx, IRON, 0.46, -0.6, 0.32, 0.32, 0.04);
    disc(ctx, DARK, 0.62, -0.44, 0.13);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TURN + (works ? t / 90 : 0.4);
      line(ctx, STEEL, 0.07, [0.62, -0.44, 0.62 + Math.cos(a) * 0.1, -0.44 + Math.sin(a) * 0.1]);
    }
    disc(ctx, CREAM, 0.62, -0.44, 0.03);
  },
  // A pipe with a valve.
  ({ ctx, works, t }) => {
    line(ctx, STEEL, 0.07, [1, -0.5, 0.62, -0.5, 0.62, -0.8]);
    disc(ctx, IRON, 0.62, -0.5, 0.06);
    const a = works ? Math.sin(t / 500) : 0;
    for (const at of [a, a + TURN / 4]) {
      const [x, y] = [Math.cos(at) * 0.11, Math.sin(at) * 0.11];
      line(ctx, RED, 0.04, [0.8 - x, -0.38 - y, 0.8 + x, -0.38 + y]);
    }
    line(ctx, STEEL, 0.045, [0.8, -0.5, 0.8, -0.38]);
  },
  // Pennants of a feast long ago.
  ({ ctx }) => {
    line(ctx, STEEL, 0.02, [0.3, -0.62, 0.6, -0.5, 0.95, -0.6]);
    [RED, LAMP, "#5f8f96", CREAM].forEach((tone, i) => {
      const [x, y] = [0.36 + i * 0.15, -0.59 + (i === 0 || i === 3 ? 0 : 0.07)];
      shape(ctx, tone, [x, y, x + 0.1, y, x + 0.05, y + 0.13]);
    });
  },
];

/** Any other kind: a store of crates. */
function store({ ctx, color, works, t }: Room): void {
  const lift = works ? swing(t, 700) * 0.1 : 0;
  for (const [x, y] of [
    [-0.6, 0.1],
    [0.02, 0.1],
    [-0.29, -0.34 - lift],
  ] as const) {
    box(ctx, mix(color, WOOD, 0.6), x, y, 0.56, 0.44, 0.03);
    line(ctx, DARK, 0.03, [x + 0.05, y + 0.05, x + 0.51, y + 0.39]);
  }
}

// ---------- the agents ----------

/** Head and shoulders of an agent, larger than anybody else in the house. */
function bust(room: Room, keeper: boolean): void {
  const { ctx, color, works, lived, t, seed } = room;
  const skin = keeper ? SKINS[0] : pick(SKINS, dice(seed, 1));
  const coat = keeper ? mix(color, "#2a1f1a", 0.62) : mix(color, "#26363a", 0.55);
  ctx.fillStyle = coat;
  ctx.beginPath();
  ctx.moveTo(-0.52, 0.62);
  ctx.quadraticCurveTo(-0.5, 0.24, -0.16, 0.2);
  ctx.lineTo(0.16, 0.2);
  ctx.quadraticCurveTo(0.5, 0.24, 0.52, 0.62);
  ctx.closePath();
  ctx.fill();
  shape(ctx, CREAM, [-0.13, 0.2, 0, 0.44, 0.13, 0.2]);
  shape(ctx, keeper ? RED : color, [-0.04, 0.24, 0, 0.44, 0.04, 0.24]);
  if (keeper)
    for (const side of [-1, 1]) {
      box(ctx, LAMP, side * 0.38 - 0.1, 0.27, 0.2, 0.06, 0.02);
      disc(ctx, LAMP, side * 0.2, 0.46, 0.035);
    }
  box(ctx, mix(skin, DARK, 0.2), -0.09, 0.08, 0.18, 0.16);
  box(ctx, skin, -0.24, -0.3, 0.48, 0.48, 0.2);
  // It looks at one screen after the other while it works.
  const look = works ? Math.sin(t / 620) * 0.045 : 0.04;
  for (const side of [-1, 1]) {
    if (lived) {
      ctx.fillStyle = "#ffffff";
      ctx.beginPath();
      ctx.ellipse(side * 0.11, -0.08, 0.07, works ? 0.06 : 0.04, 0, 0, TURN);
      ctx.fill();
      disc(ctx, DARK, side * 0.11 + look, -0.08, 0.033);
    } else line(ctx, DARK, 0.035, [side * 0.05, -0.06, side * 0.17, -0.06]);
    line(ctx, keeper ? "#b9b2a6" : "#3a2418", 0.045, [side * 0.05, -0.16, side * 0.19, -0.18]);
  }
  const says = works ? 0.02 + swing(t, 300) * 0.05 : 0.012;
  ctx.fillStyle = "#6b2a22";
  ctx.beginPath();
  ctx.ellipse(0, 0.105, 0.075, says, 0, 0, TURN);
  ctx.fill();
  if (keeper) {
    // A large grey moustache, and a cap with the eye of the house.
    ctx.fillStyle = "#cfc8bb";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.quadraticCurveTo(0.14, 0, 0.24, 0.1);
    ctx.quadraticCurveTo(0.1, 0.1, 0, 0.065);
    ctx.quadraticCurveTo(-0.1, 0.1, -0.24, 0.1);
    ctx.quadraticCurveTo(-0.14, 0, 0, 0);
    ctx.fill();
    shape(ctx, mix(color, "#2a1f1a", 0.35), [-0.27, -0.27, -0.38, -0.5, 0.38, -0.5, 0.27, -0.27]);
    shape(ctx, mix(color, "#ffffff", 0.12), [-0.38, -0.5, -0.2, -0.58, 0.2, -0.58, 0.38, -0.5]);
    box(ctx, DARK, -0.29, -0.31, 0.58, 0.08, 0.04);
    shape(ctx, LAMP, [-0.11, -0.41, 0, -0.48, 0.11, -0.41, 0, -0.34]);
    shape(ctx, DARK, [-0.025, -0.41, 0, -0.46, 0.025, -0.41, 0, -0.36]);
    return;
  }
  // A helmet with a lamp.
  ctx.fillStyle = mix(color, "#ffffff", 0.1);
  ctx.beginPath();
  ctx.arc(0, -0.24, 0.29, Math.PI, 0);
  ctx.closePath();
  ctx.fill();
  box(ctx, mix(color, DARK, 0.25), -0.35, -0.27, 0.7, 0.07, 0.03);
  disc(ctx, IRON, 0, -0.38, 0.09);
  disc(ctx, works ? "#ffffff" : LAMP, 0, -0.38, 0.06);
}

/** Screens on the wall behind an agent: lines run over them while it works. */
function screens(room: Room, places: readonly (readonly [number, number, number])[]): void {
  const { ctx, works, t } = room;
  places.forEach(([x, y, w], n) => {
    const h = w * 0.72;
    box(ctx, IRON, x - w / 2 - 0.03, y - h / 2 - 0.03, w + 0.06, h + 0.06, 0.05);
    box(ctx, works ? "#0f3a20" : "#0b2414", x - w / 2, y - h / 2, w, h, 0.03);
    for (let i = 0; i < 3; i++) {
      const row = works ? Math.floor(t / 320) + n * 5 + i : n * 5 + i;
      const long = (0.25 + 0.6 * dice(row, 8)) * (w - 0.06);
      const at = y - h / 2 + (i + 1) * (h / 4);
      line(ctx, works ? PHOSPHOR : mix(PHOSPHOR, DARK, 0.5), 0.03, [
        x - w / 2 + 0.04,
        at,
        x - w / 2 + 0.04 + long,
        at,
      ]);
    }
  });
}

export class Bunker implements Look {
  readonly room = 1;
  /** The dead land above. */
  readonly head = 0.1;
  readonly own = { bg: "#17120f", fg: "#fff4d8", fg2: "#e0cfa6", muted: "#a99878", dark: true };
  /** A raid takes longer than rings that press in. */
  readonly squeezeMs = 4200;
  private readonly layers = new Layers();
  private tile: HTMLCanvasElement | undefined;
  /** Of the last raid on an agent: how far it was seen, and where the holes are. */
  private readonly raids = new Map<string, { t: number; holes: Hole[] }>();

  /** Tunnels are level, and shafts go straight up and down. */
  way({ a, b }: Curve, key: string): Way {
    const turn = 0.25 + 0.5 * hash01(key);
    const flat = Math.abs(b.x - a.x) > Math.abs(b.y - a.y);
    const x = a.x + (b.x - a.x) * turn;
    const y = a.y + (b.y - a.y) * turn;
    return pieceWay(
      flat ? [a, { x, y: a.y }, { x, y: b.y }, b] : [a, { x: a.x, y }, { x: b.x, y }, b],
    );
  }

  link({ ctx, way, key, to, width, alpha, open, warm, now, px, still }: Link): void {
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    way.trace(ctx);
    if (!open) {
      const wide = Math.max(width, 2 * px) + 3 * px;
      ctx.globalAlpha = Math.min(alpha * 3, 0.85);
      ctx.strokeStyle = DARK;
      ctx.lineWidth = wide;
      ctx.stroke();
      // A cable in the colour of its room.
      ctx.globalAlpha = Math.min(alpha * 1.7, 0.8);
      ctx.strokeStyle = mix(to, ROCK, 0.35);
      ctx.lineWidth = 1.3 * px;
      ctx.stroke();
      if (warm <= 0) return;
      ctx.globalAlpha = warm * 0.35;
      ctx.strokeStyle = to;
      ctx.lineWidth = wide + 5 * px;
      ctx.stroke();
      ctx.globalAlpha = warm;
      ctx.strokeStyle = mix(to, "#ffffff", 0.35);
      ctx.lineWidth = 4 * px;
      ctx.setLineDash([0.1 * px, 11 * px]);
      ctx.stroke();
      ctx.setLineDash([]);
      return;
    }
    // Lit from end to end.
    for (const [wide, color, seen] of [
      [30, to, 0.16],
      [20, mix(to, "#ffffff", 0.12), 1],
      [15.5, mix(to, "#3a2a18", 0.72), 1],
    ] as const) {
      ctx.globalAlpha = seen;
      ctx.strokeStyle = color;
      ctx.lineWidth = wide * px;
      ctx.stroke();
    }
    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = LAMP;
    ctx.lineWidth = 2.6 * px;
    ctx.setLineDash([0.1 * px, 13 * px]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    const seed = hash01(key);
    const couriers = still ? [0.15, 0.38, 0.62, 0.85] : signals(way, now, 0.075, 46);
    couriers.forEach((t, i) => {
      const at = way.at(t);
      const turn = heading(way, t);
      const lift = Math.abs(Math.sin(turn)) > 0.75;
      const step = still ? 1 : Math.sin(now / 75 + i * 2);
      courier(ctx, at.x, at.y, px, {
        suit: to,
        skin: pick(SKINS, dice(i, seed * 9)),
        face: Math.cos(turn) < -0.1 ? -1 : 1,
        step,
        lift,
      });
    });
  }

  body(b: Body): string | undefined {
    const { ctx, p, r, key, kind, main, uses, color, lit, alpha, active, spin, px } = b;
    // What the canvas takes for a node nobody looks at; the dark of a room is drawn here.
    const seen = Math.min(alpha / (0.38 + 0.62 * lit), 1);
    const agent = kind === "agent";
    const tiny = r / px < TINY;
    const room: Room = {
      ctx,
      color,
      works: active,
      lived: lit > 0.5,
      fine: r / px > FINE,
      t: spin,
      seed: hash01(key) * 97,
    };
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(r, r);
    ctx.lineCap = "butt";
    ctx.lineJoin = "round";
    ctx.globalAlpha = seen;
    const rim = active ? mix(color, "#ffffff", 0.3) : mix(color, IRON, 0.75 - 0.35 * lit);
    const wall = mix(color, "#1a1411", active ? 0.5 : 0.68);
    const outer = () => {
      ctx.beginPath();
      if (main) ctx.arc(0, 0, W, 0, TURN);
      else ctx.roundRect(-W, -H, 2 * W, 2 * H, agent ? 0.34 : 0.2);
    };
    // Cut out of the rock, with a frame of steel.
    outer();
    ctx.fillStyle = wall;
    ctx.fill();
    ctx.save();
    ctx.clip();
    this.walls(room, lit, main);
    if (!tiny) {
      if (main) {
        screens(room, [
          [-0.6, -0.36, 0.36],
          [0.6, -0.36, 0.36],
          [-0.68, 0.06, 0.34],
          [0.68, 0.06, 0.34],
        ]);
        bust(room, true);
        desk(room);
      } else if (agent) {
        screens(room, [
          [-0.62, -0.28, 0.36],
          [0.62, -0.28, 0.36],
        ]);
        if (room.fine) lockers(room);
        bust(room, false);
      } else {
        if (room.fine) pick(DECOR, dice(room.seed, 8))(room);
        roomOf(kind, key)(room);
      }
    }
    // The light is off until the first call.
    if (lit < 1) {
      ctx.globalAlpha = seen * 0.72 * (1 - lit);
      ctx.fillStyle = "#0a0807";
      ctx.fillRect(-1.1, -1.1, 2.2, 2.2);
      ctx.globalAlpha = seen;
    }
    ctx.restore();
    outer();
    ctx.strokeStyle = DARK;
    ctx.lineWidth = 0.15;
    ctx.stroke();
    ctx.strokeStyle = rim;
    ctx.lineWidth = active ? 0.1 : 0.075;
    ctx.stroke();
    if (!main && !agent && room.fine)
      for (const [x, y] of [
        [-1, -1],
        [1, -1],
        [-1, 1],
        [1, 1],
      ] as const)
        disc(ctx, active ? "#ffffff" : STEEL, x * (W - 0.055), y * (H - 0.055), 0.028);
    if (main)
      for (let i = 0; i < 12; i++) {
        const a = ((i + 0.5) / 12) * TURN;
        disc(ctx, active ? "#ffffff" : STEEL, Math.cos(a) * W, Math.sin(a) * W, 0.035);
      }
    // One lamp under the room for its first call, and one more for every doubling.
    else if (!agent && !tiny)
      for (let i = 0, n = marksOfUses(uses); i < n; i++)
        disc(ctx, LAMP, (i - (n - 1) / 2) * 0.17, H, 0.05);
    if (tiny && active) disc(ctx, Math.floor(spin / 300) % 2 ? RED : "#ffffff", 0.7, -0.52, 0.17);
    ctx.restore();
    if (!tiny) return undefined;
    return active ? "#ffffff" : mix(CREAM, IRON, 0.65 * (1 - lit));
  }

  /** The back of a room, its lamp and its floor. */
  private walls({ ctx, color, works }: Room, lit: number, main: boolean): void {
    const seam = mix(color, "#0f0b09", works ? 0.68 : 0.87);
    for (const x of [-0.5, 0, 0.5]) line(ctx, seam, 0.025, [x, -1, x, 1]);
    if (lit > 0) {
      // A cone of light under the lamp in the ceiling.
      const before = ctx.globalAlpha;
      ctx.globalAlpha = before * lit * (works ? 0.42 : 0.2);
      shape(ctx, LAMP, [-0.16, -H, 0.16, -H, 0.85, 1, -0.85, 1]);
      ctx.globalAlpha = before;
    }
    box(ctx, mix(color, "#120d0a", works ? 0.72 : 0.82), -1.1, main ? 0.6 : FLOOR, 2.2, 0.6);
    line(ctx, mix(color, works ? CREAM : IRON, 0.5), 0.03, [-1.1, FLOOR, 1.1, FLOOR]);
    box(ctx, IRON, -0.2, -H, 0.4, 0.1);
    box(ctx, works ? "#ffffff" : mix(LAMP, IRON, 1 - 0.7 * lit), -0.15, -H + 0.08, 0.3, 0.06);
  }

  /** Raiders break in on both sides, take what they can carry, and run. */
  squeeze({ ctx, key, p, r, others, t, px }: Squeeze): void {
    // Where they come from is decided once for a raid: the rooms move meanwhile.
    let raid = this.raids.get(key);
    if (!raid || t < raid.t) raid = { t, holes: [-1, 1].map((s) => weak(s, p, r, others, px)) };
    raid.t = t;
    this.raids.set(key, raid);
    const alarm = soft(part(t, 0.02, 0.1)) * (1 - soft(part(t, 0.85, 1)));
    ctx.globalAlpha = 1;
    light(ctx, p, r + 90 * px, RED, alarm * (0.12 + 0.24 * swing(t, 0.2)), 0.8);
    ctx.globalAlpha = alarm;
    ctx.strokeStyle = RED;
    ctx.lineWidth = 4 * px;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r + 12 * px, 0, TURN);
    ctx.stroke();
    raid.holes.forEach(({ turn, far }, n) => {
      const [dx, dy] = [Math.cos(turn), Math.sin(turn)];
      const side = dx < 0 ? -1 : 1;
      const hole = { x: p.x + dx * (r + far * px), y: p.y + dy * (r + far * px) };
      breach(ctx, hole, px, t, n);
      for (let i = 0; i < 3; i++) {
        const late = i * 0.045 + n * 0.02;
        const go = soft(part(t, 0.1 + late, 0.32 + late));
        const back = soft(part(t, 0.54 + late, 0.82 + late));
        if (back > 0.05) pages(ctx, hole, from(p, dx, dy, r, i, px), px, t, late, i + n * 3);
        if (go <= 0 || back >= 1) continue;
        const post = from(p, dx, dy, r, i, px);
        const way = go * (1 - back);
        const x = hole.x + (post.x - hole.x) * way;
        const y = hole.y + 14 * px + (post.y - hole.y - 14 * px) * way;
        const runs = go < 1 || back > 0;
        ctx.globalAlpha = Math.min(way * 8, 1);
        // The crates fly out of the post into their hands.
        const thrown = part(t, 0.36 + late, 0.54 + late);
        if (thrown > 0) {
          const k = soft(thrown);
          const top = y - 34 * px;
          crate(ctx, p.x + (x - p.x) * k, p.y + (top - p.y) * k - swing(k, 1) * 26 * px, px);
        }
        raider(ctx, x, y, px, {
          face: back > 0 === side > 0 ? 1 : -1,
          step: runs ? Math.sin(t * 190 + i * 2) : 0.4,
          up: thrown > 0,
          seed: i + n * 3,
        });
      }
    });
    ctx.globalAlpha = 1;
  }

  under(scene: Scene): void {
    const { ctx, size, view, drops, busy } = scene;
    const ground = this.layers.once("deep", size, 600, "deep", ({ ctx: s, cv }) => {
      s.fillStyle = ROCK;
      s.fillRect(0, 0, cv.width, cv.height);
    });
    const layer = this.layers.get("scene", size, 2200);
    if (!layer || !ground) return;
    onGround(layer, ground);
    const { ctx: s, cv } = layer;
    const { x0, x1, y0, y1 } = onMap(layer, scene);
    this.tile ??= strata();
    const pattern = s.createPattern(this.tile, "repeat");
    if (pattern && typeof DOMMatrix !== "undefined") {
      // From far away the layers are as thick as from near: they start again at a doubling.
      const k = 2 ** Math.round(-Math.log2(view.k));
      pattern.setTransform(new DOMMatrix([k, 0, 0, k, 0, 0]));
      s.fillStyle = pattern;
      s.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    const scale = cv.width / size.w;
    for (const drop of drops) {
      const at = { x: drop.x * scale, y: drop.y * scale };
      light(s, at, 170 * scale, mix(drop.color, LAMP, 0.45), 0.34);
    }
    // The edges of the picture are deep in the dark, and all of it while nobody works.
    const [w, h] = [cv.width, cv.height];
    const g = s.createRadialGradient(w / 2, h / 2, h * 0.3, w / 2, h / 2, Math.hypot(w, h) / 2);
    g.addColorStop(0, rgba("#050303", 0.22 * (1 - busy)));
    g.addColorStop(1, rgba("#050303", 0.55));
    s.fillStyle = g;
    s.fillRect(0, 0, w, h);
    if (scene.top !== undefined) {
      onMap(layer, scene);
      const hatch = (scene.main.x - size.w / 2 - view.x) / view.k;
      if (scene.top > y0) above(s, { x0, x1, y0, y1: scene.top }, view.k, hatch, scene);
      s.setTransform(1, 0, 0, 1, 0, 0);
      s.globalAlpha = 1;
    }
    putUnder(ctx, cv);
  }
}

/** The desk of the keeper: a microphone and three buttons. */
function desk({ ctx, color, works, t }: Room): void {
  box(ctx, mix(WOOD, color, 0.15), -0.9, 0.56, 1.8, 0.5);
  box(ctx, mix(WOOD, "#ffffff", 0.2), -0.9, 0.56, 1.8, 0.05);
  line(ctx, STEEL, 0.04, [0.34, 0.58, 0.3, 0.36, 0.17, 0.24]);
  disc(ctx, DARK, 0.15, 0.22, 0.075);
  disc(ctx, STEEL, 0.14, 0.21, 0.05);
  [RED, LAMP, PHOSPHOR].forEach((tone, i) => {
    const on = works && Math.floor(t / 260) % 3 === i;
    disc(ctx, on ? "#ffffff" : mix(tone, DARK, 0.25), -0.42 + i * 0.16, 0.7, 0.055);
  });
  // A mug; it steams while somebody is awake to drink it.
  box(ctx, CREAM, -0.58, 0.42, 0.15, 0.15, 0.03);
  arc(ctx, CREAM, 0.03, [-0.59, 0.49, 0.045], Math.PI * 0.5, Math.PI * 1.5);
  box(ctx, RED, -0.58, 0.47, 0.15, 0.03);
  if (!works) return;
  const before = ctx.globalAlpha;
  for (let i = 0; i < 3; i++) {
    const up = (t / 1600 + i / 3) % 1;
    ctx.globalAlpha = before * 0.5 * (1 - up);
    disc(ctx, "#ffffff", -0.505 + Math.sin(up * 7 + i) * 0.03, 0.4 - up * 0.24, 0.02 + up * 0.03);
  }
  ctx.globalAlpha = before;
}

/** Lockers of the crew on both sides of a foreman, and a radio that answers. */
function lockers({ ctx, color, works, t }: Room): void {
  for (const side of [-1, 1])
    for (let i = 0; i < 2; i++) {
      const x = side < 0 ? -0.9 + i * 0.17 : 0.57 + i * 0.17;
      box(ctx, mix(color, IRON, 0.6), x, 0.04, 0.155, 0.5, 0.02);
      for (const y of [0.1, 0.14, 0.18]) line(ctx, DARK, 0.018, [x + 0.04, y, x + 0.115, y]);
      disc(ctx, CREAM, x + 0.125, 0.32, 0.016);
    }
  const on = works && Math.floor(t / 340) % 2 === 0;
  disc(ctx, on ? RED : mix(RED, DARK, 0.6), 0, -0.68, 0.04);
}

interface Pose {
  suit: string;
  skin: string;
  face: 1 | -1;
  /** -1 to 1: where the legs are. */
  step: number;
  /** On the plate of a lift. */
  lift: boolean;
}

/** Somebody with a parcel in a tunnel; `x` and `y` are the middle of the tunnel. */
function courier(ctx: Ctx, x: number, y: number, px: number, pose: Pose): void {
  ctx.save();
  ctx.translate(x, y + 6 * px);
  ctx.scale(px * pose.face, px);
  ctx.lineCap = "round";
  if (pose.lift) box(ctx, STEEL, -7, 0, 14, 2, 0.6);
  const legs = pose.lift ? 0.3 : pose.step;
  for (const side of [-1, 1]) line(ctx, CREAM, 2, [0, -4.5, side * legs * 3, 0]);
  line(ctx, "#ffffff", 4.6, [0, -7.4, 0, -5.2]);
  line(ctx, mix(pose.suit, "#26363a", 0.25), 3.4, [0, -7.4, 0, -5.2]);
  box(ctx, LOOT, 1.6, -8.4, 4.2, 3.8, 0.5);
  disc(ctx, pose.skin, 0, -11, 2.5);
  ctx.restore();
}

/** Where a raider stands at the post: next to the others, on the side of their hole. */
function from(p: Point, dx: number, dy: number, r: number, i: number, px: number): Point {
  const near = r + (20 + i * 17) * px;
  return { x: p.x + dx * near, y: p.y + dy * near + (18 - i * 15) * px };
}

/** Pages they lose on the run: they fall, lie there and are gone. */
function pages(
  ctx: Ctx,
  hole: Point,
  post: Point,
  px: number,
  t: number,
  late: number,
  seed: number,
): void {
  for (let i = 0; i < 4; i++) {
    const way = 0.12 + i * 0.22;
    // Lost when the run comes by here.
    const age = t - (0.56 + late + way * 0.24);
    if (age <= 0) continue;
    const fall = Math.min(age / 0.12, 1);
    const x = post.x + (hole.x - post.x) * way + (dice(i, seed) - 0.5) * 16 * px;
    const y = post.y + (hole.y - post.y) * way + (-34 + 38 * fall * fall) * px;
    ctx.save();
    ctx.translate(x + Math.sin(fall * 6 + i) * 5 * (1 - fall) * px, y);
    ctx.scale(px, px);
    ctx.rotate((dice(i, seed, 2) - 0.5) * 2 + fall * 2);
    ctx.globalAlpha = 1 - soft(part(t, 0.9, 1));
    box(ctx, CREAM, -3, -3.8, 6, 7.6, 0.4);
    for (const at of [-1.8, 0, 1.8]) line(ctx, "#8a7a58", 0.7, [-1.8, at, 1.8, at]);
    ctx.restore();
  }
}

/** From the middle of an agent: an angle, and pixels from its rim. */
interface Hole {
  turn: number;
  far: number;
}

/** The place on one side of an agent with the most rock around it, straight beside it if it can be. */
function weak(
  side: number,
  p: Point,
  r: number,
  others: readonly (Point & { r: number })[],
  px: number,
): Hole {
  let best = { turn: 0, far: 150, free: Number.NEGATIVE_INFINITY };
  for (const lean of [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1, -1])
    for (const far of [150, 120, 190, 230]) {
      const turn = side > 0 ? lean : Math.PI - lean;
      const [x, y] = [p.x + Math.cos(turn) * (r + far * px), p.y + Math.sin(turn) * (r + far * px)];
      // The names stand under the rooms.
      const off = (o: Point & { r: number }) =>
        Math.min(
          Math.hypot(o.x - x, o.y - y) - o.r,
          Math.hypot(o.x - x, o.y + o.r + 24 * px - y) - 24 * px,
        );
      const gap = Math.min(...others.map(off), 70 * px);
      // Below rather than above: there may be the open sky.
      const free = gap / px - Math.abs(lean) * (lean < 0 ? 16 : 6) - Math.abs(far - 150) * 0.05;
      if (free > best.free) best = { turn, far, free };
    }
  return best;
}

/** A hole in the rock: it opens with dust and stones, and falls in at the end. */
function breach(ctx: Ctx, p: Point, px: number, t: number, side: number): void {
  const open = soft(part(t, 0, 0.09)) * (1 - soft(part(t, 0.9, 1)));
  if (open <= 0) return;
  const edge = (grow: number, seed: number) => {
    ctx.beginPath();
    for (let i = 0; i < 13; i++) {
      const a = (i / 13) * TURN;
      const far = (0.78 + 0.4 * dice(i, seed, side)) * grow * open * px;
      ctx.lineTo(p.x + Math.cos(a) * far * 0.8, p.y + Math.sin(a) * far);
    }
    ctx.closePath();
    ctx.fill();
  };
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#6b5442";
  edge(40, 1);
  ctx.fillStyle = "#050303";
  edge(32, 2);
  const blast = part(t, 0, 0.3);
  if (blast >= 1) return;
  if (blast < 0.35) light(ctx, p, 90 * px, LAMP, 0.9 * (1 - blast / 0.35));
  // The rock cracks around it.
  ctx.lineCap = "round";
  ctx.globalAlpha = 1 - blast;
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * TURN + dice(i, 7, side);
    const at = (far: number, off: number) => [
      p.x + Math.cos(a + off) * far * px,
      p.y + Math.sin(a + off) * far * px,
    ];
    const long = Math.min(blast * 6, 1);
    line(ctx, DARK, 2 * px, [...at(34, 0), ...at(34 + 14 * long, 0.12), ...at(34 + 30 * long, 0)]);
  }
  for (let i = 0; i < 12; i++) {
    const a = dice(i, 4, side) * TURN;
    const far = (14 + 62 * dice(i, 5, side) * Math.sqrt(blast)) * px;
    const at = { x: p.x + Math.cos(a) * far, y: p.y + Math.sin(a) * far };
    ctx.globalAlpha = (1 - blast) * 0.5;
    disc(ctx, i % 3 ? "#a08a72" : "#d9c3a0", at.x, at.y, (4 + 9 * blast * dice(i, 6)) * px);
    ctx.globalAlpha = 1 - blast;
    box(ctx, "#4a392d", at.x, at.y + 30 * blast * blast * px, 5 * px, 4 * px, px);
  }
  ctx.globalAlpha = 1;
}

/** A crate of context: it shines, and pages stick out of it. */
function crate(ctx: Ctx, x: number, y: number, px: number): void {
  light(ctx, { x, y }, 22 * px, LOOT, 0.6);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(px, px);
  ctx.lineCap = "butt";
  box(ctx, "#ffffff", -5, -10, 4, 6);
  box(ctx, CREAM, 0, -9, 5, 6);
  box(ctx, DARK, -9, -6, 18, 13, 1.5);
  box(ctx, LOOT, -7.6, -4.6, 15.2, 10.2, 0.8);
  for (const at of [-1.8, 0.8, 3.4]) line(ctx, "#8a5a12", 1.1, [-5, at, at === 0.8 ? 5 : 3, at]);
  ctx.restore();
}

interface Raid {
  face: 1 | -1;
  step: number;
  /** Both hands up, with a crate on them. */
  up: boolean;
  seed: number;
}

/** A raider: a crest of hair, goggles, a red scarf and one shoulder of scrap iron. */
function raider(ctx: Ctx, x: number, y: number, px: number, { face, step, up, seed }: Raid): void {
  const skin = pick(SKINS, dice(seed, 7));
  const crest = pick([RED, "#b6f03c", "#ff9d2e"], dice(seed, 9));
  const draw = (rim: number) => {
    const c = (color: string) => (rim ? DARK : color);
    for (const side of [-1, 1])
      line(ctx, c(side > 0 ? "#5b4636" : "#463528"), 4 + rim, [0, -10, side * step * 6, 0]);
    line(ctx, c("#6d4c33"), 9 + rim, [0, -17, 0, -12]);
    line(ctx, c(RED), 3 + rim, [-3, -20, 3, -20, -7 - step, -17]);
    if (up) for (const side of [-1, 1]) line(ctx, c(skin), 3 + rim, [side * 3, -18, side * 6, -28]);
    else {
      // A club with nails.
      line(ctx, c(skin), 3 + rim, [2, -17, 8, -15]);
      line(ctx, c("#9a7348"), 3 + rim, [8, -14, 13, -25 + step * 2]);
    }
    line(ctx, c(STEEL), 3.4 + rim, [-5, -18, -2, -20]);
    for (let i = 0; i < 4; i++)
      line(ctx, c(crest), 2.4 + rim, [-4 + i * 2.4, -28, -6 + i * 2.8, -34]);
    disc(ctx, c(skin), 0, -25, 5 + rim / 2);
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(px * face, px);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  draw(2.6);
  draw(0);
  line(ctx, DARK, 3.6, [-3.4, -25.6, 4.4, -25.6]);
  disc(ctx, "#ffb03c", 2.6, -25.6, 1.7);
  // Some wear a mask with a filter, the others paint.
  if (seed % 2 === 0) {
    disc(ctx, IRON, 3.4, -22, 2.6);
    disc(ctx, STEEL, 4.6, -21.6, 1.4);
  } else line(ctx, "#ffffff", 1, [0.6, -22.4, 3.6, -21.6]);
  box(ctx, "#3a2a1e", -4, -13.4, 8, 2);
  disc(ctx, LAMP, 0, -12.4, 1.1);
  ctx.restore();
}

/** Layers of rock that fit to themselves on all sides. */
function strata(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = TILE;
  cv.height = TILE;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  const bands = 8;
  const high = TILE / bands;
  /** Waves that end where they start. */
  const edge = (x: number, band: number) => {
    const u = (x / TILE) * TURN;
    const n = band % bands;
    return Math.sin(u + n * 1.7) * 15 + Math.sin(u * 3 + n * 2.9) * 6 + Math.sin(u * 7 + n) * 2;
  };
  const tones = [
    "#2b231e",
    "#302720",
    "#28211d",
    "#33291f",
    "#2a2422",
    "#2f251e",
    "#262019",
    "#312822",
  ];
  for (let band = -1; band <= bands; band++) {
    const n = (band + bands) % bands;
    ctx.fillStyle = tones[n] ?? ROCK;
    ctx.beginPath();
    for (let x = 0; x <= TILE; x += 12) ctx.lineTo(x, band * high + edge(x, n));
    ctx.lineTo(TILE, TILE);
    ctx.lineTo(0, TILE);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = rgba("#000000", 0.22);
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let x = 0; x <= TILE; x += 12) ctx.lineTo(x, band * high + edge(x, n));
    ctx.stroke();
  }
  // Stones, a little lighter than the rock, and drawn again at the far side of the tile.
  for (let i = 0; i < 46; i++) {
    const [x, y] = [dice(i, 1) * TILE, dice(i, 2) * TILE];
    const r = 3 + dice(i, 3) ** 3 * 17;
    for (const dx of [-TILE, 0, TILE])
      for (const dy of [-TILE, 0, TILE]) {
        const stone = (down: number) => {
          ctx.beginPath();
          for (let a = 0; a < 7; a++) {
            const far = r * (0.75 + 0.4 * dice(i, a, 4));
            const turn = (a / 7) * TURN;
            ctx.lineTo(
              x + dx + Math.cos(turn) * far * 1.25,
              y + dy + Math.sin(turn) * far * 0.8 + down,
            );
          }
          ctx.closePath();
          ctx.fill();
        };
        ctx.fillStyle = "#1c1613";
        stone(2.5);
        ctx.fillStyle = mix("#3a2f27", "#463a30", dice(i, 5));
        stone(0);
      }
  }
  buried(ctx);
  return cv;
}

/** What lies in the rock since long ago; only a little lighter than it, for words stand on it. */
function buried(ctx: Ctx): void {
  const [bone, pipe] = ["#4d4236", "#3d3a35"];
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  const put = (x: number, y: number, turn: number, draw: () => void) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(turn);
    draw();
    ctx.restore();
  };
  // A shell.
  put(150, 210, 0.4, () => {
    const turns: number[] = [];
    for (let i = 0; i < 40; i++)
      turns.push(Math.cos(i / 3) * (2 + i * 0.5), Math.sin(i / 3) * (2 + i * 0.5));
    line(ctx, bone, 3.4, turns);
  });
  // A fish of a sea that was here.
  put(545, 118, -0.15, () => {
    line(ctx, bone, 2.4, [-34, 0, 30, 0]);
    for (let i = 0; i < 7; i++) {
      const long = 11 - Math.abs(i - 3) * 2;
      line(ctx, bone, 2, [-22 + i * 7, -long, -18 + i * 7, 0, -22 + i * 7, long]);
    }
    shape(ctx, bone, [28, -9, 46, 0, 28, 9]);
    disc(ctx, "#2b231e", 36, -1, 2);
    line(ctx, bone, 2.4, [-34, 0, -44, -9]);
    line(ctx, bone, 2.4, [-34, 0, -44, 9]);
  });
  // Bones.
  put(330, 500, 0.6, () => {
    line(ctx, bone, 5, [-14, 0, 14, 0]);
    for (const x of [-15, 15]) for (const y of [-3, 3]) disc(ctx, bone, x, y, 4);
  });
  // A pipe of the city, broken on both ends.
  put(600, 420, 0.08, () => {
    line(ctx, "#1c1613", 15, [-70, 2, 20, 2, 20, 52]);
    line(ctx, pipe, 11, [-70, 0, 20, 0, 20, 50]);
    line(ctx, mix(pipe, "#ffffff", 0.1), 2, [-70, -3, 18, -3]);
    for (const x of [-46, -8]) line(ctx, mix(pipe, "#000000", 0.25), 4, [x, -7, x, 7]);
  });
  // A wheel, and crystals.
  put(120, 640, 0, () => {
    arc(ctx, pipe, 6, [0, 0, 20], 0, TURN);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI + 0.3;
      line(ctx, pipe, 3, [
        Math.cos(a) * -18,
        Math.sin(a) * -18,
        Math.cos(a) * 18,
        Math.sin(a) * 18,
      ]);
    }
  });
  put(440, 690, 0, () => {
    const tone = "#2f4a48";
    shape(ctx, tone, [-14, 10, -18, -8, -12, -16, -6, 10]);
    shape(ctx, mix(tone, "#ffffff", 0.1), [-6, 10, -5, -24, 1, -30, 6, 10]);
    shape(ctx, tone, [6, 10, 10, -10, 16, -14, 16, 10]);
  });
}

/** The crust of the land: it goes up and down a little. */
const crust = (x: number, z: number): number =>
  (Math.sin(x / z / 83) * 5 + Math.sin(x / z / 31 + 1) * 2.4) * z;

/**
 * The land above the bunker, from `y0` down to the graph at `y1`: ruins under a moon, a mast
 * whose lamp blinks while the session works, dust in the wind, and the hatch.
 */
function above(
  s: Ctx,
  { x0, x1, y0, y1 }: { x0: number; x1: number; y0: number; y1: number },
  k: number,
  hatch: number,
  { now, busy }: Pick<Scene, "now" | "busy">,
): void {
  // From far away its things are as large as from near: they grow at a doubling.
  const z = 2 ** Math.max(Math.round(-Math.log2(k)), 0);
  const ground = (x: number) => y1 + crust(x, z);
  /** Everything that stands there, in its places. */
  const row = (step: number, draw: (x: number, i: number) => void) => {
    for (let i = Math.floor(x0 / step / z) - 1; i * step * z < x1 + step * z; i++)
      draw(i * step * z, i);
  };
  const sky = s.createLinearGradient(0, y1 - 210 * z, 0, y1 + 8 * z);
  sky.addColorStop(0, "#080c0d");
  sky.addColorStop(0.45, "#13231f");
  sky.addColorStop(0.8, "#41422a");
  sky.addColorStop(1, "#8a5a2c");
  s.save();
  s.beginPath();
  s.moveTo(x0, y0);
  const step = 14 * z;
  for (let x = Math.floor(x0 / step) * step; x < x1 + step; x += step) s.lineTo(x, ground(x));
  s.lineTo(x1, y0);
  s.closePath();
  s.clip();
  s.globalAlpha = 1;
  s.fillStyle = sky;
  s.fillRect(x0, y0, x1 - x0, y1 + 12 * z - y0);
  row(57, (x, i) => {
    s.globalAlpha = 0.25 + 0.5 * dice(i, 3);
    disc(s, CREAM, x + dice(i, 1) * 50 * z, y1 - (75 + 150 * dice(i, 2)) * z, 0.9 * z);
  });
  s.globalAlpha = 1;
  const moon = { x: hatch - 235 * z, y: y1 - 62 * z };
  light(s, moon, 130 * z, "#e9e2b8", 0.45);
  disc(s, "#e9e2b8", moon.x, moon.y, 19 * z);
  for (const [x, y, r] of [
    [-6, -4, 4],
    [5, 5, 5],
    [6, -8, 2.5],
  ] as const)
    disc(s, "#cfc79a", moon.x + x * z, moon.y + y * z, r * z);
  // Two rows of ruins: the far one is lost in the haze.
  for (const [wide, tone, high] of [
    [31, "#4a4327", 52],
    [44, "#1c1a13", 38],
  ] as const)
    row(wide, (x, i) => {
      const seed = i * 3 + wide;
      if (dice(seed, 1) < 0.28) return;
      const [w, h] = [
        wide * (0.55 + 0.4 * dice(seed, 2)) * z,
        high * (0.3 + 0.7 * dice(seed, 3)) * z,
      ];
      const top = y1 - h;
      // The roof is broken off.
      const cut = [0.2, 0.45, 0.7].flatMap((at, n) => [
        x + w * at,
        top + dice(seed, n, 4) * h * 0.4,
      ]);
      shape(s, tone, [x, y1 + 12 * z, x, top, ...cut, x + w, top + h * 0.25, x + w, y1 + 12 * z]);
      if (wide === 31) return;
      for (let n = 0; n < 4; n++)
        if (dice(seed, n, 6) > 0.5)
          box(
            s,
            "#6b4a26",
            x + w * (0.2 + 0.4 * (n % 2)),
            y1 - h * (0.2 + 0.25 * Math.floor(n / 2)),
            3 * z,
            4 * z,
          );
    });
  row(270, (x, i) => {
    const at = x + dice(i, 11) * 130 * z;
    const y = ground(at);
    if (i % 2) {
      // A dead tree.
      s.lineCap = "round";
      line(s, "#0d0b08", 3 * z, [at, y + 2 * z, at + z, y - 14 * z, at - z, y - 26 * z]);
      for (const [from, dx, dy] of [
        [10, 10, -10],
        [15, -11, -9],
        [20, 8, -12],
        [24, -6, -11],
      ] as const)
        line(s, "#0d0b08", 1.6 * z, [at, y - from * z, at + dx * z, y - from * z + dy * z]);
      return;
    }
    // A mast.
    const tip = y - 62 * z;
    line(s, "#0d0b08", 1.8 * z, [at - 8 * z, y + 2 * z, at, tip, at + 8 * z, y + 2 * z]);
    for (let n = 1; n < 5; n++) {
      const [a, b] = [1.6 * n * z, y - (62 - n * 12.4) * z];
      line(s, "#0d0b08", 1.2 * z, [at - a, b, at + a, b, at - a - 1.6 * z, b + 12.4 * z]);
    }
    const on = busy > 0.5 && (now / 1500) % 1 < 0.45;
    if (on) light(s, { x: at, y: tip }, 22 * z, RED, 0.8);
    disc(s, on ? "#ffb0a4" : "#5a2019", at, tip, 2 * z);
  });
  // Dust goes with the wind while the session works.
  row(210, (x, i) => {
    const drift = (now * (0.012 + 0.01 * dice(i, 21))) % 210;
    const p = { x: x + (dice(i, 22) * 120 + drift) * z, y: y1 - (6 + 26 * dice(i, 23)) * z };
    const seen = Math.sin((drift / 210) * Math.PI);
    s.save();
    s.translate(p.x, p.y);
    s.scale(3.4, 0.7);
    light(s, { x: 0, y: 0 }, 24 * z, "#d9a866", 0.2 * seen);
    s.restore();
  });
  s.restore();
  // The edge of the land.
  s.lineCap = "butt";
  s.beginPath();
  for (let x = Math.floor(x0 / step) * step; x < x1 + step; x += step) s.lineTo(x, ground(x));
  s.strokeStyle = "#0f0b08";
  s.lineWidth = 7 * z;
  s.stroke();
  s.strokeStyle = "#7a5732";
  s.lineWidth = 2.4 * z;
  s.stroke();
  // The hatch, and the first steps of its ladder.
  s.save();
  s.translate(hatch, ground(hatch));
  s.scale(z, z);
  box(s, "#0a0706", -9, 0, 18, 34);
  for (const x of [-5, 5]) line(s, STEEL, 1.4, [x, 0, x, 34]);
  for (let y = 5; y < 34; y += 6) line(s, STEEL, 1.4, [-5, y, 5, y]);
  shape(s, "#5d5a52", [-26, 3, -17, -11, 17, -11, 26, 3]);
  shape(s, "#77736a", [-17, -11, -14, -14, 14, -14, 17, -11]);
  for (let i = 0; i < 5; i++)
    shape(s, i % 2 ? DARK : "#f2b632", [
      -14 + i * 5.6,
      -4,
      -8.4 + i * 5.6,
      -4,
      -8.4 + i * 5.6,
      0,
      -14 + i * 5.6,
      0,
    ]);
  disc(s, STEEL, 0, -15, 6);
  disc(s, IRON, 0, -15, 3.6);
  s.restore();
  light(s, { x: hatch, y: ground(hatch) - 15 * z }, 46 * z, LAMP, 0.16 + 0.3 * busy);
}
