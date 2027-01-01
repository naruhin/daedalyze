// @vitest-environment happy-dom
/**
 * One rule holds for every look of the Live canvas: what moves is happening now. The
 * looks draw on a canvas that writes down what it is told, and two moments are compared.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { dressed, sayCalls, sayEnd } from "../src/screens/live/LiveCanvas.tsx";
import {
  LOOKS,
  type LookName,
  makeLook,
  storedLook,
  storeLook,
} from "../src/screens/live/looks/index.ts";
import {
  type Body,
  curveWay,
  type Link,
  type Look,
  marksOfUses,
  pieceWay,
  signals,
} from "../src/screens/live/looks/look.ts";
import { Template } from "../src/screens/live/looks/template.ts";
import { flash, weatherOf } from "../src/screens/live/looks/weather.ts";
import { type Call, CLOSE, type LiveNode } from "../src/screens/live/model.ts";

/** Everything a canvas was told, in order. */
function recorder(): { ctx: CanvasRenderingContext2D; told: string[] } {
  const told: string[] = [];
  const write = (name: string, args: unknown[]) =>
    told.push(`${name}(${args.map((a) => (typeof a === "object" ? "·" : String(a))).join(", ")})`);
  const gradient = { addColorStop: (...args: unknown[]) => write("stop", args) };
  const state: Record<string, unknown> = { globalAlpha: 1 };
  const ctx = new Proxy(state, {
    get: (_, name: string) =>
      name in state
        ? state[name]
        : (...args: unknown[]) => {
            write(name, args);
            return name.startsWith("create") ? gradient : undefined;
          },
    set: (_, name: string, value) => {
      state[name] = value;
      write(`${name} =`, [value]);
      return true;
    },
  });
  return { ctx: ctx as unknown as CanvasRenderingContext2D, told };
}

const curve = { a: { x: 0, y: 0 }, b: { x: 300, y: 120 }, c: { x: 160, y: 20 } };
const tones = { bg: "#101010", fg: "#fff", fg2: "#ccc", muted: "#888", dark: true };

function link(look: Look, change: Partial<Link>): string {
  const { ctx, told } = recorder();
  const way = look.way?.(curve, "a>b") ?? curveWay(curve);
  const base = { way, key: "a>b", from: "#f00", to: "#0f0", width: 2, alpha: 0.2, px: 1 };
  look.link({ ...base, ctx, open: false, warm: 0, now: 0, still: false, ...change });
  return told.join("\n");
}

function body(look: Look, change: Partial<Body>): string {
  const { ctx, told } = recorder();
  const base = { p: { x: 9, y: 9 }, r: 20, key: "k", main: false, uses: 9, color: "#0f0", lit: 1 };
  const state = { active: false, spin: 0, failed: false };
  const rest = { ...state, alpha: 1, now: 0, px: 1, tones, sun: { x: 0, y: 0 } };
  look.body({ ...base, ...rest, ctx, kind: "mcpServer", ...change });
  return told.join("\n");
}

/** The template is not on the screen, but what is copied from it has to be right. */
const drawn: [name: string, look: Look][] = [["template", new Template()]];
for (const { value } of LOOKS) {
  const look = makeLook(value);
  if (look) drawn.push([value, look]);
}

describe.each(drawn)("The look %s", (_, look) => {
  it("moves a link only while a call runs on it", () => {
    expect(link(look, { now: 400 })).toBe(link(look, { now: 9000 }));
    expect(link(look, { open: true, now: 400 })).not.toBe(link(look, { open: true, now: 9000 }));
  });

  it("tells a running call, a fresh answer and no call apart", () => {
    const states = [{ open: true }, { warm: 0.8 }, {}].map((state) => link(look, state));
    expect(new Set(states).size).toBe(3);
  });

  it("moves a component only while it works", () => {
    for (const main of [true, false])
      expect(body(look, { main, now: 400, spin: 700 })).toBe(
        body(look, { main, now: 9000, spin: 700 }),
      );
    expect(body(look, { active: true, spin: 0 })).not.toBe(body(look, { active: true, spin: 300 }));
  });

  it("moves nothing with reduced motion, and still shows which call runs", () => {
    const still = { open: true, still: true };
    expect(link(look, { ...still, now: 400 })).toBe(link(look, { ...still, now: 9000 }));
    expect(link(look, still)).not.toBe(link(look, {}));
  });
});

