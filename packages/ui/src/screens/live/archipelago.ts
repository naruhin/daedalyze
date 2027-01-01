/**
 * The drawing of the map of running sessions (SessionMap.tsx): one island for each, in the
 * world of the look Blocks. As everywhere in Live, what moves is happening now: the mill
 * turns while a session works, and the beam of the lighthouse while one is stopped until
 * the user answers. Every component the session has called is a machine on its island, with
 * a path to the robot and a box for every doubling of its calls; the ground grows to carry
 * them. With more calls a machine and the robot are larger. The coast, the hills and the trees come from the id of the session, so it is the
 * same island every time; they say nothing else.
 */
import type { LiveCrew, LiveCrewMember } from "@daedalyze/server/protocol";
import type { Point } from "../graph/draw.ts";
import { hash01 } from "../graph/sim.ts";
import type { LiveColors } from "./LiveCanvas.tsx";
import { Blocks, cube, plate } from "./looks/blocks.ts";
import { dice, Layers, light, mix, pieceWay, rgba, type Size, type Way } from "./looks/look.ts";
import { agentSize, Slots, sizeBy } from "./slots.ts";

/**
 * `works`; `permission`, `answer`, `asks`: stopped until the user does something; `turn`: it has
 * finished and waits for the next prompt; `left`: so for a long time; `runs`: no more is known.
 */
export type Mood = "works" | "permission" | "answer" | "asks" | "turn" | "left" | "runs";

export interface Isle {
  key: string;
  mood: Mood;
  /** What it has called, as far as it is known. */
  crew?: Pick<LiveCrew, "calls" | "members"> | undefined;
}

/** What paints the map. */
export interface World {
  /** `still`: reduced motion, nothing may move. Returns when to paint again, or nothing to stop. */
  draw(
    ctx: CanvasRenderingContext2D,
    size: Size,
    isles: readonly Placed[],
    now: number,
    still: boolean,
  ): number | undefined;
}

/** An island and its place on the canvas, in pixels: the middle and the room it has. */
export interface Placed extends Isle, Point {
  w: number;
  h: number;
}

export const isCalling = (mood: Mood): boolean =>
  mood === "permission" || mood === "answer" || mood === "asks";
/** Something moves on its island. A subagent may work on after the turn of the session. */
export const isMoving = ({ mood, crew }: Isle): boolean =>
  mood === "works" || isCalling(mood) || crew?.members.some((m) => m.state === "open") === true;

/** Half of a block of the ground, in units of an island. */
const H = 16;
/** Blocks along a side of the square an island is cut from. */
const N = 13;
const MIDDLE = (N - 1) / 2;
/** The room an island needs, with its tower and its sign. */
const ROOM = { w: 372, h: 236, up: 38 };
/** Pixels for a unit in the pictures that are kept. */
const FINE = 2;

const DARK = "#2c3440";
const PAPER = "#fbf7ea";
const LAMP = "#ffd766";
const CALL = "#ff9d2e";
const TREES = ["#5f9e4a", "#7cb35a", "#4e8b57", "#93b84c"];
const ROBOTS = ["#4c8dd6", "#8a63d2", "#2fa39a", "#d0587e", "#6b7fd7", "#3f9b62"];

/** Where a block is, in units around the middle of the island; `z` in blocks. */
const at = (i: number, j: number, z = 0): Point => ({
  x: (i - j) * H,
  y: ((i + j) / 2 - MIDDLE) * H - z * H * 0.75,
});

/** What stands on every island, by blocks. */
const TOWER = { i: 2.5, j: 8.5 };
const MILL = { i: 8.5, j: 2.5 };
const ROBOT = { i: 7, j: 7 };
const TOWER_TOP = 8;

/** Where the machines stand, the first ones first: on both sides, never before the robot. */
const YARD = [
  [9.5, 5.5],
  [5, 2],
  [12, 6.5],
  [12, 4],
  [11.5, 9.5],
  [8, 4],
  [11, 2],
  [3, 0],
].flatMap(([a = 0, b = 0]) => [
  { i: a, j: b },
  { i: b, j: a },
]);

