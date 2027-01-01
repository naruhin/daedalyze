// @vitest-environment happy-dom
/**
 * The whole canvas of Live. The browser may take the memory of the graphics card away: another
 * program needs it, or the driver starts anew. All canvases are empty then, also those a look
 * painted only once. And what the canvas tells a look about a component that failed.
 */
import type { StructureResult } from "@daedalyze/server/protocol";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LiveCanvas } from "../src/screens/live/LiveCanvas.tsx";
import { Blocks } from "../src/screens/live/looks/blocks.ts";
import { LOOKS } from "../src/screens/live/looks/index.ts";
import { type FeedEvent, LiveModel, type NodeKey } from "../src/screens/live/model.ts";
import { recorded } from "./fake.tsx";

/** Canvases that were made, and how often the one on screen was wiped for a new frame. */
let made = 0;
let frames = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
  vi.stubGlobal("Path2D", class {});
  made = 0;
  frames = 0;
  const create = document.createElement.bind(document);
  vi.spyOn(document, "createElement").mockImplementation(((name: string, options?: never) => {
    if (name === "canvas") made++;
    return create(name, options);
  }) as never);
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const canvas = this;
    const state: Record<string, unknown> = { canvas, globalAlpha: 1 };
    const pixels = (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) });
    const answers: Record<string, (...args: never[]) => unknown> = {
      clearRect: () => void (canvas.isConnected && frames++),
      measureText: (text: string) => ({ width: text.length * 50 }),
      getImageData: () => ({ data: [120, 130, 140, 255] }),
      createImageData: pixels,
      createPattern: () => null,
    };
    const gradient = { addColorStop: () => undefined };
    return new Proxy(state, {
      get: (_, name: string) =>
        state[name] ?? answers[name] ?? (() => (name.startsWith("create") ? gradient : undefined)),
      set: (_, name: string, value) => {
        state[name] = value;
        return true;
      },
    }) as never;
  } as never);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each(LOOKS.map((l) => l.value))("paints everything of %s again after a loss", (look) => {
  const model = new LiveModel(recorded<StructureResult>("structure/get"), "claude-code");
  const feed = { model, session: undefined, clock: () => 0, onEffects: () => () => undefined };
  const { container } = render(
    <LiveCanvas
      feed={feed as never}
      selected={undefined}
      look={look}
      onSelect={() => undefined}
      onOpen={() => undefined}
    />,
  );
  vi.advanceTimersByTime(20_000);
  const [before, drawn] = [made, frames];
  expect(drawn).toBeGreaterThan(0);
  // Nothing runs: no frame is drawn, and no picture is painted a second time.
  vi.advanceTimersByTime(1000);
  expect([made, frames]).toEqual([before, drawn]);

  container.querySelector("canvas")?.dispatchEvent(new Event("contextrestored"));
  vi.advanceTimersByTime(1000);
  expect(frames).toBeGreaterThan(drawn);
  if (look !== "classic") expect(made).toBeGreaterThan(before);
});

it("says that a component failed until the user opens it, and again when it fails once more", () => {
  const model = new LiveModel(recorded<StructureResult>("structure/get"), "claude-code");
  let seq = 0;
  const fail = (callId: string) => {
    const shared = { sessionId: "L1", agentPath: ["main"], vendor: "claude-code", refs: [] };
    const steps = [{ type: "tool.call" }, { type: "tool.result", status: "error", resultBytes: 9 }];
    model.fold(
      steps.map((step) => {
        const ts = new Date(1000 * ++seq).toISOString();
        const event = { ...shared, ts, origin: "observed", tool: "Bash", callId, ...step };
        return { seq, event } as unknown as FeedEvent;
      }),
    );
  };
  fail("a");
  const bash = [...model.nodes.values()].find((n) => n.label === "Bash")?.key as NodeKey;
  const told = vi.spyOn(Blocks.prototype, "body");
  let news: (effects: unknown[], jump: boolean) => void = () => undefined;
  const onEffects = (listener: typeof news) => {
    news = listener;
    return () => undefined;
  };
  const feed = { model, session: undefined, clock: () => 0, onEffects };
  const canvas = (selected?: NodeKey) => (
    <LiveCanvas
      feed={feed as never}
      selected={selected}
      look="blocks"
      onSelect={() => undefined}
      onOpen={() => undefined}
    />
  );
  /** Whether the last drawing of Bash says so. */
  const failed = () => {
    vi.advanceTimersByTime(1000);
    return told.mock.calls.findLast(([b]) => b.key === bash)?.[0].failed;
  };
  const { rerender } = render(canvas());
  expect(failed()).toBe(true);
  rerender(canvas(bash));
  expect(failed()).toBe(false);
  rerender(canvas());
  expect(failed()).toBe(false);
  fail("b");
  news([], false);
  expect(failed()).toBe(true);
});