describe.each(drawn.filter(([, look]) => look.squeeze))("A compaction in %s", (_, look) => {
  function squeeze(t: number): string {
    const { ctx, told } = recorder();
    const at = { key: "a:main", p: { x: 0, y: 0 }, r: 30, others: [{ x: 180, y: 0, r: 20 }] };
    look.squeeze?.({ ...at, ctx, t, color: "#0f0", px: 1 });
    return told.join("\n");
  }

  it("goes on with its own time only, so that it stands with reduced motion", () => {
    expect(squeeze(0.5)).toBe(squeeze(0.5));
    expect(squeeze(0.3)).not.toBe(squeeze(0.5));
    expect(look.squeezeMs).toBeGreaterThan(0);
  });
});

describe("Raiders of Bunker", () => {
  /** Where the crates and raiders were drawn: the origins of their drawings. */
  function origins(others: { x: number; y: number; r: number }[]): number[][] {
    const { ctx, told } = recorder();
    const at = { key: "a:main", p: { x: 0, y: 0 }, r: 30, others };
    makeLook("bunker")?.squeeze?.({ ...at, ctx, t: 0.16, color: "#0f0", px: 1 });
    return told
      .map((line) => /^translate\((-?[\d.]+), (-?[\d.]+)\)/.exec(line))
      .flatMap((m) => (m ? [[Number(m[1]), Number(m[2])]] : []));
  }

  it("come from both sides", () => {
    const xs = origins([]).map(([x = 0]) => x);
    expect(Math.min(...xs)).toBeLessThan(-100);
    expect(Math.max(...xs)).toBeGreaterThan(100);
  });

  it("do not break in where a room is", () => {
    const room = { x: 180, y: 0, r: 40 };
    const far = ([x = 0, y = 0]: number[]) => Math.hypot(x - room.x, y - room.y);
    expect(Math.min(...origins([]).map(far))).toBeLessThan(room.r);
    expect(Math.min(...origins([room]).map(far))).toBeGreaterThan(room.r);
  });
});

