/** The looks of the Live canvas, and the one that was chosen last. */
import { Blocks } from "./blocks.ts";
import { Cat } from "./cat.ts";
import { Circuit } from "./circuit.ts";
import { Concert } from "./concert.ts";
import { Frogs } from "./frogs.ts";
import { Ink } from "./ink.ts";
import { Isles } from "./isles.ts";
import { Lake } from "./lake.ts";
import type { Look } from "./look.ts";
import { Metro } from "./metro.ts";
import { Neon } from "./neon.ts";
import { Oiia } from "./oiia.ts";
import { Reef } from "./reef.ts";
import { Space } from "./space.ts";

export type LookName =
  | "classic"
  | "lake"
  | "space"
  | "neon"
  | "circuit"
  | "blocks"
  | "metro"
  | "reef"
  | "ink"
  | "isles"
  | "concert"
  | "cat"
  | "oiia"
  | "frogs";

/** `classic` is drawn by the canvas itself. */
const MADE: Record<Exclude<LookName, "classic">, () => Look> = {
  lake: () => new Lake(),
  space: () => new Space(),
  neon: () => new Neon(),
  circuit: () => new Circuit(),
  blocks: () => new Blocks(),
  metro: () => new Metro(),
  reef: () => new Reef(),
  ink: () => new Ink(),
  isles: () => new Isles(),
  concert: () => new Concert(),
  cat: () => new Cat(),
  oiia: () => new Oiia(),
  frogs: () => new Frogs(),
};

export interface LookInfo {
  value: LookName;
  label: string;
  title: string;
  /** What a work with a link is called in this look: under the graph while there is one. */
  door: string;
}

export const LOOKS: readonly LookInfo[] = [
  {
    value: "classic",
    label: "Classic",
    title: "Dashes run along a link while a call runs",
    door: "box",
  },
  {
    value: "lake",
    label: "Lake",
    title: "Beads run along a link while a call runs; the water moves while the session works",
    door: "buoy",
  },
  {
    value: "space",
    label: "Space",
    title: "Light streams along a link while a call runs; a planet that works has a bright rim",
    door: "station",
  },
  {
    value: "neon",
    label: "Neon",
    title: "An arc runs along a link while a call runs; a sign is on while its component works",
    door: "sign",
  },
  {
    value: "circuit",
    label: "Circuit",
    title: "Packets run along a trace while a call runs; the lamp of a chip blinks while it works",
    door: "chip",
  },
  {
    value: "blocks",
    label: "Blocks",
    title: "Cargo rides along a belt while a call runs; a machine pumps and smokes while it works",
    door: "building",
  },
  {
    value: "metro",
    label: "Metro",
    title: "A train runs along a line while a call runs; a station has open doors while it works",
    door: "station",
  },
  {
    value: "reef",
    label: "Reef",
    title: "Fish swim along a link while a call runs; bubbles rise from a component that works",
    door: "shell",
  },
  {
    value: "ink",
    label: "Ink",
    title: "Birds fly along a stroke while a call runs; a circle is drawn anew while it works",
    door: "seal",
  },
  {
    value: "isles",
    label: "Isles",
    title: "Balloons fly over a bridge while a call runs; sails and lamps move while they work",
    door: "island",
  },
  {
    value: "concert",
    label: "Concert",
    title: "A string sounds while a call runs; every kind of component plays its instrument",
    door: "instrument",
  },
  {
    value: "cat",
    label: "Cat",
    title: "U I I A: a cat spins and sings while it works",
    door: "cat",
  },
  {
    value: "oiia",
    label: "OIIA",
    title: "The cat of the meme looks at you, and spins to its words while it works",
    door: "cat",
  },
  {
    value: "frogs",
    label: "Frogs",
    title: "Stickers: a tongue is out while a call runs, and a frog nobody called sleeps",
    door: "frog",
  },
];

export const makeLook = (name: LookName): Look | undefined =>
  name === "classic" ? undefined : MADE[name]();

const KEY = "daedalyze.live.look";
/** Shown until another one is chosen. */
const FIRST: LookName = "blocks";

export function storedLook(): LookName {
  try {
    const name = globalThis.localStorage?.getItem(KEY);
    return LOOKS.find((l) => l.value === name)?.value ?? FIRST;
  } catch {
    return FIRST;
  }
}

export function storeLook(name: LookName): void {
  try {
    globalThis.localStorage?.setItem(KEY, name);
  } catch {
    // Storage blocked: the choice lasts until the page reloads.
  }
}
