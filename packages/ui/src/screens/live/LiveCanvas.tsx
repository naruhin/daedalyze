/**
 * The followed session on a canvas: the main agent in the middle, around it
 * the tools and components by kind. What has not worked yet is muted and
 * lights up at its first call. What moves is happening now: a link moves only while
 * a call waits for its answer, and says which call; for a few seconds it says how it
 * ended. How it all looks is up to a look (`looks/`). A call flies out as a comet, its
 * result flies back; the size of a node grows with the tokens it put into the context, the
 * size of an agent with its context. Failures, denials and compactions each
 * have a shape of their own, not only a colour. The canvas stops drawing when
 * nothing moves, and with reduced motion nothing flies: links and nodes light
 * up in place. It is decorative for assistive technology: the feed and the
 * component list carry the same facts.
 */

import type { LiveSessionInfo } from "@daedalyze/server/protocol";
import { useEffect, useRef } from "react";
import { formatNumber, plural, shortTokens } from "../../format.ts";
import { kindLabel } from "../../labels.ts";
import { colorIn, themeReader } from "../../themeColor.ts";
import { useWheel } from "../../ui/useWheel.ts";
import {
  aspectOf,
  type Colors,
  calm,
  clip,
  icon,
  label,
  MAX_ZOOM,
  MIN_ZOOM,
  type Point,
  readColors,
  transparent,
} from "../graph/draw.ts";
import { hash01, LABEL_H, type SimNode, Simulation } from "../graph/sim.ts";
import type { Alert } from "./alerts.ts";
import { type Detail, USUAL, visible } from "./detail.ts";
import {
  clearShift,
  columns,
  type Disc,
  freeWidth,
  type LabelBox,
  legible,
  textGrowth,
} from "./labels.ts";
import { type LookName, makeLook } from "./looks/index.ts";
import { curveWay, type Drop, type Look, mix, type Way } from "./looks/look.ts";
import { DOOR, door, LAMP, lamp, rings } from "./marks.ts";
import {
  agentState,
  type Call,
  contextParts,
  isActive,
  isHeld,
  isQuiet,
  type LiveNode,
  lastFailed,
  type NodeKey,
  openCalls,
  type Run,
  runsAround,
  shownRun,
} from "./model.ts";
import type { View } from "./player.ts";
import { type Anim, ease, orbits, paceOf, progress, ringsOf, SQUEEZE_MS, Stage } from "./stage.ts";
import { callTokens, duration, isUntold, shortPath, tintOf, waitText } from "./text.ts";
import { placed, type Spot, STATE_WORD, STEP, type Work } from "./works.ts";

/** A wish about the view: a new one moves it. */
export type Move = { to: "fit" | "in" | "out" } | { key: Spot };

interface Props {
  feed: View;
  selected: NodeKey | undefined;
  onSelect: (key: NodeKey | undefined) => void;
  /** Double click: the page of a component. */
  onOpen: (key: NodeKey) => void;
  move?: Move | undefined;
  look?: LookName;
  detail?: Detail;
  alerts?: readonly Alert[];
  works?: readonly Work[];
  /** How full the context of the main agent is, 0..1. */
  fill?: number;
  /** A click on a work that opens something. */
  onWork?: (work: Work) => void;
}

/** What lies over the canvas, in pixels: words and nodes keep out of it. */
interface Cover {
  side: string | undefined;
  x: number;
  y: number;
  w: number;
  h: number;
}

type Round = Point & { r: number };

export interface LiveColors extends Colors {
  error: string;
  warn: string;
  ok: string;
  info: string;
  parts: Record<string, string>;
  /** Of a node: that of its kind, or an agent's own once it works. */
  of: (node: Pick<LiveNode, "kind" | "tint">) => string;
  dark: boolean;
}

/** The theme colours of the parts of a context, the same on the canvas and in the panel. */
export const PART_TOKEN: Record<string, string> = {
  start: "--dz-kind-instruction",
  results: "--dz-link-used",
  replies: "--dz-kind-agent",
  other: "--dz-muted",
};

export function liveColors(el: HTMLElement, ctx: CanvasRenderingContext2D | null): LiveColors {
  const plain = readColors(el);
  // Tools carry most of the calls: brighter than the grey they have in lists.
  const base = {
    ...plain,
    kind: (kind: string) => (kind === "tool" ? plain.fg2 : plain.kind(kind)),
  };
  const v = themeReader(el);
  const tints = new Map<number, string>();
  const tint = (n: number) => {
    const known = tints.get(n) ?? colorIn(el, tintOf(n));
    tints.set(n, known);
    return known;
  };
  let dark = false;
  if (ctx) {
    ctx.fillStyle = base.bg;
    const hex = /^#(..)(..)(..)/.exec(String(ctx.fillStyle));
    if (hex) {
      const [r, g, b] = hex.slice(1).map((h) => Number.parseInt(h, 16)) as [number, number, number];
      dark = r * 0.3 + g * 0.59 + b * 0.11 < 110;
    }
  }
  return {
    ...base,
    error: v("--dz-error", "#d33"),
    warn: v("--dz-warn", "#b70"),
    ok: v("--dz-ok", "#2a8"),
    info: v("--dz-info", "#38c"),
    parts: Object.fromEntries(
      Object.entries(PART_TOKEN).map(([key, name]) => [key, v(name, base.muted)]),
    ),
    of: (node) => (node.tint === undefined ? base.kind(node.kind) : tint(node.tint)),
    dark,
  };
}

/** A look with colours of its own keeps those of the components. */
export function dressed(base: LiveColors, look: Look | undefined): LiveColors {
  const { own } = look ?? {};
  if (!own) return base;
  // The colours of the page may be made for the other ground: dark ones on a dark look.
  const dim = own.dark && !base.dark;
  const seen = (color: string) => (dim ? mix(color, own.fg, 0.3) : color);
  const kind = (name: string) => (name === "tool" ? own.fg2 : seen(base.kind(name)));
  const strong = (color: string) => (own.dark && base.dark ? color : mix(color, own.fg, 0.45));
  return {
    ...base,
    ...own,
    warn: strong(base.warn),
    error: strong(base.error),
    ok: strong(base.ok),
    info: strong(base.info),
    kind,
    of: (node) => (node.tint === undefined ? kind(node.kind) : seen(base.of(node))),
  };
}

/** Radius a node grows to: by the context of an agent, by the tokens a component added. */
export function radiusOf(node: LiveNode, context: number | undefined): number {
  if (node.kind === "agent") {
    const grown = Math.sqrt((context ?? 0) / 1000) * 1.7;
    return node.main ? Math.min(26 + grown, 56) : Math.min(14 + grown, 40);
  }
  return Math.min(11 + Math.sqrt(node.tokens / 1000) * 2.6, 36);
}

/** Rings beyond the first that the dots of so many runs need. */
const haloRings = (runs: number): number => ringsOf(runs) - 1;

/** Room for the runs around an agent and their names. */
function haloOf(runs: readonly Run[], r: number): number | undefined {
  if (runs.length === 0) return undefined;
  const longest = Math.max(...runs.map((run) => Math.min(run.name?.length ?? 0, 16)));
  return r + 22 + haloRings(runs.length) * RING_GAP + longest * 5.8;
}

/** The label of a node; of a path its end, which tells one file from another. */
const nameOf = (n: LiveNode, max = 24): string =>
  n.label.includes("/") ? shortPath(n.label, max) : clip(n.label, max);

/** Where the kinds start around their agent, in turns: alike stands next to alike. */
const SECTOR: Record<string, number> = {
  tool: 0,
  mcpServer: 0.17,
  hook: 0.3,
  command: 0.42,
  skill: 0.52,
  agent: 0.62,
  instruction: 0.74,
  document: 0.84,
};

/** A start position on the side of its kind. */
function place(n: LiveNode, home: Point): Point {
  const turn = ((SECTOR[n.kind] ?? 0.9) + (hash01(n.key) - 0.5) * 0.14) * Math.PI * 2;
  const far = 150 + 60 * hash01(`${n.key}#r`);
  return { x: home.x + Math.cos(turn) * far * 1.4, y: home.y + Math.sin(turn) * far };
}

/** The curve between two nodes, from rim to rim. */
/** From rim to rim, a little bent. */
export function curve(from: Round, to: Round): { a: Point; c: Point; b: Point } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy) || 1;
  const bend = Math.min(d * 0.1, 28);
  const c = {
    x: (from.x + to.x) / 2 - (dy / d) * bend,
    y: (from.y + to.y) / 2 + (dx / d) * bend,
  };
  const rim = (n: Round, space: number) => {
    const l = Math.hypot(c.x - n.x, c.y - n.y) || 1;
    return {
      x: n.x + ((c.x - n.x) / l) * (n.r + space),
      y: n.y + ((c.y - n.y) / l) * (n.r + space),
    };
  };
  return { a: rim(from, 3), c, b: rim(to, 3) };
}

/** Only a lamp blinks, maybe for hours. */
const LAMP_MS = 80;
/** What the level hides is shown once a call of it runs for so long, */
const SHOWN_AFTER_MS = 3000;
/** and for so long after it. */
const LINGER_MS = 6000;
/** Radius of a work. */
const WORK_R = 26;
/** From the lowest words of the graph to the works. */
const WORKS_GAP = 30;
/** Of the canvas: the most the works take from the graph. */
const WORKS_SHARE = 0.45;
/** One click on plus or minus. */
const ZOOM_STEP = 1.4;
/** The view of a node the camera flies to. */
const NEAR = 1.3;
/** How long a link says how its last call ended. */
const TOLD_MS = 4000;
/** The scenery of a look starts and stops this softly. */
const BUSY_MS = 400;
/** And its weather changes this slowly. */
const WEATHER_MS = 1600;
/** Between two rings of runs around an agent, in pixels of the screen. */
const RING_GAP = 10;

