/**
 * The map of running sessions in the world of a look: every session is a main agent, drawn
 * as the look draws one, over the scenery of the look. Around it stand the components it has
 * called, larger with more calls. Blocks has a world of its own for the map (archipelago.ts).
 * The rule of the looks holds: an agent moves while its session works, a component and its
 * link while a call to it runs, the scenery while any session works. A beacon and a sign say
 * the rest, the same in every look.
 */
import type { LiveCrewMember } from "@daedalyze/server/protocol";
import { icon, type Point } from "../graph/draw.ts";
import { hash01 } from "../graph/sim.ts";
import { isCalling, isMoving, type Mood, type Placed, type World } from "./archipelago.ts";
import { curve, type LiveColors } from "./LiveCanvas.tsx";
import { curveWay, type Drop, type Look, light, type Size, TURN, type Way } from "./looks/look.ts";
import { LAMP, lamp, rings } from "./marks.ts";
import { agentSize, Slots, sizeBy } from "./slots.ts";

/** Only a beacon blinks, maybe for hours. */
const BEACON_MS = 80;
/** The scenery starts and stops this softly. */
const SOFT_MS = 400;
/** Colours that tell the agents apart, and the step to another one when one is taken. */
const TINTS = 12;
const STEP = 5;
/** Radius of an agent with marks of their own size. */
const USUAL = 58;
/** Places around an agent, the first ones first: far from each other, and none under the beacon. */
const AROUND = [5, 15, 10, 0, 7, 13, 2, 12, 3, 14, 4, 11, 1, 9, 6, 8]
  .map((n) => ((n + 0.5) / 16) * TURN * 0.84 - TURN * 0.17)
  // They stand on an ellipse: further apart by the angle where it is narrow.
  .map((angle) => angle + 0.14 * Math.sin(2 * angle));

const SIGNS: Partial<Record<Mood, string>> = {
  permission: "!",
  answer: "?",
  asks: "!",
  turn: "✓",
  left: "zz",
};

type Ctx = CanvasRenderingContext2D;

/** An agent in its place, in pixels from the middle of the canvas. */
interface Member extends Point {
  key: string;
  mood: Mood;
  r: number;
  color: string;
  crew: Mate[];
}

/** A component the session has called, in its place around the agent. */
interface Mate extends Point {
  of: LiveCrewMember;
  key: string;
  r: number;
  color: string;
}

export class Crowd implements World {
  private readonly look: Look | undefined;
  private readonly colors: LiveColors;
  /** How long each session has worked while the map was open. */
  private readonly spins = new Map<string, number>();
  private readonly tints = new Map<string, number>();
  private readonly slots = new Slots(AROUND.length);
  private last: number | undefined;
  private busy: number | undefined;
  private flow = 0;

  constructor(look: Look | undefined, colors: LiveColors) {
    this.look = look;
    this.colors = colors;
  }

  draw(
    ctx: Ctx,
    size: Size,
    places: readonly Placed[],
    now: number,
    still: boolean,
  ): number | undefined {
    const passed = this.last === undefined || still ? 0 : Math.min(now - this.last, 100);
    this.last = now;
    const to = places.some((s) => s.mood === "works") ? 1 : 0;
    const was = still ? to : (this.busy ?? to);
    this.busy =
      to > was ? Math.min(was + passed / SOFT_MS, 1) : Math.max(was - passed / SOFT_MS, 0);
    this.flow += passed * this.busy;

    this.tint(places);
    this.slots.keep(new Set(places.map((s) => s.key)));
    const members = places.map((s) => this.member(s, size));
    ctx.clearRect(0, 0, size.w, size.h);
    ctx.save();
    ctx.translate(size.w / 2, size.h / 2);
    ctx.lineCap = "round";
    for (const m of members) {
      if (m.mood === "works") this.spins.set(m.key, this.spin(m.key) + passed);
      for (const mate of m.crew) {
        if (mate.of.state === "open") this.spins.set(mate.key, this.spin(mate.key) + passed);
        this.link(ctx, m, mate, still);
      }
      for (const mate of m.crew) this.mate(ctx, m, mate);
      this.agent(ctx, m);
    }
    this.look?.take?.(ctx, size);
    for (const m of members) this.marks(ctx, m, now, still);
    ctx.restore();
    this.under(ctx, size, members);
    if (still) return undefined;
    if (this.busy > 0 || places.some((s) => isMoving(s) && !isCalling(s.mood))) return 0;
    return places.some((s) => isCalling(s.mood)) ? BEACON_MS : undefined;
  }

