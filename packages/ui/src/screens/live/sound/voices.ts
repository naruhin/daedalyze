/** Every sound is made here from waves and noise: no recordings, nothing to load. */
import type { Note, Voice, Vowel } from "./score.ts";

/** Where the notes go: the audio itself and its way out. */
export interface Desk {
  ctx: BaseAudioContext;
  out: AudioNode;
  noise: AudioBuffer;
}

export function deskOf(ctx: BaseAudioContext): Desk {
  const out = ctx.createGain();
  out.gain.value = 0.33;
  const soft = ctx.createDynamicsCompressor();
  soft.threshold.value = -20;
  soft.ratio.value = 5;
  out.connect(soft).connect(ctx.destination);
  // The room: noise that dies away.
  const room = ctx.createConvolver();
  const rate = ctx.sampleRate;
  const tail = ctx.createBuffer(2, Math.floor(rate * 1.1), rate);
  const noise = ctx.createBuffer(1, rate, rate);
  for (const buffer of [tail, noise])
    for (let c = 0; c < buffer.numberOfChannels; c++) {
      const data = buffer.getChannelData(c);
      for (let i = 0; i < data.length; i++) {
        const fade = buffer === tail ? (1 - i / data.length) ** 3 : 1;
        data[i] = (Math.random() * 2 - 1) * fade;
      }
    }
  room.buffer = tail;
  const wet = ctx.createGain();
  wet.gain.value = 0.16;
  out.connect(room).connect(wet).connect(soft);
  return { ctx, out, noise };
}

const hertz = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** A gain that comes up, stays and goes. */
function shape(desk: Desk, at: number, loud: number, rise: number, end: number, fall: number) {
  const g = desk.ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(loud, at + rise);
  g.gain.setValueAtTime(loud, Math.max(end, at + rise));
  g.gain.exponentialRampToValueAtTime(0.0001, Math.max(end, at + rise) + fall);
  g.connect(desk.out);
  return { g, stop: Math.max(end, at + rise) + fall + 0.02 };
}

function wave(desk: Desk, type: OscillatorType, hz: number, at: number, stop: number) {
  const osc = desk.ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(hz, at);
  osc.start(at);
  osc.stop(stop);
  return osc;
}

function filter(desk: Desk, type: BiquadFilterType, hz: number, q = 1): BiquadFilterNode {
  const f = desk.ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = hz;
  f.Q.value = q;
  return f;
}

/** What makes a voice say a vowel: three bands of the mouth of somebody small. */
const MOUTH: Record<Vowel, readonly [number, number, number]> = {
  U: [390, 980, 2700],
  I: [360, 2900, 3700],
  A: [980, 1650, 3300],
  O: [560, 1000, 2900],
};

function cat(desk: Desk, { midi = 69, word = "A", loud }: Note, at: number, long: number): void {
  const hz = hertz(midi);
  const { g, stop } = shape(desk, at, loud, 0.018, at + long * 0.72, long * 0.4);
  const throat = wave(desk, "sawtooth", hz * 0.9, at, stop);
  throat.frequency.exponentialRampToValueAtTime(hz, at + 0.035);
  // The last one of a line bends down, as a meow does.
  if (word === "A") throat.frequency.exponentialRampToValueAtTime(hz * 0.94, stop);
  const shake = wave(desk, "sine", 6.5, at, stop);
  const deep = desk.ctx.createGain();
  deep.gain.value = hz * 0.012;
  shake.connect(deep).connect(throat.frequency);
  MOUTH[word].forEach((band, i) => {
    const way = desk.ctx.createGain();
    way.gain.value = [2.1, 1.4, 0.65][i] as number;
    throat
      .connect(filter(desk, "bandpass", band, [5, 9, 9][i]))
      .connect(way)
      .connect(g);
  });
  const chest = desk.ctx.createGain();
  chest.gain.value = 0.22;
  wave(desk, "triangle", hz, at, stop).connect(chest).connect(g);
}