export function LiveCanvas(props: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  // Everything the loop reads lives in refs: renders only hand over new props.
  const state = useRef({
    sim: new Simulation(),
    stage: new Stage(),
    look: undefined as Look | undefined,
    /** Time the session has worked, for the scenery, and how much it works now, 0..1. */
    flow: 0,
    busy: 0,
    /** How full the context is, as the scenery shows it. */
    fill: undefined as number | undefined,
    /** Per component whose last call failed: that call. And those the user has opened. */
    failed: new Map<NodeKey, string>(),
    opened: new Set<string>(),
    /** Per node: time it has worked. */
    spin: new Map<string, number>(),
    /** Per link: its last answer, and since when that is seen. */
    told: new Map<string, { call: Call; at?: number }>(),
    last: 0,
    /** What a frame costs, in milliseconds, smoothed. */
    cost: 0,
    /** Shortest time between two frames while only waiting moves, and when the last one was. */
    pace: 0,
    drawn: 0,
    /** Something happened: the next frame of the display is drawn. */
    due: true,
    positions: new Map<string, Point>(),
    /** Per node: how far it is lit, 0..1. */
    lit: new Map<NodeKey, number>(),
    nodes: [] as LiveNode[],
    shape: "",
    view: { x: 0, y: 0, k: 1 },
    size: { w: 800, h: 520 },
    colors: undefined as LiveColors | undefined,
    /** Widths of words at a size of one pixel. */
    widths: new Map<string, number>(),
    hover: undefined as NodeKey | undefined,
    drag: undefined as
      | { kind: "node"; key: string; moved: number }
      | { kind: "pan"; x: number; y: number; moved: number }
      | undefined,
    frame: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    /** The view follows the layout until the user moves it. */
    follow: true,
    /** Where the camera flies to; none when it is there. */
    goal: undefined as (() => { x: number; y: number; k: number } | undefined) | undefined,
    placed: false,
    /** Hidden by the level, but at work now or a moment ago. */
    recent: new Map<NodeKey, number>(),
    over: [] as Cover[],
    /** The works, their places in the row, and where the row is. */
    works: [] as (Round & { key: Spot; work: Work })[],
    row: undefined as number | undefined,
    /** Where the graph ends at the top, for a look with scenery above it. */
    top: undefined as number | undefined,
    door: undefined as Work | undefined,
    props,
  });
  state.current.props = props;

  /** The nodes the level leaves, with those that work now or need the user. */
  function chosen(): LiveNode[] {
    const s = state.current;
    const { feed: f, detail = USUAL, alerts = [], selected } = s.props;
    const { model, session } = f;
    const [clock, now] = [f.clock(), performance.now()];
    for (const call of openCalls(model, session, clock))
      if (clock - Date.parse(call.ts) > SHOWN_AFTER_MS) s.recent.set(call.target, now);
    for (const run of model.runs.values())
      if (isActive(run, session, clock)) s.recent.set(run.agent, now);
    for (const [key, at] of s.recent) if (now - at > LINGER_MS) s.recent.delete(key);
    const asked = [...alerts.map((a) => a.key), ...(selected ? [selected] : [])];
    const shown = visible(model, detail, { works: s.recent.keys(), asked });
    return [...model.nodes.values()].filter((n) => shown.has(n.key));
  }

  /** Hands the shown nodes to the layout, keeping known positions. */
  function arrange() {
    const s = state.current;
    const { model } = s.props.feed;
    const nodes = chosen();
    s.nodes = nodes;
    s.failed = lastFailed(model);
    const open = s.props.selected && s.failed.get(s.props.selected);
    if (open) s.opened.add(open);
    const here = new Set(nodes.map((n) => n.key));
    const edges = [...model.edges.values()].filter((e) => here.has(e.from) && here.has(e.to));
    const shape = `${nodes.map((n) => n.key).join("|")}#${edges.length}`;
    if (shape === s.shape) return;
    s.shape = shape;
    const before = new Map(s.sim.nodes.map((n) => [n.key, n]));
    const owner = new Map<string, NodeKey>();
    for (const e of edges) if (!owner.has(e.to)) owner.set(e.to, e.from);
    // A tool of twenty agents hangs on twenty springs: each pulls the less, or
    // together they drag it through everything into the middle.
    const degree = new Map<string, number>();
    for (const e of edges)
      for (const key of [e.from, e.to]) degree.set(key, (degree.get(key) ?? 0) + 1);
    const pull = (from: string, to: string) =>
      0.9 / Math.max(Math.min(degree.get(from) ?? 1, degree.get(to) ?? 1), 1);
    const main = model.mainKey;
    const now = s.props.feed.clock();
    s.sim.set(
      nodes.map((n): SimNode => {
        const old = before.get(n.key);
        if (old) return old;
        const home = s.positions.get(owner.get(n.key) ?? main) ?? { x: 0, y: 0 };
        const at = n.main ? { x: 0, y: 0 } : (s.positions.get(n.key) ?? place(n, home));
        return {
          key: n.key,
          r: radiusOf(n, shownRun(model, n.key, s.props.feed.session, now)?.context),
          hw: Math.min(nameOf(n).length * 3.3, 74),
          lh: LABEL_H + 16,
          ...at,
          vx: 0,
          vy: 0,
          // The centre of everything holds still.
          ...(n.main ? { fixed: true } : {}),
        };
      }),
      [
        ...edges.map((e) => ({
          source: e.from,
          target: e.to,
          strength: pull(e.from, e.to),
        })),
        ...nodes
          .filter((n) => !n.main && !owner.has(n.key))
          .map((n) => ({ source: main, target: n.key, strength: 0.5 })),
      ],
    );
    if (!s.placed && nodes.length > 0) {
      s.sim.aspect = aspectOf(room());
      s.sim.alpha = 1;
      s.sim.settle(260);
      const to = fitted();
      if (to) s.view = to;
      s.placed = true;
    }
    s.sim.reheat(0.4);
    wake();
  }

  /** Measures what lies over the canvas. */
  function covers() {
    const s = state.current;
    const base = wrap.current?.getBoundingClientRect();
    const all = wrap.current?.parentElement?.querySelectorAll<HTMLElement>("[data-over]");
    if (!base || !all) return;
    const over = [...all].flatMap((el): Cover[] => {
      const { left, top, width: w, height: h } = el.getBoundingClientRect();
      return w > 0 ? [{ side: el.dataset.over, x: left - base.left, y: top - base.top, w, h }] : [];
    });
    const far = (a: Cover, b: Cover | undefined) =>
      !b || Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) > 1 || a.h !== b.h;
    if (over.length === s.over.length && !over.some((o, i) => far(o, s.over[i]))) return;
    s.over = over;
    wake();
  }

  const { feed } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one subscription per feed
  useEffect(() => {
    const s = state.current;
    s.stage.clear();
    s.lit.clear();
    s.told.clear();
    s.recent.clear();
    s.opened.clear();
    s.fill = undefined;
    s.shape = "";
    s.placed = false;
    const off = feed.onEffects((effects, jump) => {
      const now = performance.now();
      if (jump) {
        s.stage.clear();
        s.told.clear();
        s.recent.clear();
      }
      for (const e of effects)
        if (e.type === "result" && e.call.status !== "lost")
          s.told.set(`${e.call.agent}>${e.call.target}`, { call: e.call });
      // What happened while nobody looked is not played afterwards.
      if (!document.hidden) {
        s.stage.play(
          effects,
          now,
          // The link says how much came back.
          () => "",
          (key) => (s.lit.get(key) ?? 0) < 0.5,
        );
      }
      arrange();
      wake();
    });
    arrange();
    wake();
    return off;
  }, [feed]);

  // With every render: time passes, and what works now changes.
  useEffect(() => {
    arrange();
    covers();
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on these
  useEffect(() => wake(false), [props.selected, props.alerts, props.works, props.fill]);

  // Another level: everything it leaves is on screen again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the level
  useEffect(() => {
    state.current.follow = true;
    state.current.goal = undefined;
    wake();
  }, [props.detail]);

  // A look has colours and a room of its own: read them, lay out and fit again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a change of the look
  useEffect(() => {
    const s = state.current;
    s.look = makeLook(props.look ?? "classic");
    s.stage.squeezeMs = s.look?.squeezeMs ?? SQUEEZE_MS;
    if (wrap.current && canvas.current)
      s.colors = dressed(liveColors(wrap.current, canvas.current.getContext("2d")), s.look);
    s.sim.aspect = aspectOf(room());
    s.sim.reheat(0.4);
    s.follow = true;
    s.goal = undefined;
    wake();
  }, [props.look]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new wish
  useEffect(() => {
    const { move } = props;
    if (!move) return;
    const s = state.current;
    s.follow = "to" in move && move.to === "fit";
    if ("key" in move) s.goal = () => nearTo(move.key);
    else if (move.to === "fit") s.goal = undefined;
    else {
      const from = s.goal?.() ?? s.view;
      const by = move.to === "in" ? ZOOM_STEP : 1 / ZOOM_STEP;
      const k = Math.min(Math.max(from.k * by, MIN_ZOOM), MAX_ZOOM);
      // Around the middle of what is seen.
      const to = { x: (from.x * k) / from.k, y: (from.y * k) / from.k, k };
      s.goal = () => to;
    }
    wake();
  }, [props.move]);

  // Size, theme and the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once
  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const s = state.current;
    const colour = () => {
      s.colors = dressed(liveColors(el, cv.getContext("2d")), s.look);
    };
    colour();
    const measure = () => {
      const w = Math.max(el.clientWidth, 200);
      const h = Math.max(el.clientHeight, 200);
      s.size = { w, h };
      const aspect = aspectOf(room());
      if (Math.abs(aspect - s.sim.aspect) > 0.05) s.sim.reheat(0.4);
      s.sim.aspect = aspect;
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
      covers();
      wake();
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(measure);
    ro?.observe(el);
    const mo =
      typeof MutationObserver === "undefined"
        ? undefined
        : new MutationObserver(() => {
            colour();
            wake();
          });
    mo?.observe(document.documentElement, { attributes: true });
    mo?.observe(document.body, { attributes: true });
    // The graphics card gave its memory to another program: every canvas is empty now, also
    // the pictures a look painted once. A new look paints them again.
    const restored = () => {
      s.look = makeLook(s.props.look ?? "classic");
      wake();
    };
    cv.addEventListener("contextrestored", restored);
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      cv.removeEventListener("contextrestored", restored);
      cancelAnimationFrame(s.frame);
      clearTimeout(s.timer);
      s.frame = 0;
      s.timer = undefined;
    };
  }, []);

  /** `due`: with the next frame of the display. Else a running pace is kept. */
  function wake(due = true) {
    const s = state.current;
    if (due) s.due = true;
    if (s.frame || typeof requestAnimationFrame === "undefined") return;
    clearTimeout(s.timer);
    s.timer = undefined;
    s.frame = requestAnimationFrame(loop);
  }

  function loop(shown = performance.now()) {
    const s = state.current;
    if (!s.due && shown - s.drawn < s.pace) {
      s.frame = requestAnimationFrame(loop);
      return;
    }
    s.frame = 0;
    s.due = false;
    s.drawn = shown;
    const now = performance.now();
    const still = calm();
    const { model, session } = s.props.feed;
    const clock = s.props.feed.clock();
    let moving = false;

    // Nodes grow and light up softly.
    for (const n of s.nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      const to = radiusOf(n, shownRun(model, n.key, session, clock)?.context);
      const step = still || !s.placed ? to - p.r : (to - p.r) * 0.1;
      const halo = haloOf(runsAround(model, n.key, session, clock), to);
      if (halo !== p.halo) {
        p.halo = halo;
        if (halo !== undefined) s.sim.reheat(0.3);
      }
      if (Math.abs(to - p.r) > 0.2) {
        p.r += step;
        moving = true;
        if (Math.abs(to - p.r) > 2) s.sim.reheat(0.08);
      } else p.r = to;
      const want = s.stage.reached(n.key, now) ? 1 : 0;
      const lit = s.lit.get(n.key) ?? want;
      const next = still || Math.abs(want - lit) < 0.02 ? want : lit + (want - lit) * 0.14;
      s.lit.set(n.key, next);
      if (next !== want) moving = true;
    }
    if (s.sim.running) {
      s.sim.tick();
      s.sim.tick();
      moving = true;
    }
    for (const n of s.sim.nodes) s.positions.set(n.key, { x: n.x, y: n.y });
    if (standWorks(still)) moving = true;
    if (standTop(still)) moving = true;
    if (!s.drag) {
      const to = s.follow ? fitted() : s.goal?.();
      if (to) {
        const rate = still ? 1 : 0.1;
        const far =
          Math.abs(to.x - s.view.x) + Math.abs(to.y - s.view.y) + Math.abs(to.k - s.view.k) * 200;
        s.view.x += (to.x - s.view.x) * rate;
        s.view.y += (to.y - s.view.y) * rate;
        s.view.k += (to.k - s.view.k) * rate;
        if (far > 0.5 && !still) moving = true;
        else if (!s.sim.running) s.goal = undefined;
      }
    }

    const ambient = draw(now, clock, still);
    s.cost += (performance.now() - now - s.cost) * 0.1;
    s.pace = paceOf(s.cost, s.pace);
    if (moving || s.drag || (s.stage.busy && !still)) {
      s.due = true;
      s.frame = requestAnimationFrame(loop);
    }
    // Waiting and thinking go on for minutes: a fast display needs not every frame of them.
    // Frames of the display are left out, not milliseconds waited: a timer meets the display
    // now one frame later and now three, and that is seen as a stutter.
    else if (ambient && !still && !s.props.feed.frozen) s.frame = requestAnimationFrame(loop);
    else if (s.props.alerts?.length && !still) s.timer = setTimeout(wake, LAMP_MS);
    // Lights of reduced motion go out by themselves.
    else if (s.stage.busy) s.timer = setTimeout(wake, Math.max(s.stage.until - now, 16));
  }

  /** Puts the works in a row under the graph; true while the row still moves. */
  function standWorks(still: boolean): boolean {
    const s = state.current;
    const { works = [] } = s.props;
    if (works.length === 0) {
      s.works = [];
      s.row = undefined;
      return false;
    }
    const low = s.sim.nodes.reduce(
      (y, n) => Math.max(y, n.y + Math.max(n.r + LABEL_H + 14, n.halo ?? 0)),
      0,
    );
    const row = s.row === undefined || still ? low : s.row + (low - s.row) * 0.12;
    s.row = row;
    const at = placed(works);
    // From afar the graph gets small, and its words do not: the row keeps room for them.
    const grow = worksSize().part / Math.min(s.view.k, 1);
    s.works = works.map((work) => {
      const p = at.get(work.id) ?? { x: 0, y: 0 };
      const y = row + (WORK_R + WORKS_GAP + p.y) * grow;
      return { key: `w:${work.id}`, work, r: WORK_R * grow, x: p.x * grow, y };
    });
    return Math.abs(low - row) > 0.5;
  }

  /** Keeps the scenery above the graph over its highest component; true while it moves. */
  function standTop(still: boolean): boolean {
    const s = state.current;
    if (!s.look?.head || s.sim.nodes.length === 0) {
      s.top = undefined;
      return false;
    }
    const high = Math.min(...s.sim.nodes.map((n) => n.y - Math.max(n.r + LABEL_H, n.halo ?? 0)));
    s.top = s.top === undefined || still ? high : s.top + (high - s.top) * 0.08;
    return Math.abs(high - s.top) > 0.5;
  }

  /** Pixels the works take when the graph is seen from afar, and the part of their size left to them. */
  function worksSize(): { w: number; h: number; part: number } {
    const { works = [] } = state.current.props;
    if (works.length === 0) return { w: 0, h: 0, part: 1 };
    const at = [...placed(works).values()];
    const w = 2 * Math.max(...at.map((p) => p.x)) + STEP.x;
    const h = Math.max(...at.map((p) => p.y)) + STEP.y + WORKS_GAP;
    const free = room();
    const part = Math.min((free.h * WORKS_SHARE) / h, (free.w - 96) / w, 1);
    return { w: w * part, h: h * part, part };
  }

  /** Draws a frame; true while an agent thinks or a call waits. */
  function draw(now: number, clock: number, still: boolean): boolean {
    const s = state.current;
    const cv = canvas.current;
    const ctx = cv?.getContext("2d");
    if (!cv || !ctx || !s.colors) return false;
    const c = s.colors;
    const { feed: f, selected } = s.props;
    const { model, session } = f;
    const { w, h } = s.size;
    const { x, y, k } = s.view;
    const dpr = window.devicePixelRatio || 1;
    const px = 1 / k;
    const anims = s.stage.at(now);
    const waiting = openCalls(model, session, clock);
    const held = (call: Call) => isHeld(call, model, session);
    const waits = new Set(waiting.filter((call) => !held(call)).map((call) => call.target));
    // What is not on the graph leaves it as it is.
    const focus = s.hover ?? (selected && s.sim.get(selected) ? selected : undefined);
    const { look } = s;
    const passed = Math.min(Math.max(now - s.last, 0), 50);
    s.last = now;
    const drops: Drop[] = [];
    let ambient = false;
    let anyWorks = false;
    const names: (LabelBox & { paint: (at: Point) => void })[] = [];
    const discs: Disc[] = [];
    // Words and marks keep their size when zoomed out, and grow when zoomed in.
    const u = px * textGrowth(k);
    const widthOf = (text: string, weight = 400): number => {
      const id = `${weight} ${text}`;
      let width = s.widths.get(id);
      if (width === undefined) {
        if (s.widths.size > 3000) s.widths.clear();
        ctx.font = `${weight} 100px ${c.font}`;
        width = ctx.measureText(text).width / 100;
        s.widths.set(id, width);
      }
      return width;
    };
    /** Words stand on a ground of their own: they are read whatever is behind them. */
    const ground = (at: Point, w: number, h: number, alpha: number, round = 4 * u) => {
      ctx.globalAlpha = alpha;
      ctx.fillStyle = c.bg;
      ctx.beginPath();
      ctx.roundRect(at.x - w / 2, at.y, w, h, round);
      ctx.fill();
    };

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, w, h);
    ctx.setTransform(dpr * k, 0, 0, dpr * k, dpr * (w / 2 + x), dpr * (h / 2 + y));
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    /** A soft light; on a light theme much weaker, so that it stays clean. */
    const glow = (at: Point, r: number, color: string, alpha: number) => {
      const full = transparent(ctx, color, c.dark ? alpha : alpha * 0.45);
      const none = transparent(ctx, color, 0);
      if (!full || !none || r <= 0) return;
      const g = ctx.createRadialGradient(at.x, at.y, 0, at.x, at.y, r);
      g.addColorStop(0, full);
      g.addColorStop(1, none);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = c.dark ? "lighter" : "source-over";
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(at.x, at.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalCompositeOperation = "source-over";
    };
    const ring = (at: Point, r: number, from = 0, to = Math.PI * 2) => {
      ctx.beginPath();
      ctx.arc(at.x, at.y, Math.max(r, 0), from, to);
      ctx.stroke();
    };

    /** What happens on a link, in a frame of its colour at its middle. */
    const say = (way: Way, text: string, tone: string, alpha: number) => {
      const size = 11 * u;
      const h = 17 * u;
      const w = widthOf(text, 600) * size + 14 * u;
      const on = (t: number) => {
        const at = way.at(t);
        return { x: at.x, y: at.y - h / 2 };
      };
      names.push({
        ...on(0.5),
        spots: [0.4, 0.6, 0.3, 0.7].map(on),
        w,
        h,
        rank: 100 + alpha,
        must: true,
        paint: (at) => {
          ground(at, w, h, alpha * 0.94);
          ctx.globalAlpha = alpha;
          ctx.strokeStyle = tone;
          ctx.lineWidth = 1.2 * u;
          ctx.stroke();
          ctx.font = `600 ${size}px ${c.font}`;
          ctx.textAlign = "center";
          ctx.fillStyle = c.fg;
          ctx.fillText(text, at.x, at.y + 12.3 * u);
        },
      });
    };
    /** The names of runs as straight columns on both sides of their agent, each tied to its dot. */
    const runNames = (
      dots: readonly (Point & { name?: string | undefined; going: boolean; rank: number })[],
      of: {
        n: LiveNode;
        p: Point;
        outer: number;
        foot: number;
        color: string;
        asked: boolean;
        dim: boolean;
      },
    ) => {
      const { n, p, asked, dim } = of;
      const size = 11.5 * u;
      const h = 18 * u;
      const inner = of.outer + 16 * u;
      const foot = of.foot - 4 * u;
      const rows = columns(dots, h, foot).map((row) => {
        const text = row.dot ? clip(row.dot.name ?? "", asked ? 44 : 22) : `+${row.more} more`;
        return { ...row, text, w: widthOf(text) * size + 14 * u };
      });
      // Asked for, the names of a side are one sheet, as wide as the nodes around it let it be.
      const others = s.sim.nodes.filter((o) => o.key !== n.key);
      const sheet = (left: boolean) => {
        const side = left ? -1 : 1;
        const lines = rows
          .filter((r) => r.left === left)
          .map((r) => ({ y: p.y + r.y - h / 2, w: r.w + 6 * u }));
        const own = { edge: p.x + side * inner, side, lines, h, foot: p.y + foot };
        const w = Math.max(...lines.map((l) => l.w), 0) - 6 * u;
        const shift = lines.length > 0 ? clearShift(own, others) : 0;
        const free = (y: number) => freeWidth(own, y, others) - 6 * u;
        return { shift, room: (y: number) => Math.max(Math.min(w, free(y)), 64 * u) };
      };
      const sheets = asked ? { left: sheet(true), right: sheet(false) } : undefined;
      for (const row of rows) {
        const { left, dot } = row;
        const mine = left ? sheets?.left : sheets?.right;
        const middle = row.y + (mine?.shift ?? 0);
        const w = mine?.room(p.y + middle - h / 2) ?? row.w;
        const text =
          w < row.w ? clip(row.text, Math.floor((row.text.length * w) / row.w) - 1) : row.text;
        const side = left ? -1 : 1;
        names.push({
          x: p.x + side * (inner + w / 2),
          y: p.y + middle - h / 2,
          w,
          h,
          rank: asked ? 190 : 90,
          key: n.key,
          must: asked,
          paint: (at) => {
            if (dot) {
              ctx.globalAlpha = dim ? 0.2 : 0.6;
              ctx.strokeStyle = of.color;
              ctx.lineWidth = u;
              ctx.beginPath();
              ctx.moveTo(p.x + dot.x, p.y + dot.y);
              ctx.lineTo(p.x + side * inner, p.y + middle);
              ctx.stroke();
            }
            ground(at, w, h, asked ? 0.95 : dim ? 0.4 : 0.8, asked ? 0 : 4 * u);
            ctx.globalAlpha = dim ? 0.4 : 1;
            ctx.font = `${size}px ${c.font}`;
            ctx.textAlign = left ? "right" : "left";
            ctx.fillStyle = dot?.going ? c.fg : dot ? c.fg2 : c.muted;
            ctx.fillText(text, p.x + side * (inner + 7 * u), p.y + middle + size * 0.35);
          },
        });
      }
    };
    for (const a of anims) {
      // The answer is on its way back: from now on the link tells how the call ended.
      const told = a.kind === "back" ? s.told.get(`${a.to}>${a.from}`) : undefined;
      if (told) told.at ??= now;
    }

    // Links nobody went along yet: only where things belong.
    ctx.setLineDash([]);
    const main = s.sim.get(model.mainKey);
    if (main) {
      for (const n of s.nodes) {
        if (n.main || model.edges.has(`${model.mainKey}>${n.key}`)) continue;
        if (n.uses > 0) continue;
        const p = s.sim.get(n.key);
        if (!p) continue;
        ctx.globalAlpha = n.loaded ? (look ? 0.22 : 0.4) : 0.16;
        ctx.strokeStyle = n.loaded ? c.link.set : c.muted;
        ctx.lineWidth = px;
        wayOf(main, p, `${model.mainKey}>${n.key}`).trace(ctx);
        ctx.stroke();
      }
    }

    // Links the session went along: wider with the tokens that came back.
    /** Agents that work now, and the main one: the links of others step back. */
    const working = new Set<NodeKey>([model.mainKey]);
    for (const run of model.runs.values())
      if (isActive(run, session, clock)) working.add(run.agent);
    for (const e of model.edges.values()) {
      const from = s.sim.get(e.from);
      const to = s.sim.get(e.to);
      if (!from || !to || e.uses === 0) continue;
      const key = `${e.from}>${e.to}`;
      const way = wayOf(from, to, key);
      const calls = waiting.filter((call) => call.agent === e.from && call.target === e.to);
      const stands = calls.length > 0 && calls.every(held);
      const open = calls.length > 0 && !stands;
      const told = s.told.get(key);
      const since = told?.at === undefined ? TOLD_MS : now - told.at;
      const warm = !open && since < TOLD_MS ? 1 - since / TOLD_MS : 0;
      if (told?.at !== undefined && since >= TOLD_MS) s.told.delete(key);
      const near = focus === e.from || focus === e.to;
      const lit = s.lit.get(e.to) ?? 1;
      ctx.globalAlpha =
        (focus && !near ? 0.12 : near || open ? 0.95 : working.has(e.from) ? 0.3 : 0.16) *
        Math.max(lit, 0.2);
      const width = Math.min(1.2 + Math.sqrt(e.tokens / 1000) * 0.45, 6) * px;
      const target = model.nodes.get(e.to);
      const agent = model.nodes.get(e.from);
      const own = target ? c.of(target) : c.link.used;
      const ended = told?.call.status;
      const tone =
        stands || (warm > 0 && ended === "denied")
          ? c.warn
          : warm > 0 && ended === "error"
            ? c.error
            : own;
      if (open || warm > 0) ambient = true;
      if (stands) say(way, waitText(session ?? {}), c.warn, 1);
      else if (open) say(way, sayCalls(calls, target, clock), own, 1);
      else if (warm > 0 && told) say(way, sayEnd(told.call), tone, Math.min(warm * 3, 1));
      if (look) {
        look.link({
          ctx,
          way,
          key,
          from: tone === own && agent ? c.of(agent) : tone,
          to: tone,
          width,
          // A link without a call steps back: only a look at its node brings it out.
          alpha: open || stands ? 0.95 : (focus ? (near ? 0.8 : 0.08) : 0.2) * Math.max(lit, 0.3),
          open,
          warm: stands ? 1 : warm,
          now,
          px,
          still,
        });
        ctx.globalCompositeOperation = "source-over";
        ctx.lineCap = "round";
        continue;
      }
      ctx.strokeStyle = e.errors > 0 && e.errors >= e.uses / 2 ? c.error : c.link.used;
      ctx.lineWidth = width;
      way.trace(ctx);
      ctx.stroke();
      if (!open) continue;
      // It waits for the result: dashes run to the target.
      ctx.globalAlpha = 0.9;
      ctx.strokeStyle = c.fg;
      ctx.lineWidth = 1.4 * px;
      ctx.setLineDash([3 * px, 9 * px]);
      ctx.lineDashOffset = still ? 0 : (-now / 40) * px;
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // With reduced motion a call lights its link instead of flying along it.
    if (still) {
      for (const a of anims) {
        if (a.kind !== "out" && a.kind !== "back") continue;
        const from = s.sim.get(a.from);
        const to = s.sim.get(a.to);
        if (!from || !to) continue;
        const way =
          a.kind === "out"
            ? wayOf(from, to, `${a.from}>${a.to}`)
            : wayOf(to, from, `${a.to}>${a.from}`);
        ctx.globalAlpha = 1;
        ctx.strokeStyle =
          a.kind === "back" && a.status === "error"
            ? c.error
            : a.kind === "back" && a.status === "denied"
              ? c.warn
              : c.link.used;
        ctx.lineWidth = 3 * px;
        way.trace(ctx);
        ctx.stroke();
      }
    }

    // Nodes.
    const shaken = new Map<NodeKey, number>();
    if (!still) {
      for (const a of anims) if (a.kind === "shatter") shaken.set(a.node, progress(a, now));
    }
    for (const n of s.nodes) {
      const at = s.sim.get(n.key);
      if (!at) continue;
      const shake = shaken.get(n.key);
      const p =
        shake === undefined || shake > 0.6
          ? at
          : { x: at.x + Math.sin(shake * 60) * 4 * (0.6 - shake) * 2, y: at.y, r: at.r };
      const { r } = at;
      const lit = s.lit.get(n.key) ?? 1;
      const dim = focus !== undefined && focus !== n.key && !touches(focus, n.key);
      const alpha = (0.38 + 0.62 * lit) * (dim ? 0.35 : 1);
      const color = c.of(n);
      const own =
        n.kind === "agent" ? agentState(model, n.key, session, clock) : { state: "off", runs: 0 };
      const rings = haloRings(runsAround(model, n.key, session, clock).length) * RING_GAP;
      const named = s.sim.get(n.key)?.halo !== undefined;
      // What stands around the node, and how far out its words begin.
      const around = named ? r + (14 + rings) * u : r;
      const edge = named ? around + 9 * u : r + (n.kind === "agent" ? 19 : 6) * u;
      discs.push({
        key: n.key,
        x: at.x,
        y: at.y,
        r: named ? around + 5 * u : r * (look ? 1.12 : 1) + 2 * px,
      });
      const works = own.state === "thinking" || own.state === "calling";
      const active = waits.has(n.key) || works;
      if (active) anyWorks = true;
      const spin = (s.spin.get(n.key) ?? 0) + (active && !still ? passed : 0);
      s.spin.set(n.key, spin);
      if (active && look)
        drops.push({ x: w / 2 + x + p.x * k, y: h / 2 + y + p.y * k, color, key: n.key });

      if (active) {
        const pulse = still ? 0.8 : 0.7 + 0.3 * Math.sin(now / 420 + hash01(n.key) * 6);
        glow(p, r * 2.3, color, 0.38 * pulse);
      } else if (lit > 0.05 && c.dark && !dim && !look) glow(p, r * 1.7, color, 0.13 * lit);

      let ink: string | undefined = color;
      if (look) {
        ink = look.body({
          ctx,
          p,
          r,
          key: n.key,
          kind: n.kind,
          main: n.main === true,
          uses: n.uses,
          color,
          lit,
          alpha,
          active,
          spin,
          failed: s.failed.has(n.key) && !s.opened.has(s.failed.get(n.key) as string),
          now: s.flow,
          px,
          tones: c,
          sun: main ?? { x: 0, y: 0 },
        });
        ctx.globalCompositeOperation = "source-over";
        ctx.globalAlpha = alpha;
      } else {
        ctx.globalAlpha = 1;
        ctx.fillStyle = c.bg;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r + 1.5 * px, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = alpha * (n.main ? 0.24 : 0.06 + 0.16 * lit);
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = color;
        ctx.lineWidth = (n.kind === "agent" ? 2 : 1.4) * px;
        if (lit < 0.5) ctx.setLineDash([3 * px, 4 * px]);
        ring(p, r);
        ctx.setLineDash([]);
      }
      if (ink) icon(ctx, n.kind, p.x, p.y, Math.max(r * (n.main ? 0.8 : 1.05), 9), ink);

      if (n.kind === "agent") {
        // What the context is made of, as shares around the agent.
        const run = shownRun(model, n.key, session, clock);
        const parts = contextParts(run);
        const total = parts.reduce((sum, part) => sum + part.tokens, 0);
        let from = -Math.PI / 2;
        ctx.lineCap = "butt";
        ctx.lineWidth = 4 * px;
        for (const part of parts) {
          const to = from + (part.tokens / total) * Math.PI * 2;
          ctx.globalAlpha = alpha * 0.9;
          ctx.strokeStyle = c.parts[part.key] ?? c.muted;
          ring(p, r + 5 * px, from, to);
          from = to;
        }
        ctx.lineCap = "round";
        const runs = runsAround(model, n.key, session, clock);
        if (runs.length > 0) {
          // A dot per run, on a place it keeps: full while it thinks, a ring while a call
          // runs, small and faint once it has ended. Its name stands beside the agent.
          const places = orbits(runs.length);
          const dots = runs.map((run, i) => {
            const { ring: at, turn } = places[i] as { ring: number; turn: number };
            const angle = (turn - 0.25) * Math.PI * 2;
            const going = isActive(run, session, clock);
            const calls = going && run.pending.size > 0;
            if (going) ambient = true;
            const beat = still || !going ? 1 : 1 + 0.16 * Math.sin(now / 300 + i * 1.7);
            const d = r + (14 + at * RING_GAP) * u;
            const dot = { x: Math.cos(angle) * d, y: Math.sin(angle) * d };
            ctx.globalAlpha = alpha * (going ? 1 : 0.55);
            ctx.beginPath();
            ctx.arc(
              p.x + dot.x,
              p.y + dot.y,
              (going ? (runs.length > 14 ? 3.7 : 4.6) * beat : 2.6) * u,
              0,
              Math.PI * 2,
            );
            ctx.fillStyle = calls ? c.bg : color;
            ctx.fill();
            if (calls) {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.8 * u;
              ctx.stroke();
            }
            return { ...dot, going, name: run.name, rank: (going ? 1000 : 0) + i };
          });
          // Ended runs keep their names to themselves, unless asked for.
          const asked = n.key === focus;
          runNames(
            dots.filter((dot) => dot.name && (dot.going || asked)),
            { n, p, outer: around, foot: edge, color, asked, dim },
          );
        } else if (own.state === "asking") {
          ctx.globalAlpha = 1;
          ctx.strokeStyle = c.warn;
          ctx.lineWidth = 2.6 * px;
          ring(p, r + 14 * px);
        } else if (own.state === "thinking") {
          // Three dots on an orbit.
          ambient = true;
          ctx.fillStyle = color;
          for (let i = 0; i < 3; i++) {
            const turn = (still ? 0 : now / 900) + (i * Math.PI * 2) / 3;
            const d = r + 14 * px;
            ctx.globalAlpha = 0.95 - i * 0.2;
            ctx.beginPath();
            ctx.arc(p.x + Math.cos(turn) * d, p.y + Math.sin(turn) * d, 3.4 * px, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
      if (waits.has(n.key)) {
        // A call runs in it: an arc goes round.
        ambient = true;
        ctx.globalAlpha = 0.95;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2.4 * px;
        const turn = still ? -Math.PI / 2 : now / 260;
        ring(p, r + 5 * px, turn, turn + Math.PI * 0.7);
      }
      if (n.key === selected) {
        ctx.globalAlpha = 1;
        ctx.strokeStyle = c.accent;
        ctx.lineWidth = 2.2 * px;
        ring(p, r + (n.kind === "agent" ? 11 : 6) * px);
      }
      // A question to the user is marked while it is open; failures leave a mark for good, a
      // cross or a bar with a number.
      const marks: [string, string][] = [];
      if (own.state === "asking") marks.push(["?", c.warn]);
      if (n.errors > 0) marks.push([`✕${n.errors}`, c.error]);
      if (n.denied > 0) marks.push([`⊘${n.denied}`, c.warn]);
      if (own.runs > 1 && !named) marks.push([`×${own.runs}`, c.fg]);
      if (marks.length > 0) {
        const size = 11 * u;
        const widths = marks.map(([text]) => widthOf(text, 700) * size);
        const w = widths.reduce((sum, width) => sum + width + 4 * u, 4 * u);
        const h = 15 * u;
        const out = own.state === "asking" ? 12 * px : 0;
        names.push({
          // Over the dots of parallel runs: their names stand on both sides.
          x: named ? p.x : p.x + r * 0.72 + out + w / 2 - 4 * u,
          y: named ? p.y - edge - h : p.y - r * 0.72 - out - h * 0.8,
          w,
          h,
          rank: 50,
          key: n.key,
          must: true,
          paint: (at) => {
            ground(at, w, h, dim ? 0.4 : 0.8);
            ctx.globalAlpha = dim ? 0.35 : 1;
            ctx.font = `700 ${size}px ${c.font}`;
            ctx.textAlign = "left";
            let x = at.x - w / 2 + 4 * u;
            marks.forEach(([text, tone], i) => {
              ctx.fillStyle = tone;
              ctx.fillText(text, x, at.y + 11.2 * u);
              x += (widths[i] ?? 0) + 4 * u;
            });
          },
        });
      }
      const mine = n.key === focus;
      // Nobody asked for the names of what steps back.
      if (dim || !(k >= 0.5 || lit > 0.5 || mine)) continue;
      const short = mine ? nameOf(n, 48) : nameOf(n);
      const name = named && own.runs > 1 ? `${short} ×${own.runs}` : short;
      const context = shownRun(model, n.key, session, clock)?.context;
      const sub =
        n.kind === "agent"
          ? context === undefined
            ? ""
            : shortTokens(context)
          : n.tokens > 0
            ? `${n.estimated > n.tokens * 0.1 ? "≈" : ""}${shortTokens(n.tokens)}`
            : "";
      const size = (mine ? 13.5 : 12) * u;
      const weight = mine || n.kind === "agent" ? 600 : 400;
      const wide = Math.max(widthOf(name, weight) * size, widthOf(sub, 600) * 11 * u) + 10 * u;
      const tall = size * 1.25 + (sub ? 13 : 0) * u + 4 * u;
      names.push({
        x: p.x,
        y: p.y + edge,
        // Over the node, beside it, or at a corner, where something else is under it.
        spots: [
          { x: p.x, y: p.y - edge - tall },
          { x: p.x + edge + wide / 2, y: p.y - tall / 2 },
          { x: p.x - edge - wide / 2, y: p.y - tall / 2 },
          ...[1, -1].flatMap((side) => [
            { x: p.x + side * (edge * 0.7 + wide / 2), y: p.y + edge * 0.7 },
            { x: p.x + side * (edge * 0.7 + wide / 2), y: p.y - edge * 0.7 - tall },
          ]),
          // The main agent stands in the middle of the crowd, and always has its name.
          ...(n.main ? [p.y + edge + tall * 0.7, p.y - edge - tall * 1.7] : []).map((y) => ({
            x: p.x,
            y,
          })),
        ],
        w: wide,
        h: tall,
        key: n.key,
        must: mine || n.main,
        rank:
          (mine ? 200 : focus !== undefined ? 4 : 0) +
          // What works now is read first.
          (active ? 8 : 0) +
          (n.main ? 12 : n.kind === "agent" ? 1 : 0) +
          n.tokens / (n.tokens + 50_000),
        paint: (at) => {
          ground(at, wide, tall, mine ? 0.95 : 0.74);
          ctx.globalAlpha = 0.8 + 0.2 * lit;
          ctx.textAlign = "center";
          ctx.font = `${weight} ${size}px ${c.font}`;
          ctx.fillStyle = n.kind === "agent" || mine ? c.fg : c.fg2;
          ctx.fillText(name, at.x, at.y + 2 * u + size * 0.95);
          if (!sub) return;
          ctx.font = `600 ${11 * u}px ${c.font}`;
          ctx.fillStyle = c.muted;
          ctx.fillText(sub, at.x, at.y + 2 * u + size * 1.25 + 10 * u);
        },
      });
    }
    // The works around the session: buildings of their own, each tied to those before it.
    const stateTone = {
      waiting: c.warn,
      running: c.info,
      done: c.ok,
      failed: c.error,
      idle: c.muted,
    };
    const byWork = new Map(s.works.map((at) => [at.work.id, at]));
    for (const at of s.works) {
      const { work } = at;
      const tone = stateTone[work.state];
      const before = work.after.map((id) => byWork.get(id)).filter((b) => b !== undefined);
      if (before.length === 0 && main) {
        ctx.globalAlpha = 0.45;
        ctx.strokeStyle = c.muted;
        ctx.lineWidth = 1.4 * px;
        ctx.setLineDash([2 * px, 7 * px]);
        curveWay(curve(main, at)).trace(ctx);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      for (const from of before) {
        const way = wayOf(from, at, `${from.key}>${at.key}`);
        const open = work.state === "running";
        const alpha = open ? 0.95 : work.state === "idle" ? 0.25 : 0.7;
        if (look) {
          look.link({
            ctx,
            way,
            key: `${from.key}>${at.key}`,
            from: stateTone[from.work.state],
            to: tone,
            width: 2.6 * px,
            alpha,
            open,
            warm: work.state === "waiting" ? 1 : 0,
            now,
            px,
            still,
          });
          ctx.globalCompositeOperation = "source-over";
          ctx.lineCap = "round";
          continue;
        }
        ctx.globalAlpha = alpha;
        ctx.strokeStyle = tone;
        ctx.lineWidth = 2.2 * px;
        ctx.setLineDash(open ? [6 * px, 7 * px] : []);
        ctx.lineDashOffset = still ? 0 : (-now / 40) * px;
        way.trace(ctx);
        ctx.stroke();
        ctx.setLineDash([]);
      }
    }
    for (const at of s.works) {
      const { work, key, r } = at;
      const tone = stateTone[work.state];
      const active = work.state === "running";
      if (active) ambient = true;
      const spin = (s.spin.get(key) ?? 0) + (active && !still ? passed : 0);
      s.spin.set(key, spin);
      const lit = work.state === "idle" ? 0 : 1;
      const alpha = lit ? 1 : 0.6;
      const asked = s.door === work;
      if (asked || active) glow(at, r * 2.2, tone, 0.36);
      let ink: string | undefined = tone;
      if (look) {
        ink = look.body({
          ctx,
          p: at,
          r,
          key,
          kind: work.kind,
          main: false,
          uses: 0,
          color: tone,
          lit,
          alpha,
          active,
          spin,
          failed: false,
          now: s.flow,
          px,
          tones: c,
          sun: main ?? { x: 0, y: 0 },
        });
        ctx.globalCompositeOperation = "source-over";
      } else {
        ctx.globalAlpha = 1;
        ctx.fillStyle = c.bg;
        ctx.strokeStyle = tone;
        ctx.lineWidth = 2 * px;
        ctx.beginPath();
        ctx.roundRect(at.x - r, at.y - r, r * 2, r * 2, 9);
        ctx.fill();
        ctx.stroke();
      }
      ctx.globalAlpha = alpha;
      if (ink) icon(ctx, work.kind, at.x, at.y, r * 1.05, ink);
      discs.push({ key, x: at.x, y: at.y, r: r * 1.1 });
      const name = clip(work.label, 25);
      const sub = clip(
        work.note ? `${STATE_WORD[work.state]} · ${work.note}` : STATE_WORD[work.state],
        32,
      );
      const wide = Math.max(widthOf(name, 600) * 12 * u, widthOf(sub, 600) * 11 * u) + 12 * u;
      names.push({
        x: at.x,
        y: at.y + r * 1.1 + 6 * u,
        w: wide,
        h: 33 * u,
        key,
        must: true,
        rank: 80,
        paint: (to) => {
          ground(to, wide, 33 * u, 0.86);
          ctx.globalAlpha = 1;
          ctx.textAlign = "center";
          ctx.font = `600 ${12 * u}px ${c.font}`;
          ctx.fillStyle = c.fg;
          ctx.fillText(name, to.x, to.y + 13 * u);
          if (work.opens) {
            // Underlined, as a link is.
            const half = (widthOf(name, 600) * 12 * u) / 2;
            ctx.strokeStyle = asked ? c.fg : c.fg2;
            ctx.lineWidth = (asked ? 1.8 : 1) * u;
            ctx.beginPath();
            ctx.moveTo(to.x - half, to.y + 16.5 * u);
            ctx.lineTo(to.x + half, to.y + 16.5 * u);
            ctx.stroke();
          }
          ctx.font = `600 ${11 * u}px ${c.font}`;
          ctx.fillStyle = tone;
          ctx.fillText(sub, to.x, to.y + 28.5 * u);
        },
      });
      if (!work.opens) continue;
      names.push({
        x: at.x + r * 0.95,
        y: at.y - r * 0.95 - (DOOR / 2) * u,
        w: DOOR * u,
        h: DOOR * u,
        key,
        must: true,
        rank: 85,
        paint: (to) => door(ctx, to, u, { ground: c.bg, tone: c.fg, asked }),
      });
    }
    // A lamp stands over what waits for the user or does not get on.
    const lamps = new Map<string, Alert>();
    for (const a of s.props.alerts ?? []) if (!lamps.has(a.key)) lamps.set(a.key, a);
    for (const [key, a] of lamps) {
      const at = spotOf(key);
      if (!at) continue;
      const signal = { ctx, tone: a.level === "wait" ? c.warn : c.error, u, now, still };
      const out = discs.find((d) => d.key === key)?.r ?? at.r;
      rings(signal, at, out);
      names.push({
        x: at.x,
        y: at.y - out - (LAMP.h + 5) * u,
        w: LAMP.w * u,
        h: LAMP.h * u,
        must: true,
        rank: 300,
        paint: (to) => lamp(signal, to, c.fg2),
      });
    }
    // A few words that rise from a node.
    for (const a of anims) {
      const node = a.kind === "words" ? s.sim.get(a.node) : undefined;
      if (a.kind !== "words" || !node) continue;
      const t = progress(a, now);
      const rise = still ? 8 : 8 + ease(Math.min(t * 1.6, 1)) * 16;
      const w = widthOf(a.text, 700) * 12.5 * u + 10 * u;
      const h = 18 * u;
      names.push({
        x: node.x,
        y: node.y - node.r - rise * u - h,
        w,
        h,
        rank: 60,
        must: true,
        paint: (at) => {
          const alpha = still ? 1 : Math.min(1, (1 - t) * 2.5);
          ground(at, w, h, alpha * 0.9);
          ctx.globalAlpha = alpha;
          ctx.fillStyle = a.tone ? c[a.tone] : c.fg;
          ctx.font = `700 ${12.5 * u}px ${c.font}`;
          ctx.textAlign = "center";
          ctx.fillText(a.text, at.x, at.y + 13.2 * u);
        },
      });
    }
    const play = () => {
      for (const a of anims) effect(ctx, a, now, { c, px, still, glow, ring });
    };
    if (look) {
      play();
      look.take?.(ctx, s.size);
    }
    // In words what the picture shows, in the corner.
    const asks =
      waiting.some(held) || agentState(model, model.mainKey, session, clock).state === "asking";
    const count = waiting.filter((call) => !held(call)).length;
    const [words, sign] =
      count > 0
        ? [`${plural(count, "call")} running now`, c.link.used]
        : asks
          ? [`Stopped: ${waitText(session ?? {})}`, c.warn]
          : anyWorks
            ? ["Thinking, no call is running", c.kind("agent")]
            : ["Nothing is running", c.muted];
    // Places are taken: by these words, and by what lies over the canvas.
    const taken = [
      { x: 0, y: 0, w: widthOf(words, 600) * 12.5 + 46, h: 36 },
      ...s.over.map((o) => ({ x: o.x - 5, y: o.y - 5, w: o.w + 10, h: o.h + 10 })),
    ].map(
      (o): LabelBox => ({
        x: (o.x + o.w / 2 - w / 2 - x) * px,
        y: (o.y - h / 2 - y) * px,
        w: o.w * px,
        h: o.h * px,
        rank: 1000,
        must: true,
      }),
    );
    // Only what is in view takes part.
    const seen = names.filter(
      (l) =>
        Math.abs((l.x * k + x) * 2) < w + l.w * k + 80 &&
        Math.abs(((l.y + l.h / 2) * k + y) * 2) < h + l.h * k + 80,
    );
    // The unimportant ones first: what lies over others in any case is on top.
    const corners = taken.map((box) => ({ ...box, paint: () => {} }));
    const inView = {
      x0: (-w / 2 - x) * px,
      x1: (w / 2 - x) * px,
      y0: (-h / 2 - y) * px,
      y1: (h / 2 - y) * px,
    };
    for (const l of legible([...corners, ...seen], discs, inView).reverse()) l.paint(l);
    if (!look) play();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ground(
      { x: 23 + widthOf(words, 600) * 6.25, y: 7 },
      widthOf(words, 600) * 12.5 + 30,
      24,
      0.8,
      5,
    );
    ctx.globalAlpha = 1;
    ctx.fillStyle = sign;
    ctx.beginPath();
    ctx.arc(19, 19, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `600 12.5px ${c.font}`;
    ctx.textAlign = "left";
    ctx.fillStyle = c.fg;
    label(ctx, words, 31, 23.5, c.bg, 1);

    if (look) {
      const to = anyWorks ? 1 : 0;
      const step = still ? 1 : Math.min(passed / BUSY_MS, 1);
      s.busy = Math.abs(to - s.busy) < 0.01 ? to : s.busy + (to - s.busy) * step;
      if (!still) s.flow += passed * s.busy;
      const full = s.props.fill ?? 0;
      s.fill ??= full;
      s.fill =
        still || Math.abs(full - s.fill) < 0.002
          ? full
          : s.fill + (full - s.fill) * Math.min(passed / WEATHER_MS, 1);
      if (s.busy > 0 || s.fill !== full) ambient = true;
      look.under({
        ctx,
        size: s.size,
        view: s.view,
        tones: c,
        lights: ["agent", "mcpServer", "instruction", "skill", "hook"].map(c.kind),
        drops,
        main: { x: w / 2 + x + (main?.x ?? 0) * k, y: h / 2 + y + (main?.y ?? 0) * k },
        top: s.top,
        now: s.flow,
        busy: s.busy,
        fill: s.fill,
      });
    }
    return ambient;
  }

  /** The way of a link from its agent to the component, as the look draws it. */
  function wayOf(agent: Round, component: Round, key: string): Way {
    const st = curve(agent, component);
    return state.current.look?.way?.(st, key) ?? curveWay(st);
  }

  /** One animation at its moment. */
  function effect(
    ctx: CanvasRenderingContext2D,
    a: Anim,
    now: number,
    tools: {
      c: LiveColors;
      px: number;
      still: boolean;
      glow: (at: Point, r: number, color: string, alpha: number) => void;
      ring: (at: Point, r: number, from?: number, to?: number) => void;
    },
  ) {
    const s = state.current;
    const { c, px, still, glow, ring } = tools;
    const t = progress(a, now);
    const kindOf = (key: NodeKey) => s.props.feed.model.nodes.get(key)?.kind ?? "tool";
    const tone = (key: NodeKey) => {
      const n = s.props.feed.model.nodes.get(key);
      return n ? c.of(n) : c.kind("tool");
    };

    if (a.kind === "out" || a.kind === "back") {
      if (still) return;
      const from = s.sim.get(a.from);
      const to = s.sim.get(a.to);
      if (!from || !to) return;
      const out = a.kind === "out";
      // Both ways along the same line.
      const way = out ? wayOf(from, to, `${a.from}>${a.to}`) : wayOf(to, from, `${a.to}>${a.from}`);
      const kind = kindOf(out ? a.to : a.from);
      const failed = a.kind === "back" && a.status !== "ok";
      const color = !failed
        ? tone(out ? a.to : a.from)
        : a.kind === "back" && a.status === "denied"
          ? c.warn
          : c.error;
      const size =
        (a.kind === "back" ? Math.min(3 + Math.sqrt(a.tokens / 1000) * 1.3, 9) : 3.4) * px;
      const head = ease(t);
      const where = (v: number) => way.at(out ? v : 1 - v);
      for (let i = 9; i > 0; i--) {
        const v = head - i * 0.028;
        if (v < 0) continue;
        const p = where(v);
        ctx.globalAlpha = (1 - i / 10) * 0.5;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, size * (1 - i / 13), 0, Math.PI * 2);
        ctx.fill();
      }
      const p = where(head);
      glow(p, size * 3.4, color, 0.5);
      ctx.globalAlpha = 1;
      ctx.fillStyle = color;
      ctx.strokeStyle = color;
      shape(ctx, failed ? "failed" : kind, p, size * 1.15, px);
      return;
    }

    const node = s.sim.get(a.node);
    if (!node) return;
    const color = tone(a.node);
    const gone = 1 - t;
    switch (a.kind) {
      case "ring":
        ctx.globalAlpha = still ? 0.9 : gone * 0.8;
        ctx.strokeStyle = a.tone ? c[a.tone] : color;
        ctx.lineWidth = 2 * px;
        ring(node, node.r + (still ? 5 : 3 + ease(t) * 22) * px);
        break;
      case "wave":
        if (still) return;
        ctx.strokeStyle = color;
        for (const late of [0, 0.25]) {
          const v = Math.max(t - late, 0) / (1 - late);
          ctx.globalAlpha = (1 - v) * 0.35;
          ctx.lineWidth = 1.5 * px;
          ring(node, node.r + (8 + v * 30) * px);
        }
        break;
      case "inward":
        ctx.globalAlpha = still ? 0.8 : t * 0.9;
        ctx.strokeStyle = c.fg;
        ctx.lineWidth = 2 * px;
        ring(node, node.r + (still ? 10 : 8 + (1 - ease(t)) * 60) * px);
        break;
      case "shatter": {
        ctx.strokeStyle = c.error;
        ctx.lineWidth = 2.4 * px;
        if (still) {
          ctx.globalAlpha = 1;
          ring(node, node.r + 6 * px);
          return;
        }
        ctx.globalAlpha = gone;
        const fly = 1 - (1 - t) ** 3;
        for (let i = 0; i < 12; i++) {
          const turn = (i / 12) * Math.PI * 2 + hash01(`${a.node}${i}`) * 0.4;
          const near = node.r + fly * (16 + hash01(`${i}`) * 26) * px;
          const far = near + (1 - t) * 9 * px;
          ctx.beginPath();
          ctx.moveTo(node.x + Math.cos(turn) * near, node.y + Math.sin(turn) * near);
          ctx.lineTo(node.x + Math.cos(turn) * far, node.y + Math.sin(turn) * far);
          ctx.stroke();
        }
        break;
      }
      case "barred": {
        // A bar closes across the node, holds, and goes.
        const shut = still ? 1 : Math.min(t / 0.25, 1);
        ctx.globalAlpha = still ? 1 : Math.min(1, gone * 3);
        ctx.strokeStyle = c.warn;
        ctx.lineWidth = 3 * px;
        const d = (node.r + 5 * px) * shut;
        ctx.beginPath();
        ctx.moveTo(node.x - d * 0.72, node.y + d * 0.72);
        ctx.lineTo(node.x + d * 0.72, node.y - d * 0.72);
        ctx.stroke();
        ring(node, node.r + 5 * px);
        break;
      }
      case "squeeze": {
        if (s.look?.squeeze) {
          ctx.save();
          const others = [...s.sim.nodes.filter((n) => n.key !== a.node), ...s.works];
          const at = { key: a.node, p: node, r: node.r, others };
          s.look.squeeze({ ctx, ...at, t: still ? 0.5 : t, color, px });
          ctx.restore();
          return;
        }
        // Rings press in from outside and leave the agent smaller.
        ctx.strokeStyle = c.accent;
        for (let i = 0; i < 4; i++) {
          const v = still ? 0.5 : Math.min(Math.max(t * 1.5 - i * 0.16, 0), 1);
          if (v === 0 || v === 1) continue;
          ctx.globalAlpha = Math.sin(v * Math.PI) * 0.9;
          ctx.lineWidth = (1 + v * 3) * px;
          ring(node, node.r + (70 * (1 - ease(v)) + 6) * px);
        }
        break;
      }
    }
  }

  /** A link of the session joins them. */
  function touches(a: NodeKey, b: NodeKey): boolean {
    const { edges } = state.current.props.feed.model;
    return edges.has(`${a}>${b}`) || edges.has(`${b}>${a}`);
  }

  /** The view that shows every node with its label. */
  function fitted() {
    const s = state.current;
    if (s.sim.nodes.length === 0) return undefined;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const n of s.sim.nodes) {
      const half = Math.max(n.r, n.hw ?? 0, n.halo ?? 0);
      x0 = Math.min(x0, n.x - half);
      x1 = Math.max(x1, n.x + half);
      y0 = Math.min(y0, n.y - Math.max(n.r + 12, n.halo ?? 0));
      y1 = Math.max(y1, n.y + Math.max(n.r + LABEL_H + 14, n.halo ?? 0));
    }
    const { y, w, h } = room();
    // The works keep their size on the screen: the graph gets what they leave.
    const own = worksSize();
    // The buttons for the zoom stand on the right.
    const wide = (w - 96) / Math.max(x1 - x0, 1);
    const fit = Math.min(wide, (h - 44 - own.h) / Math.max(y1 - y0, 1), own.h > 0 ? 1 : 1.25);
    const k = Math.max(fit, MIN_ZOOM);
    // The works stand around the middle of the graph's places.
    const x = own.w > (x1 - x0) * k ? 0 : -((x0 + x1) / 2) * k;
    return { x, y: y - ((y0 + y1) / 2) * k - own.h / 2, k };
  }

  /** What the graph has for itself: not the floor of a look, nor what lies over the canvas. */
  function room() {
    const { size, look, over } = state.current;
    const ends = (side: string, of: (o: Cover) => number) =>
      over.filter((o) => o.side === side).map(of);
    const head = Math.max(0, ...ends("top", (o) => o.y + o.h)) + size.h * (look?.head ?? 0);
    const foot = Math.min(size.h * (look?.room ?? 1), ...ends("bottom", (o) => o.y));
    const h = Math.max(foot - head, size.h / 2);
    /** `y`: how far its middle is below that of the canvas. */
    return { w: size.w, h, y: head + h / 2 - size.h / 2 };
  }

  /** Where a node or a work stands. */
  function spotOf(key: string): Round | undefined {
    const s = state.current;
    return s.sim.get(key) ?? s.works.find((at) => at.key === key);
  }

  /** The view with a node in the middle. */
  function nearTo(key: string) {
    const at = spotOf(key);
    if (!at) return undefined;
    const k = Math.max(state.current.view.k, NEAR);
    return { x: -at.x * k, y: room().y - at.y * k, k };
  }

  // ---------- pointer ----------

  const toWorld = (ev: { clientX: number; clientY: number }) => {
    const s = state.current;
    const rect = canvas.current?.getBoundingClientRect();
    const sx = ev.clientX - (rect?.left ?? 0);
    const sy = ev.clientY - (rect?.top ?? 0);
    return {
      sx,
      sy,
      x: (sx - s.size.w / 2 - s.view.x) / s.view.k,
      y: (sy - s.size.h / 2 - s.view.y) / s.view.k,
    };
  };
  const hit = (at: Point): NodeKey | undefined => {
    const s = state.current;
    const slack = 5 / s.view.k;
    let best: { key: NodeKey; d: number } | undefined;
    for (const n of s.nodes) {
      const p = s.sim.get(n.key);
      if (!p) continue;
      const d = Math.hypot(p.x - at.x, p.y - at.y);
      if (d <= p.r + slack && (!best || d < best.d)) best = { key: n.key, d };
    }
    return best?.key;
  };
  const hitWork = (at: Point): Work | undefined =>
    state.current.works.find((w) => {
      const slack = 5 / state.current.view.k;
      return Math.abs(w.x - at.x) <= w.r + slack && Math.abs(w.y - at.y) <= w.r * 1.2 + slack;
    })?.work;
  /** In a corner, where it covers nothing of what it tells about. */
  const showTip = (key: NodeKey | undefined, work?: Work) => {
    const el = tip.current;
    if (!el) return;
    const node = key ? state.current.props.feed.model.nodes.get(key) : undefined;
    const [title, text] = node
      ? [node.label, nodeText(node, state.current.props.feed.session)]
      : work
        ? [work.label, workText(work)]
        : ["", ""];
    el.hidden = title === "";
    const [name, what] = el.children;
    if (name) name.textContent = title;
    if (what) what.textContent = text;
  };

  useWheel(canvas, (e) => {
    const s = state.current;
    const at = toWorld(e);
    s.follow = false;
    s.goal = undefined;
    const k = Math.min(Math.max(s.view.k * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM), MAX_ZOOM);
    // Zoom around the pointer: the world point under it stays there.
    s.view.x = at.sx - s.size.w / 2 - at.x * k;
    s.view.y = at.sy - s.size.h / 2 - at.y * k;
    s.view.k = k;
    wake();
  });

  return (
    <div className="dz-gcanvas dz-lcanvas" ref={wrap} aria-hidden="true">
      <canvas
        ref={canvas}
        onPointerDown={(e) => {
          const s = state.current;
          const at = toWorld(e);
          const key = hit(at);
          s.goal = undefined;
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          showTip(undefined);
          if (key) {
            const n = s.sim.get(key);
            if (n) n.fixed = true;
            s.drag = { kind: "node", key, moved: 0 };
          } else s.drag = { kind: "pan", x: e.clientX, y: e.clientY, moved: 0 };
          wake();
        }}
        onPointerMove={(e) => {
          const s = state.current;
          const at = toWorld(e);
          if (s.drag?.kind === "node") {
            const n = s.sim.get(s.drag.key);
            if (n) {
              s.drag.moved += Math.hypot(n.x - at.x, n.y - at.y) * s.view.k;
              if (s.drag.moved > 3) {
                n.x = at.x;
                n.y = at.y;
                s.follow = false;
                s.sim.reheat(0.25);
              }
            }
            wake();
            return;
          }
          if (s.drag?.kind === "pan") {
            s.view.x += e.clientX - s.drag.x;
            s.view.y += e.clientY - s.drag.y;
            s.drag.moved += Math.abs(e.clientX - s.drag.x) + Math.abs(e.clientY - s.drag.y);
            if (s.drag.moved > 3) s.follow = false;
            s.drag.x = e.clientX;
            s.drag.y = e.clientY;
            wake();
            return;
          }
          const key = hit(at);
          const work = key ? undefined : hitWork(at);
          showTip(key, work);
          if (key !== s.hover || work !== s.door) {
            s.hover = key;
            s.door = work;
            const hand = key || work?.opens;
            if (canvas.current) canvas.current.style.cursor = hand ? "pointer" : "grab";
            wake();
          }
        }}
        onPointerUp={(e) => {
          const s = state.current;
          const { drag } = s;
          s.drag = undefined;
          if (drag?.kind === "node") {
            const n = s.sim.get(drag.key);
            if (n && drag.key !== s.props.feed.model.mainKey) n.fixed = false;
            if (drag.moved <= 3) {
              const key = drag.key as NodeKey;
              s.props.onSelect(s.props.selected === key ? undefined : key);
            }
          } else if (drag?.kind === "pan" && drag.moved <= 3) {
            const work = hitWork(toWorld(e));
            if (work?.opens) s.props.onWork?.(work);
            else if (!work) s.props.onSelect(undefined);
          }
          wake();
        }}
        onPointerLeave={() => {
          const s = state.current;
          showTip(undefined);
          if ((s.hover || s.door) && !s.drag) {
            s.hover = undefined;
            s.door = undefined;
            wake();
          }
        }}
        onDoubleClick={(e) => {
          const key = hit(toWorld(e));
          if (key) state.current.props.onOpen(key);
        }}
      />
      <div className="dz-gtip" ref={tip} hidden>
        <span />
        <span />
      </div>
    </div>
  );
}

/** A work in one line: its state, what is known about it, what a click does. */
export const workText = (work: Work): string =>
  [STATE_WORD[work.state], work.note, work.opens && `a click opens ${work.opens}`]
    .filter(Boolean)
    .join(" · ");

/** What runs on a link now, and for how long. */
export function sayCalls(
  calls: readonly Call[],
  target: LiveNode | undefined,
  clock: number,
): string {
  const [first] = calls;
  if (!first) return "";
  const ms = clock - Math.min(...calls.map((call) => Date.parse(call.ts)));
  const took = ms < 60_000 ? `${Math.max(Math.floor(ms / 1000), 0)}s` : duration(ms);
  if (calls.some((call) => call.tool !== first.tool)) return `${calls.length} calls · ${took}`;
  const tool = first.tool.split("__").at(-1) ?? "";
  const what = target?.kind === "agent" ? "working" : tool === target?.label ? "running" : tool;
  return `${clip(what, 26)}${calls.length > 1 ? ` ×${calls.length}` : ""} · ${took}`;
}

/** How the last call on a link ended. */
export function sayEnd(call: Call): string {
  if (call.status === "error") return "failed";
  if (call.status === "denied") return "denied";
  const tokens = callTokens(call);
  return tokens ? `answered · ${tokens} tokens` : "answered";
}

/** The head of a comet: every kind of call has a shape of its own. */
function shape(ctx: CanvasRenderingContext2D, kind: string, p: Point, r: number, px: number): void {
  const path = (points: [number, number][]) => {
    ctx.beginPath();
    points.forEach(([x, y], i) => {
      if (i === 0) ctx.moveTo(p.x + x * r, p.y + y * r);
      else ctx.lineTo(p.x + x * r, p.y + y * r);
    });
    ctx.closePath();
    ctx.fill();
  };
  switch (kind) {
    case "failed":
      ctx.lineWidth = 2.4 * px;
      for (const side of [1, -1]) {
        ctx.beginPath();
        ctx.moveTo(p.x - r * 1.2, p.y - r * 1.2 * side);
        ctx.lineTo(p.x + r * 1.2, p.y + r * 1.2 * side);
        ctx.stroke();
      }
      break;
    case "skill":
    case "command":
      path([
        [0, -1.9],
        [1.3, 0],
        [0, 1.9],
        [-1.3, 0],
      ]);
      break;
    case "agent":
      path(
        Array.from({ length: 6 }, (_, i): [number, number] => [
          Math.sin((i * Math.PI) / 3) * 1.8,
          -Math.cos((i * Math.PI) / 3) * 1.8,
        ]),
      );
      break;
    case "mcpServer":
      path([
        [-1.3, -1.3],
        [1.3, -1.3],
        [1.3, 1.3],
        [-1.3, 1.3],
      ]);
      break;
    case "hook":
      path([
        [0, -1.7],
        [1.6, 1.2],
        [-1.6, 1.2],
      ]);
      break;
    default:
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fill();
  }
}

/** A node in one line: kind, uses, tokens, failures. */
export function nodeText(n: LiveNode, session?: LiveSessionInfo): string {
  const bits = [n.main ? "Main agent" : n.kind === "agent" ? "Subagent" : kindLabel(n.kind)];
  if (n.uses > 0) bits.push(plural(n.uses, "use"));
  else if (n.loaded) bits.push("in context from the start");
  else if (isUntold(n, session)) bits.push("its runs are not logged");
  else if (isQuiet(n)) bits.push("not used in this session");
  if (n.kind === "agent" && n.output > 0) bits.push(`wrote ${formatNumber(n.output)} tokens`);
  if (n.tokens > 0) {
    bits.push(`${n.estimated > 0 ? "≈" : ""}${formatNumber(n.tokens)} tokens into the context`);
  }
  if (n.errors > 0) bits.push(`${n.errors} failed`);
  if (n.denied > 0) bits.push(`${n.denied} denied`);
  return bits.join(" · ");
}