const near = (a: { i: number; j: number }, i: number, j: number) =>
  Math.max(Math.abs(a.i - i), Math.abs(a.j - j));

/** 0: sea; 1: sand under shallow water; 2: a beach; 3 and more: grass, and hills on it. */
export function heights(key: string, yard: readonly number[] = []): number[][] {
  const used = yard.flatMap((slot) => YARD[slot] ?? []);
  const turn = Math.PI * 2;
  const [a, b, c] = [1, 2, 3].map((n) => hash01(`${key}/${n}`) * turn) as [number, number, number];
  return Array.from({ length: N }, (_, i) =>
    Array.from({ length: N }, (_, j) => {
      const [u, v] = [(i - MIDDLE) / MIDDLE, (j - MIDDLE) / MIDDLE];
      const angle = Math.atan2(v, u);
      const coast =
        0.86 +
        0.09 * Math.sin(2 * angle + a) +
        0.07 * Math.sin(3 * angle + b) +
        0.05 * Math.sin(5 * angle + c);
      const deep = coast - Math.hypot(u, v);
      const built = [TOWER, MILL, ROBOT, ...used].some((p) => near(p, i, j) <= 1);
      if (built) return 3;
      if (deep < 0.13 && used.some((p) => near(p, i, j) <= 2)) return deep < 0 ? 1 : 2;
      if (deep < -0.13) return 0;
      if (deep < 0) return 1;
      if (deep < 0.13) return 2;
      // Hills only behind what stands here, or they would hide it.
      const back = i + j < N - 3;
      const hill = Math.sin(u * 4 + b) + Math.sin(v * 4 + c);
      return back && hill > 1 ? 5 : back && hill > 0.5 ? 4 : 3;
    }),
  );
}

type Ctx = CanvasRenderingContext2D;

function ground(ctx: Ctx, key: string, yard: readonly number[]): void {
  const land = heights(key, yard);
  const taken = [TOWER, MILL, ROBOT, ...yard.flatMap((slot) => YARD[slot] ?? [])];
  for (let sum = 0; sum <= 2 * (N - 1); sum++)
    for (let i = Math.max(0, sum - N + 1); i <= Math.min(sum, N - 1); i++) {
      const j = sum - i;
      const high = land[i]?.[j] ?? 0;
      if (high === 0) continue;
      const luck = dice(i, j, hash01(key) * 90);
      if (high === 1) {
        ctx.fillStyle = "#a9dff0";
        ctx.globalAlpha = 0.75;
        plate(ctx, at(i, j), H + 0.4);
        ctx.fill();
        ctx.globalAlpha = 1;
        continue;
      }
      const top =
        high === 2
          ? mix("#ecdca4", "#c9b273", luck * 0.35)
          : mix("#a9d48a", luck > 0.5 ? "#8fc06d" : "#bfe0a0", dice(j, i) * 0.55);
      const step = (high - 1) * 0.5;
      const p = at(i, j, step);
      const down = step * H * 0.75 + 1;
      const earth = high === 2 ? "#d3bd80" : "#a88a5c";
      sides(ctx, p, down, earth);
      ctx.fillStyle = top;
      plate(ctx, p, H + 0.4);
      ctx.fill();
      const free = taken.every((s) => near(s, i, j) > 1.5);
      // Nothing may stand in front of the robot.
      const behind = i + j < ROBOT.i + ROBOT.j - 1 || Math.abs(i - j) > 5;
      if (high >= 3 && free && behind && dice(i, j, 7 + hash01(key)) > 0.7)
        tree(ctx, p, dice(j, i, hash01(key)));
      else if (high >= 3 && luck > 0.9) {
        ctx.fillStyle = luck > 0.95 ? "#fff3b8" : "#ffd3e2";
        ctx.fillRect(p.x - 1.6, p.y - 3.2, 3.2, 3.2);
      }
    }
}

function sides(ctx: Ctx, { x, y }: Point, down: number, color: string): void {
  for (const dir of [-1, 1]) {
    ctx.fillStyle = dir < 0 ? color : mix(color, "#2c2413", 0.22);
    ctx.beginPath();
    ctx.moveTo(x + dir * (H + 0.4), y);
    ctx.lineTo(x, y + H / 2);
    ctx.lineTo(x, y + H / 2 + down);
    ctx.lineTo(x + dir * (H + 0.4), y + down);
    ctx.fill();
  }
}

