/**
 * The sheet of a look for the demo (demo.tsx): every kind of component while it works, after
 * a call and before the first one, large and small, and a link in its three states. For
 * those who draw a look: `?route=look&look=frogs`, or `look=template` (docs/LOOKS.md).
 * `tools=Bash,Read` shows these tools instead, for a look that tells them apart.
 */
import { icon } from "./screens/graph/draw.ts";
import { dressed, liveColors } from "./screens/live/LiveCanvas.tsx";
import { LOOKS, makeLook } from "./screens/live/looks/index.ts";
import { curveWay, type Drop, type Look, type Way } from "./screens/live/looks/look.ts";
import { Template } from "./screens/live/looks/template.ts";
import { SQUEEZE_MS } from "./screens/live/stage.ts";
import { WORK_KINDS } from "./screens/live/works.ts";

const KINDS = [
  "main",
  "agent",
  "tool",
  "mcpServer",
  "skill",
  "hook",
  "command",
  "instruction",
  "document",
  ...WORK_KINDS,
];
const COLUMNS = 5;
/** The part of the height for the links. */
const FOOT = 0.17;

/** One drawing of a component: where in its cell, how large, and in which state. */
const POSES = [
  { x: 0.34, y: 0.5, r: 0.27, active: true, lit: 1 },
  { x: 0.68, y: 0.36, r: 0.14, active: false, lit: 1 },
  { x: 0.68, y: 0.76, r: 0.14, active: false, lit: 0 },
  { x: 0.9, y: 0.28, r: 0.05, active: true, lit: 1 },
  { x: 0.9, y: 0.54, r: 0.05, active: false, lit: 1 },
  { x: 0.9, y: 0.8, r: 0.05, active: false, lit: 0 },
] as const;

const STATES = [
  { word: "no call", open: false, warm: 0 },
  { word: "a call runs", open: true, warm: 0 },
  { word: "an answer has just come", open: false, warm: 0.8 },
] as const;

const lookOf = (name: string): Look | undefined =>
  name === "template"
    ? new Template()
    : makeLook(LOOKS.find((l) => l.value === name)?.value ?? "classic");

interface Shown {
  /** How full the context is, 0 to 1, for the weather of a look. */
  fill: number;
  /** These tools instead of the kinds. */
  tools: readonly string[] | undefined;
}