/** Somebody's voice played too fast: it slides from vowel to vowel, small, flat and tinny. */
function oiia(
  desk: Desk,
  { midi = 67, word = "A", after = word, loud }: Note,
  at: number,
  long: number,
): void {
  const hz = hertz(midi);
  // It breathes only between two that are the same.
  const { g, stop } = shape(desk, at, loud, 0.012, at + long * 0.86, long * 0.22);
  const tin = filter(desk, "highpass", 420, 0.7);
  tin.connect(g);
  const throat = wave(desk, "sawtooth", after === word ? hz * 0.93 : hz * 0.86, at, stop);
  throat.frequency.exponentialRampToValueAtTime(hz * 1.03, at + long * 0.35);
  throat.frequency.exponentialRampToValueAtTime(hz * 0.97, stop);
  MOUTH[word].forEach((band, i) => {
    // Played faster, a mouth sounds smaller too.
    const f = filter(desk, "bandpass", (MOUTH[after][i] as number) * 1.22, [6, 11, 9][i]);
    f.frequency.setValueAtTime((MOUTH[after][i] as number) * 1.22, at);
    f.frequency.linearRampToValueAtTime(band * 1.22, at + long * 0.4);
    const way = desk.ctx.createGain();
    way.gain.value = [2.6, 2, 0.8][i] as number;
    throat.connect(f).connect(way).connect(tin);
  });
}

function hiss(desk: Desk, at: number, loud: number, fall: number, f: BiquadFilterNode): void {
  const { g, stop } = shape(desk, at, loud, 0.002, at, fall);
  const src = desk.ctx.createBufferSource();
  src.buffer = desk.noise;
  src.loop = true;
  src.connect(f).connect(g);
  src.start(at, (at * 7.3) % 1);
  src.stop(stop);
}

/** A string that was struck: bright at first, then darker and gone. */
function struck(
  desk: Desk,
  type: OscillatorType,
  { midi = 57, loud }: Note,
  at: number,
  fall: number,
  bright: number,
): void {
  const hz = hertz(midi);
  const { g, stop } = shape(desk, at, loud, 0.004, at, fall);
  const f = filter(desk, "lowpass", hz * bright, 0.8);
  f.frequency.setValueAtTime(hz * bright, at);
  f.frequency.exponentialRampToValueAtTime(hz * 1.5, at + fall * 0.7);
  wave(desk, type, hz, at, stop).connect(f).connect(g);
}

/** Iron that is struck: its tones do not fit to each other. */
function clank(desk: Desk, { loud }: Note, at: number): void {
  for (const [i, part] of [1, 1.47, 2.09, 2.76, 4.2].entries()) {
    const { g, stop } = shape(desk, at, loud / (1 + i * 0.7), 0.001, at, 0.34 / (1 + i * 0.45));
    wave(desk, "sine", 640 * part, at, stop).connect(g);
  }
  hiss(desk, at, loud * 0.5, 0.03, filter(desk, "highpass", 4200));
}

/** A siren turned by hand: it takes its time to rise, and falls again. */
function siren(desk: Desk, { midi = 69, loud }: Note, at: number, long: number): void {
  const hz = hertz(midi);
  const { g, stop } = shape(desk, at, loud, 0.12, at + long * 0.86, long * 0.18);
  const horn = filter(desk, "bandpass", 1150, 0.8);
  horn.connect(g);
  for (const [type, off] of [
    ["sawtooth", 1],
    ["square", 1.006],
  ] as const) {
    const osc = wave(desk, type, hz * 0.6 * off, at, stop);
    osc.frequency.exponentialRampToValueAtTime(hz * 1.25 * off, at + long * 0.45);
    osc.frequency.setValueAtTime(hz * 1.25 * off, at + long * 0.55);
    osc.frequency.exponentialRampToValueAtTime(hz * 0.6 * off, stop);
    osc.connect(horn);
  }
}

/** A voice from a small loudspeaker: the mouth moves, and no word comes through. */
function mumble(desk: Desk, { midi = 57, loud }: Note, at: number, long: number): void {
  const hz = hertz(midi);
  const { g, stop } = shape(desk, at, loud, 0.02, at + long * 0.6, long * 0.4);
  const tin = filter(desk, "highpass", 380, 0.7);
  tin.connect(g);
  const throat = wave(desk, "sawtooth", hz * 1.05, at, stop);
  throat.frequency.exponentialRampToValueAtTime(hz * 0.95, stop);
  const mouth = filter(desk, "bandpass", 520, 3.5);
  mouth.frequency.setValueAtTime(520, at);
  mouth.frequency.linearRampToValueAtTime(1250, at + long * 0.35);
  mouth.frequency.linearRampToValueAtTime(600, stop);
  throat.connect(mouth).connect(tin);
}

