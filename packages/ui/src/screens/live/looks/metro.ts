/**
 * Metro: the map of a city. Agents are interchanges, components are stations, links are
 * lines. A train runs along a line only while a call waits for its answer; without a call
 * the line is pale and empty. The boats on the river move while the session works.
 */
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
  putUnder,
  type Scene,
  signals,
  slantWay,
  TURN,
  type Way,
} from "./look.ts";

const PAPER = "#f7f4ec";
const LAND = "#ebe6da";
const DARK = "#15202b";
/** From street to street, before the city is thinned out for a view from far away. */
const BLOCK = 92;

/** The middle of the river. */
const river = (x: number) => 330 + Math.sin(x / 900) * 260 + Math.sin(x / 370 + 1) * 90;

export class Metro implements Look {
  readonly room = 1;
  readonly own = { bg: PAPER, fg: DARK, fg2: "#3b4a59", muted: "#5f6c78", dark: false };
  private readonly layers = new Layers();

  way(st: Curve, key: string): Way {
    return slantWay(st, key);
  }

  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    const line = mix(to, DARK, 0.12);
    const wide = Math.max(width * 0.75, (open ? 6 : 2.6) * px);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    way.trace(ctx);
    ctx.globalAlpha = Math.min(alpha * 2.4 + warm, 1);
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = wide + 3 * px;
    ctx.stroke();
    ctx.globalAlpha = open ? 1 : Math.min(alpha * 2.8 + warm * 0.6, 1);
    ctx.strokeStyle = open || warm > 0 ? line : mix(line, LAND, 0.35);
    ctx.lineWidth = wide;
    ctx.stroke();
    if (!open || still) return;
    ctx.globalAlpha = 1;
    const step = (13 * px) / Math.max(way.long, 40);
    for (const v of signals(way, now, 0.1, 200)) {
      for (let car = 0; car < 3; car++) {
        const t = v - car * step;
        if (t < 0) break;
        const at = way.at(t);
        ctx.save();
        ctx.translate(at.x, at.y);
        ctx.rotate(heading(way, t));
        ctx.beginPath();
        ctx.roundRect(-5.6 * px, -4 * px, 11.2 * px, 8 * px, 2.4 * px);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
        ctx.strokeStyle = mix(line, DARK, 0.35);
        ctx.lineWidth = 1.5 * px;
        ctx.stroke();
        // Windows; the first car has its lights on.
        ctx.fillStyle = car === 0 ? "#ffb400" : mix(line, "#ffffff", 0.25);
        ctx.fillRect(car === 0 ? 2.4 * px : -3.4 * px, -2 * px, (car === 0 ? 2 : 6.8) * px, 4 * px);
        ctx.restore();
      }
    }
  }

  body(b: Body): string {
    const { ctx, p, r, kind, main, uses, color, lit, active, spin, px } = b;
    const agent = kind === "agent";
    const line = mix(color, DARK, agent ? 0.05 : 0.12);
    const ring = Math.max(r * (agent ? 0.2 : 0.26), 2.6 * px);
    const circle = (far: number) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(far, 0), 0, TURN);
    };
    ctx.globalAlpha = b.alpha * (0.4 + 0.6 * lit);
    ctx.fillStyle = "rgba(21, 32, 43, 0.16)";
    ctx.beginPath();
    ctx.arc(p.x + 1.5 * px, p.y + 2.5 * px, r + px, 0, TURN);
    ctx.fill();
    circle(r);
    ctx.fillStyle = active ? mix(color, "#ffffff", 0.72) : "#ffffff";
    ctx.fill();
    ctx.strokeStyle = line;
    ctx.lineWidth = ring;
    circle(r - ring / 2);
    ctx.stroke();
    // An interchange has a dark edge, the main one a second.
    if (agent) {
      ctx.strokeStyle = DARK;
      ctx.lineWidth = (main ? 2.4 : 1.6) * px;
      circle(r);
      ctx.stroke();
      if (main) {
        circle(r - ring);
        ctx.stroke();
      }
    } else if (lit > 0.5 && ring > 3 * px) {
      // One light in the ring for the first call, and one more for every doubling.
      ctx.fillStyle = "#ffffff";
      const count = marksOfUses(uses);
      for (let i = 0; i < count; i++) {
        const turn = -TURN / 4 + (i - (count - 1) / 2) * 0.42;
        ctx.beginPath();
        ctx.arc(
          p.x + Math.cos(turn) * (r - ring / 2),
          p.y + Math.sin(turn) * (r - ring / 2),
          Math.min(ring * 0.24, 2 * px),
          0,
          TURN,
        );
        ctx.fill();
      }
    }
    if (active) {
      // The doors: two halves of a ring that open and close.
      const gap = 0.35 + 0.3 * Math.sin(spin / 260);
      ctx.strokeStyle = DARK;
      ctx.lineWidth = Math.max(ring * 0.34, 1.6 * px);
      for (const side of [0, TURN / 2]) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r - ring * 1.5, side + gap, side + TURN / 2 - gap);
        ctx.stroke();
      }
    }
    return mix(color, DARK, 0.4);
  }

  under({ ctx, size, view, drops, now }: Scene): void {
    const at = [view.x, view.y, view.k].map((v) => v.toFixed(3)).join();
    const map = this.layers.once("map", size, 2560, at, (layer) => city(layer, { size, view }));
    const layer = this.layers.get("scene", size, 2560);
    if (!map || !layer) return;
    onGround(layer, map);
    const { ctx: s, cv } = layer;
    onMap(layer, { size, view });
    for (let i = 0; i < 4; i++) boat(s, ((now * 0.022 + i * 1500) % 6000) - 3000);
    const scale = cv.width / size.w;
    s.setTransform(1, 0, 0, 1, 0, 0);
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 90 * scale, drop.color, 0.3);
    putUnder(ctx, cv);
  }
}