  /** The colour of a session comes from its id; a taken one is given twice only when none is left. */
  private tint(places: readonly Placed[]): void {
    const keys = new Set(places.map((s) => s.key));
    for (const key of this.tints.keys()) if (!keys.has(key)) this.tints.delete(key);
    for (const key of keys) {
      if (this.tints.has(key)) continue;
      const taken = new Set(this.tints.values());
      const first = Math.floor(hash01(key) * TINTS);
      const free = Array.from({ length: TINTS }, (_, i) => (first + i * STEP) % TINTS);
      this.tints.set(key, free.find((tint) => !taken.has(tint)) ?? first);
    }
  }

  private spin(key: string): number {
    return this.spins.get(key) ?? 0;
  }

  private member({ key, mood, x, y, w, h, crew }: Placed, size: Size): Member {
    const tint = this.tints.get(key) ?? 0;
    // The beacon stands over it.
    const p = { x: x - size.w / 2, y: y - size.h / 2 + h * 0.04 };
    const unit = Math.min(w * 0.15, h * 0.19, 66);
    const wide = Math.min(w * 0.4, h * 0.72);
    const members = crew?.members ?? [];
    const slots = this.slots.of(key, members);
    return {
      key,
      mood,
      ...p,
      r: unit * agentSize(crew?.calls),
      color: this.colors.of({ kind: "agent", tint }),
      crew: members.flatMap((of, n): Mate[] => {
        const angle = AROUND[slots[n] ?? -1];
        if (angle === undefined) return [];
        return [
          {
            of,
            key: `${key}>${of.key}`,
            x: p.x + Math.cos(angle) * wide,
            y: p.y + Math.sin(angle) * h * 0.345,
            r: unit * sizeBy(of.uses, 0.14, 0.085),
            color: this.colors.kind(of.kind),
          },
        ];
      }),
    };
  }