function tree(ctx: Ctx, p: Point, luck: number): void {
  const color = TREES[Math.floor(luck * TREES.length)] as string;
  const big = 0.8 + luck * 0.5;
  cube(ctx, p, 2.6 * big, "#8a6a45", 7 * big);
  if (luck > 0.45) {
    // A fir: every step is smaller than the one below it.
    for (const [up, half] of [
      [6, 10],
      [13, 7.5],
      [19, 4.5],
    ] as const)
      cube(ctx, { x: p.x, y: p.y - up * big }, half * big, color, 7 * big);
  } else cube(ctx, { x: p.x, y: p.y - 6 * big }, 8.5 * big, color, 13 * big);
}

const LEVEL = 11;
/** The middle of the lamp. */
const lamp = (): Point => {
  const p = at(TOWER.i, TOWER.j, 1);
  return { x: p.x, y: p.y - TOWER_TOP * LEVEL - 3 };
};

function tower(ctx: Ctx): void {
  const p = at(TOWER.i, TOWER.j, 1);
  cube(ctx, p, 19, "#8f9baa", 7);
  for (let k = 0; k < TOWER_TOP; k++)
    cube(
      ctx,
      { x: p.x, y: p.y - 6 - k * LEVEL },
      13.5 - k * 0.65,
      k % 2 ? "#d8604c" : PAPER,
      LEVEL,
    );
  const top = lamp();
  cube(ctx, { x: top.x, y: top.y + 5 }, 12, DARK, 3);
  cube(ctx, { x: top.x, y: top.y + 2 }, 6.5, "#59677a", 10);
  cube(ctx, { x: top.x, y: top.y - 8 }, 9, "#b8452f", 4);
  cube(ctx, { x: top.x, y: top.y - 12 }, 4, "#b8452f", 4);
}

const hub = (): Point => {
  const p = at(MILL.i, MILL.j, 1);
  return { x: p.x - 5, y: p.y - 45 };
};

function mill(ctx: Ctx): void {
  const p = at(MILL.i, MILL.j, 1);
  cube(ctx, p, 18, "#8f9baa", 5);
  for (let k = 0; k < 4; k++)
    cube(ctx, { x: p.x, y: p.y - 4 - k * 10 }, 14 - k * 1.1, k === 0 ? "#c9b8a4" : PAPER, 10);
  cube(ctx, { x: p.x, y: p.y - 44 }, 12.5, "#a8603f", 5);
  cube(ctx, { x: p.x, y: p.y - 49 }, 8, "#a8603f", 5);
}

function sails(ctx: Ctx, angle: number): void {
  const c = hub();
  ctx.save();
  ctx.translate(c.x, c.y);
  // The sails stand on the left face of the mill, which is seen at an angle.
  ctx.transform(0.89, 0.45, 0, 1, 0, 0);
  ctx.rotate(angle);
  for (let k = 0; k < 4; k++) {
    ctx.rotate(Math.PI / 2);
    ctx.fillStyle = "#6d5138";
    ctx.fillRect(-1.3, 0, 2.6, 33);
    ctx.fillStyle = "#fffdf4";
    ctx.strokeStyle = "#b9a98c";
    ctx.lineWidth = 0.8;
    for (let s = 0; s < 3; s++) {
      ctx.fillRect(1.3, 8 + s * 8.4, 8, 7.6);
      ctx.strokeRect(1.3, 8 + s * 8.4, 8, 7.6);
    }
  }
  ctx.restore();
  ctx.fillStyle = DARK;
  ctx.fillRect(c.x - 2.6, c.y - 2.6, 5.2, 5.2);
}

/** Signs over the robot, as rows of blocks. */
const SIGNS: Record<string, readonly string[]> = {
  permission: ["##", "##", "##", "##", "..", "##"],
  answer: ["####", "...#", ".###", ".#..", "....", ".#.."],
  left: ["###....", "..#....", ".#..###", "###...#", ".....#.", "....###"],
};
SIGNS.asks = SIGNS.permission as readonly string[];