/** Streets, parks and the river: they belong to the graph, and move and grow with it. */
function city(layer: Parameters<typeof onMap>[0], scene: Pick<Scene, "size" | "view">): void {
  const { ctx, cv } = layer;
  ctx.fillStyle = LAND;
  ctx.fillRect(0, 0, cv.width, cv.height);
  const { x0, x1, y0, y1 } = onMap(layer, scene);
  const far = BLOCK * 2 ** Math.max(Math.ceil(Math.log2(0.55 / scene.view.k)), 0);
  const line = (i: number, axis: number) => i * far + (dice(i, axis) - 0.5) * far * 0.4;
  const [i0, i1] = [Math.floor(x0 / far) - 1, Math.ceil(x1 / far) + 1];
  const [j0, j1] = [Math.floor(y0 / far) - 1, Math.ceil(y1 / far) + 1];
  for (let i = i0; i < i1; i++)
    for (let j = j0; j < j1; j++) {
      const luck = dice(i, j, 3);
      if (luck > 0.24) continue;
      ctx.fillStyle = luck < 0.13 ? "#d3e6c0" : "#e2dccd";
      const [x, y] = [line(i, 1), line(j, 2)];
      ctx.fillRect(x, y, line(i + 1, 1) - x, line(j + 1, 2) - y);
    }
  const street = (i: number, axis: 1 | 2) => {
    const wide = (dice(i, axis, 5) > 0.75 ? 7 : 2.8) * (far / BLOCK);
    const v = line(i, axis);
    ctx.fillStyle = "#fbf9f4";
    if (axis === 1) ctx.fillRect(v - wide / 2, y0, wide, y1 - y0);
    else ctx.fillRect(x0, v - wide / 2, x1 - x0, wide);
  };
  for (let i = i0; i <= i1; i++) street(i, 1);
  for (let j = j0; j <= j1; j++) street(j, 2);
  // The river lies over the streets; the wide ones cross it on bridges.
  for (const [wide, color] of [
    [150, "#dfe9ea"],
    [132, "#c3dfec"],
    [70, "#cde6f1"],
  ] as const) {
    ctx.strokeStyle = color;
    ctx.lineWidth = wide;
    ctx.lineJoin = "round";
    ctx.beginPath();
    for (let x = x0 - 200; x < x1 + 260; x += 60) ctx.lineTo(x, river(x));
    ctx.stroke();
  }
  for (let i = i0; i <= i1; i++) if (dice(i, 1, 5) > 0.75) street(i, 1);
}

function boat(ctx: CanvasRenderingContext2D, x: number): void {
  const [y, next] = [river(x), river(x + 8)];
  ctx.save();
  ctx.translate(x, y + 18);
  ctx.rotate(Math.atan2(next - y, 8));
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = "#e9f5fa";
  ctx.beginPath();
  ctx.moveTo(8, 0);
  ctx.lineTo(-46, -9);
  ctx.lineTo(-46, 9);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.fillStyle = "#ffffff";
  ctx.strokeStyle = "#7c93a3";
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(17, 0);
  ctx.quadraticCurveTo(8, -7, -12, -6);
  ctx.lineTo(-12, 6);
  ctx.quadraticCurveTo(8, 7, 17, 0);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = "#d9614c";
  ctx.fillRect(-8, -3, 10, 6);
  ctx.restore();
}
