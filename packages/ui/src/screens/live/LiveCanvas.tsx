/**
 * The followed session on a canvas: the main agent in the middle, around it
 * the tools and components by kind. What has not worked yet is muted and
 * lights up at its first call. A call flies out as a comet, its result flies
 * back; the size of a node grows with the tokens it put into the context, the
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
import {
  along,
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
import {
  agentState,
  type Call,
  contextParts,
  isActive,
  isQuiet,
  type LiveNode,
  type NodeKey,
  openCalls,
  type Run,
  runsAround,
  shownNodes,
  shownRun,
} from "./model.ts";
import type { View } from "./player.ts";
import {
  type Anim,
  ease,
  type LabelBox,
  legible,
  orbits,
  progress,
  ringsOf,
  Stage,
} from "./stage.ts";
import { isUntold, shortPath, tintOf } from "./text.ts";

interface Props {
  feed: View;
  selected: NodeKey | undefined;
  onSelect: (key: NodeKey | undefined) => void;
  /** Double click: the page of a component. */
  onOpen: (key: NodeKey) => void;
  /** Also the components that have not worked yet. */
  quiet: boolean;
  /** Changes when the view should fit everything again. */
  fit: number;
}

interface LiveColors extends Colors {
  error: string;
  warn: string;
  parts: Record<string, string>;
  /** Of a node: that of its kind, or an agent's own once it works. */
  of: (node: LiveNode) => string;
  dark: boolean;
}

/** The theme colours of the parts of a context, the same on the canvas and in the panel. */
export const PART_TOKEN: Record<string, string> = {
  start: "--dz-kind-instruction",
  results: "--dz-link-used",
  replies: "--dz-kind-agent",
  other: "--dz-muted",
};