/** Draws the sheet into `root`, and goes on unless reduced motion is asked for. */
export function showSheet(root: HTMLElement, name: string, shown: Shown): void {
  const look = lookOf(name);
  if (!look) {
    const names = LOOKS.filter((l) => l.value !== "classic").map((l) => l.value);
    root.textContent = `No sheet for "${name}". There are: ${[...names, "template"].join(", ")}`;
    return;
  }
  const cv = document.createElement("canvas");
  cv.style.cssText = "position:fixed;inset:0;width:100vw;height:100vh";
  root.replaceChildren(cv);
  const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const frame = (now: number) => {
    draw(cv, look, still ? 0 : now, still, shown);
    if (!still) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

function draw(cv: HTMLCanvasElement, look: Look, now: number, still: boolean, shown: Shown): void {
  const { fill, tools } = shown;
  const kinds = tools ?? KINDS;
  const ctx = cv.getContext("2d");
  if (!ctx) return;
  const size = { w: window.innerWidth, h: window.innerHeight };
  const dpr = window.devicePixelRatio || 1;
  if (cv.width !== Math.round(size.w * dpr) || cv.height !== Math.round(size.h * dpr)) {
    cv.width = Math.round(size.w * dpr);
    cv.height = Math.round(size.h * dpr);
  }
  const colors = dressed(liveColors(cv, ctx), look);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, size.w, size.h);
  const cell = {
    w: size.w / COLUMNS,
    h: (size.h * (1 - FOOT)) / Math.ceil(kinds.length / COLUMNS),
  };
  const side = Math.min(cell.w * 0.8, cell.h);
  const words: { text: string; x: number; y: number }[] = [];
  const drops: Drop[] = [];
  const sun = { x: size.w / 2, y: size.h / 2 };

  // A look with a compaction of its own has a fourth place for it.
  const wide = size.w / (STATES.length + (look.squeeze ? 1 : 0));
  STATES.forEach(({ word, open, warm }, i) => {
    const [x, y] = [i * wide, size.h * (1 - FOOT / 2)];
    const st = {
      a: { x: x + 40, y: y + 20 },
      b: { x: x + wide - 40, y },
      c: { x: x + wide / 2, y: y - 40 },
    };
    const way: Way = look.way?.(st, word) ?? curveWay(st);
    const [from, to] = [colors.kind("agent"), colors.kind("mcpServer")];
    const alpha = open ? 0.95 : 0.4;
    look.link({ ctx, way, key: word, from, to, width: 3, alpha, open, warm, now, px: 1, still });
    ctx.globalCompositeOperation = "source-over";
    ctx.setLineDash([]);
    words.push({ text: word, x: x + 40, y: size.h - 14 });
  });

  kinds.forEach((name, i) => {
    const [x, y] = [(i % COLUMNS) * cell.w, Math.floor(i / COLUMNS) * cell.h];
    const main = name === "main";
    const kind = main ? "agent" : tools ? "tool" : name;
    const color = colors.kind(kind);
    words.push({ text: main ? "main agent" : name, x: x + 14, y: y + 22 });
    POSES.forEach((pose, at) => {
      const p = { x: x + cell.w * pose.x, y: y + cell.h * pose.y };
      const r = side * pose.r;
      const { active, lit } = pose;
      const key = tools ? `t:${name}` : `${name}${at}`;
      if (active) drops.push({ ...p, color, key });
      const alpha = 0.38 + 0.62 * lit;
      const own = { uses: lit * 9, spin: active ? now : 0, failed: false };
      const rest = { ...own, now, px: 1, tones: colors, sun };
      const ink = look.body({ ctx, p, r, key, kind, main, color, lit, alpha, active, ...rest });
      ctx.globalCompositeOperation = "source-over";
      ctx.globalAlpha = alpha;
      if (ink) icon(ctx, kind, p.x, p.y, Math.max(r * (main ? 0.8 : 1.05), 9), ink);
    });
  });
  if (look.squeeze) {
    const p = { x: size.w - wide / 2, y: size.h * (1 - FOOT / 2) };
    const color = colors.kind("agent");
    const ms = look.squeezeMs ?? SQUEEZE_MS;
    const rest = { key: "squeeze", kind: "agent", main: true, uses: 0, color, lit: 1, alpha: 1 };
    const time = { active: true, failed: false, spin: now, now, px: 1, tones: colors, sun };
    ctx.save();
    look.body({ ctx, p, r: 34, ...rest, ...time });
    ctx.restore();
    ctx.save();
    look.squeeze({
      ctx,
      key: "squeeze",
      p,
      r: 34,
      others: [],
      t: still ? 0.5 : (now % ms) / ms,
      color,
      px: 1,
    });
    ctx.restore();
    words.push({ text: "a compaction", x: size.w - wide + 40, y: size.h - 14 });
  }
  look.take?.(ctx, size);

  ctx.globalAlpha = 1;
  ctx.font = "13px system-ui, sans-serif";
  ctx.textAlign = "left";
  for (const { text, x, y } of words) {
    ctx.fillStyle = colors.bg;
    ctx.fillRect(x - 5, y - 14, ctx.measureText(text).width + 10, 20);
    ctx.fillStyle = colors.fg;
    ctx.fillText(text, x, y);
  }
  const lights = ["agent", "mcpServer", "instruction", "skill", "hook"].map(colors.kind);
  const view = { x: 0, y: 0, k: 1 };
  look.under({ ctx, size, view, tones: colors, lights, drops, main: sun, now, busy: 1, fill });
}
