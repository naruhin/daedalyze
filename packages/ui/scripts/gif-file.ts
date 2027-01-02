/** Reads the PNG files of Chrome and makes a moving picture of them. */
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";
import gifenc from "gifenc";

const { applyPalette, GIFEncoder, quantize } = gifenc;

export interface Picture {
  width: number;
  height: number;
  /** Red, green, blue and opacity of each pixel. */
  data: Uint8Array;
}

/** Reads a PNG file of Chrome: 8 bits a channel, not interlaced. */
export function readPng(file: string): Picture {
  const png = readFileSync(file);
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const [depth, colour, interlaced] = [png[24], png[25], png[28]];
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlaced !== 0)
    throw new Error(`${file}: a kind of PNG this script does not read`);
  const parts: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    if (png.toString("latin1", at + 4, at + 8) === "IDAT")
      parts.push(png.subarray(at + 8, at + 8 + length));
    at += length + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const channels = colour === 6 ? 4 : 3;
  const stride = width * channels;
  const lines = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const at = y * stride + x;
      const left = x >= channels ? (lines[at - channels] as number) : 0;
      const up = y > 0 ? (lines[at - stride] as number) : 0;
      const corner = x >= channels && y > 0 ? (lines[at - stride - channels] as number) : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const [a, b, c] = [
          Math.abs(up - corner),
          Math.abs(left - corner),
          Math.abs(left + up - 2 * corner),
        ];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      lines[at] = (raw[y * (stride + 1) + 1 + x] as number) + guess;
    }
  }
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++)
    for (let c = 0; c < 3; c++) data[i * 4 + c] = lines[i * channels + c] as number;
  return { width, height, data };
}

/** A GIF that repeats; `delay` is how long a picture stays, in milliseconds. */
export function gifOf(frames: readonly { picture: Picture; delay: number }[]): Uint8Array {
  const [first] = frames;
  if (!first) throw new Error("no pictures");
  const { width, height } = first.picture;
  // One palette for all, from every 5th pixel of every 6th picture: colours do not flicker.
  const sampled = frames.filter((_, i) => i % 6 === 0);
  const sample = new Uint8Array(sampled.length * Math.ceil((width * height) / 5) * 4);
  let filled = 0;
  for (const { picture } of sampled)
    for (let i = 0; i < width * height; i += 5) {
      sample.set(picture.data.subarray(i * 4, i * 4 + 4), filled);
      filled += 4;
    }
  const palette = quantize(sample.subarray(0, filled), 255);
  /** The last colour stands for "as in the picture before". */
  const SAME = palette.length;
  const colours = [...palette, [0, 0, 0]];

  const gif = GIFEncoder();
  let before: Uint8Array | undefined;
  for (const { picture, delay } of frames) {
    const index = applyPalette(picture.data, palette);
    const drawn = before ? index.map((c, i) => (c === before?.[i] ? SAME : c)) : index;
    gif.writeFrame(drawn, width, height, {
      ...(before ? {} : { palette: colours }),
      delay,
      transparent: before !== undefined,
      transparentIndex: SAME,
      dispose: 1,
    });
    before = index;
  }
  gif.finish();
  return gif.bytes();
}