function sign(ctx: Ctx, mood: Mood, p: Point, color: string, block: number): void {
  const rows = SIGNS[mood];
  if (!rows) return;
  const wide = (rows[0]?.length ?? 0) * block;
  const paint = (style: string, dx: number, dy: number, grow: number) => {
    ctx.fillStyle = style;
    rows.forEach((row, y) => {
      [...row].forEach((c, x) => {
        if (c !== "#") return;
        ctx.fillRect(
          p.x - wide / 2 + x * block + dx - grow,
          p.y - (rows.length - y) * block + dy - grow,
          block + 0.3 + grow * 2,
          block + 0.3 + grow * 2,
        );
      });
    });
  };
  paint(rgba(DARK, 0.85), 0, 0, 1.6);
  paint(mix(color, DARK, 0.45), 1.6, 1.6, 0);
  paint(color, 0, 0, 0);
}

/** The light that goes round: two beams, wide at their ends, flat as seen from above. */
function beams(ctx: Ctx, angle: number): void {
  const c = lamp();
  ctx.save();
  for (const dir of [0, Math.PI]) {
    const [far, half] = [215, 0.2];
    const to = (a: number): Point => ({
      x: c.x + Math.cos(a) * far,
      y: c.y + Math.sin(a) * far * 0.5,
    });
    const a = angle + dir;
    const end = to(a);
    const g = ctx.createLinearGradient(c.x, c.y, end.x, end.y);
    g.addColorStop(0, rgba("#fff3c4", 0.95));
    g.addColorStop(0.45, rgba(LAMP, 0.6));
    g.addColorStop(1, rgba(LAMP, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(c.x, c.y);
    for (const side of [-half, 0, half]) {
      const p = to(a + side);
      ctx.lineTo(p.x, p.y);
    }
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

/** From the robot to a machine along the edges of the blocks, first towards the viewer. */
function pathTo(from: Point, to: Point): Way {
  const side = to.x < from.x ? -1 : 1;
  const long = ((to.x - from.x) * side) / 2 + (to.y - from.y);
  return pieceWay([from, { x: from.x + side * long, y: from.y + long / 2 }, to]);
}

interface Kept {
  /** The places of machines it was painted for. */
  yard: string;
  day: HTMLCanvasElement;
  dusk: HTMLCanvasElement;
}

interface Paint {
  ctx: Ctx;
  /** The session was left: everything is faint. */
  dusk: boolean;
  spin: number;
  still: boolean;
}

interface Placing {
  member: LiveCrewMember;
  p: Point;
}

/** Draws the map; keeps what is painted once, and how long each session has worked. */
export class Archipelago implements World {
  private readonly blocks = new Blocks();
  private readonly layers = new Layers();
  private readonly lands = new Map<string, Kept | undefined>();
  private readonly spins = new Map<string, number>();
  private readonly slots = new Slots(YARD.length);
  private readonly colors: LiveColors;
  private last?: number;

  /** Of the look Blocks: the robot and the machines do not take the colours of the page. */
  constructor(colors: LiveColors) {
    this.colors = colors;
  }

  draw(
    ctx: Ctx,
    size: Size,
    isles: readonly Placed[],
    now: number,
    still: boolean,
  ): number | undefined {
    const passed = this.last === undefined || still ? 0 : Math.min(now - this.last, 100);
    this.last = now;
    const keys = new Set(isles.map((s) => s.key));
    for (const key of this.lands.keys()) if (!keys.has(key)) this.lands.delete(key);
    this.slots.keep(keys);
    for (const s of isles)
      if (isMoving(s)) this.spins.set(s.key, (this.spins.get(s.key) ?? 0) + passed);

    ctx.clearRect(0, 0, size.w, size.h);
    const awake = isles.some(isMoving);
    const sea = this.layers.once("sea", size, 2560, awake ? "day" : "dusk", ({ ctx: s, cv }) =>
      paintSea(s, cv, cv.width / size.w, awake),
    );
    if (sea) ctx.drawImage(sea.cv, 0, 0, size.w, size.h);
    const sorted = [...isles].sort((a, b) => a.y - b.y);
    for (const isle of sorted) this.isle(ctx, isle, still);
    // Beams go over the neighbours too.
    for (const isle of sorted)
      if (isCalling(isle.mood))
        this.on(ctx, isle, () => beams(ctx, still ? 0.5 : this.spin(isle) / 750));
    return awake && !still ? 0 : undefined;
  }

  private spin(isle: Isle): number {
    return this.spins.get(isle.key) ?? 0;
  }

  /** From here on a unit is one of the island. */
  private on(ctx: Ctx, p: Placed, paint: (scale: number) => void): void {
    const scale = Math.min(p.w / ROOM.w, p.h / ROOM.h, 1.5);
    ctx.save();
    ctx.translate(p.x, p.y + ROOM.up * scale);
    ctx.scale(scale, scale);
    paint(scale);
    ctx.restore();
  }

  private isle(ctx: Ctx, isle: Placed, still: boolean): void {
    const { key, mood } = isle;
    const crew = isle.crew?.members ?? [];
    const spin = this.spin(isle);
    const works = mood === "works";
    const yard = this.slots.of(key, crew);
    const machines = crew.flatMap((member, n) => {
      const place = YARD[yard[n] ?? -1];
      return place ? [{ member, p: at(place.i, place.j, 1) }] : [];
    });
    this.on(ctx, isle, (scale) => {
      if (works) waves(ctx, still ? 900 : spin);
      const land = this.land(key, yard);
      const cv = mood === "left" ? land?.dusk : land?.day;
      if (cv)
        ctx.drawImage(
          cv,
          -cv.width / FINE / 2,
          -cv.height / FINE + 130,
          cv.width / FINE,
          cv.height / FINE,
        );
      const p = at(ROBOT.i, ROBOT.j, 1);
      const paint = { ctx, dusk: mood === "left", spin, still };
      for (const m of machines) this.path(paint, p, m);
      machines.sort((a, b) => a.p.y - b.p.y);
      for (const m of machines) if (m.p.y < p.y) this.machine(paint, m);
      ctx.globalAlpha = mood === "left" ? 0.6 : 1;
      sails(ctx, works && !still ? spin / 900 : 0.35);
      ctx.globalAlpha = 1;
      const lit = isCalling(mood) || mood === "turn";
      if (lit) {
        const c = lamp();
        cube(ctx, { x: c.x, y: c.y + 2 }, 6.5, LAMP, 10);
        light(ctx, { x: c.x, y: c.y - 3 }, isCalling(mood) ? 46 : 34, LAMP, 0.9);
      }
      const r = 35 * agentSize(isle.crew?.calls);
      const color = ROBOTS[Math.floor(hash01(key) * ROBOTS.length)] as string;
      this.blocks.body({
        ctx,
        p: { x: p.x, y: p.y - r / 2 },
        r,
        key,
        kind: "agent",
        main: true,
        uses: 0,
        color: mood === "left" ? mix(color, "#4a5b78", 0.45) : color,
        lit: 1,
        alpha: 1,
        active: works,
        spin: still ? 0 : spin,
        failed: false,
        now: spin,
        px: 1.3,
        tones: this.colors,
        sun: { x: 0, y: 0 },
      });
      for (const m of machines) if (m.p.y >= p.y) this.machine(paint, m);
      ctx.globalAlpha = 1;
      const up = isCalling(mood) && !still ? Math.abs(Math.sin(spin / 320)) * 7 : 0;
      const over = { x: p.x + (mood === "left" ? r * 0.74 : 0), y: p.y - r * 2.17 - up };
      const tone = mood === "left" ? "#dfe8f5" : CALL;
      sign(ctx, mood, over, tone, (mood === "left" ? 3.2 : 6) / Math.min(scale, 1));
    });
  }

  /** A path in the grass; a belt with cargo while a call runs. */
  private path({ ctx, spin, still }: Paint, from: Point, { member, p }: Placing): void {
    const color = this.colors.kind(member.kind);
    this.blocks.link({
      ctx,
      way: pathTo(from, p),
      key: member.key,
      from: color,
      to: color,
      width: 4,
      alpha: 0.5,
      open: member.state === "open",
      warm: 0,
      now: spin,
      px: 0.8,
      still,
    });
    ctx.globalAlpha = 1;
  }

  private machine({ ctx, dusk, spin, still }: Paint, { member, p }: Placing): void {
    const { key, kind, uses, state } = member;
    const r = sizeBy(uses, 7.5, 2.6);
    const color = this.colors.kind(kind);
    this.blocks.body({
      ctx,
      p: { x: p.x, y: p.y - r / 2 },
      r,
      key,
      kind,
      main: false,
      uses,
      color: dusk ? mix(color, "#4a5b78", 0.45) : color,
      lit: 1,
      alpha: dusk ? 0.75 : 1,
      active: state === "open",
      spin: still ? 0 : spin,
      failed: false,
      now: spin,
      px: 0.75,
      tones: this.colors,
      sun: { x: 0, y: 0 },
    });
    ctx.globalAlpha = 1;
  }

  private land(key: string, slots: readonly number[]): Kept | undefined {
    const yard = [...slots].sort((a, b) => a - b);
    if (!this.lands.has(key) || this.lands.get(key)?.yard !== yard.join())
      this.lands.set(key, paintLand(key, yard));
    return this.lands.get(key);
  }
}

/** Rings on the water around an island where work goes on. */
function waves(ctx: Ctx, spin: number): void {
  for (let i = 0; i < 3; i++) {
    const t = (spin / 5200 + i / 3) % 1;
    ctx.globalAlpha = 0.5 * (1 - t) * Math.min(t * 5, 1);
    ctx.strokeStyle = "#ffffff";
    ctx.lineWidth = 2.4;
    plate(ctx, { x: 0, y: 6 }, 185 + t * 62);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function paintLand(key: string, yard: readonly number[]): Kept | undefined {
  const [w, h] = [(N * 2 * H + 24) * FINE, 290 * FINE];
  const canvas = () => {
    const cv = document.createElement("canvas");
    [cv.width, cv.height] = [w, h];
    return cv;
  };
  const [day, dusk] = [canvas(), canvas()];
  const [d, k] = [day.getContext("2d"), dusk.getContext("2d")];
  if (!d || !k) return undefined;
  d.setTransform(FINE, 0, 0, FINE, w / 2, h - 130 * FINE);
  ground(d, key, yard);
  tower(d);
  mill(d);
  k.drawImage(day, 0, 0);
  k.globalCompositeOperation = "source-atop";
  k.fillStyle = "rgba(38, 56, 96, 0.5)";
  k.fillRect(0, 0, w, h);
  return { yard: yard.join(), day, dusk };
}

/** Water of blocks; darker while nobody works or calls. */
function paintSea(ctx: Ctx, cv: HTMLCanvasElement, scale: number, awake: boolean): void {
  const half = H * 1.25 * scale;
  ctx.fillStyle = "#6cb8dd";
  ctx.fillRect(0, 0, cv.width, cv.height);
  for (let j = -1; j * (half / 2) < cv.height + half; j++)
    for (let i = -1; i * half * 2 < cv.width + half * 2; i++) {
      const p = { x: (i * 2 + (j & 1)) * half, y: (j * half) / 2 };
      const swell = Math.sin(p.x / scale / 90 + 1) + Math.sin(p.y / scale / 47 + p.x / scale / 210);
      ctx.fillStyle = mix("#74c0e4", swell > 0 ? "#8fd0ee" : "#5fadd6", Math.abs(swell) * 0.3);
      plate(ctx, p, half + 0.5);
      ctx.fill();
      if (dice(i, j, 3) < 0.94) continue;
      ctx.fillStyle = rgba("#ffffff", 0.35);
      ctx.fillRect(p.x - half * 0.4, p.y, half * 0.8, Math.max(scale * 1.5, 1));
    }
  if (awake) return;
  ctx.fillStyle = "rgba(28, 44, 86, 0.42)";
  ctx.fillRect(0, 0, cv.width, cv.height);
}
