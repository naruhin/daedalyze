/**
 * The template of a look: copy this file and change it, docs/LOOKS.md says how. It is not on
 * the screen, but it is a whole look, and the tests hold it to the same rules as the others.
 *
 * World: notes on a board.
 * A component is: a note of its colour with the icon of its kind; an agent is a round one.
 * A running call is: beads that slide along a string, from the agent to the component.
 * Not called yet, called, works: a pale note, a full one, one that sways on its pin.
 * Ground: a dark board with holes, which moves with the graph.
 * Sound: none.
 */
import {
  type Body,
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

type Ctx = CanvasRenderingContext2D;

const BOARD = "#1f2a30";
const INK = "#12181c";
const PIN = "#ffd166";

/**
 * The shape of each kind, in units of the component: from -1 to 1 both ways. A kind that is
 * not here gets `note`. Kinds: agent, tool, mcpServer, skill, hook, command, instruction,
 * document; and under the graph approval, push, build, deploy, pod, test.
 */
const SHAPES: Record<string, (ctx: Ctx) => void> = {
  agent: (ctx) => ctx.arc(0, 0, 1, 0, TURN),
  mcpServer: (ctx) => {
    for (let i = 0; i < 6; i++) ctx.lineTo(Math.cos((i / 6) * TURN), Math.sin((i / 6) * TURN));
    ctx.closePath();
  },
};
const note = (ctx: Ctx): void => ctx.roundRect(-0.9, -0.9, 1.8, 1.8, 0.14);

export class Template implements Look {
  /** The graph takes the whole height; less leaves room for scenery at the bottom. */
  readonly room = 1;
  /** Colours of its own. Without them the look follows the theme of the page. */
  readonly own = { bg: BOARD, fg: "#ffffff", fg2: "#d9e2e6", muted: "#94a5ad", dark: true };
  private readonly layers = new Layers();
  private holes: HTMLCanvasElement | undefined;

  /** One link. Only `open` may move, and `still` forbids even that. */
  link({ ctx, way, to, width, alpha, open, warm, now, px, still }: Link): void {
    // No call: a string that hangs there, dim.
    way.trace(ctx);
    ctx.globalAlpha = open ? 1 : alpha;
    ctx.strokeStyle = open ? to : mix(to, BOARD, 0.4);
    ctx.lineWidth = width;
    ctx.stroke();
    // An answer has just come: bright, and gone in a few seconds.
    if (warm > 0) {
      ctx.globalAlpha = warm;
      ctx.strokeStyle = to;
      ctx.lineWidth = width + 2 * px;
      ctx.stroke();
    }
    if (!open) return;
    // A call runs: beads on their way to the component.
    ctx.fillStyle = PIN;
    for (const t of still ? [0.25, 0.5, 0.75] : signals(way, now)) {
      const p = way.at(t);
      ctx.beginPath();
      ctx.arc(p.x, p.y, Math.max(width, 4 * px), 0, TURN);
      ctx.fill();
    }
  }

  /** One component. `spin` is its own time: it stops with the work. */
  body({ ctx, p, r, kind, color, lit, alpha, active, spin }: Body): string {
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.scale(r, r);
    if (active) ctx.rotate(Math.sin(spin / 160) * 0.12);
    ctx.globalAlpha = alpha * (active ? 1 : 0.45 + 0.55 * lit);
    ctx.beginPath();
    (SHAPES[kind] ?? note)(ctx);
    ctx.fillStyle = mix(color, INK, active ? 0.1 : 0.35);
    ctx.fill();
    ctx.lineWidth = 0.1;
    ctx.strokeStyle = active ? "#ffffff" : INK;
    ctx.stroke();
    ctx.fillStyle = PIN;
    ctx.beginPath();
    ctx.arc(0, -0.86, 0.14, 0, TURN);
    ctx.fill();
    ctx.restore();
    // The colour of the icon of its kind; return undefined when the drawing says the kind itself.
    return "#ffffff";
  }

  /** What lies under the graph. It stands still while the session waits: use `now` and `busy`. */
  under(scene: Scene): void {
    const { ctx, size, drops, busy } = scene;
    // Painted once, and again when the size changes.
    const board = this.layers.once("board", size, 600, "board", ({ ctx: s, cv }) => {
      const g = s.createLinearGradient(0, 0, 0, cv.height);
      g.addColorStop(0, mix(BOARD, "#ffffff", 0.06));
      g.addColorStop(1, mix(BOARD, "#000000", 0.25));
      s.fillStyle = g;
      s.fillRect(0, 0, cv.width, cv.height);
    });
    const layer = this.layers.get("scene", size, 1600);
    if (!layer || !board) return;
    onGround(layer, board);
    const { ctx: s, cv } = layer;
    // From here on in the places of the graph: this part moves with it.
    const { x0, x1, y0, y1 } = onMap(layer, scene);
    this.holes ??= holes();
    const pattern = s.createPattern(this.holes, "repeat");
    if (pattern) {
      s.globalAlpha = 0.5 + 0.3 * busy;
      s.fillStyle = pattern;
      s.fillRect(x0, y0, x1 - x0, y1 - y0);
    }
    s.setTransform(1, 0, 0, 1, 0, 0);
    s.globalAlpha = 1;
    // A light under every component that works.
    const scale = cv.width / size.w;
    for (const drop of drops)
      light(s, { x: drop.x * scale, y: drop.y * scale }, 150 * scale, drop.color, 0.3);
    putUnder(ctx, cv);
  }
}

/** One tile of the board. A picture that never changes is painted once and kept. */
function holes(): HTMLCanvasElement {
  const cv = document.createElement("canvas");
  cv.width = 48;
  cv.height = 48;
  const ctx = cv.getContext("2d");
  if (!ctx) return cv;
  ctx.fillStyle = INK;
  ctx.beginPath();
  ctx.arc(24, 24, 3, 0, TURN);
  ctx.fill();
  return cv;
}