describe("The ground of Blocks", () => {
  afterEach(() => vi.restoreAllMocks());

  /** Where the shadows of the clouds are, for a place of the graph and a moment. */
  function clouds(x: number, now: number): number[] {
    const { ctx, told } = recorder();
    ctx.getImageData = () => ({ data: [120, 130, 140, 255] }) as never;
    ctx.createPattern = () => null;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const scene = { ctx, size: { w: 1600, h: 900 }, view: { x, y: 0, k: 1 }, tones };
    const rest = { lights: [], drops: [], main: { x: 0, y: 0 }, busy: 1, fill: 0 };
    (makeLook("blocks") as Look).under({ ...scene, ...rest, now });
    const from = told.indexOf("fillStyle =(#17300d)");
    return told
      .slice(from)
      .filter((line) => line.startsWith("moveTo("))
      .map((line) => Number(/\((-?[\d.]+)/.exec(line)?.[1]));
  }
  const near = (list: number[], x: number) => list.some((v) => Math.abs(v - x) < 0.01);

  it("carries its clouds along when the graph is moved", () => {
    const [before, after] = [clouds(0, 5000), clouds(120, 5000)];
    expect(before.length).toBeGreaterThan(20);
    const seen = before.filter((x) => x > 0 && x < 1400);
    expect(seen.filter((x) => near(after, x + 120))).toEqual(seen);
  });

  it("lets them drift over the land while the session works", () => {
    const [before, after] = [clouds(0, 5000), clouds(0, 6000)];
    const seen = before.filter((x) => x > 0 && x < 1400);
    expect(seen.filter((x) => near(after, x))).toEqual([]);
  });
});

describe("The colours of a look with a ground of its own", () => {
  afterEach(() => vi.restoreAllMocks());

  /** How bright a failure is, on a page of a light or a dark theme. */
  function failure(look: "space" | "metro", page: { dark: boolean; error: string }): number {
    const state = { fillStyle: "" };
    const digits = () => state.fillStyle.match(/[0-9a-f]{2}/gi) ?? [];
    const data = () => [...digits().map((v) => Number.parseInt(v, 16)), 255];
    const ctx = Object.assign(state, {
      fillRect: () => {},
      getImageData: () => ({ data: data() }),
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const kind = () => "#8944ab";
    const base = { ...page, warn: "#8f5200", ok: "#1d7a35", info: "#0066cc", kind, of: kind };
    const { error } = dressed(base as never, makeLook(look));
    return [1, 3, 5].reduce((sum, at) => sum + Number.parseInt(error.slice(at, at + 2), 16), 0);
  }

  it("are brighter on a dark look when the page is light", () => {
    const [light, dark] = [
      { dark: false, error: "#c9001a" },
      { dark: true, error: "#ff6961" },
    ];
    expect(failure("space", light)).toBeGreaterThan(0xc9 + 0x1a + 150);
    expect(failure("space", dark)).toBe(0xff + 0x69 + 0x61);
    expect(failure("metro", dark)).toBeLessThan(0xff + 0x69 + 0x61);
  });
});

describe("The smoke of a machine in Blocks", () => {
  const blocks = makeLook("blocks") as Look;

  it("is there without a call only when the last one failed, and then it does not move", () => {
    const [calm, failed] = [body(blocks, {}), body(blocks, { failed: true })];
    expect(failed.length).toBeGreaterThan(calm.length);
    expect(failed).toContain("#ff3b2b");
    expect(body(blocks, { active: true })).not.toContain("#ff3b2b");
    expect(body(blocks, { failed: true, now: 9000 })).toBe(failed);
  });

  it("rises again while the machine works, still red until a call succeeds", () => {
    const at = (spin: number) => body(blocks, { active: true, failed: true, spin });
    expect(at(300)).toContain("#ff3b2b");
    expect(at(300)).not.toBe(at(900));
  });
});

describe("The weather", () => {
  afterEach(() => vi.restoreAllMocks());
  const size = { w: 1200, h: 800 };
  const air = { ...size, scale: 1, view: { x: 0, y: 0 }, busy: 1, now: 4000 };

  /** The drops of the rain on a look, for how full the context is. */
  function drops(name: LookName, change: { fill: number; now?: number; busy?: number }): string[] {
    const { ctx, told } = recorder();
    ctx.getImageData = () => ({ data: [120, 130, 140, 255] }) as never;
    ctx.createPattern = () => null;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx as never);
    const scene = { ctx, size, view: { x: 0, y: 0, k: 1 }, tones, lights: [], drops: [] };
    const look = makeLook(name) as Look;
    look.under({ ...scene, main: { x: 0, y: 0 }, busy: 1, now: 4000, ...change });
    const from = told.indexOf("strokeStyle =(#cfe4ff)");
    return from < 0 ? [] : told.slice(from).filter((line) => line.startsWith("moveTo("));
  }

  it("is a clear day for long, gets dark, and storms where a compaction is close", () => {
    expect(weatherOf(0)).toEqual({ dusk: 0, storm: 0 });
    expect(weatherOf(0.5)).toEqual({ dusk: 0, storm: 0 });
    const evening = weatherOf(0.75);
    expect(evening.dusk).toBeGreaterThan(0.3);
    expect(evening.storm).toBe(0);
    expect(weatherOf(CLOSE).storm).toBeGreaterThan(0.5);
    expect(weatherOf(1)).toEqual({ dusk: 1, storm: 1 });
  });

  const skies = LOOKS.filter((l) => l.weather).map((l) => l.value);

  it("belongs to the looks that have a sky", () => {
    expect(skies).toEqual(["blocks", "isles", "nightcity"]);
  });

  it.each(skies)("rains in %s only when the context is full, and only while it works", (name) => {
    expect(drops(name, { fill: 0.5 })).toEqual([]);
    const storm = drops(name, { fill: 1 });
    expect(storm.length).toBeGreaterThan(50);
    expect(drops(name, { fill: 1, now: 4500 })).not.toEqual(storm);
    expect(drops(name, { fill: 1, busy: 0 })).toEqual([]);
  });

  it("has lightning in a storm alone, for a moment", () => {
    const seen = (storm: number, busy = 1) =>
      Array.from({ length: 400 }, (_, i) => flash({ ...air, busy, now: i * 100 }, storm).bright);
    const bright = seen(1).filter((v) => v > 0).length;
    expect(bright).toBeGreaterThan(3);
    expect(bright).toBeLessThan(40);
    expect(seen(0).some((v) => v > 0)).toBe(false);
    expect(seen(1, 0).some((v) => v > 0)).toBe(false);
  });
});

describe("Looks", () => {
  afterEach(() => localStorage.clear());

  it("remember the choice and forget a name that does not exist", () => {
    expect(storedLook()).toBe("blocks");
    storeLook("space");
    expect(storedLook()).toBe("space");
    localStorage.setItem("daedalyze.live.look", "lava");
    expect(storedLook()).toBe("blocks");
    expect(makeLook("classic")).toBeUndefined();
  });

  it("send signals from the agent to the component", () => {
    const way = curveWay(curve);
    const [first = 0] = signals(way, 100);
    expect(signals(way, 200)[0]).toBeGreaterThan(first);
    expect(way.at(0)).toEqual(curve.a);
    expect(way.at(1)).toEqual(curve.b);
  });

  it("keep one pace on a way with corners", () => {
    const way = pieceWay([
      { x: 0, y: 0 },
      { x: 30, y: 0 },
      { x: 30, y: 10 },
    ]);
    expect(way.long).toBe(40);
    expect(way.at(0.5)).toEqual({ x: 20, y: 0 });
    expect(way.at(1)).toEqual({ x: 30, y: 10 });
  });

  it("give a mark for the first call and one for every doubling", () => {
    expect([0, 1, 2, 3, 4, 8, 100_000].map(marksOfUses)).toEqual([0, 1, 2, 2, 3, 4, 9]);
  });
});

describe("Words on a link", () => {
  const at = Date.parse("2026-01-01T10:00:00Z");
  const call = (change: Partial<Call>): Call => ({
    id: "1",
    run: "r",
    agent: "a:main",
    target: "t:tool",
    tool: "mcp__jenkins__get_build",
    ts: "2026-01-01T10:00:00Z",
    ...change,
  });
  const node = (change: Partial<LiveNode>) =>
    ({ key: "t:tool", kind: "tool", label: "Bash", ...change }) as LiveNode;

  it("name the call that runs and for how long, never its command", () => {
    const mcp = node({ kind: "mcpServer", label: "jenkins" });
    expect(sayCalls([call({ text: "secret" })], mcp, at + 4200)).toBe("get_build · 4s");
    expect(sayCalls([call({ tool: "Bash", text: "secret" })], node({}), at + 65_000)).toBe(
      "running · 1m 05s",
    );
    expect(sayCalls([call({ tool: "Agent" })], node({ kind: "agent" }), at)).toBe("working · 0s");
  });

  it("count parallel calls", () => {
    const second = call({ id: "2", ts: "2026-01-01T10:00:03Z" });
    expect(sayCalls([call({}), second], undefined, at + 5000)).toBe("get_build ×2 · 5s");
    expect(sayCalls([call({}), { ...second, tool: "x" }], undefined, at + 5000)).toBe(
      "2 calls · 5s",
    );
  });

  it("say how the last call ended", () => {
    expect(sayEnd(call({ status: "error" }))).toBe("failed");
    expect(sayEnd(call({ status: "denied" }))).toBe("denied");
    expect(sayEnd(call({ status: "ok", tokens: 120, measured: true }))).toBe(
      "answered · 120 tokens",
    );
    expect(sayEnd(call({ status: "ok" }))).toBe("answered");
  });
});
