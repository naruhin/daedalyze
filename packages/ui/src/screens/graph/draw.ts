/** What the canvases of the graph and of Live draw with: colours of the theme, icons, labels. */
import { KIND_COLOR } from "../../components.tsx";
import { iconPaths } from "../../ui/icons.tsx";
import { RELATION_TOKEN, type Relation } from "./links.ts";

export interface Point {
  x: number;
  y: number;
}

export interface Colors {
  kind: (kind: string) => string;
  link: Record<Relation, string>;
  fg: string;
  fg2: string;
  muted: string;
  accent: string;
  dot: string;
  bg: string;
  font: string;
}

export function readColors(el: HTMLElement): Colors {
  const style = getComputedStyle(el);
  const v = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  const muted = v("--dz-muted", "#888");
  const kinds = new Map<string, string>();
  return {
    kind: (kind) => {
      let c = kinds.get(kind);
      if (!c) {
        const name = KIND_COLOR[kind];
        c = name ? v(name, muted) : muted;
        kinds.set(kind, c);
      }
      return c;
    },
    link: {
      used: v(RELATION_TOKEN.used, "#d18616"),
      set: v(RELATION_TOKEN.set, "#3794ff"),
      asked: v(RELATION_TOKEN.asked, "#bf5af2"),
      can: v(RELATION_TOKEN.can, muted),
    },
    fg: v("--dz-fg", "#ddd"),
    fg2: v("--dz-fg-2", "#bbb"),
    muted,
    accent: v("--dz-accent", "#e33"),
    dot: v("--dz-border-strong", "#555"),
    bg: v("--dz-bg", "#fff"),
    font: style.fontFamily || "sans-serif",
  };
}

export const MIN_ZOOM = 0.12;
export const MAX_ZOOM = 4;

/** No motion that the user did not ask for. */
export const calm = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

export const aspectOf = (size: { w: number; h: number }) =>
  Math.min(Math.max(Math.sqrt(size.w / size.h), 0.7), 1.6);

/** The point at `t` of the way along a strand. */
export function along(st: { a: Point; b: Point; c: Point }, t: number): Point {
  const u = 1 - t;
  return {
    x: u * u * st.a.x + 2 * u * t * st.c.x + t * t * st.b.x,
    y: u * u * st.a.y + 2 * u * t * st.c.y + t * t * st.b.y,
  };
}

/** A plain colour with an alpha; `undefined` for a colour the canvas keeps in another form. */
export function transparent(ctx: CanvasRenderingContext2D, color: string, alpha: number) {
  const before = ctx.fillStyle;
  ctx.fillStyle = color;
  const plain = String(ctx.fillStyle);
  ctx.fillStyle = before;
  if (!/^#[0-9a-f]{6}$/i.test(plain)) return undefined;
  return `${plain}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, "0")}`;
}

const icons = new Map<string, Path2D[]>();

/** The line icon of a kind, `size` wide around a point. */
export function icon(
  ctx: CanvasRenderingContext2D,
  kind: string,
  x: number,
  y: number,
  size: number,
  color: string,
) {
  let paths = icons.get(kind);
  if (!paths) {
    paths = iconPaths(kind === "vendor" ? "vendors" : kind).map((d) => new Path2D(d));
    icons.set(kind, paths);
  }
  ctx.save();
  ctx.translate(x - size / 2, y - size / 2);
  ctx.scale(size / 24, size / 24);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.9;
  for (const p of paths) ctx.stroke(p);
  ctx.restore();
}

/** Text with a rim in the background colour, readable over lines and halos. */
export function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  rim: string,
  px: number,
) {
  ctx.save();
  ctx.lineJoin = "round";
  ctx.lineWidth = 3 * px;
  ctx.globalAlpha *= 0.85;
  ctx.strokeStyle = rim;
  ctx.strokeText(text, x, y);
  ctx.restore();
  ctx.fillText(text, x, y);
}

export const clip = (text: string, max = 28) =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;