function liveColors(el: HTMLElement, ctx: CanvasRenderingContext2D | null): LiveColors {
  const plain = readColors(el);
  // Tools carry most of the calls: brighter than the grey they have in lists.
  const base = {
    ...plain,
    kind: (kind: string) => (kind === "tool" ? plain.fg2 : plain.kind(kind)),
  };
  const style = getComputedStyle(el);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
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
    parts: Object.fromEntries(
      Object.entries(PART_TOKEN).map(([key, name]) => [key, v(name, base.muted)]),
    ),
    of: (node) =>
      node.tint === undefined
        ? base.kind(node.kind)
        : tintOf(node.tint, (name) => v(name, base.fg)),
    dark,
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
const nameOf = (n: LiveNode): string =>
  n.label.includes("/") ? shortPath(n.label, 24) : clip(n.label, 24);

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
function curve(from: SimNode, to: SimNode): { a: Point; c: Point; b: Point } {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const d = Math.hypot(dx, dy) || 1;
  const bend = Math.min(d * 0.1, 28);
  const c = {
    x: (from.x + to.x) / 2 - (dy / d) * bend,
    y: (from.y + to.y) / 2 + (dx / d) * bend,
  };
  const rim = (n: SimNode, space: number) => {
    const l = Math.hypot(c.x - n.x, c.y - n.y) || 1;
    return {
      x: n.x + ((c.x - n.x) / l) * (n.r + space),
      y: n.y + ((c.y - n.y) / l) * (n.r + space),
    };
  };
  return { a: rim(from, 3), c, b: rim(to, 3) };
}

/** Pause between frames while the only motion is that of waiting. */
const AMBIENT_MS = 33;
/** Names around one agent; more would lie on each other, and the panel lists them. */
const NAMES = 24;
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
    positions: new Map<string, Point>(),
    /** Per node: how far it is lit, 0..1. */
    lit: new Map<NodeKey, number>(),
    nodes: [] as LiveNode[],
    shape: "",
    view: { x: 0, y: 0, k: 1 },
    size: { w: 800, h: 520 },
    colors: undefined as LiveColors | undefined,
    hover: undefined as NodeKey | undefined,
    drag: undefined as
      | { kind: "node"; key: string; moved: number }
      | { kind: "pan"; x: number; y: number; moved: number }
      | undefined,
    frame: 0,
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    /** The view follows the layout until the user moves it. */
    follow: true,
    placed: false,
    props,
  });
  state.current.props = props;

  /** Hands the shown nodes to the layout, keeping known positions. */
  function arrange() {
    const s = state.current;
    const { model } = s.props.feed;
    const { nodes } = shownNodes(model, s.props.quiet);
    s.nodes = nodes;
    const shape = `${nodes.map((n) => n.key).join("|")}#${model.edges.size}`;
    if (shape === s.shape) return;
    s.shape = shape;
    const before = new Map(s.sim.nodes.map((n) => [n.key, n]));
    const owner = new Map<string, NodeKey>();
    for (const e of model.edges.values()) if (!owner.has(e.to)) owner.set(e.to, e.from);
    // A tool of twenty agents hangs on twenty springs: each pulls the less, or
    // together they drag it through everything into the middle.
    const degree = new Map<string, number>();
    for (const e of model.edges.values())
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
        ...[...model.edges.values()].map((e) => ({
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
      s.sim.aspect = aspectOf(s.size);
      s.sim.alpha = 1;
      s.sim.settle(260);
      const to = fitted();
      if (to) s.view = to;
      s.placed = true;
    }
    s.sim.reheat(0.4);
  }

  const { feed } = props;
  // biome-ignore lint/correctness/useExhaustiveDependencies: one subscription per feed
  useEffect(() => {
    const s = state.current;
    s.stage.clear();
    s.lit.clear();
    s.shape = "";
    s.placed = false;
    const off = feed.onEffects((effects, jump) => {
      const now = performance.now();
      if (jump) s.stage.clear();
      // What happened while nobody looked is not played afterwards.
      if (!document.hidden) {
        s.stage.play(
          effects,
          now,
          (call: Call) =>
            call.tokens && call.tokens >= 50
              ? `${call.measured ? "" : "≈"}${shortTokens(call.tokens)}`
              : "",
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on these
  useEffect(() => {
    arrange();
    wake();
  }, [props.quiet, props.selected]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new fit request
  useEffect(() => {
    if (props.fit === 0) return;
    state.current.follow = true;
    wake();
  }, [props.fit]);

  // Size, theme and the loop.
  // biome-ignore lint/correctness/useExhaustiveDependencies: set up once
  useEffect(() => {
    const el = wrap.current;
    const cv = canvas.current;
    if (!el || !cv) return;
    const s = state.current;
    const colour = () => {
      s.colors = liveColors(el, cv.getContext("2d"));
    };
    colour();
    const measure = () => {
      const w = Math.max(el.clientWidth, 200);
      const h = Math.max(el.clientHeight, 200);
      s.size = { w, h };
      const aspect = aspectOf(s.size);
      if (Math.abs(aspect - s.sim.aspect) > 0.05) s.sim.reheat(0.4);
      s.sim.aspect = aspect;
      const dpr = window.devicePixelRatio || 1;
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
      cv.style.width = `${w}px`;
      cv.style.height = `${h}px`;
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
    return () => {
      ro?.disconnect();
      mo?.disconnect();
      cancelAnimationFrame(s.frame);
      clearTimeout(s.timer);
      s.frame = 0;
      s.timer = undefined;
    };
  }, []);

  function wake() {
    const s = state.current;
    if (s.frame || typeof requestAnimationFrame === "undefined") return;
    clearTimeout(s.timer);
    s.timer = undefined;
    s.frame = requestAnimationFrame(loop);
  }

  function loop() {
    const s = state.current;
    s.frame = 0;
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
      const want = isQuiet(n) || !s.stage.reached(n.key, now) ? 0 : 1;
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
    if (s.follow && !s.drag) {
      const to = fitted();
      if (to) {
        const rate = still ? 1 : 0.1;
        const far =
          Math.abs(to.x - s.view.x) + Math.abs(to.y - s.view.y) + Math.abs(to.k - s.view.k) * 200;
        s.view.x += (to.x - s.view.x) * rate;
        s.view.y += (to.y - s.view.y) * rate;
        s.view.k += (to.k - s.view.k) * rate;
        if (far > 0.5 && !still) moving = true;
      }
    }

    const ambient = draw(now, clock, still);
    if (moving || s.drag || (s.stage.busy && !still)) s.frame = requestAnimationFrame(loop);
    // Waiting and thinking go on for minutes: half the frames are enough for them.
    else if (ambient && !still && !s.props.feed.frozen) s.timer = setTimeout(wake, AMBIENT_MS);
    // Lights of reduced motion go out by themselves.
    else if (s.stage.busy) s.timer = setTimeout(wake, Math.max(s.stage.until - now, 16));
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
    const waits = new Set(waiting.map((call) => call.target));
    const focus = s.hover ?? selected;
    let ambient = false;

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

    // Links nobody went along yet: only where things belong.
    ctx.setLineDash([]);
    const main = s.sim.get(model.mainKey);
    if (main) {
      for (const n of s.nodes) {
        if (n.main || model.edges.has(`${model.mainKey}>${n.key}`)) continue;
        if (n.uses > 0) continue;
        const p = s.sim.get(n.key);
        if (!p) continue;
        const st = curve(main, p);
        ctx.globalAlpha = n.loaded ? 0.4 : 0.16;
        ctx.strokeStyle = n.loaded ? c.link.set : c.muted;
        ctx.lineWidth = px;
        ctx.beginPath();
        ctx.moveTo(st.a.x, st.a.y);
        ctx.quadraticCurveTo(st.c.x, st.c.y, st.b.x, st.b.y);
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
      const st = curve(from, to);
      const open = waiting.some((call) => call.agent === e.from && call.target === e.to);
      const near = focus === e.from || focus === e.to;
      const lit = s.lit.get(e.to) ?? 1;
      ctx.globalAlpha =
        (focus && !near ? 0.12 : near || open ? 0.95 : working.has(e.from) ? 0.5 : 0.16) *
        Math.max(lit, 0.2);
      ctx.strokeStyle = e.errors > 0 && e.errors >= e.uses / 2 ? c.error : c.link.used;
      ctx.lineWidth = Math.min(1.2 + Math.sqrt(e.tokens / 1000) * 0.45, 6) * px;
      ctx.beginPath();
      ctx.moveTo(st.a.x, st.a.y);
      ctx.quadraticCurveTo(st.c.x, st.c.y, st.b.x, st.b.y);
      ctx.stroke();
      if (!open) continue;
      // It waits for the result: dashes run to the target.
      ambient = true;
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
        const st = a.kind === "out" ? curve(from, to) : curve(to, from);
        ctx.globalAlpha = 1;
        ctx.strokeStyle =
          a.kind === "back" && a.status === "error"
            ? c.error
            : a.kind === "back" && a.status === "denied"
              ? c.warn
              : c.link.used;
        ctx.lineWidth = 3 * px;
        ctx.beginPath();
        ctx.moveTo(st.a.x, st.a.y);
        ctx.quadraticCurveTo(st.c.x, st.c.y, st.b.x, st.b.y);
        ctx.stroke();
      }
    }

    // Nodes.
    const shaken = new Map<NodeKey, number>();
    if (!still) {
      for (const a of anims) if (a.kind === "shatter") shaken.set(a.node, progress(a, now));
    }
    const labels: (() => void)[] = [];
    const names: (LabelBox & { paint: () => void })[] = [];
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
      const works = own.state === "thinking" || own.state === "calling";
      const active = waits.has(n.key) || works;

      if (active) {
        const pulse = still ? 0.8 : 0.7 + 0.3 * Math.sin(now / 420 + hash01(n.key) * 6);
        glow(p, r * 2.3, color, 0.38 * pulse);
      } else if (lit > 0.05 && c.dark && !dim) glow(p, r * 1.7, color, 0.13 * lit);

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
      icon(ctx, n.kind, p.x, p.y, Math.max(r * (n.main ? 0.8 : 1.05), 9), color);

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
        const around = runsAround(model, n.key, session, clock);
        if (around.length > 0) {
          // A dot per run, on a place it keeps: full while it thinks, a ring while a call
          // runs, small and faint once it has ended. Its name stands outside.
          const places = orbits(around.length);
          const names = n.key === focus ? around.length : own.runs;
          const outer = r + (14 + rings) * px;
          around.forEach((run, i) => {
            const { ring: at, turn } = places[i] as { ring: number; turn: number };
            const angle = (turn - 0.25) * Math.PI * 2;
            const going = isActive(run, session, clock);
            const calls = going && run.pending.size > 0;
            if (going) ambient = true;
            const beat = still || !going ? 1 : 1 + 0.16 * Math.sin(now / 300 + i * 1.7);
            const d = r + (14 + at * RING_GAP) * px;
            ctx.globalAlpha = alpha * (going ? 1 : 0.4);
            ctx.beginPath();
            ctx.arc(
              p.x + Math.cos(angle) * d,
              p.y + Math.sin(angle) * d,
              (going ? (around.length > 14 ? 3.7 : 4.6) * beat : 2.6) * px,
              0,
              Math.PI * 2,
            );
            ctx.fillStyle = calls ? c.bg : color;
            ctx.fill();
            if (calls) {
              ctx.strokeStyle = color;
              ctx.lineWidth = 1.8 * px;
              ctx.stroke();
            }
            // Ended runs give up their names for the ones that go on, unless asked for.
            if (!run.name || names > NAMES || !(going || n.key === focus)) return;
            const text = clip(run.name, 16);
            labels.push(() => {
              const left = Math.cos(angle) < -1e-6;
              ctx.save();
              ctx.globalAlpha = (dim ? 0.3 : 1) * (going ? 0.95 : 0.55);
              ctx.translate(p.x, p.y);
              ctx.rotate(left ? angle + Math.PI : angle);
              ctx.textAlign = left ? "right" : "left";
              ctx.font = `${10.5 * px}px ${c.font}`;
              ctx.fillStyle = c.fg2;
              label(ctx, text, (left ? -1 : 1) * (outer + 9 * px), 3.5 * px, c.bg, px);
              ctx.restore();
            });
          });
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
        labels.push(() => {
          // Beside the dots of parallel runs, not on them.
          const out = named ? (16 + rings) * px : own.state === "asking" ? 12 * px : 0;
          let mx = p.x + r * 0.72 + out;
          const my = p.y - r * 0.72 - 2 * px - out;
          ctx.font = `700 ${11 * px}px ${c.font}`;
          ctx.textAlign = "left";
          for (const [text, tone] of marks) {
            ctx.globalAlpha = dim ? 0.35 : 1;
            ctx.fillStyle = tone;
            label(ctx, text, mx, my, c.bg, px);
            mx += ctx.measureText(text).width + 4 * px;
          }
        });
      }
      const name = named && own.runs > 1 ? `${nameOf(n)} ×${own.runs}` : nameOf(n);
      const context = shownRun(model, n.key, session, clock)?.context;
      const sub =
        n.kind === "agent"
          ? context === undefined
            ? ""
            : shortTokens(context)
          : n.tokens > 0
            ? `${n.estimated > n.tokens * 0.1 ? "≈" : ""}${shortTokens(n.tokens)}`
            : "";
      const visible = k >= 0.5 || lit > 0.5 || n.key === focus;
      if (!visible) continue;
      const top = p.y + r + (n.kind === "agent" ? (named ? 32 : 22) + rings : 15) * px;
      const paint = () => {
        ctx.globalAlpha = (dim ? 0.3 : 1) * (0.55 + 0.45 * lit);
        ctx.textAlign = "center";
        ctx.font = `${n.kind === "agent" ? "600 " : ""}${12 * px}px ${c.font}`;
        ctx.fillStyle = n.kind === "agent" || n.key === focus ? c.fg : c.fg2;
        label(ctx, name, p.x, top, c.bg, px);
        if (!sub) return;
        ctx.font = `600 ${11 * px}px ${c.font}`;
        ctx.fillStyle = c.muted;
        label(ctx, sub, p.x, top + 13 * px, c.bg, px);
      };
      // Zoomed out, labels keep their size and would lie on each other.
      names.push({
        x: at.x,
        y: top - 10 * px,
        w: name.length * 6.2 * px,
        h: (sub ? 26 : 13) * px,
        rank:
          (n.key === focus ? 8 : focus !== undefined && !dim ? 4 : 0) +
          (n.main ? 2 : n.kind === "agent" ? 1 : 0) +
          n.tokens / (n.tokens + 50_000),
        paint,
      });
    }
    for (const { paint } of legible(names)) paint();
    for (const paint of labels) paint();

    for (const a of anims) effect(ctx, a, now, { c, px, still, glow, ring });
    ctx.globalAlpha = 1;
    return ambient;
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
      const st = out ? curve(from, to) : curve(to, from);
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
      const where = (v: number) => along(st, out ? v : 1 - v);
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
      case "words": {
        const rise = still ? 8 : 8 + ease(Math.min(t * 1.6, 1)) * 16;
        ctx.globalAlpha = still ? 1 : Math.min(1, gone * 2.5);
        ctx.fillStyle = a.tone ? c[a.tone] : c.fg;
        ctx.font = `700 ${12.5 * px}px ${c.font}`;
        ctx.textAlign = "center";
        label(ctx, a.text, node.x, node.y - node.r - rise * px, c.bg, px);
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
    const fit = Math.min(
      (s.size.w - 56) / Math.max(x1 - x0, 1),
      (s.size.h - 56) / Math.max(y1 - y0, 1),
      1.25,
    );
    const k = Math.max(fit, MIN_ZOOM);
    return { x: -((x0 + x1) / 2) * k, y: -((y0 + y1) / 2) * k, k };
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
  const showTip = (key: NodeKey | undefined, sx = 0, sy = 0) => {
    const el = tip.current;
    if (!el) return;
    const s = state.current;
    const node = key ? s.props.feed.model.nodes.get(key) : undefined;
    el.hidden = !node;
    if (!node) return;
    const [name, what] = el.children;
    if (name) name.textContent = node.label;
    if (what) what.textContent = nodeText(node, s.props.feed.session);
    const left = Math.min(sx + 14, s.size.w - el.offsetWidth - 8);
    const top = sy + 16 + el.offsetHeight > s.size.h ? sy - el.offsetHeight - 10 : sy + 16;
    el.style.transform = `translate(${Math.max(left, 8)}px, ${top}px)`;
  };

  return (
    <div className="dz-gcanvas dz-lcanvas" ref={wrap} aria-hidden="true">
      <canvas
        ref={canvas}
        onPointerDown={(e) => {
          const s = state.current;
          const at = toWorld(e);
          const key = hit(at);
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
          showTip(key, at.sx, at.sy);
          if (key !== s.hover) {
            s.hover = key;
            if (canvas.current) canvas.current.style.cursor = key ? "pointer" : "grab";
            wake();
          }
        }}
        onPointerUp={() => {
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
          } else if (drag?.kind === "pan" && drag.moved <= 3) s.props.onSelect(undefined);
          wake();
        }}
        onPointerLeave={() => {
          const s = state.current;
          showTip(undefined);
          if (s.hover && !s.drag) {
            s.hover = undefined;
            wake();
          }
        }}
        onDoubleClick={(e) => {
          const key = hit(toWorld(e));
          if (key) state.current.props.onOpen(key);
        }}
        onWheel={(e) => {
          const s = state.current;
          const at = toWorld(e);
          s.follow = false;
          const k = Math.min(Math.max(s.view.k * Math.exp(-e.deltaY * 0.0015), MIN_ZOOM), MAX_ZOOM);
          // Zoom around the pointer: the world point under it stays there.
          s.view.x = at.sx - s.size.w / 2 - at.x * k;
          s.view.y = at.sy - s.size.h / 2 - at.y * k;
          s.view.k = k;
          wake();
        }}
      />
      <div className="dz-gtip" ref={tip} hidden>
        <span />
        <span />
      </div>
    </div>
  );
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
  else if (!n.main) bits.push("not used in this session");
  if (n.kind === "agent" && n.output > 0) bits.push(`wrote ${formatNumber(n.output)} tokens`);
  if (n.tokens > 0) {
    bits.push(`${n.estimated > 0 ? "≈" : ""}${formatNumber(n.tokens)} tokens into the context`);
  }
  if (n.errors > 0) bits.push(`${n.errors} failed`);
  if (n.denied > 0) bits.push(`${n.denied} denied`);
  return bits.join(" · ");
}
