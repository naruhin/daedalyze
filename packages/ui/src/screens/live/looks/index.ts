/** The looks of the Live canvas, and the one that was chosen last. */
import { Blocks } from "./blocks.ts";
import { Bunker } from "./bunker.ts";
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
import { NightCity } from "./nightcity.ts";
import { Oiia } from "./oiia.ts";
import { Reef } from "./reef.ts";
import { Santa } from "./santa.ts";
import { Space } from "./space.ts";

interface Entry {
  value: string;
  /** On its button. */
  label: string;
  /** What a call looks like, and what a component that works does. */
  title: string;
  /** What a work with a link is called in this look: under the graph while there is one. */
  door: string;
  /** It has a sky: what its weather says about the context (weather.ts). */
  weather?: string;
  make?: () => Look;
}

/** In the order of the buttons. A new look is one entry here: docs/LOOKS.md. */
const ENTRIES = [
  {
    // Drawn by the canvas itself.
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
    make: () => new Lake(),
  },
  {
    value: "space",
    label: "Space",
    title: "Light streams along a link while a call runs; a planet that works has a bright rim",
    door: "station",
    make: () => new Space(),
  },
  {
    value: "neon",
    label: "Neon",
    title: "An arc runs along a link while a call runs; a sign is on while its component works",
    door: "sign",
    make: () => new Neon(),
  },
  {
    value: "circuit",
    label: "Circuit",
    title: "Packets run along a trace while a call runs; the lamp of a chip blinks while it works",
    door: "chip",
    make: () => new Circuit(),
  },
  {
    value: "blocks",
    label: "Blocks",
    title: "Cargo rides along a belt while a call runs; a machine pumps and smokes while it works",
    door: "building",
    weather: "it gets dark = the context fills up; a storm = a compaction is close",
    make: () => new Blocks(),
  },
  {
    value: "metro",
    label: "Metro",
    title: "A train runs along a line while a call runs; a station has open doors while it works",
    door: "station",
    make: () => new Metro(),
  },
  {
    value: "reef",
    label: "Reef",
    title: "Fish swim along a link while a call runs; bubbles rise from a component that works",
    door: "shell",
    make: () => new Reef(),
  },
  {
    value: "ink",
    label: "Ink",
    title: "Birds fly along a stroke while a call runs; a circle is drawn anew while it works",
    door: "seal",
    make: () => new Ink(),
  },
  {
    value: "isles",
    label: "Isles",
    title: "Balloons fly over a bridge while a call runs; sails and lamps move while they work",
    door: "island",
    weather: "it gets dark = the context fills up; a storm = a compaction is close",
    make: () => new Isles(),
  },
  {
    value: "concert",
    label: "Concert",
    title: "A string sounds while a call runs; every kind of component plays its instrument",
    door: "instrument",
    make: () => new Concert(),
  },
  {
    value: "cat",
    label: "Cat",
    title: "U I I A: a cat spins and sings while it works",
    door: "cat",
    make: () => new Cat(),
  },
  {
    value: "oiia",
    label: "OIIA",
    title: "The cat of the meme looks at you, and spins to its words while it works",
    door: "cat",
    make: () => new Oiia(),
  },
  {
    value: "frogs",
    label: "Frogs",
    title: "Stickers: a tongue is out while a call runs, and a frog nobody called sleeps",
    door: "frog",
    make: () => new Frogs(),
  },
  {
    value: "bunker",
    label: "Bunker",
    title:
      "Couriers run through a tunnel while a call runs; raiders steal the context at a compaction",
    door: "room",
    make: () => new Bunker(),
  },
  {
    value: "nightcity",
    label: "Night city",
    title:
      "Long lit trams ride along the rails while a call runs; a house that works switches its windows",
    door: "house",
    weather: "rain = the context fills up; lightning = a compaction is close",
    make: () => new NightCity(),
  },
  {
    value: "santa",
    label: "Santa",
    title:
      "Reindeer pull presents along a string of lights while a call runs; snow lies on what sleeps",
    door: "present",
    make: () => new Santa(),
  },
] as const satisfies readonly Entry[];

export type LookName = (typeof ENTRIES)[number]["value"];

export interface LookInfo extends Omit<Entry, "value" | "make"> {
  value: LookName;
}

export const LOOKS: readonly LookInfo[] = ENTRIES;

export function makeLook(name: LookName): Look | undefined {
  const entries: readonly Entry[] = ENTRIES;
  return entries.find((l) => l.value === name)?.make?.();
}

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