  private link(ctx: Ctx, m: Member, mate: Mate, still: boolean): void {
    const { look, colors: c } = this;
    const { key, of } = mate;
    const open = of.state === "open";
    const held = of.state === "held";
    const alpha = (open || held ? 0.95 : 0.32) * (m.mood === "left" ? 0.6 : 1);
    const st = curve(m, mate);
    const way = look?.way?.(st, key) ?? curveWay(st);
    const tone = held ? c.warn : mate.color;
    const width = sizeBy(of.uses, 0.6, 0.8);
    ctx.globalAlpha = alpha;
    const now = this.spin(key);
    if (look)
      look.link({
        ctx,
        way,
        key,
        from: held ? tone : m.color,
        to: tone,
        width,
        alpha,
        open,
        warm: held ? 1 : 0,
        now,
        px: 1,
        still,
      });
    else line(ctx, way, { color: open || held ? tone : c.link.used, width, open, now });
    ctx.globalCompositeOperation = "source-over";
    ctx.lineCap = "round";
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  private mate(ctx: Ctx, m: Member, mate: Mate): void {
    const { key, r, color, of } = mate;
    const active = of.state === "open";
    const alpha = m.mood === "left" ? 0.7 : 1;
    const body = { ctx, p: mate, r, key, color, active, alpha, px: 1, tones: this.colors };
    const spin = this.spin(key);
    if (active) light(ctx, mate, r * 2.6, color, 0.4);
    const ink = this.look
      ? this.look.body({
          ...body,
          kind: of.kind,
          main: false,
          uses: of.uses,
          lit: m.mood === "left" ? 0.3 : 1,
          failed: false,
          spin,
          now: spin,
          sun: { x: m.x, y: m.y },
        })
      : plain(body);
    ctx.globalCompositeOperation = "source-over";
    ctx.setLineDash([]);
    ctx.globalAlpha = alpha;
    if (ink) icon(ctx, of.kind, mate.x, mate.y, Math.max(r * 1.05, 9), ink);
    ctx.globalAlpha = 1;
  }

  private agent(ctx: Ctx, m: Member): void {
    const { key, r, color, mood } = m;
    const spin = this.spin(key);
    const active = mood === "works";
    const alpha = mood === "left" ? 0.75 : 1;
    if (active) light(ctx, m, r * 2.3, color, 0.32 + 0.1 * Math.sin(spin / 420));
    const body = { ctx, p: m, r, key, color, active, spin, alpha, px: 1, tones: this.colors };
    const ink = this.look
      ? this.look.body({
          ...body,
          kind: "agent",
          main: true,
          uses: 0,
          // Nearly as one that has not been called yet: without its lights.
          lit: mood === "left" ? 0.3 : 1,
          failed: false,
          now: spin,
          sun: { x: 0, y: 0 },
        })
      : plain(body);
    ctx.globalCompositeOperation = "source-over";
    ctx.setLineDash([]);
    ctx.globalAlpha = alpha;
    if (ink) icon(ctx, "agent", m.x, m.y, r * 0.8, ink);
    ctx.globalAlpha = 1;
  }

  /** What every look says in the same way. */
  private marks(ctx: Ctx, m: Member, now: number, still: boolean): void {
    const { colors: c } = this;
    const u = m.r / USUAL;
    const tone = isCalling(m.mood) ? c.warn : m.mood === "turn" ? c.ok : c.muted;
    if (isCalling(m.mood)) {
      const signal = { ctx, tone, u: u * 1.25, now, still };
      rings(signal, m, m.r * 1.12);
      lamp(signal, { x: m.x, y: m.y - m.r * 1.15 - LAMP.h * u * 1.25 }, c.fg2);
    }
    if (m.mood === "works") {
      // Not every look moves its agent much: two arcs run around it in all of them.
      const turn = this.spin(m.key) / 520;
      ctx.strokeStyle = m.color;
      ctx.lineWidth = 3.4 * u;
      for (const from of [turn, turn + Math.PI]) {
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.r * 1.26, from, from + 0.95);
        ctx.stroke();
      }
    }
    const text = SIGNS[m.mood];
    if (!text) return;
    const at = { x: m.x + m.r * 0.95, y: m.y - m.r * 0.8 };
    ctx.beginPath();
    ctx.arc(at.x, at.y, 15 * u, 0, TURN);
    ctx.fillStyle = c.bg;
    ctx.fill();
    ctx.lineWidth = 2.4 * u;
    ctx.strokeStyle = tone;
    ctx.stroke();
    ctx.fillStyle = tone;
    ctx.font = `800 ${(text.length > 1 ? 15 : 20) * u}px ${c.font}`;
    ctx.textAlign = "center";
    ctx.fillText(text, at.x, at.y + (text.length > 1 ? 4.5 : 7) * u);
  }

  private under(ctx: Ctx, size: Size, members: readonly Member[]): void {
    const { colors: c, look } = this;
    if (!look) return;
    const seen = (m: Member): Drop => ({
      x: m.x + size.w / 2,
      y: m.y + size.h / 2,
      color: m.color,
      key: m.key,
    });
    const working = members.filter((m) => m.mood === "works");
    const first = working[0] ?? members[0];
    look.under({
      ctx,
      size,
      view: { x: 0, y: 0, k: 1 },
      tones: c,
      lights: ["agent", "mcpServer", "instruction", "skill", "hook"].map(c.kind),
      drops: working.map(seen),
      main: first ? seen(first) : { x: size.w / 2, y: size.h / 2 },
      top: look.head ? Math.min(...members.map((m) => m.y - m.r * 1.4)) : undefined,
      now: this.flow,
      busy: this.busy ?? 0,
      // Not known of a session that is not open.
      fill: 0,
    });
  }
}

/** The link of the look Classic. */
function line(
  ctx: Ctx,
  way: Way,
  { color, width, open, now }: { color: string; width: number; open: boolean; now: number },
): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  if (open) {
    ctx.setLineDash([3, 7]);
    ctx.lineDashOffset = -now / 40;
  }
  way.trace(ctx);
  ctx.stroke();
}

/** A node of the look Classic, which the canvas of a session draws itself. */
function plain(b: {
  ctx: Ctx;
  p: Point;
  r: number;
  color: string;
  alpha: number;
  tones: LiveColors;
}): string {
  const { ctx, p, r, color, alpha } = b;
  ctx.beginPath();
  ctx.arc(p.x, p.y, r, 0, TURN);
  ctx.fillStyle = b.tones.bg;
  ctx.fill();
  ctx.globalAlpha = alpha * 0.24;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.min(2.4, r * 0.12);
  ctx.stroke();
  return color;
}
