/**
 * The running sessions as islands: who works, who needs the user, and who was left, at one
 * glance. The canvas only paints; every island is a button with its words under it, so the
 * map works with the keyboard and a screen reader as the list does.
 */
import { type CSSProperties, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { calm } from "../graph/draw.ts";
import { hash01 } from "../graph/sim.ts";
import { Archipelago, type Isle, type Placed, type World } from "./archipelago.ts";
import { Crowd } from "./crowd.ts";
import { dressed, liveColors } from "./LiveCanvas.tsx";
import { type LookName, makeLook } from "./looks/index.ts";

export interface MapIsle extends Isle {
  title: string;
  /** What it does, and since when. */
  state: string;
  facts: string;
  /** What it has called, or what a click does when it is not to open the session here. */
  hint?: string | undefined;
  onOpen(): void;
}

export function SessionMap({ isles, look }: { isles: readonly MapIsle[]; look: LookName }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const current = useRef(isles);
  current.current = isles;
  const redraw = useRef(() => {});
  const rows = useMemo(() => rowsOf(look), [look]);

  useEffect(() => {
    const [cv, root] = [canvas.current, box.current];
    const ctx = cv?.getContext?.("2d");
    if (!cv || !root || !ctx) return;
    const build = () => worldOf(look, root, ctx);
    let world = build();
    let frame = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let cost = 0;
    const paint = (now: number) => {
      frame = 0;
      const began = performance.now();
      const still = calm();
      const size = { w: root.clientWidth, h: root.clientHeight };
      if (size.w === 0 || size.h === 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const [w, h] = [Math.round(size.w * dpr), Math.round(size.h * dpr)];
      if (cv.width !== w || cv.height !== h) [cv.width, cv.height] = [w, h];
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const next = world.draw(ctx, size, placesOf(root, current.current), now, still);
      cost += (performance.now() - began - cost) * 0.1;
      // Never more than half of the time goes into the picture.
      if (next !== undefined) timer = setTimeout(ask, Math.max(next, cost));
    };
    const ask = () => {
      clearTimeout(timer);
      if (!frame) frame = requestAnimationFrame(paint);
    };
    // Another theme, or the graphics card gave its memory away: what is kept is painted anew.
    const again = () => {
      world = build();
      ask();
    };
    redraw.current = ask;
    const seen = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(ask);
    seen?.observe(root);
    const theme = typeof MutationObserver === "undefined" ? undefined : new MutationObserver(again);
    theme?.observe(document.documentElement, { attributes: true });
    theme?.observe(document.body, { attributes: true });
    cv.addEventListener("contextrestored", again);
    ask();
    return () => {
      seen?.disconnect();
      theme?.disconnect();
      cv.removeEventListener("contextrestored", again);
      cancelAnimationFrame(frame);
      clearTimeout(timer);
      redraw.current = () => {};
    };
  }, [look]);
  // Without a dependency: other sessions, or one of them in another state.
  useLayoutEffect(() => redraw.current());

  return (
    <div className="lv-map" data-look={look} style={rows} ref={box}>
      <canvas ref={canvas} />
      <ul aria-label="Running sessions">
        {isles.map((s) => (
          <li key={s.key} style={{ translate: `0 ${Math.round((hash01(s.key) - 0.5) * 36)}px` }}>
            <button type="button" className="lv-isle" title={s.hint} onClick={s.onOpen}>
              <span className="lv-isle-land" data-isle={s.key} aria-hidden="true" />
              <span className="lv-isle-words" data-mood={s.mood}>
                <b>{s.title}</b>
                <span>{s.state}</span>
                {s.facts && <small>{s.facts}</small>}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function worldOf(name: LookName, root: HTMLElement, ctx: CanvasRenderingContext2D): World {
  const look = makeLook(name);
  const colors = dressed(liveColors(root, ctx), look);
  return name === "blocks" ? new Archipelago(colors) : new Crowd(look, colors);
}

/** The sessions stand where the look has room for a graph; only their words may lie on its scenery. */
function rowsOf(name: LookName): CSSProperties {
  const { room = 1, head = 0 } = makeLook(name) ?? {};
  const foot = (1 - room) * 0.6;
  // Large numbers: parts below 1 would not make the page higher.
  const rows = [head, 1 - head - foot, foot].map((part) => `${Math.round(part * 1000)}fr`);
  return { gridTemplateRows: rows.join(" ") };
}

/** Where the page has put the islands: the canvas follows the layout, not the other way round. */
function placesOf(root: HTMLElement, isles: readonly Isle[]): Placed[] {
  const from = root.getBoundingClientRect();
  const rooms = new Map(
    [...root.querySelectorAll<HTMLElement>("[data-isle]")].map((el) => [el.dataset.isle, el]),
  );
  return isles.flatMap(({ key, mood, crew }) => {
    const at = rooms.get(key)?.getBoundingClientRect();
    if (!at) return [];
    return [
      {
        key,
        mood,
        crew,
        x: at.left - from.left + at.width / 2,
        y: at.top - from.top + at.height / 2,
        w: at.width,
        h: at.height,
      },
    ];
  });
}
