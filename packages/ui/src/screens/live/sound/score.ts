/**
 * What the looks with a sound play, note by note. The rule of the graph holds here too:
 * what sounds is happening now, so without a call there is silence. Whoever joins gets a
 * line of its own in the same harmony, and any number of calls sounds good together.
 */
import { BEAT_MS, SONG } from "../looks/cat.ts";
import { WORD_MS, WORDS } from "../looks/oiia.ts";

/** Looks that can be heard. */
export type Song = "cat" | "concert" | "oiia";
export const isSong = (look: string): look is Song =>
  look === "cat" || look === "concert" || look === "oiia";

/** Length of a step: a syllable of the cats, an eighth of the band. */
export const STEP_MS: Record<Song, number> = {
  cat: BEAT_MS,
  concert: 208,
  oiia: WORD_MS,
};
/** A part that joins plays this many steps at least: most calls are shorter than a sound. */
export const PHRASE: Record<Song, number> = { cat: 8, concert: 16, oiia: WORDS.length };

/** Who plays a phrase when the look is chosen, or its sound is turned on. */
export const HELLO: Record<Song, readonly string[]> = {
  cat: ["agent"],
  concert: ["tool", "skill", "mcpServer"],
  oiia: ["agent"],
};

export type Voice =
  | "cat"
  | "kick"
  | "snare"
  | "hat"
  | "bass"
  | "guitar"
  | "keys"
  | "pulse"
  | "choir"
  | "bell"
  | "oiia";

export type Vowel = "U" | "I" | "A" | "O";

export interface Note {
  voice: Voice;
  /** Its height; drums have none. */
  midi?: number;
  /** The syllable a cat sings, and the one it comes from without a breath. */
  word?: Vowel;
  after?: Vowel;
  /** In steps. */
  long: number;
  /** 0 to 1. */
  loud: number;
}

/** A component that plays, and the step it joined at. */
export interface Part {
  key: string;
  kind: string;
  from: number;
}

/** Chords by the notes over A2: the four of the cats, and those of the band there and back. */
const CATS = [
  [0, 3, 7, 12],
  [-4, 0, 3, 8],
  [3, 7, 10, 15],
  [-2, 2, 5, 10],
] as const;
const [AM, F, C, G] = CATS;
/** Reads the same from both ends, as its melodies do. */
const HALL = [AM, F, C, G, G, C, F, AM] as const;
const A2 = 45;

/** Voices that sing at once; the cats after them only dance. */
const SINGERS = 3;
/** The melody of a line, by the notes of its chord: two lines ask, the next two answer. */
const LINES = [
  [0, 2, 3, 1],
  [0, 2, 3, 2],
  [1, 3, 2, 1],
  [1, 2, 1, 0],
] as const;

function cats(step: number, parts: readonly Part[]): Note[] {
  const line = Math.floor(step / SONG.length);
  const beat = step % SONG.length;
  const chord = CATS[line % CATS.length] as (typeof CATS)[number];
  const tune = LINES[line % LINES.length] as (typeof LINES)[number];
  const notes: Note[] = [];
  parts.slice(0, SINGERS).forEach((part, seat) => {
    // A long call is sung in full four times, and then a line of every four.
    if (step - part.from >= 4 * SONG.length * CATS.length && line % CATS.length !== 0) return;
    const at = ((tune[beat] as number) + seat) % chord.length;
    const high = seat === 2 ? 12 : 24;
    const midi = A2 + high + (chord[at] as number);
    const word = SONG[beat] as (typeof SONG)[number];
    notes.push({
      voice: "cat",
      word,
      midi,
      long: beat === 3 ? 1.15 : 0.85,
      loud: 0.8 - seat * 0.22,
    });
  });
  if (beat % 2 === 0) notes.push({ voice: "kick", long: 1, loud: 0.55 });
  else notes.push({ voice: "hat", long: 0.3, loud: 0.3 });
  if (beat === 2) notes.push({ voice: "snare", long: 0.5, loud: 0.3 });
  if (beat !== 2) notes.push({ voice: "bass", midi: A2 + chord[0], long: 0.8, loud: 0.45 });
  return notes;
}