const VOICES: Record<Voice, (desk: Desk, note: Note, at: number, long: number) => void> = {
  cat,
  oiia,
  kick: (desk, { loud }, at) => {
    const { g, stop } = shape(desk, at, loud, 0.002, at, 0.24);
    const osc = wave(desk, "sine", 135, at, stop);
    osc.frequency.exponentialRampToValueAtTime(46, at + 0.1);
    osc.connect(g);
  },
  snare: (desk, { loud }, at) => {
    hiss(desk, at, loud * 0.8, 0.15, filter(desk, "bandpass", 1900, 0.7));
    const { g, stop } = shape(desk, at, loud * 0.6, 0.002, at, 0.09);
    wave(desk, "triangle", 185, at, stop).connect(g);
  },
  hat: (desk, { loud }, at, long) =>
    hiss(desk, at, loud * 0.6, 0.03 + long * 0.5, filter(desk, "highpass", 7600)),
  bass: (desk, note, at, long) => struck(desk, "triangle", note, at, long + 0.12, 5),
  guitar: (desk, note, at, long) => {
    struck(desk, "sawtooth", note, at, long + 0.25, 7);
    // A second string a hair away makes it wide.
    struck(desk, "triangle", { ...note, midi: (note.midi ?? 57) + 0.07 }, at, long + 0.3, 4);
  },
  keys: (desk, note, at, long) => struck(desk, "square", note, at, long, 3),
  pulse: (desk, note, at, long) => struck(desk, "square", note, at, long, 4),
  bell: (desk, note, at, long) => {
    struck(desk, "sine", note, at, long, 4);
    const high = { ...note, midi: (note.midi ?? 81) + 19, loud: note.loud * 0.3 };
    struck(desk, "sine", high, at, long * 0.4, 4);
  },
  clank,
  siren,
  mumble,
  tick: (desk, { loud }, at) => hiss(desk, at, loud, 0.028, filter(desk, "bandpass", 3400, 1.4)),
  steam: (desk, { loud }, at, long) => {
    const { g, stop } = shape(desk, at, loud, 0.05, at + long * 0.3, long * 0.7);
    const src = desk.ctx.createBufferSource();
    src.buffer = desk.noise;
    src.loop = true;
    src.connect(filter(desk, "highpass", 2600, 0.7)).connect(g);
    src.start(at, (at * 7.3) % 1);
    src.stop(stop);
  },
  morse: (desk, { midi = 81, loud }, at, long) => {
    const { g, stop } = shape(desk, at, loud, 0.006, at + long, 0.02);
    wave(desk, "sine", hertz(midi), at, stop).connect(g);
  },
  hum: (desk, { midi = 45, loud }, at, long) => {
    const { g, stop } = shape(desk, at, loud, 0.25, at + long - 0.1, 0.4);
    const f = filter(desk, "lowpass", 260, 0.8);
    f.connect(g);
    for (const off of [-0.05, 0.05]) wave(desk, "sawtooth", hertz(midi + off), at, stop).connect(f);
  },
  boom: (desk, { loud }, at, long) => {
    const { g, stop } = shape(desk, at, loud, 0.004, at + 0.05, long);
    const osc = wave(desk, "sine", 110, at, stop);
    osc.frequency.exponentialRampToValueAtTime(34, at + 0.4);
    osc.connect(g);
    hiss(desk, at, loud * 0.9, long * 0.8, filter(desk, "lowpass", 620, 0.7));
  },
  choir: (desk, { midi = 57, loud }, at, long) => {
    const { g, stop } = shape(desk, at, loud, 0.22, at + long - 0.1, 0.35);
    const f = filter(desk, "lowpass", 900, 0.7);
    f.connect(g);
    for (const off of [-0.06, 0.06]) wave(desk, "sawtooth", hertz(midi + off), at, stop).connect(f);
  },
};

/** Starts a note at a moment of the desk's clock; `long` in seconds. */
export function play(desk: Desk, note: Note, at: number, long: number): void {
  VOICES[note.voice](desk, note, at, long);
}