/** Up and back, as the chords go. */
const MIRROR = [0, 1, 2, 3, 3, 2, 1, 0] as const;

type Play = (chord: readonly number[], beat: number, bar: number) => Note[];
const at = (chord: readonly number[], i: number, octave: number): number =>
  A2 + octave * 12 + (chord[i] as number);

const guitar: Play = (chord, beat) => [
  { voice: "guitar", midi: at(chord, MIRROR[beat] as number, 1), long: 2, loud: 0.5 },
];

/** What each instrument of the look plays in a bar of eight. */
const PLAYS: Record<string, Play> = {
  tool: (_, beat) => [
    ...(beat === 0 || beat === 3 || beat === 5
      ? [{ voice: "kick", long: 1, loud: beat === 0 ? 0.8 : 0.6 } as const]
      : []),
    ...(beat === 2 || beat === 6 ? [{ voice: "snare", long: 0.8, loud: 0.5 } as const] : []),
  ],
  mcpServer: (chord, beat) => [
    {
      voice: "pulse",
      midi: at(chord, beat % 2 ? 2 : 0, 1),
      long: 0.6,
      loud: beat % 4 ? 0.22 : 0.32,
    },
  ],
  skill: guitar,
  hook: (_, beat) => [
    { voice: "hat", long: beat % 4 === 3 ? 1.2 : 0.3, loud: beat % 2 ? 0.4 : 0.22 },
  ],
  command: (chord, beat) =>
    beat === 0 || beat === 3 || beat === 6
      ? [0, 1, 2].map((i) => ({ voice: "keys", midi: at(chord, i, 2), long: 1.6, loud: 0.24 }))
      : [],
  agent: (chord, beat) =>
    beat === 0
      ? [0, 1, 2].map((i) => ({ voice: "choir", midi: at(chord, i, 1), long: 7.6, loud: 0.22 }))
      : [],
  instruction: (chord, beat, bar) =>
    beat % 2 === 0
      ? [
          {
            voice: "bell",
            midi: at(chord, MIRROR[(beat + bar) % 8] as number, 3),
            long: 3,
            loud: 0.2,
          },
        ]
      : [],
};
PLAYS.document = PLAYS.instruction as Play;

function hall(step: number, parts: readonly Part[]): Note[] {
  const beat = step % MIRROR.length;
  const bar = Math.floor(step / MIRROR.length);
  const chord = HALL[bar % HALL.length] as (typeof HALL)[number];
  // Two drummers are one drummer.
  const plays = new Set(parts.map((p) => PLAYS[p.kind] ?? guitar));
  const notes = [...plays].flatMap((play) => play(chord, beat, bar));
  if (beat === 0 || beat === 3 || beat === 6)
    notes.push({ voice: "bass", midi: at(chord, 0, 0), long: beat === 6 ? 1.8 : 2.6, loud: 0.6 });
  return notes;
}

/** E, A and G: how high each of its words is. */
const HIGH = { O: 64, I: 69, A: 67 } as const;

/** One voice, however many calls run, and nothing else: as it is in the meme. */
function oiia(step: number, parts: readonly Part[]): Note[] {
  const [phrase, at] = [Math.floor(step / WORDS.length), step % WORDS.length];
  // A long call hears it four times, and then every fourth time.
  const fresh = parts.some((p) => step - p.from < 4 * WORDS.length);
  if (!fresh && phrase % 4 !== 0) return [];
  const [word, after] = [WORDS[at], WORDS[at - 1]] as (keyof typeof HIGH | " " | undefined)[];
  if (word === undefined || word === " ") return [];
  const from = after && after !== " " ? { after } : {};
  return [{ voice: "oiia", word, ...from, midi: HIGH[word], long: 1, loud: 0.6 }];
}

/** The notes that start at a step. */
export function score(song: Song, step: number, parts: readonly Part[]): Note[] {
  if (parts.length === 0) return [];
  return { cat: cats, concert: hall, oiia }[song](step, parts);
}
